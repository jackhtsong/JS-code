import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Ellipsis, FolderPlus, Plus, X } from 'lucide-react';
import {
  ActiveTerminalScope,
  CLI_PRESETS,
  CliKind,
  DiffSession,
  DropZone,
  EditorSession,
  GitChangedFile,
  TerminalSession,
  WorkspacePane,
  WorkspaceTab,
} from './types';
import { Sidebar } from './components/Sidebar';
import { TerminalPane } from './components/TerminalPane';
import { EditorPane } from './components/EditorPane';
import { DiffPane } from './components/DiffPane';
import { MinimizedTray } from './components/MinimizedTray';
import { NewFolderModal } from './components/NewFolderModal';
import { CustomCmdModal } from './components/CustomCmdModal';
import { GitHubPanel } from './components/GitHubPanel';
import { SkillsPanel } from './components/SkillsPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { CliIcon } from './components/CliIcons';
import {
  DEFAULT_KEYBINDINGS,
  KeyAction,
  KeybindingsMap,
  formatShortcut,
  matchesShortcut,
  resolveKeybindings,
} from './keybindings';
import { basename, dirname, trimTrailingSep } from './paths';

const MAX_VISIBLE_PANES = 4;

function pathBasename(p: string): string {
  return basename(p);
}

function parentDirOf(filePath: string): string {
  return dirname(filePath);
}

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
}

function supportsAddDirCli(cliKind: CliKind): boolean {
  return cliKind === 'agy' || cliKind === 'claude' || cliKind === 'codex';
}
function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const INITIAL_TAB_ID = 'tab_1';

