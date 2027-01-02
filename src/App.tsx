import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  ActiveTerminalScope,
  AttachConflict,
  Robot,
  WorkspaceAction,
  WorkspaceInfo,
  WorkspaceResult,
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
import type { ProjectFolder } from './modules/terminal/launchPlan';
import { createAuditModule } from './modules/audit';
import { createGraphModule } from './modules/graph';
import { createAgentsModule } from './modules/agents';
import { describeAgent, isRunningAgent } from './modules/agents/agentStates';
import { createImagesModule } from './modules/images';
import { createScreenshotsModule } from './modules/screenshots';
import { createGitHubModule, type GitHubPanelState } from './modules/github';
import { createPluginsModule } from './modules/plugins';
import { OverseerPane, createOverseerModule } from './modules/overseer';
import { createTeamModule } from './modules/team';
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

export function robotPaneId(workspaceId: string, robotId: string): string {
  return `robot:${workspaceId}:${robotId}`;
}

export const App: React.FC = () => {
  const api = useModuleApi();
  const emptyFolders = useMemo<string[]>(() => [], []);
  const ws = useWorkspace<WorkspacePane>();

  const [homeDir, setHomeDir] = useState('');
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const workspacesRef = useRef<WorkspaceInfo[]>([]);
  workspacesRef.current = workspaces;
  const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<string[]>([]);
  const [workspaceForm, setWorkspaceForm] = useState<{ id?: string; name: string } | null>(null);
  const [robotForm, setRobotForm] = useState<{ workspaceId: string; robotId: string; name: string } | null>(null);
  const [attachConflict, setAttachConflict] = useState<{ workspaceId: string; conflicts: AttachConflict[] } | null>(null);
  const [cloneModal, setCloneModal] = useState<{ workspace: WorkspaceInfo; url: string; folderName: string; busy: boolean; error: string } | null>(null);
  const [manageWorkspacesOpen, setManageWorkspacesOpen] = useState(false);

  const updateWorkspaces = useCallback(async (action: WorkspaceAction): Promise<WorkspaceResult | null> => {
    try {
      const res = await api.host.updateWorkspaces(action);
      setWorkspaces(res.workspaces);
      if (action.type === 'attach' && res.conflicts?.length) {
        setAttachConflict({ workspaceId: action.id, conflicts: res.conflicts });
      } else if (res.notice) {
        window.alert(res.notice);
      }
      return res;
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [api]);
  const pinned = useMemo(() => workspaces.filter(w => w.pinnedAt !== null), [workspaces]);
  const pinnedRoots = useMemo(() => [...new Set(pinned.flatMap(w =>
    w.resources.filter(r => r.kind === 'folder').map(r => r.path)))], [pinned]);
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
  const projectsRef = useRef<ProjectFolder[]>([]);
  projectsRef.current = pinned.flatMap(w =>
    w.resources.map(r => ({ path: normalizePath(r.path), root: w.id }))
  );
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
        getWorkspaceName: (id) => workspacesRef.current.find((w) => w.id === id)?.name,
      }),
      createOverseerModule(
        ws.controller,
        () => projectsRef.current,
        (id) => workspacesRef.current.find((w) => w.id === id)?.name
      ),
      createTeamModule(ws.controller),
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
      setAgentRoles(settings.agentRoles);
      setSidePanelWidth(settings.sidePanelWidth ?? 340);
      setCollapsedWorkspaces(settings.collapsedWorkspaces ?? []);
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

  useEffect(() => {
    const reload = () => void updateWorkspaces({ type: 'list' });
    reload();
    const renamed = api.events.on('fs:renamed', reload);
    const trashed = api.events.on('fs:trashed', reload);
    return () => { renamed(); trashed(); };
  }, [api, updateWorkspaces]);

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

  const handlePinRoot = () => setWorkspaceForm({ name: '' });

  const handleToggleWorkspaceOpen = useCallback(
    (id: string) => {
      setCollapsedWorkspaces((prev) => {
        const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
        api.host.settings.save({ collapsedWorkspaces: next });
        return next;
      });
    },
    [api]
  );

  const openRobotChat = useCallback(
    (workspace: WorkspaceInfo, robot: Robot) => {
      const paneId = robotPaneId(workspace.id, robot.id);
      if (ws.panesRef.current.some((p) => p.id === paneId)) {
        setOverseerOpen(false);
        ws.focusExistingPane(paneId);
        return;
      }
      setOverseerOpen(false);
      api.commands.execute<LaunchAgentPayload>('agent:launch', {
        id: paneId,
        path: workspace.dir,
        cliKind: overseerCli,
        label: robot.name,
        workspaceId: workspace.id,
        robotId: robot.id,
        isOverseer: true,
        viewMode: 'chat',
      });
    },
    [api, overseerCli, ws]
  );

  const handleAddRobot = useCallback(
    async (workspace: WorkspaceInfo) => {
      const res = await updateWorkspaces({ type: 'addRobot', id: workspace.id });
      if (!res?.robot) return;
      const updated = res.workspaces.find((w) => w.id === workspace.id) ?? workspace;
      openRobotChat(updated, res.robot);
    },
    [updateWorkspaces, openRobotChat]
  );

  const handleRenameRobot = useCallback(
    async (workspaceId: string, robotId: string, name: string) => {
      const res = await updateWorkspaces({ type: 'renameRobot', id: workspaceId, robotId, name });
      if (!res) return;
      const paneId = robotPaneId(workspaceId, robotId);
      const trimmed = name.trim();
      if (trimmed) {
        ws.setPanes((prev) =>
          prev.map((p) => (p.id === paneId ? { ...p, label: trimmed } : p))
        );
      }
    },
    [updateWorkspaces, ws]
  );

  const handleRemoveRobot = useCallback(
    async (workspaceId: string, robotId: string) => {
      const res = await updateWorkspaces({ type: 'removeRobot', id: workspaceId, robotId });
      if (!res) return;
      const paneId = robotPaneId(workspaceId, robotId);
      if (ws.panesRef.current.some((p) => p.id === paneId)) {
        ws.handleClose(paneId);
      }
    },
    [updateWorkspaces, ws]
  );

  const handleCloneIntoWorkspace = useCallback(
    async (workspace: WorkspaceInfo, url: string, folderName: string) => {
      const clonesDir = `${workspace.dir}/clones`;
      const res = await api.host.git.clone({
        url: url.trim(),
        parentDir: clonesDir,
        folderName: folderName.trim(),
      });
      if (!res.ok) throw new Error(res.error || 'Failed to clone repository.');
      await updateWorkspaces({ type: 'attach', id: workspace.id, paths: [clonesDir] });
      api.events.emit('fs:refresh');
    },
    [api, updateWorkspaces]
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

  return (
    <div
      className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}${workspaceBgImage ? ' has-workspace-bg' : ''}`}
      style={
        workspaceBgImage
          ? ({ ['--workspace-bg-image' as string]: `url("${workspaceBgImage}")` } as React.CSSProperties)
          : undefined
      }
    >
      {workspaceForm && (
        <div className="modal-backdrop" onMouseDown={() => setWorkspaceForm(null)}>
          <form className="modal-card" role="dialog" aria-label="Workspace name"
            onMouseDown={e => e.stopPropagation()}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setWorkspaceForm(null); }}
            onSubmit={e => {
              e.preventDefault();
              const { id, name } = workspaceForm;
              if (!name.trim()) return;
              void updateWorkspaces(id ? { type: 'rename', id, name } : { type: 'create', name });
              setWorkspaceForm(null);
              if (!id && sidebarCollapsed) handleToggleSidebar();
            }}>
            <h3 className="modal-title">{workspaceForm.id ? 'Rename workspace' : 'New workspace'}</h3>
            <input className="modal-input" autoFocus maxLength={100} aria-label="Name" placeholder="Workspace name"
              value={workspaceForm.name} onChange={e => setWorkspaceForm({ ...workspaceForm, name: e.target.value })} />
            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={() => setWorkspaceForm(null)}>Cancel</button>
              <button className="primary-btn" disabled={!workspaceForm.name.trim()}>{workspaceForm.id ? 'Rename' : 'Create'}</button>
            </div>
          </form>
        </div>
      )}
      {robotForm && (
        <div className="modal-backdrop" onMouseDown={() => setRobotForm(null)}>
          <form className="modal-card" role="dialog" aria-label="Rename robot"
            onMouseDown={e => e.stopPropagation()}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setRobotForm(null); }}
            onSubmit={e => {
              e.preventDefault();
              if (!robotForm.name.trim()) return;
              void handleRenameRobot(robotForm.workspaceId, robotForm.robotId, robotForm.name);
              setRobotForm(null);
            }}>
            <h3 className="modal-title">Rename robot</h3>
            <input className="modal-input" autoFocus maxLength={100} aria-label="Robot name" placeholder="Robot name"
              value={robotForm.name} onChange={e => setRobotForm({ ...robotForm, name: e.target.value })} />
            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={() => setRobotForm(null)}>Cancel</button>
              <button className="primary-btn" disabled={!robotForm.name.trim()}>Rename</button>
            </div>
          </form>
        </div>
      )}
      {attachConflict && (
        <ConfirmModal
          title="Replace attached subfolders?"
          confirmLabel="Replace"
          cancelLabel="Don't attach"
          focusCancel
          message={attachConflict.conflicts
            .map(c => `${basename(c.path)} contains ${c.replaces.map(basename).join(', ')}, which ${c.replaces.length === 1 ? 'is' : 'are'} already attached. Replace ${c.replaces.length === 1 ? 'it' : 'them'} with ${basename(c.path)}?`)
            .join('\n')}
          onCancel={() => setAttachConflict(null)}
          onConfirm={() => {
            const { workspaceId, conflicts } = attachConflict;
            setAttachConflict(null);
            void updateWorkspaces({
              type: 'attach',
              id: workspaceId,
              paths: conflicts.map(c => c.path),
              replace: true,
            });
          }}
        />
      )}
      {cloneModal && (
        <div className="modal-backdrop" onMouseDown={() => { if (!cloneModal.busy) setCloneModal(null); }}>
          <form className="modal-card" role="dialog" aria-label="Clone repository"
            onMouseDown={e => e.stopPropagation()}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape' && !cloneModal.busy) setCloneModal(null); }}
            onSubmit={async e => {
              e.preventDefault();
              if (!cloneModal.url.trim() || cloneModal.busy) return;
              setCloneModal(prev => prev ? { ...prev, busy: true, error: '' } : null);
              try {
                await handleCloneIntoWorkspace(cloneModal.workspace, cloneModal.url, cloneModal.folderName);
                setCloneModal(null);
              } catch (err) {
                setCloneModal(prev => prev ? { ...prev, busy: false, error: err instanceof Error ? err.message : String(err) } : null);
              }
            }}>
            <h3 className="modal-title">Clone repository into {cloneModal.workspace.name}</h3>
            <p className="modal-hint">Clones into this workspace&apos;s clones/ folder and attaches it automatically.</p>
            <input className="modal-input" autoFocus aria-label="Repository URL" placeholder="https://github.com/owner/repo.git"
              disabled={cloneModal.busy}
              value={cloneModal.url} onChange={e => setCloneModal({ ...cloneModal, url: e.target.value })} />
            <input className="modal-input" aria-label="Folder name (optional)" placeholder="Folder name (optional)"
              disabled={cloneModal.busy}
              value={cloneModal.folderName} onChange={e => setCloneModal({ ...cloneModal, folderName: e.target.value })} />
            {cloneModal.error && <p className="modal-error">{cloneModal.error}</p>}
            <div className="modal-actions">
              <button type="button" className="secondary-btn" disabled={cloneModal.busy} onClick={() => setCloneModal(null)}>Cancel</button>
              <button className="primary-btn" disabled={!cloneModal.url.trim() || cloneModal.busy}>
                {cloneModal.busy ? 'Cloning…' : 'Clone'}
              </button>
            </div>
          </form>
        </div>
      )}
      {manageWorkspacesOpen && (
        <div className="modal-backdrop" onMouseDown={() => setManageWorkspacesOpen(false)}>
          <div className="modal-card manage-workspaces-modal" role="dialog" aria-label="Manage workspaces"
            onMouseDown={e => e.stopPropagation()}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setManageWorkspacesOpen(false); }}>
            <h3 className="modal-title">Manage workspaces</h3>
            <div className="manage-workspaces-list">
              {workspaces.length === 0 ? (
                <p className="modal-hint">No workspaces yet.</p>
              ) : workspaces.map(w => (
                <div key={w.id} className="manage-workspace-row">
                  <div className="manage-workspace-info">
                    <span className="manage-workspace-name">{w.name}</span>
                    <span className="manage-workspace-meta">
                      {w.pinnedAt !== null ? 'Pinned' : 'Unpinned'} · {w.resources.length} {w.resources.length === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                  <div className="manage-workspace-actions">
                    <button type="button" className="secondary-btn" onClick={() => void updateWorkspaces({ type: w.pinnedAt !== null ? 'unpin' : 'pin', id: w.id })}>
                      {w.pinnedAt !== null ? 'Unpin' : 'Pin'}
                    </button>
                    <button type="button" className="secondary-btn" onClick={() => { setManageWorkspacesOpen(false); setWorkspaceForm({ id: w.id, name: w.name }); }}>
                      Rename
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={() => { setManageWorkspacesOpen(false); setWorkspaceForm({ name: '' }); }}>
                Create Workspace
              </button>
              <button type="button" className="primary-btn" onClick={() => setManageWorkspacesOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
      {!sidebarCollapsed && (
        <Sidebar
          width={sidebarWidth}
          pinnedRoots={pinnedRoots}
          showHiddenFiles={showHiddenFiles}
          activeTerminalScope={activeTerminalScope}
          sessions={sessions}
          workspaces={workspaces}
          collapsedWorkspaces={collapsedWorkspaces}
          onToggleWorkspaceOpen={handleToggleWorkspaceOpen}
          onWorkspace={updateWorkspaces}
          onRenameWorkspace={(id, name) => setWorkspaceForm({ id, name })}
          onCloneRepository={(workspace) => setCloneModal({ workspace, url: '', folderName: '', busy: false, error: '' })}
          onManageWorkspaces={() => setManageWorkspacesOpen(true)}
          onAddRobot={(workspace) => void handleAddRobot(workspace)}
          onOpenRobot={openRobotChat}
          onRenameRobot={(workspaceId, robot) => setRobotForm({ workspaceId, robotId: robot.id, name: robot.name })}
          onRemoveRobot={(workspaceId, robotId) => void handleRemoveRobot(workspaceId, robotId)}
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
                hasPinnedRoots={pinned.length > 0}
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
              attachedFolders={emptyFolders}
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
