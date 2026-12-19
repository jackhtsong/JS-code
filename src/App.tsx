import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { FileCode2, FileDiff, X } from 'lucide-react';
import {
  ActiveTerminalScope,
  CLI_PRESETS,
  CliKind,
  DiffSession,
  EditorSession,
  GitChangedFile,
  TerminalSession,
  WorkspacePane,
} from './types';
import { useModuleApi } from './core';
import {
  MinimizedTray,
  WorkspaceGrid,
  WorkspaceTopbar,
  makeWorkspaceId,
  useWorkspace,
} from './modules/workspace';
import { Sidebar } from './components/Sidebar';
import { TerminalPane } from './components/TerminalPane';
import { EditorPane } from './components/EditorPane';
import { DiffPane } from './components/DiffPane';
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
  matchesShortcut,
  resolveKeybindings,
} from './keybindings';
import { basename, dirname, trimTrailingSep } from './paths';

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

export const App: React.FC = () => {
  const api = useModuleApi();
  const ws = useWorkspace<WorkspacePane>();

  const [homeDir, setHomeDir] = useState('');
  const [pinnedRoots, setPinnedRoots] = useState<string[]>([]);
  const [sidebarWidth, setSidebarWidth] = useState(282);
  const [showHiddenFiles, setShowHiddenFiles] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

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
    api.host.fs.getHomeDir().then(setHomeDir);
    api.host.settings.get().then((settings) => {
      setPinnedRoots(settings.pinnedRoots);
      setSidebarWidth(settings.sidebarWidth);
      setShowHiddenFiles(settings.showHiddenFiles);
      if (settings.keybindings) {
        setKeybindings(resolveKeybindings(settings.keybindings));
      }
    });
  }, [api]);

  useEffect(() => {
    return api.host.pty.onExit(({ id, exitCode, signal }) => {
      api.events.emit('pty:exited', { id, exitCode, signal });
      ws.setPanes((prev) =>
        prev.map((p) =>
          p.kind === 'terminal' && p.id === id ? { ...p, status: 'exited', exitCode } : p
        )
      );
    });
  }, [api, ws.setPanes]);

  useEffect(() => {
    return api.events.on('pane:focused', ({ cwd }) => {
      if (cwd) setGhSelectedDir(cwd);
    });
  }, [api]);

  const handleUpdateKeybinding = useCallback(
    (action: KeyAction, shortcut: string) => {
      setKeybindings((prev) => {
        const next = { ...prev, [action]: shortcut };
        api.host.settings.save({ keybindings: next });
        return next;
      });
    },
    [api]
  );

  const handleResetKeybindings = useCallback(() => {
    const next = { ...DEFAULT_KEYBINDINGS };
    setKeybindings(next);
    api.host.settings.save({ keybindings: next });
  }, [api]);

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
        ws.createEmptyTab();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < ws.tabs.length) {
          e.preventDefault();
          ws.selectTab(ws.tabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinnedRoots, homeDir, ws.createEmptyTab, ws.selectTab, ws.tabs, keybindings]);

  const handlePinRoot = useCallback(async () => {
    const picked = await api.host.fs.pickDirectory();
    if (!picked) return;
    setPinnedRoots((prev) => {
      if (prev.includes(picked)) return prev;
      const next = [...prev, picked];
      api.host.settings.save({ pinnedRoots: next });
      return next;
    });
  }, [api]);

  const handleUnpinRoot = useCallback(
    (rootPath: string) => {
      setPinnedRoots((prev) => {
        const next = prev.filter((p) => p !== rootPath);
        api.host.settings.save({ pinnedRoots: next });
        return next;
      });
    },
    [api]
  );

  const handleToggleHidden = useCallback(() => {
    setShowHiddenFiles((prev) => {
      const next = !prev;
      api.host.settings.save({ showHiddenFiles: next });
      return next;
    });
  }, [api]);

  const handleSidebarWidthCommit = useCallback(
    (finalWidth: number) => {
      api.host.settings.save({ sidebarWidth: finalWidth });
    },
    [api]
  );

  const launchTerminal = useCallback(
    (
      cwd: string,
      cliKind: CliKind,
      customCommand?: string,
      customLabel?: string,
      targetTabId?: string,
      initialFile?: string
    ) => {
      const destTabId = targetTabId || ws.activeTabId;
      const command =
        cliKind === 'custom' ? (customCommand ?? '').trim() : CLI_PRESETS[cliKind].command;
      const normFile = initialFile ? normalizePath(initialFile) : null;
      const normCwd = normFile ? normalizePath(parentDirOf(normFile)) : normalizePath(cwd);
      const newSession: TerminalSession = {
        kind: 'terminal',
        id: makeWorkspaceId('term'),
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
      ws.addPane(newSession);
    },
    [ws.activeTabId, ws.addPane]
  );

  const launchCliInNewTab = useCallback(
    async (cliKind: CliKind) => {
      const picked = await api.host.fs.pickDirectory();
      if (!picked) return;
      if (cliKind === 'custom') {
        setCustomCmdModal({ open: true, targetDir: picked, newTab: true });
        return;
      }
      const newTabId = ws.createTabWithTitle(basename(picked));
      launchTerminal(picked, cliKind, undefined, undefined, newTabId);
    },
    [api, ws.createTabWithTitle, launchTerminal]
  );

  const openFileEditor = useCallback(
    (filePath: string) => {
      const current = ws.panesRef.current;
      const existing = current.find((p) => p.kind === 'editor' && p.filePath === filePath);
      if (existing) {
        ws.focusExistingPane(existing.id);
        return;
      }

      const editorsInTab = current.filter(
        (p): p is EditorSession => p.kind === 'editor' && p.tabId === ws.activeTabId
      );
      const targetEditor =
        editorsInTab.find((p) => p.id === ws.focusedId && !p.minimized) ||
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
          id: makeWorkspaceId('edit'),
          tabId: ws.activeTabId,
          label: basename(filePath),
          filePath,
          dirty: false,
          minimized: false,
          createdAt: Date.now(),
        };
        ws.replacePane(targetEditor.id, nextEditor);
        return;
      }

      const newEditor: EditorSession = {
        kind: 'editor',
        id: makeWorkspaceId('edit'),
        tabId: ws.activeTabId,
        label: pathBasename(filePath),
        filePath,
        dirty: false,
        minimized: false,
        createdAt: Date.now(),
      };
      ws.addPane(newEditor);
    },
    [ws.activeTabId, ws.focusedId, ws.panesRef, ws.focusExistingPane, ws.replacePane, ws.addPane]
  );

  const openFileDiff = useCallback(
    (repoRoot: string, file: GitChangedFile) => {
      const existing = ws.panesRef.current.find(
        (p) => p.kind === 'diff' && p.repoRoot === repoRoot && p.relPath === file.relPath
      );
      if (existing) {
        ws.focusExistingPane(existing.id);
        return;
      }

      const newDiff: DiffSession = {
        kind: 'diff',
        id: makeWorkspaceId('diff'),
        tabId: ws.activeTabId,
        label: basename(file.relPath),
        repoRoot,
        relPath: file.relPath,
        absPath: file.absPath,
        status: file.status,
        minimized: false,
        createdAt: Date.now(),
      };
      ws.addPane(newDiff);
    },
    [ws.activeTabId, ws.panesRef, ws.focusExistingPane, ws.addPane]
  );

  const handleNewFolderAndLaunch = useCallback(
    async (opts: {
      parentDir: string;
      folderName: string;
      cliKind: CliKind;
      customCommand: string;
    }) => {
      const created = await api.host.fs.createDir(opts.parentDir, opts.folderName);
      setRefreshToken((t) => t + 1);
      api.events.emit('fs:refresh');
      launchTerminal(created.path, opts.cliKind, opts.customCommand, created.name);
    },
    [api, launchTerminal]
  );

  // Keep open editors (and terminal cwds) pointing at a file/folder renamed in the sidebar,
  // so a later save doesn't recreate the old path.
  const handlePathRenamed = useCallback(
    (oldPath: string, newPath: string) => {
      api.events.emit('fs:renamed', { oldPath, newPath });
      const remap = (p: string): string | null => {
        if (p === oldPath) return newPath;
        if (p.startsWith(`${oldPath}/`)) return newPath + p.slice(oldPath.length);
        return null;
      };
      ws.setPanes((prev) =>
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
    },
    [api, ws.setPanes]
  );

  // A trashed file's clean editors are closed; dirty ones stay open so their text isn't lost.
  const handlePathTrashed = useCallback(
    (trashedPath: string) => {
      api.events.emit('fs:trashed', { path: trashedPath });
      const normTrashed = normalizePath(trashedPath);
      ws.setPanes((prev) =>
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
    },
    [api, ws.setPanes]
  );

  const handleDirtyChange = useCallback(
    (id: string, dirty: boolean) => {
      ws.setPanes((prev) =>
        prev.map((p) => (p.kind === 'editor' && p.id === id ? { ...p, dirty } : p))
      );
    },
    [ws.setPanes]
  );

  const handleRestart = useCallback(
    (id: string) => {
      ws.setPanes((prev) =>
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
      ws.setFocusedId(id);
    },
    [ws.setPanes, ws.setFocusedId]
  );

  const handleAddContextPath = useCallback(
    (sessionId: string, targetPath: string, isDirectory: boolean) => {
      const normPath = normalizePath(targetPath);
      const target = ws.panesRef.current.find(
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
          api.host.pty.write(target.id, `/add-dir ${arg}\r`);
        } else if (target.cliKind === 'agy' || target.cliKind === 'codex') {
          needsRestart = true;
        }
      }

      ws.setPanes((prev) =>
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
    [api, ws.panesRef, ws.setPanes]
  );

  const handleRemoveContextPath = useCallback(
    (sessionId: string, targetPath: string) => {
      const normPath = normalizePath(targetPath);
      const target = ws.panesRef.current.find(
        (p): p is TerminalSession => p.kind === 'terminal' && p.id === sessionId
      );
      if (!target) return;
      if (target.permittedPaths.length <= 1) return;
      if (!target.permittedPaths.some((item) => item.path === normPath)) return;

      const remaining = target.permittedPaths.filter((item) => item.path !== normPath);
      if (remaining.length === 0) return;

      const nextCwd =
        normalizePath(target.cwd) === normPath
          ? normalizePath(
              remaining[0].isDirectory ? remaining[0].path : parentDirOf(remaining[0].path)
            )
          : target.cwd;
      const needsRestart =
        Boolean(target.contextNeedsRestart) ||
        (target.status === 'running' && supportsAddDirCli(target.cliKind));

      ws.setPanes((prev) =>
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
    },
    [ws.panesRef, ws.setPanes]
  );

  const handleDismissContextBanner = useCallback(
    (sessionId: string) => {
      ws.setPanes((prev) =>
        prev.map((p) =>
          p.kind === 'terminal' && p.id === sessionId ? { ...p, contextNeedsRestart: false } : p
        )
      );
    },
    [ws.setPanes]
  );

  // Register pane descriptors in api.panes (moved into per-feature modules in Step 3).
  const paneHandlersRef = useRef({
    handleDirtyChange,
    handleRenamePane: ws.handleRenamePane,
    handleRestart,
    handleDismissContextBanner,
    openFileEditor,
  });
  paneHandlersRef.current = {
    handleDirtyChange,
    handleRenamePane: ws.handleRenamePane,
    handleRestart,
    handleDismissContextBanner,
    openFileEditor,
  };

  useMemo(() => {
    api.panes.register<EditorSession>({
      kind: 'editor',
      layoutPreference: 'vertical',
      isDirty: (pane) => pane.dirty,
      confirmClose: (pane) =>
        !pane.dirty ||
        window.confirm(`"${pane.label}" has unsaved changes. Close it and discard them?`),
      getWorkingDir: (pane) => dirname(pane.filePath),
      render: (props) => (
        <EditorPane
          session={props.pane}
          homeDir={props.homeDir}
          keybindings={props.keybindings}
          isVisible={props.isVisible}
          isMaximized={props.isMaximized}
          isFocused={props.isFocused}
          isSwapTarget={props.isSwapTarget}
          spanFullRow={props.spanFullRow}
          gridOrder={props.gridOrder}
          onFocus={props.onFocus}
          onDirtyChange={(id, dirty) => paneHandlersRef.current.handleDirtyChange(id, dirty)}
          onToggleMaximize={props.onToggleMaximize}
          onMinimize={props.onMinimize}
          onClose={props.onClose}
          onDragStartPane={props.onDragStartPane}
          onDragEndPane={props.onDragEndPane}
        />
      ),
      renderTrayChip: ({ pane, onRestore, onClose }) => (
        <div
          className="tray-chip"
          onClick={() => onRestore(pane.id)}
          title={`Restore "${pane.label}" (${pane.filePath})`}
        >
          <FileCode2 size={12} style={{ color: '#60a5fa' }} />
          <span style={{ fontWeight: 500 }}>{pane.label}</span>
          {pane.dirty && <span className="status-dot" style={{ background: '#fbbf24' }} />}
          <button
            className="tray-chip-close"
            onClick={(e) => {
              e.stopPropagation();
              onClose(pane.id);
            }}
            title="Close"
          >
            <X size={11} />
          </button>
        </div>
      ),
    });

    api.panes.register<DiffSession>({
      kind: 'diff',
      layoutPreference: 'vertical',
      getWorkingDir: (pane) => pane.repoRoot,
      render: (props) => (
        <DiffPane
          session={props.pane}
          isVisible={props.isVisible}
          isMaximized={props.isMaximized}
          isFocused={props.isFocused}
          isSwapTarget={props.isSwapTarget}
          spanFullRow={props.spanFullRow}
          gridOrder={props.gridOrder}
          onFocus={props.onFocus}
          onOpenEditor={(filePath) => paneHandlersRef.current.openFileEditor(filePath)}
          onToggleMaximize={props.onToggleMaximize}
          onMinimize={props.onMinimize}
          onClose={props.onClose}
          onDragStartPane={props.onDragStartPane}
          onDragEndPane={props.onDragEndPane}
        />
      ),
      renderTrayChip: ({ pane, onRestore, onClose }) => (
        <div
          className="tray-chip"
          onClick={() => onRestore(pane.id)}
          title={`Restore diff "${pane.label}" (${pane.relPath})`}
        >
          <FileDiff size={12} style={{ color: '#fbbf24' }} />
          <span style={{ fontWeight: 500 }}>{pane.label}</span>
          <button
            className="tray-chip-close"
            onClick={(e) => {
              e.stopPropagation();
              onClose(pane.id);
            }}
            title="Close"
          >
            <X size={11} />
          </button>
        </div>
      ),
    });

    api.panes.register<TerminalSession>({
      kind: 'terminal',
      layoutPreference: 'horizontal',
      isRunning: (pane) => pane.status === 'running',
      onClose: (pane) => {
        api.host.pty.kill(pane.id);
      },
      getWorkingDir: (pane) => pane.cwd,
      render: (props) => (
        <TerminalPane
          session={props.pane}
          homeDir={props.homeDir}
          keybindings={props.keybindings}
          isVisible={props.isVisible}
          isMaximized={props.isMaximized}
          isFocused={props.isFocused}
          isSwapTarget={props.isSwapTarget}
          spanFullRow={props.spanFullRow}
          gridOrder={props.gridOrder}
          onFocus={props.onFocus}
          onRename={(id, nextLabel) => paneHandlersRef.current.handleRenamePane(id, nextLabel)}
          onToggleMaximize={props.onToggleMaximize}
          onMinimize={props.onMinimize}
          onRestart={(id) => paneHandlersRef.current.handleRestart(id)}
          onDismissContextBanner={(id) => paneHandlersRef.current.handleDismissContextBanner(id)}
          onClose={props.onClose}
          onDragStartPane={props.onDragStartPane}
          onDragEndPane={props.onDragEndPane}
        />
      ),
      renderTrayChip: ({ pane, onRestore, onClose }) => {
        const preset = CLI_PRESETS[pane.cliKind];
        return (
          <div
            className="tray-chip"
            onClick={() => onRestore(pane.id)}
            title={`Restore "${pane.label}" (${pane.cwd})`}
          >
            <span style={{ color: preset.accent, display: 'inline-flex' }}>
              <CliIcon kind={pane.cliKind} size={12} />
            </span>
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
            <span className={`status-dot ${pane.status}`} />
            <button
              className="tray-chip-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(pane.id);
              }}
              title="Close"
            >
              <X size={11} />
            </button>
          </div>
        );
      },
    });
  }, [api]);

  const ghAvailableDirs = useMemo(() => {
    const seen = new Set<string>();
    const list: { label: string; path: string }[] = [];
    for (const p of ws.panes) {
      const dir = api.panes.get(p.kind)?.getWorkingDir?.(p);
      if (dir && !seen.has(dir)) {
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
  }, [ws.panes, pinnedRoots, api]);

  const activeGhCwd = ghSelectedDir || ghAvailableDirs[0]?.path || '';

  const activeTerminalScope: ActiveTerminalScope | null = useMemo(() => {
    const focused = ws.activeTabPanes.find((p) => p.id === ws.focusedId);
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
    const visibleTerms = ws.activeTabPanes.filter(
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
  }, [ws.activeTabPanes, ws.focusedId]);

  const cliCountByDir = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of ws.panes) {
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
  }, [ws.panes]);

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
        <WorkspaceTopbar
          tabs={ws.tabs}
          activeTabId={ws.activeTabId}
          tabPaneCounts={ws.tabPaneCounts}
          effectiveMaximizedId={ws.effectiveMaximizedId}
          rightPanel={rightPanel}
          keybindings={keybindings}
          onSelectTab={ws.selectTab}
          onRenameTab={ws.renameTab}
          onCloseTab={ws.handleCloseTab}
          onCreateEmptyTab={ws.createEmptyTab}
          onMovePaneToTab={ws.movePaneToTab}
          onDropPaneOnNewTab={ws.handleDropPaneOnNewTab}
          onLaunchCliInNewTab={launchCliInNewTab}
          onRestoreGrid={() => ws.setMaximizedId(null)}
          onOpenNewFolder={() =>
            setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir })
          }
          onToggleRightPanel={(panel) =>
            setRightPanel((prev) => (prev === panel ? null : panel))
          }
        />

        <WorkspaceGrid
          panes={ws.panes}
          visiblePanes={ws.visiblePanes}
          activeTabId={ws.activeTabId}
          homeDir={homeDir}
          keybindings={keybindings}
          gridClass={ws.gridClass}
          visibleOrderMap={ws.visibleOrderMap}
          effectiveMaximizedId={ws.effectiveMaximizedId}
          focusedId={ws.focusedId}
          draggingPaneId={ws.draggingPaneId}
          workspaceDrop={ws.workspaceDrop}
          hasPinnedRoots={pinnedRoots.length > 0}
          onSetWorkspaceDrop={ws.setWorkspaceDrop}
          onSetDraggingPaneId={ws.setDraggingPaneId}
          onFocus={ws.setFocusedId}
          onToggleMaximize={ws.handleToggleMaximize}
          onMinimize={ws.handleMinimize}
          onClose={ws.handleClose}
          onDragStartPane={ws.handleDragStartPane}
          onDragEndPane={ws.handleDragEndPane}
          onEdgeDrop={ws.handleWorkspaceEdgeDrop}
          onSwapPanes={ws.handleSwapPanes}
          onPinRoot={handlePinRoot}
          onOpenNewFolder={() =>
            setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir })
          }
        />

        <MinimizedTray
          panes={ws.minimizedPanes}
          onRestore={ws.handleRestore}
          onClose={ws.handleClose}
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
            const newTabId = ws.createTabWithTitle(label?.trim() || basename(cwd));
            launchTerminal(cwd, 'custom', command, label, newTabId, customCmdModal.targetFile);
          } else {
            launchTerminal(cwd, 'custom', command, label, undefined, customCmdModal.targetFile);
          }
        }}
      />
    </div>
  );
};