export const App: React.FC = () => {
  const [homeDir, setHomeDir] = useState('');
  const [pinnedRoots, setPinnedRoots] = useState<string[]>([]);
  const [sidebarWidth, setSidebarWidth] = useState(282);
  const [showHiddenFiles, setShowHiddenFiles] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const [tabs, setTabs] = useState<WorkspaceTab[]>([{ id: INITIAL_TAB_ID, title: 'Tab 1' }]);
  const [activeTabId, setActiveTabId] = useState<string>(INITIAL_TAB_ID);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState('');
  const [dragOverTabTarget, setDragOverTabTarget] = useState<string | null>(null);
  const [draggingPaneId, setDraggingPaneId] = useState<string | null>(null);
  const [workspaceDrop, setWorkspaceDrop] = useState<
    | { kind: 'edge'; zone: Exclude<DropZone, 'center'> }
    | { kind: 'swap'; targetId: string }
    | null
  >(null);

  const [panes, setPanes] = useState<WorkspacePane[]>([]);
  // Latest panes for event handlers that must read state before deciding (confirm prompts).
  const panesRef = useRef<WorkspacePane[]>(panes);
  panesRef.current = panes;
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [maximizedId, setMaximizedId] = useState<string | null>(null);
  const [lastCliKind, setLastCliKind] = useState<CliKind>('claude');
  const [rightPanel, setRightPanel] = useState<'github' | 'skills' | 'settings' | null>(null);
  const [ghSelectedDir, setGhSelectedDir] = useState<string>('');
  const [keybindings, setKeybindings] = useState<KeybindingsMap>({ ...DEFAULT_KEYBINDINGS });

  const [newFolderModal, setNewFolderModal] = useState<{ open: boolean; parentDir: string }>({
    open: false,
    parentDir: '',
  });
  const [customCmdModal, setCustomCmdModal] = useState<{
    open: boolean;
    targetDir: string;
    targetFile?: string;
    newTab?: boolean;
  }>({
    open: false,
    targetDir: '',
  });

  useEffect(() => {
    window.jcode.getHomeDir().then(setHomeDir);
    window.jcode.getSettings().then((settings) => {
      setPinnedRoots(settings.pinnedRoots);
      setSidebarWidth(settings.sidebarWidth);
      setShowHiddenFiles(settings.showHiddenFiles);
      if (settings.keybindings) {
        setKeybindings(resolveKeybindings(settings.keybindings));
      }
    });
  }, []);

  // Closing the window / quitting: let the main process ask before discarding unsaved edits
  // or stopping running CLI sessions (see 'will-prevent-unload' in electron/main.ts).
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const current = panesRef.current;
      const hasDirty = current.some((p) => p.kind === 'editor' && p.dirty);
      const hasRunning = current.some((p) => p.kind === 'terminal' && p.status === 'running');
      if (hasDirty || hasRunning) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  useEffect(() => {
    return window.jcode.onPtyExit(({ id, exitCode }) => {
      setPanes((prev) =>
        prev.map((p) =>
          p.kind === 'terminal' && p.id === id ? { ...p, status: 'exited', exitCode } : p
        )
      );
    });
  }, []);

  const createEmptyTab = useCallback(() => {
    const newId = makeId('tab');
    setTabs((prev) => [...prev, { id: newId, title: `Tab ${prev.length + 1}` }]);
    setActiveTabId(newId);
    setMaximizedId(null);
  }, []);

  const handleUpdateKeybinding = useCallback((action: KeyAction, shortcut: string) => {
    setKeybindings((prev) => {
      const next = { ...prev, [action]: shortcut };
      window.jcode.saveSettings({ keybindings: next });
      return next;
    });
  }, []);

  const handleResetKeybindings = useCallback(() => {
    const next = { ...DEFAULT_KEYBINDINGS };
    setKeybindings(next);
    window.jcode.saveSettings({ keybindings: next });
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (matchesShortcut(e, keybindings.newFolderLaunch)) {
        e.preventDefault();
        setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir });
      } else if (matchesShortcut(e, keybindings.toggleGitHub)) {
        e.preventDefault();
        setRightPanel((prev) => (prev === 'github' ? null : 'github'));
      } else if (matchesShortcut(e, keybindings.toggleSkills)) {
        e.preventDefault();
        setRightPanel((prev) => (prev === 'skills' ? null : 'skills'));
      } else if (matchesShortcut(e, keybindings.toggleSettings)) {
        e.preventDefault();
        setRightPanel((prev) => (prev === 'settings' ? null : 'settings'));
      } else if (matchesShortcut(e, keybindings.newTab)) {
        e.preventDefault();
        createEmptyTab();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < tabs.length) {
          e.preventDefault();
          setActiveTabId(tabs[idx].id);
          setMaximizedId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinnedRoots, homeDir, createEmptyTab, tabs, keybindings]);

  useEffect(() => {
    if (!focusedId) return;
    const focused = panes.find((p) => p.id === focusedId);
    if (!focused) return;
    setGhSelectedDir(
      focused.kind === 'terminal'
        ? focused.cwd
        : focused.kind === 'diff'
          ? focused.repoRoot
          : dirname(focused.filePath)
    );
  }, [focusedId, panes]);

  const handlePinRoot = useCallback(async () => {
    const picked = await window.jcode.pickDirectory();
    if (!picked) return;
    setPinnedRoots((prev) => {
      if (prev.includes(picked)) return prev;
      const next = [...prev, picked];
      window.jcode.saveSettings({ pinnedRoots: next });
      return next;
    });
  }, []);

  const handleUnpinRoot = useCallback((rootPath: string) => {
    setPinnedRoots((prev) => {
      const next = prev.filter((p) => p !== rootPath);
      window.jcode.saveSettings({ pinnedRoots: next });
      return next;
    });
  }, []);

  const handleToggleHidden = useCallback(() => {
    setShowHiddenFiles((prev) => {
      const next = !prev;
      window.jcode.saveSettings({ showHiddenFiles: next });
      return next;
    });
  }, []);

  const handleSidebarWidthCommit = useCallback((finalWidth: number) => {
    window.jcode.saveSettings({ sidebarWidth: finalWidth });
  }, []);

  const launchTerminal = useCallback(
    (
      cwd: string,
      cliKind: CliKind,
      customCommand?: string,
      customLabel?: string,
      targetTabId?: string,
      initialFile?: string
    ) => {
      const destTabId = targetTabId || activeTabId;
      const command =
        cliKind === 'custom' ? (customCommand ?? '').trim() : CLI_PRESETS[cliKind].command;
      const normFile = initialFile ? normalizePath(initialFile) : null;
      const normCwd = normFile ? normalizePath(parentDirOf(normFile)) : normalizePath(cwd);
      const newSession: TerminalSession = {
        kind: 'terminal',
        id: makeId('term'),
        tabId: destTabId,
        label: customLabel?.trim() || pathBasename(normFile || normCwd),
        cwd: normCwd,
        cliKind,
        command,
        permittedPaths: normFile
          ? [{ path: normFile, isDirectory: false }]
          : [{ path: normCwd, isDirectory: true }],
        contextNeedsRestart: false,
        status: 'running',
        minimized: false,
        createdAt: Date.now(),
        restartCount: 0,
      };

      setLastCliKind(cliKind);
      setMaximizedId(null);
      setFocusedId(newSession.id);

      setPanes((prev) => {
        const visibleInTab = prev.filter((p) => p.tabId === destTabId && !p.minimized);
        let updated = [...prev];
        if (visibleInTab.length >= MAX_VISIBLE_PANES) {
          const toMinimize = visibleInTab[0].id;
          updated = updated.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
        }
        return [...updated, newSession];
      });
    },
    [activeTabId]
  );

  const launchCliInNewTab = useCallback(
    async (cliKind: CliKind) => {
      const picked = await window.jcode.pickDirectory();
      if (!picked) return;
      if (cliKind === 'custom') {
        setCustomCmdModal({ open: true, targetDir: picked, newTab: true });
        return;
      }
      const newTabId = makeId('tab');
      setTabs((prev) => [...prev, { id: newTabId, title: basename(picked) }]);
      setActiveTabId(newTabId);
      launchTerminal(picked, cliKind, undefined, undefined, newTabId);
    },
    [launchTerminal]
  );

  const openFileEditor = useCallback(
    (filePath: string) => {
      const current = panesRef.current;
      const existing = current.find((p) => p.kind === 'editor' && p.filePath === filePath);
      if (existing) {
        setMaximizedId(null);
        setActiveTabId(existing.tabId);
        setFocusedId(existing.id);
        if (!existing.minimized) return;
        setPanes((prev) => {
          const visibleInTab = prev.filter((p) => p.tabId === existing.tabId && !p.minimized);
          let next = prev;
          if (visibleInTab.length >= MAX_VISIBLE_PANES) {
            const toMinimize = visibleInTab[visibleInTab.length - 1].id;
            next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
          }
          return next.map((p) => (p.id === existing.id ? { ...p, minimized: false } : p));
        });
        return;
      }

      const editorsInTab = current.filter(
        (p): p is EditorSession => p.kind === 'editor' && p.tabId === activeTabId
      );
      const targetEditor =
        editorsInTab.find((p) => p.id === focusedId && !p.minimized) ||
        editorsInTab.find((p) => !p.minimized) ||
        editorsInTab[0];

      if (targetEditor) {
        if (
          targetEditor.dirty &&
          !window.confirm(
            `"${targetEditor.label}" has unsaved changes. Open "${pathBasename(filePath)}" and discard them?`
          )
        ) {
          return;
        }

        const nextEditor: EditorSession = {
          kind: 'editor',
          id: makeId('edit'),
          tabId: activeTabId,
          label: basename(filePath),
          filePath,
          dirty: false,
          minimized: false,
          createdAt: Date.now(),
        };

        setMaximizedId((prev) => (prev === targetEditor.id ? nextEditor.id : null));
        setFocusedId(nextEditor.id);
        setPanes((prev) => {
          let next = prev;
          if (targetEditor.minimized) {
            const visibleInTab = prev.filter((p) => p.tabId === activeTabId && !p.minimized);
            if (visibleInTab.length >= MAX_VISIBLE_PANES) {
              const toMinimize = visibleInTab[visibleInTab.length - 1].id;
              next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
            }
          }
          return next.map((p) => (p.id === targetEditor.id ? nextEditor : p));
        });
        return;
      }

      const newEditor: EditorSession = {
        kind: 'editor',
        id: makeId('edit'),
        tabId: activeTabId,
        label: pathBasename(filePath),
        filePath,
        dirty: false,
        minimized: false,
        createdAt: Date.now(),
      };
      setMaximizedId(null);
      setFocusedId(newEditor.id);

      setPanes((prev) => {
        const visibleInTab = prev.filter((p) => p.tabId === activeTabId && !p.minimized);
        let updated = [...prev];
        if (visibleInTab.length >= MAX_VISIBLE_PANES) {
          const toMinimize = visibleInTab[0].id;
          updated = updated.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
        }
        return [...updated, newEditor];
      });
    },
    [activeTabId, focusedId]
  );

  const openFileDiff = useCallback(
    (repoRoot: string, file: GitChangedFile) => {
      setMaximizedId(null);
      setPanes((prev) => {
        const existing = prev.find(
          (p) => p.kind === 'diff' && p.repoRoot === repoRoot && p.relPath === file.relPath
        );
        if (existing) {
          setActiveTabId(existing.tabId);
          setFocusedId(existing.id);
          if (!existing.minimized) return prev;
          const visibleInTab = prev.filter((p) => p.tabId === existing.tabId && !p.minimized);
          let next = prev;
          if (visibleInTab.length >= MAX_VISIBLE_PANES) {
            const toMinimize = visibleInTab[visibleInTab.length - 1].id;
            next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
          }
          return next.map((p) => (p.id === existing.id ? { ...p, minimized: false } : p));
        }

        const newDiff: DiffSession = {
          kind: 'diff',
          id: makeId('diff'),
          tabId: activeTabId,
          label: basename(file.relPath),
          repoRoot,
          relPath: file.relPath,
          absPath: file.absPath,
          status: file.status,
          minimized: false,
          createdAt: Date.now(),
        };
        setFocusedId(newDiff.id);

        const visibleInTab = prev.filter((p) => p.tabId === activeTabId && !p.minimized);
        let updated = [...prev];
        if (visibleInTab.length >= MAX_VISIBLE_PANES) {
          const toMinimize = visibleInTab[0].id;
          updated = updated.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
        }
        return [...updated, newDiff];
      });
    },
    [activeTabId]
  );

  const handleNewFolderAndLaunch = useCallback(
    async (opts: {
      parentDir: string;
      folderName: string;
      cliKind: CliKind;
      customCommand: string;
    }) => {
      const created = await window.jcode.createDir(opts.parentDir, opts.folderName);
      setRefreshToken((t) => t + 1);
      launchTerminal(created.path, opts.cliKind, opts.customCommand, created.name);
    },
    [launchTerminal]
  );

  // Keep open editors (and terminal cwds) pointing at a file/folder renamed in the sidebar,
  // so a later save doesn't recreate the old path.
  const handlePathRenamed = useCallback((oldPath: string, newPath: string) => {
    const remap = (p: string): string | null => {
      if (p === oldPath) return newPath;
      if (p.startsWith(`${oldPath}/`)) return newPath + p.slice(oldPath.length);
      return null;
    };
    setPanes((prev) =>
      prev.map((p) => {
        if (p.kind === 'editor') {
          const next = remap(p.filePath);
          if (next === null) return p;
          return {
            ...p,
            filePath: next,
            label: p.filePath === oldPath ? basename(next) : p.label,
          };
        }
        if (p.kind === 'terminal') {
          const nextCwd = remap(p.cwd);
          let permittedChanged = false;
          const nextPermitted = p.permittedPaths.map((item) => {
            const remapped = remap(item.path);
            if (remapped === null) return item;
            permittedChanged = true;
            return { ...item, path: normalizePath(remapped) };
          });
          if (nextCwd === null && !permittedChanged) return p;
          return {
            ...p,
            cwd: nextCwd === null ? p.cwd : normalizePath(nextCwd),
            permittedPaths: nextPermitted,
          };
        }
        return p;
      })
    );
  }, []);

  // A trashed file's clean editors are closed; dirty ones stay open so their text isn't lost.
  const handlePathTrashed = useCallback((trashedPath: string) => {
    const normTrashed = normalizePath(trashedPath);
    setPanes((prev) =>
      prev
        .filter(
          (p) =>
            !(
              p.kind === 'editor' &&
              !p.dirty &&
              (p.filePath === trashedPath || p.filePath.startsWith(`${trashedPath}/`))
            )
        )
        .map((p) => {
          if (p.kind !== 'terminal') return p;
          const remaining = p.permittedPaths.filter(
            (item) => item.path !== normTrashed && !item.path.startsWith(`${normTrashed}/`)
          );
          if (remaining.length === p.permittedPaths.length || remaining.length === 0) return p;
          const nextCwd = remaining.some((item) => item.isDirectory && item.path === p.cwd)
            ? p.cwd
            : remaining[0].isDirectory
              ? remaining[0].path
              : parentDirOf(remaining[0].path);
          return {
            ...p,
            cwd: normalizePath(nextCwd),
            permittedPaths: remaining,
            contextNeedsRestart:
              p.contextNeedsRestart || (p.status === 'running' && supportsAddDirCli(p.cliKind)),
          };
        })
    );
  }, []);

  const handleRename = useCallback((id: string, nextLabel: string) => {
    setPanes((prev) => prev.map((p) => (p.id === id ? { ...p, label: nextLabel } : p)));
  }, []);

  const handleDirtyChange = useCallback((id: string, dirty: boolean) => {
    setPanes((prev) =>
      prev.map((p) => (p.kind === 'editor' && p.id === id ? { ...p, dirty } : p))
    );
  }, []);

  const handleMinimize = useCallback((id: string) => {
    setMaximizedId((prev) => (prev === id ? null : prev));
    setPanes((prev) => prev.map((p) => (p.id === id ? { ...p, minimized: true } : p)));
  }, []);

  const handleRestore = useCallback((id: string) => {
    setMaximizedId(null);
    setFocusedId(id);
    setPanes((prev) => {
      const target = prev.find((p) => p.id === id);
      if (!target) return prev;
      const visibleInTab = prev.filter((p) => p.tabId === target.tabId && !p.minimized);
      let next = prev;
      if (visibleInTab.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTab[visibleInTab.length - 1].id;
        next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return next.map((p) => (p.id === id ? { ...p, minimized: false } : p));
    });
  }, []);

  const handleToggleMaximize = useCallback((id: string) => {
    setMaximizedId((prev) => (prev === id ? null : id));
    setFocusedId(id);
  }, []);

  const handleRestart = useCallback((id: string) => {
    setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === id
          ? {
              ...p,
              status: 'running',
              exitCode: undefined,
              contextNeedsRestart: false,
              restartCount: p.restartCount + 1,
            }
          : p
      )
    );
    setFocusedId(id);
  }, []);

  const handleAddContextPath = useCallback(
    (sessionId: string, targetPath: string, isDirectory: boolean) => {
      const normPath = normalizePath(targetPath);
      const target = panesRef.current.find(
        (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
      );
      if (!target) return;
      if (target.permittedPaths.some((item) => item.path === normPath)) return;

      const targetDir = normalizePath(isDirectory ? normPath : parentDirOf(normPath));
      const existingDirs = new Set<string>([normalizePath(target.cwd)]);
      for (const item of target.permittedPaths) {
        existingDirs.add(normalizePath(item.isDirectory ? item.path : parentDirOf(item.path)));
      }
      const isNewDir = !existingDirs.has(targetDir);

      let needsRestart = Boolean(target.contextNeedsRestart);
      if (target.status === 'running' && isNewDir) {
        if (target.cliKind === 'claude') {
          const arg = /\s/.test(targetDir) ? `"${targetDir.replace(/"/g, '\\"')}"` : targetDir;
          window.jcode.writePty(target.id, `/add-dir ${arg}\r`);
        } else if (target.cliKind === 'agy' || target.cliKind === 'codex') {
          needsRestart = true;
        }
      }

      setPanes((prev) =>
        prev.map((p) => {
          if (p.kind !== 'terminal' || p.id !== sessionId) return p;
          if (p.permittedPaths.some((item) => item.path === normPath)) return p;
          return {
            ...p,
            permittedPaths: [...p.permittedPaths, { path: normPath, isDirectory }],
            contextNeedsRestart: needsRestart,
          };
        })
      );
    },
    []
  );

  const handleRemoveContextPath = useCallback((sessionId: string, targetPath: string) => {
    const normPath = normalizePath(targetPath);
    const target = panesRef.current.find(
      (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
    );
    if (!target) return;
    if (target.permittedPaths.length <= 1) return;
    if (!target.permittedPaths.some((item) => item.path === normPath)) return;

    const remaining = target.permittedPaths.filter((item) => item.path !== normPath);
    if (remaining.length === 0) return;

    const nextCwd =
      normalizePath(target.cwd) === normPath
        ? normalizePath(remaining[0].isDirectory ? remaining[0].path : parentDirOf(remaining[0].path))
        : target.cwd;
    const needsRestart =
      Boolean(target.contextNeedsRestart) ||
      (target.status === 'running' && supportsAddDirCli(target.cliKind));

    setPanes((prev) =>
      prev.map((p) => {
        if (p.kind !== 'terminal' || p.id !== sessionId) return p;
        if (p.permittedPaths.length <= 1) return p;
        const nextPermitted = p.permittedPaths.filter((item) => item.path !== normPath);
        if (nextPermitted.length === 0 || nextPermitted.length === p.permittedPaths.length) {
          return p;
        }
        return {
          ...p,
          cwd: nextCwd,
          permittedPaths: nextPermitted,
          contextNeedsRestart: needsRestart,
        };
      })
    );
  }, []);

  const handleDismissContextBanner = useCallback((sessionId: string) => {
    setPanes((prev) =>
      prev.map((p) =>
        p.kind === 'terminal' && p.id === sessionId ? { ...p, contextNeedsRestart: false } : p
      )
    );
  }, []);

  const handleClose = useCallback((id: string) => {
    const target = panesRef.current.find((p) => p.id === id);
    if (
      target?.kind === 'editor' &&
      target.dirty &&
      !window.confirm(`"${target.label}" has unsaved changes. Close it and discard them?`)
    ) {
      return;
    }
    if (target?.kind === 'terminal') {
      window.jcode.killPty(id);
    }
    setPanes((prev) => prev.filter((p) => p.id !== id));
    setMaximizedId((prev) => (prev === id ? null : prev));
    setFocusedId((prev) => (prev === id ? null : prev));
  }, []);

  const handleDragStartPane = useCallback((id: string) => {
    setDraggingPaneId(id);
  }, []);

  const handleDragEndPane = useCallback(() => {
    setDraggingPaneId(null);
    setWorkspaceDrop(null);
  }, []);

  const handleWorkspaceEdgeDrop = useCallback(
    (sourceId: string, zone: Exclude<DropZone, 'center'>) => {
      const nextLayout = zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical';
      setTabs((prev) =>
        prev.map((t) => (t.id === activeTabId ? { ...t, layoutOverride: nextLayout } : t))
      );

      setPanes((prev) => {
        const sourceIdx = prev.findIndex((p) => p.id === sourceId);
        if (sourceIdx === -1) return prev;
        const next = [...prev];
        const [moved] = next.splice(sourceIdx, 1);

        const visibleIndices: number[] = [];
        next.forEach((p, idx) => {
          if (p.tabId === activeTabId && !p.minimized) {
            visibleIndices.push(idx);
          }
        });

        if (visibleIndices.length === 0) {
          next.splice(sourceIdx, 0, moved);
          return next;
        }

        if (zone === 'left' || zone === 'top') {
          next.splice(visibleIndices[0], 0, moved);
        } else {
          next.splice(visibleIndices[visibleIndices.length - 1] + 1, 0, moved);
        }
        return next;
      });
    },
    [activeTabId]
  );

  const handleSwapPanes = useCallback((sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    setPanes((prev) => {
      const sourceIdx = prev.findIndex((p) => p.id === sourceId);
      const targetIdx = prev.findIndex((p) => p.id === targetId);
      if (sourceIdx === -1 || targetIdx === -1) return prev;
      const next = [...prev];
      [next[sourceIdx], next[targetIdx]] = [next[targetIdx], next[sourceIdx]];
      return next;
    });
  }, []);

  const movePaneToTab = useCallback((paneId: string, targetTabId: string) => {
    setMaximizedId(null);
    setActiveTabId(targetTabId);
    setFocusedId(paneId);
    setPanes((prev) => {
      const visibleInTarget = prev.filter(
        (p) => p.tabId === targetTabId && !p.minimized && p.id !== paneId
      );
      let next = prev;
      if (visibleInTarget.length >= MAX_VISIBLE_PANES) {
        const toMinimize = visibleInTarget[0].id;
        next = next.map((p) => (p.id === toMinimize ? { ...p, minimized: true } : p));
      }
      return next.map((p) =>
        p.id === paneId ? { ...p, tabId: targetTabId, minimized: false } : p
      );
    });
  }, []);

  const handleDropPaneOnNewTab = useCallback(
    (paneId: string) => {
      const pane = panes.find((p) => p.id === paneId);
      const newTabId = makeId('tab');
      const title = pane?.label || `Tab ${tabs.length + 1}`;
      setTabs((prev) => [...prev, { id: newTabId, title }]);
      movePaneToTab(paneId, newTabId);
    },
    [panes, tabs.length, movePaneToTab]
  );

  const handleCloseTab = useCallback(
    (tabId: string) => {
      if (tabs.length <= 1) return;
      const inTab = panesRef.current.filter((p) => p.tabId === tabId);
      const dirtyEditors = inTab.filter((p): p is EditorSession => p.kind === 'editor' && p.dirty);
      if (
        dirtyEditors.length > 0 &&
        !window.confirm(
          `This tab has unsaved changes in ${dirtyEditors.map((p) => `"${p.label}"`).join(', ')}. Close it and discard them?`
        )
      ) {
        return;
      }
      for (const p of inTab) {
        if (p.kind === 'terminal') {
          window.jcode.killPty(p.id);
        }
      }
      setPanes((prev) => prev.filter((p) => p.tabId !== tabId));
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          const fallback = next[Math.max(0, idx - 1)] || next[0];
          if (fallback) setActiveTabId(fallback.id);
        }
        return next;
      });
      setMaximizedId(null);
    },
    [tabs.length, activeTabId]
  );

  const commitTabRename = () => {
    if (!editingTabId) return;
    const trimmed = editingTabTitle.trim();
    if (trimmed) {
      setTabs((prev) => prev.map((t) => (t.id === editingTabId ? { ...t, title: trimmed } : t)));
    }
    setEditingTabId(null);
  };

  const tabPaneCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of panes) {
      counts[p.tabId] = (counts[p.tabId] || 0) + 1;
    }
    return counts;
  }, [panes]);

  const activeTabPanes = useMemo(
    () => panes.filter((p) => p.tabId === activeTabId),
    [panes, activeTabId]
  );
  const visiblePanes = useMemo(
    () => activeTabPanes.filter((p) => !p.minimized),
    [activeTabPanes]
  );
  const minimizedPanes = useMemo(
    () => activeTabPanes.filter((p) => p.minimized),
    [activeTabPanes]
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId),
    [tabs, activeTabId]
  );

  // Default: side-by-side (horizontal) for CLIs only; up-and-down (vertical) if any pane is an editor/diff
  const activeLayout: 'horizontal' | 'vertical' = useMemo(() => {
    if (activeTab?.layoutOverride) return activeTab.layoutOverride;
    const hasEditorOrDiff = visiblePanes.some((p) => p.kind === 'editor' || p.kind === 'diff');
    return hasEditorOrDiff ? 'vertical' : 'horizontal';
  }, [activeTab, visiblePanes]);

  const effectiveMaximizedId =
    maximizedId && activeTabPanes.some((p) => p.id === maximizedId) ? maximizedId : null;
  const effectiveVisibleCount = effectiveMaximizedId
    ? 1
    : Math.min(4, Math.max(1, visiblePanes.length));
  const gridClass =
    visiblePanes.length === 0
      ? 'count-1'
      : `count-${effectiveVisibleCount} layout-${activeLayout}`;

  const visibleOrderMap = useMemo(() => {
    const map = new Map<string, number>();
    visiblePanes.forEach((p, idx) => map.set(p.id, idx));
    return map;
  }, [visiblePanes]);

  const ghAvailableDirs = useMemo(() => {
    const seen = new Set<string>();
    const list: { label: string; path: string }[] = [];
    for (const p of panes) {
      const dir =
        p.kind === 'terminal'
          ? p.cwd
          : p.kind === 'diff'
            ? p.repoRoot
            : dirname(p.filePath);
      if (!seen.has(dir)) {
        seen.add(dir);
        list.push({ label: `${p.label} (${basename(dir)})`, path: dir });
      }
    }
    for (const root of pinnedRoots) {
      if (!seen.has(root)) {
        seen.add(root);
        list.push({ label: basename(root), path: root });
      }
    }
    return list;
  }, [panes, pinnedRoots]);

  const activeGhCwd = ghSelectedDir || ghAvailableDirs[0]?.path || '';

  const activeTerminalScope: ActiveTerminalScope | null = useMemo(() => {
    const focused = activeTabPanes.find((p) => p.id === focusedId);
    if (focused && focused.kind === 'terminal' && !focused.minimized) {
      return {
        sessionId: focused.id,
        cliKind: focused.cliKind,
        label: focused.label,
        cwd: focused.cwd,
        accent: CLI_PRESETS[focused.cliKind].accent,
        permittedPaths: focused.permittedPaths,
      };
    }
    const visibleTerms = activeTabPanes.filter(
      (p): p is TerminalSession => p.kind === 'terminal' && !p.minimized
    );
    if (visibleTerms.length === 1) {
      const term = visibleTerms[0];
      return {
        sessionId: term.id,
        cliKind: term.cliKind,
        label: term.label,
        cwd: term.cwd,
        accent: CLI_PRESETS[term.cliKind].accent,
        permittedPaths: term.permittedPaths,
      };
    }
    return null;
  }, [activeTabPanes, focusedId]);

  const cliCountByDir = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of panes) {
      if (p.kind === 'terminal') {
        const seen = new Set<string>();
        for (const item of p.permittedPaths) {
          const key = normalizePath(item.path);
          if (!seen.has(key)) {
            seen.add(key);
            counts[key] = (counts[key] || 0) + 1;
          }
        }
      }
    }
    return counts;
  }, [panes]);

  const computeWorkspaceDrop = (
    e: React.DragEvent<HTMLDivElement>,
    sourceId: string | null
  ):
    | { kind: 'edge'; zone: Exclude<DropZone, 'center'> }
    | { kind: 'swap'; targetId: string }
    | null => {
    if (visiblePanes.length <= 1 || effectiveMaximizedId) return null;
    const rect = e.currentTarget.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const dLeft = rx;
    const dRight = 1 - rx;
    const dTop = ry;
    const dBottom = 1 - ry;
    const minEdge = Math.min(dLeft, dRight, dTop, dBottom);

    if (minEdge <= 0.25) {
      if (minEdge === dLeft) return { kind: 'edge', zone: 'left' };
      if (minEdge === dRight) return { kind: 'edge', zone: 'right' };
      if (minEdge === dTop) return { kind: 'edge', zone: 'top' };
      return { kind: 'edge', zone: 'bottom' };
    }

    const paneEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-pane-id]');
    const targetId = paneEl?.dataset.paneId || null;
    if (targetId && targetId !== sourceId) {
      return { kind: 'swap', targetId };
    }
    return null;
  };

  const handleGridDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/jcode-pane')) return;
    if (visiblePanes.length <= 1 || effectiveMaximizedId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const nextDrop = computeWorkspaceDrop(e, draggingPaneId);
    setWorkspaceDrop((prev) => {
      if (prev === null && nextDrop === null) return prev;
      if (
        prev &&
        nextDrop &&
        prev.kind === nextDrop.kind &&
        ((prev.kind === 'edge' && nextDrop.kind === 'edge' && prev.zone === nextDrop.zone) ||
          (prev.kind === 'swap' && nextDrop.kind === 'swap' && prev.targetId === nextDrop.targetId))
      ) {
        return prev;
      }
      return nextDrop;
    });
  };

  const handleGridDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setWorkspaceDrop(null);
    }
  };

  const handleGridDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/jcode-pane')) return;
    e.preventDefault();
    const sourceId = e.dataTransfer.getData('text/jcode-pane') || draggingPaneId;
    const target = computeWorkspaceDrop(e, sourceId);
    setWorkspaceDrop(null);
    setDraggingPaneId(null);
    if (!sourceId || !target) return;
    if (target.kind === 'edge') {
      handleWorkspaceEdgeDrop(sourceId, target.zone);
    } else {
      handleSwapPanes(sourceId, target.targetId);
    }
  };

  return (
    <div className="app-shell">
      <Sidebar
        width={sidebarWidth}
        pinnedRoots={pinnedRoots}
        showHiddenFiles={showHiddenFiles}
        refreshToken={refreshToken}
        activeTerminalScope={activeTerminalScope}
        cliCountByDir={cliCountByDir}
        onWidthChange={setSidebarWidth}
        onWidthCommit={handleSidebarWidthCommit}
        onPinRoot={handlePinRoot}
        onUnpinRoot={handleUnpinRoot}
        onToggleHidden={handleToggleHidden}
        onLaunchCli={(targetPath, cliKind, opts) =>
          opts?.isFile
            ? launchTerminal(parentDirOf(targetPath), cliKind, undefined, undefined, undefined, targetPath)
            : launchTerminal(targetPath, cliKind)
        }
        onOpenFile={openFileEditor}
        onOpenDiff={openFileDiff}
        onPathRenamed={handlePathRenamed}
        onPathTrashed={handlePathTrashed}
        onAddContextPath={handleAddContextPath}
        onRemoveContextPath={handleRemoveContextPath}
        onOpenCustomCmd={(targetPath, opts) =>
          setCustomCmdModal({
            open: true,
            targetDir: opts?.isFile ? parentDirOf(targetPath) : targetPath,
            targetFile: opts?.isFile ? targetPath : undefined,
          })
        }
        onOpenNewFolder={(parentDir) =>
          setNewFolderModal({ open: true, parentDir: parentDir || pinnedRoots[0] || homeDir })
        }
      />

      <main className="workspace-main">
        <header
          className={`workspace-topbar${dragOverTabTarget === '__new__' ? ' drag-over-new' : ''}`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('text/jcode-pane')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDragOverTabTarget('__new__');
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragOverTabTarget((prev) => (prev === '__new__' ? null : prev));
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverTabTarget(null);
            const paneId = e.dataTransfer.getData('text/jcode-pane');
            if (paneId) handleDropPaneOnNewTab(paneId);
          }}
        >
          <div className="topbar-tabs">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const isDragTarget = dragOverTabTarget === tab.id;
              const count = tabPaneCounts[tab.id] || 0;
              return (
                <div
                  key={tab.id}
                  className={`workspace-tab${isActive ? ' active' : ''}${
                    isDragTarget ? ' drag-over' : ''
                  }`}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    setMaximizedId(null);
                  }}
                  onDoubleClick={() => {
                    setEditingTabId(tab.id);
                    setEditingTabTitle(tab.title);
                  }}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('text/jcode-pane')) {
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      setDragOverTabTarget(tab.id);
                    }
                  }}
                  onDragLeave={(e) => {
                    e.stopPropagation();
                    setDragOverTabTarget((prev) => (prev === tab.id ? null : prev));
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverTabTarget(null);
                    const paneId = e.dataTransfer.getData('text/jcode-pane');
                    if (paneId) movePaneToTab(paneId, tab.id);
                  }}
                  title="Double-click to rename, or drop a pane here"
                >
                  {editingTabId === tab.id ? (
                    <input
                      className="tab-rename-input"
                      autoFocus
                      value={editingTabTitle}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingTabTitle(e.target.value)}
                      onBlur={commitTabRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitTabRename();
                        if (e.key === 'Escape') setEditingTabId(null);
                      }}
                    />
                  ) : (
                    <span className="workspace-tab-title">{tab.title}</span>
                  )}
                  {count > 0 && <span className="workspace-tab-count">{count}</span>}
                  {tabs.length > 1 && (
                    <button
                      className="workspace-tab-close"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseTab(tab.id);
                      }}
                      title="Close tab"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              );
            })}

            <div className="new-tab-wrapper">
              <button
                className={`workspace-tab-add${dragOverTabTarget === '__new__' ? ' drag-over' : ''}`}
                onClick={createEmptyTab}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('text/jcode-pane')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setDragOverTabTarget('__new__');
                  }
                }}
                onDragLeave={() =>
                  setDragOverTabTarget((prev) => (prev === '__new__' ? null : prev))
                }
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverTabTarget(null);
                  const paneId = e.dataTransfer.getData('text/jcode-pane');
                  if (paneId) handleDropPaneOnNewTab(paneId);
                }}
                title={`New tab (${formatShortcut(keybindings.newTab)}) — or drag any terminal header here`}
              >
                <Plus size={14} />
              </button>
              <div className="new-tab-launchers">
                <button
                  className="cli-mini-btn agy"
                  title="New tab with agy (pick folder)"
                  onClick={() => launchCliInNewTab('agy')}
                >
                  <CliIcon kind="agy" size={14} />
                </button>
                <button
                  className="cli-mini-btn claude"
                  title="New tab with claude (pick folder)"
                  onClick={() => launchCliInNewTab('claude')}
                >
                  <CliIcon kind="claude" size={14} />
                </button>
                <button
                  className="cli-mini-btn codex"
                  title="New tab with codex (pick folder)"
                  onClick={() => launchCliInNewTab('codex')}
                >
                  <CliIcon kind="codex" size={14} />
                </button>
                <button
                  className="cli-mini-btn shell"
                  title="New tab with terminal (pick folder)"
                  onClick={() => launchCliInNewTab('shell')}
                >
                  <CliIcon kind="shell" size={12} />
                </button>
                <button
                  className="cli-mini-btn custom"
                  title="New tab with custom command (pick folder)"
                  onClick={() => launchCliInNewTab('custom')}
                >
                  <Ellipsis size={13} />
                </button>
              </div>
            </div>
          </div>

          <div className="topbar-right">
            {effectiveMaximizedId && (
              <button className="text-btn" onClick={() => setMaximizedId(null)}>
                Restore Grid
              </button>
            )}
            <button
              className="text-btn"
              onClick={() =>
                setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir })
              }
              title={`Create a new folder and launch a CLI inside it (${formatShortcut(keybindings.newFolderLaunch)})`}
            >
              New Folder + Launch
            </button>
            <div className="panel-switcher" role="group" aria-label="Side panels">
              <button
                className={`text-btn${rightPanel === 'skills' ? ' active' : ''}`}
                onClick={() => setRightPanel((prev) => (prev === 'skills' ? null : 'skills'))}
                title="Universal j-code skills (~/.j-code/skills)"
              >
                Skills
              </button>
              <button
                className={`text-btn${rightPanel === 'github' ? ' active' : ''}`}
                onClick={() => setRightPanel((prev) => (prev === 'github' ? null : 'github'))}
                title={`Toggle GitHub panel (${formatShortcut(keybindings.toggleGitHub)})`}
              >
                GitHub
              </button>
              <button
                className={`text-btn${rightPanel === 'settings' ? ' active' : ''}`}
                onClick={() => setRightPanel((prev) => (prev === 'settings' ? null : 'settings'))}
                title={`Customize keybindings (${formatShortcut(keybindings.toggleSettings)})`}
              >
                Settings
              </button>
            </div>
          </div>
        </header>

        <div
          className={`terminal-grid-container ${gridClass}`}
          onDragOver={handleGridDragOver}
          onDragLeave={handleGridDragLeave}
          onDrop={handleGridDrop}
        >
          {workspaceDrop?.kind === 'edge' && (
            <div className="workspace-drop-overlay">
              <div className={`pane-drop-indicator zone-${workspaceDrop.zone}`} />
            </div>
          )}
          {visiblePanes.length === 0 && (
            <div className="workspace-empty">
              <div className="empty-shortcuts">
                <div className="empty-shortcut-row">
                  <span>New folder & launch</span>
                  <span className="kbd-hint">{formatShortcut(keybindings.newFolderLaunch)}</span>
                </div>
                <div className="empty-shortcut-row">
                  <span>New tab</span>
                  <span className="kbd-hint">{formatShortcut(keybindings.newTab)}</span>
                </div>
                <div className="empty-shortcut-row">
                  <span>Launch CLI / terminal</span>
                  <span>Hover any folder</span>
                </div>
                <div className="empty-shortcut-row">
                  <span>Open code editor</span>
                  <span>Click any file</span>
                </div>
                <div className="empty-shortcut-row">
                  <span>Move pane to new tab</span>
                  <span>Drag header onto +</span>
                </div>
              </div>
              <div className="empty-actions">
                {pinnedRoots.length === 0 && (
                  <button className="primary-btn" onClick={handlePinRoot}>
                    <Plus size={13} /> Pin Folder
                  </button>
                )}
                <button
                  className="secondary-btn"
                  onClick={() =>
                    setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir })
                  }
                >
                  <FolderPlus size={13} /> New Folder & Launch
                </button>
              </div>
            </div>
          )}

          {panes.map((pane) => {
            const inActiveTab = pane.tabId === activeTabId;
            const isVisible =
              inActiveTab &&
              (effectiveMaximizedId ? pane.id === effectiveMaximizedId : !pane.minimized);
            const visibleIdx = inActiveTab ? (visibleOrderMap.get(pane.id) ?? 0) : 0;
            const spanFullRow = false;
            const isSwapTarget =
              workspaceDrop?.kind === 'swap' && workspaceDrop.targetId === pane.id;

            if (pane.kind === 'diff') {
              return (
                <DiffPane
                  key={pane.id}
                  session={pane}
                  isVisible={isVisible}
                  isMaximized={effectiveMaximizedId === pane.id}
                  isFocused={focusedId === pane.id}
                  isSwapTarget={isSwapTarget}
                  spanFullRow={spanFullRow}
                  gridOrder={visibleIdx}
                  onFocus={setFocusedId}
                  onOpenEditor={openFileEditor}
                  onToggleMaximize={handleToggleMaximize}
                  onMinimize={handleMinimize}
                  onClose={handleClose}
                  onDragStartPane={handleDragStartPane}
                  onDragEndPane={handleDragEndPane}
                />
              );
            }

            if (pane.kind === 'editor') {
              return (
                <EditorPane
                  key={pane.id}
                  session={pane}
                  homeDir={homeDir}
                  keybindings={keybindings}
                  isVisible={isVisible}
                  isMaximized={effectiveMaximizedId === pane.id}
                  isFocused={focusedId === pane.id}
                  isSwapTarget={isSwapTarget}
                  spanFullRow={spanFullRow}
                  gridOrder={visibleIdx}
                  onFocus={setFocusedId}
                  onDirtyChange={handleDirtyChange}
                  onToggleMaximize={handleToggleMaximize}
                  onMinimize={handleMinimize}
                  onClose={handleClose}
                  onDragStartPane={handleDragStartPane}
                  onDragEndPane={handleDragEndPane}
                />
              );
            }

            return (
              <TerminalPane
                key={pane.id}
                session={pane}
                homeDir={homeDir}
                keybindings={keybindings}
                isVisible={isVisible}
                isMaximized={effectiveMaximizedId === pane.id}
                isFocused={focusedId === pane.id}
                isSwapTarget={isSwapTarget}
                spanFullRow={spanFullRow}
                gridOrder={visibleIdx}
                onFocus={setFocusedId}
                onRename={handleRename}
                onToggleMaximize={handleToggleMaximize}
                onMinimize={handleMinimize}
                onRestart={handleRestart}
                onDismissContextBanner={handleDismissContextBanner}
                onClose={handleClose}
                onDragStartPane={handleDragStartPane}
                onDragEndPane={handleDragEndPane}
              />
            );
          })}
        </div>

        <MinimizedTray
          panes={minimizedPanes}
          onRestore={handleRestore}
          onClose={handleClose}
        />
      </main>

      {rightPanel === 'github' && (
        <GitHubPanel
          activeCwd={activeGhCwd}
          availableDirs={ghAvailableDirs}
          onSelectDir={setGhSelectedDir}
          onClose={() => setRightPanel(null)}
        />
      )}

      {rightPanel === 'skills' && <SkillsPanel onClose={() => setRightPanel(null)} />}

      {rightPanel === 'settings' && (
        <SettingsPanel
          keybindings={keybindings}
          onUpdateKeybinding={handleUpdateKeybinding}
          onResetKeybindings={handleResetKeybindings}
          onClose={() => setRightPanel(null)}
        />
      )}

      <NewFolderModal
        isOpen={newFolderModal.open}
        defaultParentDir={newFolderModal.parentDir}
        pinnedRoots={pinnedRoots}
        defaultCliKind={lastCliKind}
        onClose={() => setNewFolderModal((prev) => ({ ...prev, open: false }))}
        onSubmit={handleNewFolderAndLaunch}
      />

      <CustomCmdModal
        isOpen={customCmdModal.open}
        targetDir={customCmdModal.targetDir}
        onClose={() =>
          setCustomCmdModal((prev) => ({
            ...prev,
            open: false,
            newTab: false,
            targetFile: undefined,
          }))
        }
        onSubmit={({ cwd, command, label }) => {
          if (customCmdModal.newTab) {
            const newTabId = makeId('tab');
            setTabs((prev) => [
              ...prev,
              { id: newTabId, title: label?.trim() || basename(cwd) },
            ]);
            setActiveTabId(newTabId);
            launchTerminal(cwd, 'custom', command, label, newTabId, customCmdModal.targetFile);
          } else {
            launchTerminal(cwd, 'custom', command, label, undefined, customCmdModal.targetFile);
          }
        }}
      />
    </div>
  );
};
