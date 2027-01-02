import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  ActiveTerminalScope,
  AgentRoles,
  AppSettings,
  CLI_PRESETS,
  ChatCliKind,
  CliKind,
  CliViewMode,
  DevServerCommandConfig,
  DevServerInfo,
  RunningAgentSummary,
  TerminalSession,
  WorkspacePane,
} from './types';
import { ConfirmModal } from './components/ConfirmModal';
import { registerModules, useModuleApi } from './core';
import {
  MinimizedTray,
  SidePanelDock,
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
  type LaunchAgentPayload,
  type LaunchTerminalPayload,
  addContextBlocker,
  removeContextBlocker,
} from './modules/terminal';
import { createAuditModule } from './modules/audit';
import { createGraphModule } from './modules/graph';
import { createAgentsModule } from './modules/agents';
import { describeAgent, isRunningAgent } from './modules/agents/agentStates';
import { createImagesModule } from './modules/images';
import { createScreenshotsModule } from './modules/screenshots';
import { createGitHubModule, type GitHubPanelState } from './modules/github';
import { createPluginsModule } from './modules/plugins';
import { createOverlordModule } from './modules/overlord';
import { OverseerPane, createOverseerModule } from './modules/overseer';
import { ServersTray, useDevServers } from './modules/servers';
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
  const [cliViewMode, setCliViewMode] = useState<CliViewMode>('chat');
  const [uiBgColor, setUiBgColor] = useState('#141416');
  const [uiFrost, setUiFrost] = useState(60);
  const [chatFrost, setChatFrost] = useState(40);
  const [workspaceBgImage, setWorkspaceBgImage] = useState<string | undefined>(undefined);
  const [optionAsMeta, setOptionAsMeta] = useState(false);
  const [overseerOpen, setOverseerOpen] = useState(false);
  const [overseerName, setOverseerName] = useState('Overseer');
  const [overseerIcon, setOverseerIcon] = useState<string | undefined>(undefined);
  const [overseerCli, setOverseerCli] = useState<ChatCliKind>('claude');
  const [devServerCommands, setDevServerCommands] = useState<
    Record<string, DevServerCommandConfig>
  >({});
  const [pendingOverseerPrompt, setPendingOverseerPrompt] = useState<{
    seq: number;
    text: string;
  } | null>(null);
  const overseerPromptSeqRef = useRef(0);
  const devServersState = useDevServers();
  const optionAsMetaRef = useRef(false);
  optionAsMetaRef.current = optionAsMeta;
  const cliViewModeRef = useRef<CliViewMode>('chat');
  cliViewModeRef.current = cliViewMode;

  const [lastCliKind, setLastCliKind] = useState<CliKind>('claude');
  /** Top to bottom. */
  const [openPanels, setOpenPanels] = useState<string[]>([]);
  const togglePanel = useCallback((id: string) => {
    setOpenPanels((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }, []);
  const [sidePanelWidth, setSidePanelWidth] = useState(340);
  const [inactiveRoots, setInactiveRoots] = useState<string[]>([]);
  const [attachedFolders, setAttachedFolders] = useState<Record<string, string[]>>({});
  const projectsRef = useRef<string[]>([]);
  projectsRef.current = [...pinnedRoots, ...Object.values(attachedFolders).flat()].map((p) => trimTrailingSep(p) || p);
  const [agentRoles, setAgentRoles] = useState<AgentRoles | undefined>(undefined);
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
    cliViewMode: 'chat',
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
        getProjects: () => projectsRef.current,
      }),
      createOverlordModule(ws.controller),
      createOverseerModule(ws.controller, () => projectsRef.current),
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
      setOverseerName(settings.overseerName?.trim() || 'Overseer');
      setOverseerIcon(settings.overseerIcon);
      if (
        settings.overseerCli === 'claude' ||
        settings.overseerCli === 'agy' ||
        settings.overseerCli === 'codex'
      ) {
        setOverseerCli(settings.overseerCli);
      }
      setDevServerCommands(settings.devServerCommands ?? {});
      setInactiveRoots(settings.inactiveRoots ?? []);
      setAttachedFolders(settings.attachedFolders ?? {});
      setAgentRoles(settings.agentRoles);
      setSidePanelWidth(settings.sidePanelWidth ?? 340);
      if (settings.keybindings) {
        setKeybindings(resolveKeybindings(settings.keybindings));
      }
    });
  }, [api]);

  // Keep renderer settings in sync when main updates them (e.g. OverseerTools caching a dev server command).
  useEffect(() => {
    return api.host.settings.onUpdated((settings) => {
      setOverseerName(settings.overseerName?.trim() || 'Overseer');
      setOverseerIcon(settings.overseerIcon);
      if (
        settings.overseerCli === 'claude' ||
        settings.overseerCli === 'agy' ||
        settings.overseerCli === 'codex'
      ) {
        setOverseerCli(settings.overseerCli);
      }
      setDevServerCommands(settings.devServerCommands ?? {});
    });
  }, [api]);

  // Sync running terminal panes to main so the Overseer MCP tools can inspect them.
  useEffect(() => {
    const agents: RunningAgentSummary[] = ws.panes
      .filter((p): p is TerminalSession => p.kind === 'terminal')
      .map((p) => ({
        id: p.id,
        label: p.label,
        cliKind: p.cliKind,
        cwd: p.cwd,
        status: p.status,
        viewMode: p.viewMode,
        state: isRunningAgent(p) ? (describeAgent(p).state ?? undefined) : undefined,
      }));
    api.host.overseer.syncAgents(agents);
  }, [api, ws.panes]);

  useEffect(() => {
    return api.host.window.onFullscreen((isFullscreen) => {
      document.documentElement.classList.toggle('window-fullscreen', isFullscreen);
    });
  }, [api]);

  useEffect(() => api.events.on('workspace:reveal', () => setOverseerOpen(false)), [api]);

  // Attached folders follow their files, like open panes do.
  useEffect(() => {
    const update = (change: (path: string) => string | null) =>
      setAttachedFolders((prev) => {
        const next = Object.fromEntries(
          Object.entries(prev).map(([root, folders]) => [
            root,
            folders.map(change).filter((f): f is string => f !== null),
          ])
        );
        if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
        void api.host.settings.save({ attachedFolders: next });
        return next;
      });
    const isIn = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);
    const unsubRenamed = api.events.on('fs:renamed', ({ oldPath, newPath }) =>
      update((f) => (isIn(f, oldPath) ? newPath + f.slice(oldPath.length) : f))
    );
    const unsubTrashed = api.events.on('fs:trashed', ({ path }) => update((f) => (isIn(f, path) ? null : f)));
    return () => {
      unsubRenamed();
      unsubTrashed();
    };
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

  const promptOverseer = useCallback((text: string) => {
    setOverseerOpen(true);
    overseerPromptSeqRef.current += 1;
    setPendingOverseerPrompt({ seq: overseerPromptSeqRef.current, text });
  }, []);

  const handleUpdateOverseerSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      if (patch.overseerName !== undefined) {
        setOverseerName(patch.overseerName.trim() || 'Overseer');
      }
      if ('overseerIcon' in patch) {
        setOverseerIcon(patch.overseerIcon);
      }
      if (patch.overseerCli !== undefined) {
        setOverseerCli(patch.overseerCli);
      }
      if (patch.devServerCommands !== undefined) {
        setDevServerCommands(patch.devServerCommands);
      }
      if (patch.agentRoles !== undefined) setAgentRoles(patch.agentRoles);
      void api.host.settings.save(patch);
    },
    [api]
  );

  const buildDetectDevServerPrompt = useCallback(
    (rootPath: string) =>
      `Inspect the project at "${rootPath}" (check package.json, README.md, AGENTS.md, or other config files as needed) to determine the right command to start its local dev server, then start it using the start_dev_server tool.`,
    []
  );

  const handleStartDevServer = useCallback(
    async (rootPath: string) => {
      const normRoot = normalizePath(rootPath);
      const existing = devServersState.servers.find(
        (s) => normalizePath(s.projectRoot) === normRoot
      );
      if (existing && (existing.status === 'running' || existing.status === 'starting')) {
        if (existing.url) {
          void devServersState.openUrl(existing.url);
        }
        return;
      }

      const cached = devServerCommands[rootPath] ?? devServerCommands[normRoot];
      if (cached?.command) {
        await devServersState.start({
          projectRoot: rootPath,
          command: cached.command,
          label: cached.label || basename(rootPath),
        });
        return;
      }

      promptOverseer(buildDetectDevServerPrompt(rootPath));
    },
    [devServersState, devServerCommands, promptOverseer, buildDetectDevServerPrompt]
  );

  const handleRedetectDevServer = useCallback(
    async (rootPath: string) => {
      const normRoot = normalizePath(rootPath);
      const nextCommands = { ...devServerCommands };
      delete nextCommands[rootPath];
      delete nextCommands[normRoot];
      handleUpdateOverseerSettings({ devServerCommands: nextCommands });

      const existing = devServersState.servers.find(
        (s) => normalizePath(s.projectRoot) === normRoot
      );
      if (existing && existing.status !== 'exited') {
        await devServersState.stop(existing.id);
      }

      promptOverseer(buildDetectDevServerPrompt(rootPath));
    },
    [
      devServerCommands,
      devServersState,
      handleUpdateOverseerSettings,
      promptOverseer,
      buildDetectDevServerPrompt,
    ]
  );

  const handleRedetectFromTray = useCallback(
    (server: DevServerInfo) => {
      void handleRedetectDevServer(server.projectRoot);
    },
    [handleRedetectDevServer]
  );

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
          togglePanel(panel.id);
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
  }, [api, pinnedRoots, homeDir, ws.createEmptyTab, ws.selectTab, ws.tabs, keybindings, handleToggleSidebar, togglePanel]);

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
      // Its attached folders are only in reach of agents while it is pinned.
      const folders = { ...attachedFolders };
      delete folders[rootPath];
      const inactive = inactiveRoots.filter((r) => r !== rootPath);
      setAttachedFolders(folders);
      setInactiveRoots(inactive);
      api.host.settings.save({ attachedFolders: folders, inactiveRoots: inactive });
    },
    [api, attachedFolders, inactiveRoots]
  );

  const handleSetRootActive = useCallback(
    (rootPath: string, active: boolean) => {
      const others = inactiveRoots.filter((r) => r !== rootPath);
      const next = active ? others : [...others, rootPath];
      setInactiveRoots(next);
      api.host.settings.save({ inactiveRoots: next });
    },
    [api, inactiveRoots]
  );

  const saveAttached = useCallback(
    (rootPath: string, folders: string[]) => {
      const next = { ...attachedFolders, [rootPath]: folders };
      if (folders.length === 0) delete next[rootPath];
      setAttachedFolders(next);
      api.host.settings.save({ attachedFolders: next });
    },
    [api, attachedFolders]
  );

  const handleAttachFolder = useCallback(
    async (rootPath: string) => {
      const picked = await api.host.fs.pickDirectory();
      if (!picked) return false;
      const folder = normalizePath(picked);
      const current = attachedFolders[rootPath] ?? [];
      if (folder === normalizePath(rootPath) || current.includes(folder)) return false;
      saveAttached(rootPath, [...current, folder]);
      return true;
    },
    [api, attachedFolders, saveAttached]
  );

  const handleDetachFolder = useCallback(
    (rootPath: string, folder: string) =>
      saveAttached(rootPath, (attachedFolders[rootPath] ?? []).filter((f) => f !== folder)),
    [attachedFolders, saveAttached]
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
      if (opts.cliKind === 'claude' || opts.cliKind === 'agy' || opts.cliKind === 'codex') {
        api.commands.execute<LaunchAgentPayload>('agent:launch', {
          path: created.path,
          cliKind: opts.cliKind,
        });
        return;
      }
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
  const shownPanels = openPanels.flatMap((id) => api.panels.get(id) ?? []);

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

  const sessions = useMemo(
    () =>
      ws.panes
        .filter((p): p is TerminalSession => p.kind === 'terminal')
        .sort((a, b) => a.createdAt - b.createdAt),
    [ws.panes]
  );
  const allAttached = useMemo(() => Object.values(attachedFolders).flat(), [attachedFolders]);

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
          sessions={sessions}
          inactiveRoots={inactiveRoots}
          attachedFolders={attachedFolders}
          onSetRootActive={handleSetRootActive}
          onAttachFolder={handleAttachFolder}
          onDetachFolder={handleDetachFolder}
          onOpenSession={(id) => {
            setOverseerOpen(false);
            ws.focusExistingPane(id);
          }}
          overseerName={overseerName}
          overseerIcon={overseerIcon}
          overseerOpen={overseerOpen}
          devServers={devServersState.servers}
          devServerCommands={devServerCommands}
          onWidthChange={setSidebarWidth}
          onWidthCommit={handleSidebarWidthCommit}
          onPinRoot={handlePinRoot}
          onUnpinRoot={handleUnpinRoot}
          onToggleHidden={handleToggleHidden}
          onCollapse={handleToggleSidebar}
          onToggleOverseer={() => setOverseerOpen((v) => !v)}
          onStartDevServer={(rootPath) => void handleStartDevServer(rootPath)}
          onOpenDevServerUrl={(url) => void devServersState.openUrl(url)}
          onRedetectDevServer={(rootPath) => void handleRedetectDevServer(rootPath)}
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
          overseerOpen={overseerOpen}
          overseerName={overseerName}
          overseerIcon={overseerIcon}
          tabPaneCounts={ws.tabPaneCounts}
          effectiveMaximizedId={ws.effectiveMaximizedId}
          panels={panels}
          openPanels={openPanels}
          sidebarCollapsed={sidebarCollapsed}
          keybindings={keybindings}
          onToggleSidebar={handleToggleSidebar}
          onSelectOverseer={() => setOverseerOpen((v) => !v)}
          onSelectTab={(id) => {
            setOverseerOpen(false);
            ws.selectTab(id);
          }}
          onRenameTab={ws.renameTab}
          onCloseTab={ws.requestCloseTab}
          onCreateEmptyTab={() => {
            setOverseerOpen(false);
            ws.createEmptyTab();
          }}
          onReorderTab={ws.reorderTab}
          onMovePaneToTab={ws.movePaneToTab}
          onDropPaneOnNewTab={ws.handleDropPaneOnNewTab}
          onLaunchCliInNewTab={launchCliInNewTab}
          onRestoreGrid={() => ws.setMaximizedId(null)}
          onOpenNewFolder={() =>
            setNewFolderModal({ open: true, parentDir: pinnedRoots[0] || homeDir })
          }
          onToggleRightPanel={togglePanel}
          servers={
            <ServersTray
              servers={devServersState.servers}
              logsById={devServersState.logsById}
              onLoadLogs={(id) => void devServersState.loadLogs(id)}
              onOpenUrl={(url) => void devServersState.openUrl(url)}
              onRestart={(id) => void devServersState.restart(id)}
              onStop={(id) => void devServersState.stop(id)}
              onRemove={(id) => void devServersState.remove(id)}
              onRedetect={handleRedetectFromTray}
            />
          }
        />

        <div className="workspace-content">
          <div className="workspace-stage">
            <div
              className="workspace-grid-host"
              style={{ display: overseerOpen ? 'none' : 'flex' }}
            >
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

            <OverseerPane
              isOpen={overseerOpen}
              pinnedRoots={pinnedRoots}
              attachedFolders={allAttached}
              agentRoles={agentRoles}
              homeDir={homeDir}
              overseerName={overseerName}
              overseerIcon={overseerIcon}
              overseerCli={overseerCli}
              pendingExternalPrompt={pendingOverseerPrompt}
              onUpdateSettings={handleUpdateOverseerSettings}
              onOpenImages={(paths, index) => {
                setOverseerOpen(false);
                api.commands.execute('image:open', { paths, index });
              }}
              onClose={() => setOverseerOpen(false)}
            />
          </div>

          {shownPanels.length > 0 && (
            <SidePanelDock
              panels={shownPanels}
              width={sidePanelWidth}
              onWidthChange={setSidePanelWidth}
              onWidthCommit={(width) => void api.host.settings.save({ sidePanelWidth: width })}
              onClose={togglePanel}
            />
          )}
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
