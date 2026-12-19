import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  ActiveTerminalScope,
  CLI_PRESETS,
  CliKind,
  GitChangedFile,
  TerminalSession,
  WorkspacePane,
} from './types';
import { registerModules, useModuleApi } from './core';
import {
  MinimizedTray,
  WorkspaceGrid,
  WorkspaceTopbar,
  useWorkspace,
} from './modules/workspace';
import { createEditorModule } from './modules/editor';
import { createDiffModule } from './modules/diff';
import {
  CustomCmdModal,
  NewFolderModal,
  createTerminalModule,
  type LaunchTerminalPayload,
} from './modules/terminal';
import { createGitHubModule, type GitHubPanelState } from './modules/github';
import { createSkillsModule } from './modules/skills';
import { createSettingsModule, type SettingsPanelState } from './modules/settings';
import { Sidebar } from './components/Sidebar';
import {
  DEFAULT_KEYBINDINGS,
  KeyAction,
  KeybindingsMap,
  matchesShortcut,
  resolveKeybindings,
} from './keybindings';
import { basename, dirname, trimTrailingSep } from './paths';

function normalizePath(p: string): string {
  return trimTrailingSep(p) || p;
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
  const [rightPanel, setRightPanel] = useState<string | null>(null);
  const [ghSelectedDir, setGhSelectedDir] = useState<string>('');
  const [keybindings, setKeybindings] = useState<KeybindingsMap>({ ...DEFAULT_KEYBINDINGS });
  const [, setModulesVersion] = useState(0);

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

  const githubStateRef = useRef<GitHubPanelState>({
    activeCwd: '',
    availableDirs: [],
    onSelectDir: setGhSelectedDir,
  });
  const settingsStateRef = useRef<SettingsPanelState>({
    keybindings,
    onUpdateKeybinding: () => {},
    onResetKeybindings: () => {},
  });

  useLayoutEffect(() => {
    const cleanup = registerModules(api, [
      createEditorModule(ws.controller),
      createDiffModule(ws.controller),
      createTerminalModule(ws.controller, { onLastCliKindChange: setLastCliKind }),
      createSkillsModule(),
      createGitHubModule(() => githubStateRef.current),
      createSettingsModule(() => settingsStateRef.current),
    ]);
    setModulesVersion((v) => v + 1);
    return cleanup;
  }, [api, ws.controller]);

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
        return;
      }
      for (const panel of api.panels.list()) {
        if (panel.shortcutAction && matchesShortcut(e, keybindings[panel.shortcutAction])) {
          e.preventDefault();
          setRightPanel((prev) => (prev === panel.id ? null : panel.id));
          return;
        }
      }
      if (matchesShortcut(e, keybindings.newTab)) {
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
  }, [api, pinnedRoots, homeDir, ws.createEmptyTab, ws.selectTab, ws.tabs, keybindings]);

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
    (payload: LaunchTerminalPayload) => {
      api.commands.execute('terminal:launch', payload);
    },
    [api]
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
      launchTerminal({ cwd: picked, cliKind, targetTabId: newTabId });
    },
    [api, ws.createTabWithTitle, launchTerminal]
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
      launchTerminal({
        cwd: created.path,
        cliKind: opts.cliKind,
        customCommand: opts.customCommand,
        customLabel: created.name,
      });
    },
    [api, launchTerminal]
  );

  const handlePathRenamed = useCallback(
    (oldPath: string, newPath: string) => {
      api.events.emit('fs:renamed', { oldPath, newPath });
    },
    [api]
  );

  const handlePathTrashed = useCallback(
    (trashedPath: string) => {
      api.events.emit('fs:trashed', { path: trashedPath });
    },
    [api]
  );

  const handleOpenFile = useCallback(
    (filePath: string) => {
      api.files.open(filePath);
    },
    [api]
  );

  const handleOpenDiff = useCallback(
    (repoRoot: string, file: GitChangedFile) => {
      api.commands.execute('diff:open', { repoRoot, file });
    },
    [api]
  );

  const handleAddContextPath = useCallback(
    (sessionId: string, targetPath: string, isDirectory: boolean) => {
      api.commands.execute('terminal:addContext', { sessionId, targetPath, isDirectory });
    },
    [api]
  );

  const handleRemoveContextPath = useCallback(
    (sessionId: string, targetPath: string) => {
      api.commands.execute('terminal:removeContext', { sessionId, targetPath });
    },
    [api]
  );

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

  githubStateRef.current = {
    activeCwd: activeGhCwd,
    availableDirs: ghAvailableDirs,
    onSelectDir: setGhSelectedDir,
  };
  settingsStateRef.current = {
    keybindings,
    onUpdateKeybinding: handleUpdateKeybinding,
    onResetKeybindings: handleResetKeybindings,
  };

  const panels = api.panels.list();
  const activePanel = rightPanel ? api.panels.get(rightPanel) : undefined;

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
            ? launchTerminal({ cwd: dirname(targetPath), cliKind, initialFile: targetPath })
            : launchTerminal({ cwd: targetPath, cliKind })
        }
        onOpenFile={handleOpenFile}
        onOpenDiff={handleOpenDiff}
        onPathRenamed={handlePathRenamed}
        onPathTrashed={handlePathTrashed}
        onAddContextPath={handleAddContextPath}
        onRemoveContextPath={handleRemoveContextPath}
        onOpenCustomCmd={(targetPath, opts) =>
          setCustomCmdModal({
            open: true,
            targetDir: opts?.isFile ? dirname(targetPath) : targetPath,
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
          panels={panels}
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

      {activePanel?.render({ onClose: () => setRightPanel(null) })}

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
            launchTerminal({
              cwd,
              cliKind: 'custom',
              customCommand: command,
              customLabel: label,
              targetTabId: newTabId,
              initialFile: customCmdModal.targetFile,
            });
          } else {
            launchTerminal({
              cwd,
              cliKind: 'custom',
              customCommand: command,
              customLabel: label,
              initialFile: customCmdModal.targetFile,
            });
          }
        }}
      />
    </div>
  );
};
