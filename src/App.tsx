import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  ActiveTerminalScope,
  CLI_PRESETS,
  CliKind,
  CliViewMode,
  TerminalSession,
  WorkspacePane,
} from './types';
import { ConfirmModal } from './components/ConfirmModal';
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
  addContextBlocker,
  removeContextBlocker,
} from './modules/terminal';
import { createAuditModule } from './modules/audit';
import { createGraphModule } from './modules/graph';
import { createAgentsModule } from './modules/agents';
import { createImagesModule } from './modules/images';
import { createScreenshotsModule } from './modules/screenshots';
import { createGitHubModule, type GitHubPanelState } from './modules/github';
import { createPluginsModule } from './modules/plugins';
import { createOverlordModule } from './modules/overlord';
import { createSettingsModule, type SettingsPanelState } from './modules/settings';
import { Sidebar } from './modules/sidebar';
import {
  DEFAULT_KEYBINDINGS,
  KeyAction,
  KeybindingsMap,
  IS_MAC,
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
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [showHiddenFiles, setShowHiddenFiles] = useState(false);
  const [cliViewMode, setCliViewMode] = useState<CliViewMode>('terminal');
  const [uiBgColor, setUiBgColor] = useState('#141416');
  const [uiFrost, setUiFrost] = useState(60);
  const [chatFrost, setChatFrost] = useState(40);
  const [workspaceBgImage, setWorkspaceBgImage] = useState<string | undefined>(undefined);
  const [optionAsMeta, setOptionAsMeta] = useState(false);
  const optionAsMetaRef = useRef(false);
  optionAsMetaRef.current = optionAsMeta;
  const cliViewModeRef = useRef<CliViewMode>('terminal');
  cliViewModeRef.current = cliViewMode;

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
    cliViewMode: 'terminal',
    optionAsMeta: false,
    uiBgColor: '#141416',
    uiFrost: 60,
    chatFrost: 40,
    workspaceBgImage: undefined,
    onUpdateCliViewMode: () => {},
    onUpdateOptionAsMeta: () => {},
    onUpdateUiBgColor: () => {},
    onCommitUiBgColor: () => {},
    onUpdateUiFrost: () => {},
    onCommitUiFrost: () => {},
    onUpdateChatFrost: () => {},
    onCommitChatFrost: () => {},
    onPickWallpaper: () => {},
    onClearWallpaper: () => {},
    onUpdateKeybinding: () => {},
    onResetKeybindings: () => {},
  });

  useLayoutEffect(() => {
    const cleanup = registerModules(api, [
      createEditorModule(ws.controller),
      createDiffModule(ws.controller),
      createGraphModule(ws.controller),
      createAgentsModule(ws.controller),
      createImagesModule(ws.controller),
      createScreenshotsModule(ws.controller),
      createTerminalModule(ws.controller, {
        onLastCliKindChange: setLastCliKind,
        getDefaultViewMode: () => cliViewModeRef.current,
        getOptionAsMeta: () => optionAsMetaRef.current,
      }),
      createOverlordModule(ws.controller),
      createPluginsModule(),
      createAuditModule(() => githubStateRef.current, ws.controller),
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
      setSidebarCollapsed(Boolean(settings.sidebarCollapsed));
      setShowHiddenFiles(settings.showHiddenFiles);
      setOptionAsMeta(Boolean(settings.optionAsMeta));
      if (settings.cliViewMode === 'chat' || settings.cliViewMode === 'terminal') {
        setCliViewMode(settings.cliViewMode);
      }
      if (settings.uiBgColor && /^#[0-9a-fA-F]{6}$/.test(settings.uiBgColor)) {
        setUiBgColor(settings.uiBgColor);
      }
      if (typeof settings.uiFrost === 'number') {
        setUiFrost(Math.max(0, Math.min(100, Math.round(settings.uiFrost / 10) * 10)));
      }
      if (typeof settings.chatFrost === 'number') {
        setChatFrost(Math.max(0, Math.min(100, Math.round(settings.chatFrost / 10) * 10)));
      }
      setWorkspaceBgImage(settings.workspaceBgImage);
      if (settings.keybindings) {
        setKeybindings(resolveKeybindings(settings.keybindings));
      }
    });
  }, [api]);

  useEffect(() => {
    return api.host.window.onFullscreen((isFullscreen) => {
      document.documentElement.classList.toggle('window-fullscreen', isFullscreen);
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
    document.documentElement.style.setProperty('--ui-bg-color', uiBgColor);
  }, [uiBgColor]);

  useEffect(() => {
    const pct = Math.max(0, Math.min(100, Math.round(uiFrost / 10) * 10));
    const blurPx = pct >= 100 ? 0 : Math.round((pct / 100) * 44);
    document.documentElement.style.setProperty('--ui-frost-opacity', `${pct}%`);
    document.documentElement.style.setProperty('--ui-frost-blur', `${blurPx}px`);
  }, [uiFrost]);

  useEffect(() => {
    const pct = Math.max(0, Math.min(100, Math.round(chatFrost / 10) * 10));
    const blurPx = pct >= 100 ? 0 : Math.round((pct / 100) * 44);
    document.documentElement.style.setProperty('--chat-frost-opacity', `${pct}%`);
    document.documentElement.style.setProperty('--chat-frost-blur', `${blurPx}px`);
  }, [chatFrost]);

  const handleUpdateOptionAsMeta = useCallback(
    (on: boolean) => {
      setOptionAsMeta(on);
      api.host.settings.save({ optionAsMeta: on });
    },
    [api]
  );

  const handleUpdateCliViewMode = useCallback(
    (mode: CliViewMode) => {
      setCliViewMode(mode);
      api.host.settings.save({ cliViewMode: mode });
    },
    [api]
  );

  const handleCommitUiBgColor = useCallback(
    (color: string) => {
      setUiBgColor(color);
      api.host.settings.save({ uiBgColor: color });
    },
    [api]
  );

  const handleCommitUiFrost = useCallback(
    (frost: number) => {
      const snapped = Math.max(0, Math.min(100, Math.round(frost / 10) * 10));
      setUiFrost(snapped);
      api.host.settings.save({ uiFrost: snapped });
    },
    [api]
  );

  const handleCommitChatFrost = useCallback(
    (frost: number) => {
      const snapped = Math.max(0, Math.min(100, Math.round(frost / 10) * 10));
      setChatFrost(snapped);
      api.host.settings.save({ chatFrost: snapped });
    },
    [api]
  );

  const handlePickWallpaper = useCallback(async () => {
    const dataUrl = await api.host.settings.pickWallpaper();
    if (dataUrl) setWorkspaceBgImage(dataUrl);
  }, [api]);

  const handleClearWallpaper = useCallback(async () => {
    await api.host.settings.clearWallpaper();
    setWorkspaceBgImage(undefined);
  }, [api]);

  const handleToggleSidebar = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      api.host.settings.save({ sidebarCollapsed: next });
      return next;
    });
  }, [api]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (matchesShortcut(e, keybindings.toggleSidebar)) {
        e.preventDefault();
        handleToggleSidebar();
        return;
      }
      if (matchesShortcut(e, keybindings.newFolderLaunch)) {
        e.preventDefault();
        setNewFolderModal((prev) =>
          prev.open ? prev : { open: true, parentDir: pinnedRoots[0] || homeDir }
        );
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
      } else if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && e.key >= '1' && e.key <= '9') {
        const idx = parseInt(e.key, 10) - 1;
        if (idx < ws.tabs.length) {
          e.preventDefault();
          ws.selectTab(ws.tabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [api, pinnedRoots, homeDir, ws.createEmptyTab, ws.selectTab, ws.tabs, keybindings, handleToggleSidebar]);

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
      repoUrl: string;
      cliKind: CliKind;
      customCommand: string;
    }) => {
      const created = opts.repoUrl
        ? await api.host.git.clone({
            url: opts.repoUrl,
            parentDir: opts.parentDir,
            folderName: opts.folderName,
          })
        : { ok: true as const, ...(await api.host.fs.createDir(opts.parentDir, opts.folderName)) };
      if (!created.ok) throw new Error(created.error);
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
    cliViewMode,
    optionAsMeta,
    uiBgColor,
    uiFrost,
    chatFrost,
    workspaceBgImage,
    onUpdateCliViewMode: handleUpdateCliViewMode,
    onUpdateOptionAsMeta: handleUpdateOptionAsMeta,
    onUpdateUiBgColor: setUiBgColor,
    onCommitUiBgColor: handleCommitUiBgColor,
    onUpdateUiFrost: setUiFrost,
    onCommitUiFrost: handleCommitUiFrost,
    onUpdateChatFrost: setChatFrost,
    onCommitChatFrost: handleCommitChatFrost,
    onPickWallpaper: handlePickWallpaper,
    onClearWallpaper: handleClearWallpaper,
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
        removeBlocker: removeContextBlocker(focused),
        addBlocker: addContextBlocker(focused),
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
        removeBlocker: removeContextBlocker(term),
        addBlocker: addContextBlocker(term),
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
    <div
      className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}${workspaceBgImage ? ' has-workspace-bg' : ''}`}
      style={
        workspaceBgImage
          ? ({ ['--workspace-bg-image' as string]: `url("${workspaceBgImage}")` } as React.CSSProperties)
          : undefined
      }
    >
      {!sidebarCollapsed && (
        <Sidebar
          width={sidebarWidth}
          pinnedRoots={pinnedRoots}
          showHiddenFiles={showHiddenFiles}
          activeTerminalScope={activeTerminalScope}
          cliCountByDir={cliCountByDir}
          onWidthChange={setSidebarWidth}
          onWidthCommit={handleSidebarWidthCommit}
          onPinRoot={handlePinRoot}
          onUnpinRoot={handleUnpinRoot}
          onToggleHidden={handleToggleHidden}
          onCollapse={handleToggleSidebar}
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
      )}

      <main className="workspace-main">
        <WorkspaceTopbar
          tabs={ws.tabs}
          activeTabId={ws.activeTabId}
          tabPaneCounts={ws.tabPaneCounts}
          effectiveMaximizedId={ws.effectiveMaximizedId}
          panels={panels}
          rightPanel={rightPanel}
          sidebarCollapsed={sidebarCollapsed}
          keybindings={keybindings}
          onToggleSidebar={handleToggleSidebar}
          onSelectTab={ws.selectTab}
          onRenameTab={ws.renameTab}
          onCloseTab={ws.requestCloseTab}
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

        <div className="workspace-content">
          <div className="workspace-stage">
            <WorkspaceGrid
              panes={ws.panes}
              visiblePanes={ws.visiblePanes}
              activeTabId={ws.activeTabId}
              homeDir={homeDir}
              keybindings={keybindings}
              gridAreaMap={ws.gridAreaMap}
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
          </div>

          {activePanel?.render({ onClose: () => setRightPanel(null) })}
        </div>
      </main>

      {ws.closeTabPrompt && (
        <ConfirmModal
          title={ws.closeTabPrompt.title}
          message={ws.closeTabPrompt.message}
          confirmLabel="Close tab"
          focusCancel={ws.closeTabPrompt.losesChanges}
          onConfirm={ws.confirmCloseTab}
          onCancel={ws.cancelCloseTab}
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
