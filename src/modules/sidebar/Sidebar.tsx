import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Folder,
  FolderPlus,
  File,
  FilePlus,
  Plus,
  Minus,
  Ellipsis,
  Eye,
  EyeOff,
  RefreshCw,
  Trash2,
  ExternalLink,
  Copy,
  FileDiff,
  Pencil,
  PanelLeftClose,
  Workflow,
  Bot,
  Play,
  RotateCcw,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Layers,
  ChevronRight,
  Unlink,
  Crown,
  BookOpen,
  Settings,
  GitBranch,
  FileText,
  Route,
  History,
} from 'lucide-react';
import { ConfirmModal } from '../../components/ConfirmModal';
import { useModuleApi } from '../../core';
import {
  ActiveTerminalScope,
  Robot,
  WorkspaceAction,
  WorkspaceInfo,
  CliKind,
  DevServerCommandConfig,
  DevServerInfo,
  DirEntry,
  GitChangedFile,
  TerminalSession,
  CLI_PRESETS,
} from '../../types';
import { describeAgent, describeStep, isRunningAgent, type AgentActivity } from '../agents/agentStates';
import { collapsedActivity, dotsOnRow, subagentDots, type SubagentDot } from './subagentDots';
import { useSteadyActivity } from '../agents/useSteadyActivity';
import { CliIcon } from '../../components/CliIcons';
import { UsageBar } from './UsageBar';
import { basename, dirname } from '../../paths';
import { useScrollHover } from '../../hooks/useScrollHover';

interface SidebarProps {
  width: number;
  pinnedRoots: string[];
  showHiddenFiles: boolean;
  activeTerminalScope: ActiveTerminalScope | null;
  /** Every terminal and agent, oldest first. */
  sessions: TerminalSession[];
  workspaces: WorkspaceInfo[];
  collapsedWorkspaces: string[];
  onToggleWorkspaceOpen: (id: string) => void;
  onWorkspace: (action: WorkspaceAction) => void;
  onRenameWorkspace: (id: string, name: string) => void;
  onCloneRepository: (workspace: WorkspaceInfo) => void;
  onManageWorkspaces: () => void;
  onAddRobot: (workspace: WorkspaceInfo) => void;
  onOpenRobot: (workspace: WorkspaceInfo, robot: Robot) => void;
  onRenameRobot: (workspaceId: string, robot: Robot) => void;
  onRemoveRobot: (workspaceId: string, robotId: string) => void;
  onOpenSession: (id: string) => void;
  overseerName: string;
  overseerIcon?: string;
  overseerOpen: boolean;
  devServers: DevServerInfo[];
  devServerCommands: Record<string, DevServerCommandConfig>;
  onWidthChange: (nextWidth: number) => void;
  onWidthCommit: (finalWidth: number) => void;
  onPinRoot: () => void;
  onToggleHidden: () => void;
  onOpenCustomCmd: (targetPath: string, opts?: { isFile?: boolean }) => void;
  onOpenNewFolder: (parentDir: string) => void;
  onCollapse: () => void;
  onToggleOverseer: () => void;
  onStartDevServer: (rootPath: string) => void;
  onOpenDevServerUrl: (url: string) => void;
  onRedetectDevServer: (rootPath: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  path: string;
  isDirectory: boolean;
  isRoot: boolean;
  isEmptySpace?: boolean;
  /** Workspace ID for a top-level resource. */
  attachedTo?: string;
  /** Workspace ID this row sits inside (for agent tab routing). */
  workspaceId?: string;
  /** When false (e.g. Memory Bank), normal agent launchers are hidden. */
  noLaunch?: boolean;
}

type AgentCli = 'agy' | 'claude' | 'codex';
const AGENT_CLIS: AgentCli[] = ['agy', 'claude', 'codex'];
const isAgentCli = (kind: CliKind): kind is AgentCli => AGENT_CLIS.includes(kind as AgentCli);

interface InlineCreateState {
  parentPath: string;
  kind: 'file' | 'folder';
  value: string;
}

interface InlineRenameState {
  targetPath: string;
  parentPath: string;
  value: string;
}

interface FileGitMeta {
  repoRoot: string;
  file: GitChangedFile;
}


function normalizePath(p: string): string {
  if (p === '/') return '/';
  return p.replace(/\/+$/, '');
}

function ipcErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  // Strip Electron's "Error invoking remote method 'x': Error: " prefix.
  const cleaned = raw.replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
  return cleaned || fallback;
}

function statusDotColor(status: GitChangedFile['status']): string {
  if (status === 'A' || status === '?') return '#4ade80';
  if (status === 'D') return '#f87171';
  return '#fbbf24';
}

function fileTextColor(status: GitChangedFile['status']): string {
  if (status === 'A' || status === '?') return '#86efac';
  if (status === 'D') return '#fca5a5';
  return '#fde68a';
}

const ClosedFolderIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
    <path
      d="M1.75 3.5C1.75 2.81 2.31 2.25 3 2.25H6.15C6.55 2.25 6.92 2.44 7.16 2.76L7.9 3.75H13C13.69 3.75 14.25 4.31 14.25 5V12.25C14.25 12.94 13.69 13.5 13 13.5H3C2.31 13.5 1.75 12.94 1.75 12.25V3.5Z"
      fill={color}
    />
  </svg>
);

const OpenFolderIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
    <path
      d="M2 12.2V3.5C2 2.81 2.56 2.25 3.25 2.25H5.7C6.08 2.25 6.44 2.42 6.68 2.72L7.32 3.5H11.9C12.59 3.5 13.15 4.06 13.15 4.75V6.75"
      stroke={color}
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M2.25 12.75L3.65 7.55C3.83 6.89 4.43 6.42 5.12 6.42H13.35C14.12 6.42 14.68 7.15 14.48 7.89L13.32 12.22C13.14 12.88 12.54 13.35 11.85 13.35H3.15C2.52 13.35 2.09 13.36 2.25 12.75Z"
      fill={color}
    />
  </svg>
);

const NO_ACTIVITY: AgentActivity = { state: null, label: '', task: null, step: null, subagents: [] };

const SessionRow: React.FC<{
  session: TerminalSession;
  depth: number;
  onOpen: (id: string) => void;
}> = ({ session, depth, onOpen }) => {
  const agent = useSteadyActivity(isRunningAgent(session) ? describeAgent(session) : NO_ACTIVITY);
  const kind = session.cliKind;
  return (
    <button
      type="button"
      className="tree-session"
      style={{ paddingLeft: 8 + depth * 14 }}
      data-state={agent.state ?? undefined}
      onClick={() => onOpen(session.id)}
      onContextMenu={(e) => e.stopPropagation()}
      title={[`Go to ${session.label}`, agent.task, agent.step].filter(Boolean).join('\n')}
    >
      <span className="tree-session-icon" style={{ color: session.color ?? CLI_PRESETS[kind].accent }}>
        <CliIcon kind={kind} size={12} />
      </span>
      <span className="tree-session-name">{session.label}</span>
      <span className="tree-session-state">
        {agent.label || (session.status === 'running' ? 'Open' : 'Exited')}
      </span>
      <ArrowUpRight size={12} className="tree-session-go" />
    </button>
  );
};

export const Sidebar: React.FC<SidebarProps> = ({
  width,
  pinnedRoots,
  showHiddenFiles,
  activeTerminalScope,
  sessions,
  workspaces,
  collapsedWorkspaces,
  onToggleWorkspaceOpen,
  onWorkspace,
  onRenameWorkspace,
  onCloneRepository,
  onManageWorkspaces,
  onAddRobot,
  onOpenRobot,
  onRenameRobot,
  onRemoveRobot,
  onOpenSession,
  overseerName,
  overseerIcon,
  overseerOpen,
  devServers,
  devServerCommands,
  onWidthChange,
  onWidthCommit,
  onPinRoot,
  onToggleHidden,
  onOpenCustomCmd,
  onOpenNewFolder,
  onCollapse,
  onToggleOverseer,
  onStartDevServer,
  onOpenDevServerUrl,
  onRedetectDevServer,
}) => {
  const api = useModuleApi();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, DirEntry[]>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineCreate, setInlineCreate] = useState<InlineCreateState | null>(null);
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null);
  const [picker, setPicker] = useState(false);
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState<{ item: WorkspaceInfo; x: number; y: number } | null>(null);
  const [robotMenu, setRobotMenu] = useState<{ workspaceId: string; robot: Robot; x: number; y: number } | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceInfo | null>(null);
  const openMenu = (e: React.MouseEvent, item: WorkspaceInfo) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setRobotMenu(null);
    setMenu({ item, x: e.clientX, y: e.clientY });
  };
  const openRobotMenu = (e: React.MouseEvent, workspaceId: string, robot: Robot) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu(null);
    setMenu(null);
    setRobotMenu({ workspaceId, robot, x: e.clientX, y: e.clientY });
  };
  const pinned = workspaces.filter(w => w.pinnedAt !== null);
  const available = workspaces.filter(w => w.pinnedAt === null && w.name.toLowerCase().includes(search.toLowerCase()));
  const openRobotPaneIds = useMemo(
    () => new Set(sessions.filter(s => s.status === 'running' && s.robotId).map(s => s.id)),
    [sessions]
  );
  const [draggingResize, setDraggingResize] = useState(false);

  const [fileGitMap, setFileGitMap] = useState<Map<string, FileGitMeta>>(() => new Map());
  const [dirGitMap, setDirGitMap] = useState<Map<string, GitChangedFile['status']>>(() => new Map());
  // Only the newest git-status request may update the maps (avoids skipped or stale loads).
  const gitSeqRef = useRef(0);
  const lastHoverRefreshRef = useRef(0);
  const treeRef = useRef<HTMLDivElement | null>(null);

  useScrollHover(treeRef, '.tree-row:not(.inline-create-row):not(:has(.tree-inline-input))');

  const onLaunchCli = (
    targetPath: string,
    cliKind: CliKind,
    opts?: { isFile?: boolean; workspaceId?: string }
  ) => {
    if (isAgentCli(cliKind)) {
      api.commands.execute('agent:launch', { path: targetPath, cliKind, ...opts });
    } else {
      api.commands.execute(
        'terminal:launch',
        opts?.isFile
          ? { cwd: dirname(targetPath), cliKind, initialFile: targetPath }
          : { cwd: targetPath, cliKind }
      );
    }
  };

  const onOpenFile = (filePath: string) => api.files.open(filePath);
  const onOpenDiff = (repoRoot: string, file: GitChangedFile) =>
    api.commands.execute('diff:open', { repoRoot, file });
  const onPathRenamed = (oldPath: string, newPath: string) =>
    api.events.emit('fs:renamed', { oldPath, newPath });
  const onPathTrashed = (path: string) => api.events.emit('fs:trashed', { path });
  const onAddContextPath = (sessionId: string, targetPath: string, isDirectory: boolean) =>
    api.commands.execute('terminal:addContext', { sessionId, targetPath, isDirectory });
  const onRemoveContextPath = (sessionId: string, targetPath: string) =>
    api.commands.execute('terminal:removeContext', { sessionId, targetPath });

  const loadDir = useCallback(
    async (dirPath: string) => {
      const entries = await api.host.fs.readDir(dirPath, showHiddenFiles);
      setChildrenMap((prev) => ({ ...prev, [dirPath]: entries }));
    },
    [api, showHiddenFiles]
  );

  const allRoots = pinnedRoots;

  const dots = useMemo(() => subagentDots(sessions, allRoots.map(normalizePath)), [sessions, allRoots]);

  // A tool can report a directory, a deleted path, or an extensionless file.
  // Only check again when the set of paths changes, not on each streamed step.
  const pathsKey = JSON.stringify([...new Set(dots.filter(d => d.reportedPath).map(d => d.path))].sort());
  const [activeFiles, setActiveFiles] = useState<Set<string>>(new Set());
  useEffect(() => {
    const paths = new Set<string>(JSON.parse(pathsKey));
    let current = true;
    const folders = [...new Set([...paths].map(dirname))];
    void Promise.all(folders.map(folder => api.host.fs.readDir(folder, true).catch(() => [])))
      .then(groups => {
        if (!current) return;
        setActiveFiles(new Set(groups.flat().filter(e => !e.isDirectory && paths.has(e.path)).map(e => e.path)));
      });
    return () => { current = false; };
  }, [api, pathsKey]);

  const renderDots = (here: SubagentDot[]) => {
    if (here.length === 0) return null;
    return (
      <span className="tree-subagents">
        {here.map((d) => {
          const label = d.step ? `${d.name} · ${describeStep(d.step)}` : d.name;
          return (
            <button
              key={d.id}
              type="button"
              className="tree-subagent"
              style={{ color: d.color }}
              title={label}
              aria-label={`Subagent: ${label}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenSession(d.sessionId);
              }}
            />
          );
        })}
      </span>
    );
  };
  const visibleChildrenOf = (folder: string) =>
    (childrenMap[folder] ?? []).map(e => normalizePath(e.path));

  const activity = (path: string, open: boolean) => {
    const folder = normalizePath(path);
    if (!dots.length) return { dots: [], rows: [] };
    if (open) return { dots: dotsOnRow(dots, folder, visibleChildrenOf(path)), rows: [] };
    const [root, ...rows] = collapsedActivity(folder, dots, activeFiles);
    return { dots: root.dots, rows };
  };

  const expandActivity = (path: string, levels: number, project?: string) => {
    const dirs: Record<string, boolean> = {};
    for (let i = 0; i <= levels; i++) {
      dirs[path] = true;
      void loadDir(path);
      path = dirname(path);
    }
    if (project && collapsedWorkspaces.includes(project)) onToggleWorkspaceOpen(project);
    setExpanded(prev => ({ ...prev, ...dirs }));
  };

  const renderActivity = (branch: ReturnType<typeof activity>, depth: number, project?: string) =>
    branch.rows.map(row => (
      <div
        key={row.path}
        className={row.isDirectory ? 'tree-row' : 'tree-row file-row'}
        style={{ paddingLeft: 8 + (depth + row.depth) * 14 }}
        title={row.path}
        onClick={() => row.isDirectory ? expandActivity(row.path, row.depth, project) : onOpenFile(row.path)}
      >
        {renderDots(row.dots)}
        {row.isDirectory ? <OpenFolderIcon color="#d4d4dc" size={14} /> : <File size={12} />}
        <span className="tree-name">{basename(row.path)}</span>
      </div>
    ));

  const loadGitStatuses = useCallback(async () => {
    const seq = ++gitSeqRef.current;
    if (allRoots.length === 0) {
      setFileGitMap(new Map());
      setDirGitMap(new Map());
      return;
    }
    {
      const results = await Promise.all(
        allRoots.map((root) => api.host.git.getChanges(root).catch(() => null))
      );
      const nextFiles = new Map<string, FileGitMeta>();
      const nextDirs = new Map<string, GitChangedFile['status']>();

      for (const res of results) {
        if (!res || !res.ok || !res.repoRoot) continue;
        for (const f of res.files) {
          nextFiles.set(f.absPath, { repoRoot: res.repoRoot, file: f });

          // Propagate status dot up ancestor directories up to repoRoot
          let cur = f.absPath;
          while (true) {
            const parent = dirname(cur);
            if (parent === cur) break;
            cur = parent;
            const prev = nextDirs.get(cur);
            // Modified ('M') takes precedence over Added/Untracked ('A'/'?')
            if (!prev || (prev !== 'M' && f.status === 'M')) {
              nextDirs.set(cur, f.status === '?' ? 'A' : f.status);
            }
            if (cur === res.repoRoot) break;
          }
        }
      }
      if (seq !== gitSeqRef.current) return;
      setFileGitMap(nextFiles);
      setDirGitMap(nextDirs);
    }
  }, [api, allRoots]);

  useEffect(() => {
    const dirsToRefresh = new Set<string>();
    for (const [dir, isExp] of Object.entries(expanded)) {
      if (isExp) dirsToRefresh.add(dir);
    }
    dirsToRefresh.forEach((dir) => {
      loadDir(dir);
    });
    loadGitStatuses();
  }, [allRoots, showHiddenFiles, loadDir, loadGitStatuses]);

  useEffect(() => {
    if (!contextMenu && !picker && !menu && !robotMenu) return;
    const close = () => {
      setContextMenu(null);
      setMenu(null);
      setRobotMenu(null);
      setPicker(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu, menu, robotMenu, picker]);

  const toggleExpand = async (dirPath: string) => {
    const nextState = !expanded[dirPath];
    setExpanded((prev) => ({ ...prev, [dirPath]: nextState }));
    if (nextState) {
      await loadDir(dirPath);
    }
  };

  const handleRefreshAll = useCallback(() => {
    const dirs = new Set<string>();
    for (const [dir, isExp] of Object.entries(expanded)) {
      if (isExp) dirs.add(dir);
    }
    dirs.forEach((d) => loadDir(d));
    loadGitStatuses();
  }, [expanded, loadDir, loadGitStatuses]);

  // Watch .git directories for pinned roots so commits/pushes/checkouts refresh automatically
  useEffect(() => {
    void api.host.git.watchRoots(allRoots);
  }, [api, allRoots]);

  useEffect(() => {
    return () => {
      void api.host.git.watchRoots([]);
    };
  }, [api]);

  // Auto-refresh expanded folders & git dots when window regains focus, fs:refresh fires, or git state changes
  useEffect(() => {
    const onFocus = () => handleRefreshAll();
    window.addEventListener('focus', onFocus);
    const unsubRefresh = api.events.on('fs:refresh', handleRefreshAll);
    const unsubGit = api.host.git.onChanged(handleRefreshAll);
    return () => {
      window.removeEventListener('focus', onFocus);
      unsubRefresh();
      unsubGit();
    };
  }, [api, handleRefreshAll]);

  const commitInlineRename = async () => {
    if (!inlineRename) return;
    const { targetPath, parentPath, value } = inlineRename;
    const trimmed = value.trim();
    setInlineRename(null);
    if (!trimmed || trimmed === basename(targetPath)) return;
    try {
      const renamed = await api.host.fs.renamePath(targetPath, trimmed);
      onPathRenamed(targetPath, renamed.path);
      await loadDir(parentPath);
      loadGitStatuses();
    } catch (err) {
      console.error('Failed to rename:', err);
      window.alert(`Could not rename: ${ipcErrorMessage(err, 'Unknown error')}`);
    }
  };

  const handleTrash = async (targetPath: string) => {
    const parentPath = dirname(targetPath);
    try {
      await api.host.fs.trashPath(targetPath);
      onPathTrashed(targetPath);
      await loadDir(parentPath);
      loadGitStatuses();
    } catch (err) {
      console.error('Failed to trash:', err);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingResize(true);
    const startX = e.clientX;
    const startWidth = width;
    let latestWidth = startWidth;

    const onMove = (moveEvent: MouseEvent) => {
      latestWidth = Math.max(282, Math.min(520, startWidth + (moveEvent.clientX - startX)));
      onWidthChange(latestWidth);
    };

    const onUp = () => {
      setDraggingResize(false);
      onWidthCommit(latestWidth);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderFolderLaunchers = (targetPath: string, isDirectory = true, workspaceId?: string) => {
    const launchOpts = { ...(isDirectory ? {} : { isFile: true }), ...(workspaceId ? { workspaceId } : {}) };
    const scopeHint = isDirectory ? '' : ' for this file';
    return (
      <div className="folder-launchers" onClick={(e) => e.stopPropagation()}>
        <button
          className="cli-mini-btn agy"
          title={`Launch agy${scopeHint}`}
          onClick={() => onLaunchCli(targetPath, 'agy', launchOpts)}
        >
          <CliIcon kind="agy" size={13} />
        </button>
        <button
          className="cli-mini-btn claude"
          title={`Launch claude${scopeHint}`}
          onClick={() => onLaunchCli(targetPath, 'claude', launchOpts)}
        >
          <CliIcon kind="claude" size={13} />
        </button>
        <button
          className="cli-mini-btn codex"
          title={`Launch codex${scopeHint}`}
          onClick={() => onLaunchCli(targetPath, 'codex', launchOpts)}
        >
          <CliIcon kind="codex" size={13} />
        </button>
        <button
          className="cli-mini-btn shell"
          title={`Open terminal (zsh)${scopeHint}`}
          onClick={() => onLaunchCli(targetPath, 'shell', launchOpts)}
        >
          <CliIcon kind="shell" size={13} />
        </button>
        <button
          className="cli-mini-btn custom"
          title={`Custom command${scopeHint}`}
          onClick={() => onOpenCustomCmd(targetPath, launchOpts)}
        >
          <Ellipsis size={13} />
        </button>
      </div>
    );
  };

  const getPermittedRole = (targetPath: string): 'primary' | 'added' | null => {
    if (!activeTerminalScope) return null;
    const norm = normalizePath(targetPath);
    const idx = activeTerminalScope.permittedPaths.findIndex((item) => item.path === norm);
    if (idx === -1) return null;
    return idx === 0 ? 'primary' : 'added';
  };

  const isLockedPath = (targetPath: string): boolean => getPermittedRole(targetPath) !== null;

  const getAccentStyle = (baseStyle: React.CSSProperties): React.CSSProperties => {
    const accent = activeTerminalScope?.accent;
    if (!accent) return baseStyle;
    return {
      ...baseStyle,
      ['--cli-accent' as string]: accent,
    };
  };

  const renderContextToggle = (targetPath: string, isDirectory: boolean) => {
    if (!activeTerminalScope) return null;
    const permitted = isLockedPath(targetPath);
    const canRemove = !activeTerminalScope.removeBlocker;
    const name = basename(targetPath);
    if (permitted) {
      return (
        <button
          className={`context-toggle-btn remove${!canRemove ? ' disabled' : ''}`}
          disabled={!canRemove}
          style={getAccentStyle({})}
          title={
            canRemove
              ? `Remove "${name}" from ${activeTerminalScope.label} context`
              : activeTerminalScope.removeBlocker ?? undefined
          }
          onClick={(e) => {
            e.stopPropagation();
            if (canRemove) onRemoveContextPath(activeTerminalScope.sessionId, targetPath);
          }}
        >
          <Minus size={14} strokeWidth={3.4} />
        </button>
      );
    }
    return (
      <button
        className={`context-toggle-btn add${activeTerminalScope.addBlocker ? ' disabled' : ''}`}
        disabled={Boolean(activeTerminalScope.addBlocker)}
        style={getAccentStyle({})}
        title={activeTerminalScope.addBlocker ?? `Add "${name}" to ${activeTerminalScope.label} context`}
        onClick={(e) => {
          e.stopPropagation();
          onAddContextPath(activeTerminalScope.sessionId, targetPath, isDirectory);
        }}
      >
        <Plus size={14} strokeWidth={3.4} />
      </button>
    );
  };

  const renderLeadingIcon = (
    targetPath: string,
    isDirectory: boolean,
    icon: React.ReactNode,
    disableToggle = false
  ) => {
    const toggle = disableToggle ? null : renderContextToggle(targetPath, isDirectory);
    if (!toggle) {
      return <span className="tree-leading-icon">{icon}</span>;
    }
    return (
      <span className="tree-leading-slot">
        <span className="tree-leading-icon">{icon}</span>
        {toggle}
      </span>
    );
  };

  const startInlineCreate = async (parentPath: string, kind: 'file' | 'folder') => {
    if (!parentPath) return;
    setExpanded((prev) => ({ ...prev, [parentPath]: true }));
    await loadDir(parentPath);
    setInlineCreate({ parentPath, kind, value: '' });
  };

  const commitInlineCreate = async () => {
    if (!inlineCreate) return;
    const { parentPath, kind, value } = inlineCreate;
    const trimmed = value.trim();
    setInlineCreate(null);
    if (!trimmed) return;
    try {
      if (kind === 'folder') {
        await api.host.fs.createDir(parentPath, trimmed);
      } else {
        const created = await api.host.fs.createFile(parentPath, trimmed);
        onOpenFile(created.path);
      }
      await loadDir(parentPath);
      loadGitStatuses();
    } catch (err) {
      console.error('Failed to create item:', err);
    }
  };

  /**
   * The sessions on a folder or file. A closed folder also answers for everything inside it.
   * Sessions of a folder other than `rowPath`, the row they are listed under, get that folder's name above them.
   */
  const renderSessions = (
    targetPath: string,
    depth: number,
    includeInside: boolean,
    rowPath = targetPath
  ) => {
    const norm = normalizePath(targetPath);
    const row = normalizePath(rowPath);
    const own: TerminalSession[] = [];
    const byFolder = new Map<string, TerminalSession[]>();
    for (const p of sessions) {
      const scope = p.permittedPaths[0];
      if (!scope) continue;
      const isInside = includeInside && scope.path.startsWith(`${norm}/`);
      if (scope.path !== norm && !isInside) continue;
      const folder = scope.isDirectory ? scope.path : dirname(scope.path);
      if (scope.path === row || folder === row) own.push(p);
      else byFolder.set(folder, [...(byFolder.get(folder) ?? []), p]);
    }
    return (
      <>
        {renderSessionRows(own, depth)}
        {[...byFolder].map(([folder, inFolder]) => (
          <React.Fragment key={folder}>
            <div
              className="tree-session-folder"
              style={{ paddingLeft: 8 + depth * 14 }}
              title={folder}
              onContextMenu={(e) => e.stopPropagation()}
            >
              <ClosedFolderIcon color="#71717a" size={14} />
              <span className="tree-session-name">{basename(folder) || folder}</span>
            </div>
            {renderSessionRows(inFolder, depth + 1)}
          </React.Fragment>
        ))}
      </>
    );
  };

  const renderSessionRows = (shown: TerminalSession[], depth: number) =>
    shown.map((p) => <SessionRow key={p.id} session={p} depth={depth} onOpen={onOpenSession} />);

  const renderInlineCreateRow = (parentPath: string, depth: number) => {
    if (!inlineCreate || inlineCreate.parentPath !== parentPath) return null;
    const paddingLeft = 8 + depth * 14;
    return (
      <div className="tree-row inline-create-row" style={{ paddingLeft }}>
        {inlineCreate.kind === 'folder' ? (
          <ClosedFolderIcon color="#9a9aa8" size={14} />
        ) : (
          <File size={12} style={{ color: '#a1a1aa', flexShrink: 0 }} />
        )}
        <input
          className="tree-inline-input"
          autoFocus
          value={inlineCreate.value}
          placeholder={inlineCreate.kind === 'folder' ? 'folder-name' : 'filename.ts'}
          onChange={(e) =>
            setInlineCreate((prev) => (prev ? { ...prev, value: e.target.value } : null))
          }
          onBlur={commitInlineCreate}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitInlineCreate();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setInlineCreate(null);
            }
          }}
        />
      </div>
    );
  };

  const renderSubtree = (parentPath: string, depth: number, workspaceId?: string, noLaunch?: boolean) => {
    const content = (
      <>
        {renderInlineCreateRow(parentPath, depth)}
        {renderEntries(childrenMap[parentPath] || [], depth, undefined, workspaceId, noLaunch)}
      </>
    );
    const role = getPermittedRole(parentPath);
    if (role) {
      // Center the 6px bar under the parent folder's 14px icon:
      // parent paddingLeft = 8 + (depth - 1) * 14, icon center = 15 + (depth - 1) * 14
      const barLeft = 12 + (depth - 1) * 14;
      return (
        <div
          className={`cli-scope-group${role === 'added' ? ' cli-added' : ''}`}
          style={getAccentStyle({ ['--scope-bar-left' as string]: `${barLeft}px` })}
        >
          {content}
        </div>
      );
    }
    return content;
  };

  const renderEntries = (
    entries: DirEntry[],
    depth: number,
    attachedTo?: string,
    workspaceId?: string,
    noLaunch?: boolean
  ) =>
    entries.map((entry) => {
      const paddingLeft = 8 + depth * 14;
      const wsId = workspaceId ?? attachedTo;
      if (entry.isDirectory) {
        const isOpen = Boolean(expanded[entry.path]);
        const branch = activity(entry.path, isOpen);
        const dirStatus = dirGitMap.get(entry.path);
        const role = getPermittedRole(entry.path);
        const locked = role !== null;
        const row = (
          <div
            className={`tree-row${attachedTo ? ' root-row' : ''}${locked ? ' cli-locked' : ''}${role === 'added' ? ' cli-added' : ''}${locked && isOpen ? ' scope-open' : ''}`}
            style={
              locked
                ? getAccentStyle({ paddingLeft, ['--row-pad-left' as string]: `${paddingLeft}px` })
                : { paddingLeft, ['--row-pad-left' as string]: `${paddingLeft}px` }
            }
            onClick={() => toggleExpand(entry.path)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setContextMenu({
                x: e.clientX,
                y: e.clientY,
                path: entry.path,
                isDirectory: true,
                isRoot: Boolean(attachedTo),
                attachedTo,
                workspaceId: wsId,
                noLaunch,
              });
            }}
          >
            {renderDots(branch.dots)}
            {renderLeadingIcon(
              entry.path,
              true,
              isOpen ? (
                <OpenFolderIcon color="#d4d4dc" size={14} />
              ) : (
                <ClosedFolderIcon color="#71717a" size={14} />
              ),
              inlineRename?.targetPath === entry.path
            )}
            {inlineRename?.targetPath === entry.path ? (
              <input
                className="tree-inline-input"
                autoFocus
                value={inlineRename.value}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) =>
                  setInlineRename((prev) => (prev ? { ...prev, value: e.target.value } : null))
                }
                onBlur={commitInlineRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitInlineRename();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setInlineRename(null);
                  }
                }}
              />
            ) : (
              <span
                className="tree-name"
                style={dirStatus ? { color: fileTextColor(dirStatus) } : undefined}
                title={entry.path}
              >
                {entry.name}
              </span>
            )}
            {dirStatus && (
              <span
                className="tree-git-dot"
                style={{ background: statusDotColor(dirStatus) }}
                title={dirStatus === 'M' ? 'Contains modified files' : 'Contains new files'}
              />
            )}
            {!noLaunch && inlineRename?.targetPath !== entry.path && renderFolderLaunchers(entry.path, true, wsId)}
          </div>
        );
        if (locked && isOpen) {
          return (
            <div
              key={entry.path}
              className={`cli-scope-block${role === 'added' ? ' cli-added' : ''}`}
              style={getAccentStyle({})}
            >
              {row}
              {renderSessions(entry.path, depth + 1, false)}
              {renderSubtree(entry.path, depth + 1, wsId, noLaunch)}
            </div>
          );
        }
        return (
          <React.Fragment key={entry.path}>
            {row}
            {renderSessions(entry.path, depth + 1, !isOpen)}
            {isOpen ? renderSubtree(entry.path, depth + 1, wsId, noLaunch) : renderActivity(branch, depth, wsId)}
          </React.Fragment>
        );
      }

      const fileMeta = fileGitMap.get(entry.path);
      const fileRole = getPermittedRole(entry.path);
      const lockedFile = fileRole !== null;
      return (
        <React.Fragment key={entry.path}>
        <div
          className={`tree-row file-row${lockedFile ? ' cli-locked' : ''}${fileRole === 'added' ? ' cli-added' : ''}`}
          style={
            lockedFile
              ? getAccentStyle({ paddingLeft, ['--row-pad-left' as string]: `${paddingLeft}px` })
              : { paddingLeft, ['--row-pad-left' as string]: `${paddingLeft}px` }
          }
          onClick={() => onOpenFile(entry.path)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
              x: e.clientX,
              y: e.clientY,
              path: entry.path,
              isDirectory: false,
              isRoot: false,
              attachedTo,
              workspaceId: wsId,
              noLaunch,
            });
          }}
          title={`${entry.path} — click to open in editor`}
        >
          {renderDots(dots.filter(dot => dot.path === normalizePath(entry.path)))}
          {renderLeadingIcon(
            entry.path,
            false,
            <File
              size={12}
              style={{
                color: fileMeta ? statusDotColor(fileMeta.file.status) : '#52525b',
                flexShrink: 0,
              }}
            />,
            inlineRename?.targetPath === entry.path
          )}
          {inlineRename?.targetPath === entry.path ? (
            <input
              className="tree-inline-input"
              autoFocus
              value={inlineRename.value}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) =>
                setInlineRename((prev) => (prev ? { ...prev, value: e.target.value } : null))
              }
              onBlur={commitInlineRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitInlineRename();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setInlineRename(null);
                }
              }}
            />
          ) : (
            <span
              className="tree-name"
              style={fileMeta ? { color: fileTextColor(fileMeta.file.status), opacity: 1 } : undefined}
            >
              {entry.name}
            </span>
          )}
          {fileMeta && (
            <span
              className="tree-git-dot file-dot"
              style={{ background: statusDotColor(fileMeta.file.status) }}
              title={
                fileMeta.file.status === '?' || fileMeta.file.status === 'A'
                  ? 'New / Untracked'
                  : 'Modified'
              }
            />
          )}
          {!noLaunch && inlineRename?.targetPath !== entry.path && renderFolderLaunchers(entry.path, false, wsId)}
        </div>
          {renderSessions(entry.path, depth + 1, false)}
        </React.Fragment>
      );
    });

  const renderWorkspace = (item: WorkspaceInfo) => {
    const { id, name, resources, robots, dir } = item;
    const open = !collapsedWorkspaces.includes(id);
    const memoryDir = `${dir}/memory`;
    const memoryOpen = Boolean(expanded[memoryDir]);
    return (
      <section key={id} className="root-section">
        <div className="workspace-heading" onContextMenu={e => openMenu(e, item)}>
          <button className="workspace-name" aria-expanded={open} title={name}
            onClick={() => onToggleWorkspaceOpen(id)}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <Layers size={14} />
            <span className="tree-name">{name}</span>
          </button>
          {!open && renderDots(dots.filter(d =>
            resources.some(r => dotsOnRow([d], normalizePath(r.path), null).length > 0)))}
          <button className="icon-btn" title="Workspace options" onClick={e => openMenu(e, item)}>
            <Ellipsis size={15} />
          </button>
        </div>
        {open && (
          <>
            {robots.length === 0 ? (
              <button
                type="button"
                className="workspace-special-row workspace-add-robot"
                onClick={() => onAddRobot(item)}
              >
                <Crown size={13} />
                <span className="tree-name">Add Robot</span>
              </button>
            ) : (
              robots.map((robot) => {
                const isRunning = openRobotPaneIds.has(`robot:${id}:${robot.id}`);
                return (
                  <button
                    key={robot.id}
                    type="button"
                    className="workspace-special-row workspace-robot-row"
                    onClick={() => onOpenRobot(item, robot)}
                    onContextMenu={(e) => openRobotMenu(e, id, robot)}
                    title={`${robot.name} — click to open chat, right-click for options`}
                  >
                    <Crown size={13} />
                    <span className="tree-name">{robot.name}</span>
                    {isRunning && <span className="workspace-robot-dot" title="Running" />}
                  </button>
                );
              })
            )}

            <button
              type="button"
              className="workspace-special-row workspace-memory-row"
              aria-expanded={memoryOpen}
              onClick={() => void toggleExpand(memoryDir)}
              title="Memory Bank"
            >
              {memoryOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              <BookOpen size={13} />
              <span className="tree-name">Memory Bank</span>
            </button>
            {memoryOpen && renderSubtree(memoryDir, 2, id, true)}

            {resources.length > 0 ? (
              renderEntries(
                resources.map(r => ({
                  path: r.path,
                  name: basename(r.path) || r.path,
                  isDirectory: r.kind !== 'file',
                })),
                1,
                id,
                id
              )
            ) : (
              <button className="tree-attach" onClick={() => onWorkspace({ type: 'attach', id, pick: 'folder' })}>
                <Plus size={12} /> Attach folder
              </button>
            )}
          </>
        )}
      </section>
    );
  };

  const contextFileMeta = contextMenu && !contextMenu.isDirectory ? fileGitMap.get(contextMenu.path) : undefined;
  const contextRootServer =
    contextMenu && contextMenu.isRoot
      ? devServers.find((s) => normalizePath(s.projectRoot) === normalizePath(contextMenu.path))
      : undefined;
  const contextRootHasCachedCmd = Boolean(
    contextMenu &&
      contextMenu.isRoot &&
      (devServerCommands[contextMenu.path] || devServerCommands[normalizePath(contextMenu.path)])
  );
  const contextRootServerActive = Boolean(
    contextRootServer &&
      (contextRootServer.status === 'running' || contextRootServer.status === 'starting')
  );

  return (
    <aside
      className="sidebar"
      style={{ width }}
      onMouseEnter={() => {
        // Throttle: every hover would otherwise re-read all expanded folders and run git status.
        const now = Date.now();
        if (now - lastHoverRefreshRef.current < 5000) return;
        lastHoverRefreshRef.current = now;
        handleRefreshAll();
      }}
    >
      <div className="sidebar-titlebar">
        <div className="sidebar-brand-group">
          <span className="app-brand">JS Code</span>
          <div className="sidebar-toolbar">
            <button className="icon-btn" onClick={onCollapse} title="Hide sidebar">
              <PanelLeftClose size={18} />
            </button>
            <button className="icon-btn" onClick={onPinRoot} title="New workspace">
              <Plus size={18} />
            </button>
            <button
              className={`icon-btn${showHiddenFiles ? ' active' : ''}`}
              onClick={onToggleHidden}
              title={showHiddenFiles ? 'Hide dotfiles' : 'Show dotfiles'}
            >
              {showHiddenFiles ? <Eye size={18} /> : <EyeOff size={18} />}
            </button>
          </div>
        </div>
      </div>

      <div className="sidebar-overseer-section">
        <button
          type="button"
          className={`sidebar-overseer-btn${overseerOpen ? ' active' : ''}`}
          onClick={onToggleOverseer}
          title={`Toggle ${overseerName}`}
        >
          <span className="sidebar-overseer-icon">
            {overseerIcon ? (
              <img src={overseerIcon} alt="" className="sidebar-overseer-icon-img" />
            ) : (
              <Bot size={15} />
            )}
          </span>
          <span className="sidebar-overseer-name">{overseerName}</span>
        </button>
      </div>

      <div className="sidebar-section-header">
        <span className="sidebar-section-title">WORKSPACES</span>
        <button className="icon-btn" onClick={onPinRoot} title="Create workspace">
          <Plus size={14} />
        </button>
      </div>

      <div
        ref={treeRef}
        className="sidebar-tree"
        onContextMenu={(e) => {
          e.preventDefault();
          const defaultTarget =
            pinnedRoots.find((r) => expanded[r]) || pinnedRoots[0] || '';
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            path: defaultTarget,
            isDirectory: true,
            isRoot: false,
            isEmptySpace: true,
          });
        }}
      >
        {pinned.length ? pinned.map(renderWorkspace) : (
          <div className="sidebar-empty">
            <p>Group folders and files in a workspace.</p>
            <button className="primary-btn" onClick={onPinRoot}><Plus size={13} /> Create Workspace</button>
          </div>
        )}
      </div>

      <div className="workspace-switcher" onMouseDown={e => e.stopPropagation()}>
        {picker && (
          <div className="context-menu workspace-picker">
            <input className="modal-input" autoFocus type="search" aria-label="Search workspaces"
              placeholder="Search workspaces..." value={search} onChange={e => setSearch(e.target.value)} />
            {available.map(w => (
              <button className="context-menu-item" key={w.id} title={w.resources.map(r => r.path).join('\n')}
                onClick={() => { setPicker(false); onWorkspace({ type: 'pin', id: w.id }); }}>
                <Layers size={14} /><span className="tree-name">{w.name}</span>
              </button>
            ))}
            {!available.length && <div className="workspace-hint">{search ? 'No matches' : 'No unpinned workspaces'}</div>}
            <div className="context-menu-sep" />
            <button className="context-menu-item" onClick={() => { setPicker(false); onPinRoot(); }}>
              <Plus size={14} /> Create Workspace
            </button>
            <button className="context-menu-item" onClick={() => { setPicker(false); onManageWorkspaces(); }}>
              <Settings size={14} /> Manage Workspaces
            </button>
          </div>
        )}
        <button className="tree-inactive-toggle" aria-expanded={picker} onClick={() => {
          setContextMenu(null);
          setMenu(null);
          setRobotMenu(null);
          setSearch('');
          setPicker(!picker);
        }}>
          <Layers size={14} /> Open Workspace… <span><ChevronUp size={13} /></span>
        </button>
      </div>

      <div className="sidebar-agents-section">
        <div className="sidebar-section-header">
          <span className="sidebar-section-title">AGENTS</span>
        </div>
        <div className="workspace-hint">No active agents</div>
      </div>

      {menu && (
        <div
          className="context-menu"
          onMouseDown={e => e.stopPropagation()}
          onClick={() => setMenu(null)}
          ref={(el) => {
            if (!el) return;
            el.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - el.offsetWidth - 8))}px`;
            el.style.top = `${Math.max(0, Math.min(menu.y, window.innerHeight - el.offsetHeight - 8))}px`;
          }}
        >
          <button className="context-menu-item" onClick={() => onAddRobot(menu.item)}>
            <Crown size={13} /> Add Robot
          </button>
          <div className="context-menu-sep" />
          <button className="context-menu-item" onClick={() => onWorkspace({ type: 'attach', id: menu.item.id, pick: 'folder' })}>
            <FolderPlus size={13} /> Attach Folder
          </button>
          <button className="context-menu-item" onClick={() => onWorkspace({ type: 'attach', id: menu.item.id, pick: 'file' })}>
            <FilePlus size={13} /> Attach File
          </button>
          <button className="context-menu-item" onClick={() => onCloneRepository(menu.item)}>
            <GitBranch size={13} /> Clone Repository
          </button>
          <div className="context-menu-sep" />
          <button className="context-menu-item" onClick={() => onOpenFile(`${menu.item.dir}/instructions.md`)}>
            <FileText size={13} /> Workspace Instructions
          </button>
          <button className="context-menu-item" onClick={() => onOpenFile(`${menu.item.dir}/memory/INDEX.md`)}>
            <BookOpen size={13} /> Memory Bank
          </button>
          <button className="context-menu-item" disabled title="Coming soon">
            <Route size={13} /> Agent Routing
          </button>
          <button className="context-menu-item" disabled title="Coming soon">
            <History size={13} /> Chat History
          </button>
          <button className="context-menu-item" disabled title="Coming soon">
            <Settings size={13} /> Workspace Settings
          </button>
          <div className="context-menu-sep" />
          <button className="context-menu-item" onClick={() => onRenameWorkspace(menu.item.id, menu.item.name)}>
            <Pencil size={13} /> Rename
          </button>
          <button className="context-menu-item" onClick={() => onWorkspace({ type: 'unpin', id: menu.item.id })}>
            <Unlink size={13} /> Unpin Workspace
          </button>
          <button className="context-menu-item danger" onClick={() => setDeleting(menu.item)}>
            <Trash2 size={13} /> Delete Workspace
          </button>
        </div>
      )}

      {robotMenu && (
        <div
          className="context-menu"
          onMouseDown={e => e.stopPropagation()}
          onClick={() => setRobotMenu(null)}
          ref={(el) => {
            if (!el) return;
            el.style.left = `${Math.max(0, Math.min(robotMenu.x, window.innerWidth - el.offsetWidth - 8))}px`;
            el.style.top = `${Math.max(0, Math.min(robotMenu.y, window.innerHeight - el.offsetHeight - 8))}px`;
          }}
        >
          <button className="context-menu-item" onClick={() => onRenameRobot(robotMenu.workspaceId, robotMenu.robot)}>
            <Pencil size={13} /> Rename Robot
          </button>
          <button className="context-menu-item danger" onClick={() => onRemoveRobot(robotMenu.workspaceId, robotMenu.robot.id)}>
            <Trash2 size={13} /> Remove Robot
          </button>
        </div>
      )}

      {deleting && (
        <ConfirmModal title={`Delete “${deleting.name}”?`} focusCancel confirmLabel="Delete workspace"
          message="This archives the workspace folder in JS Code. Attached folders and files stay untouched where they are."
          onCancel={() => setDeleting(null)} onConfirm={() => {
            onWorkspace({ type: 'delete', id: deleting.id });
            setDeleting(null);
          }} />
      )}

      <UsageBar />

      <div
        className={`sidebar-resizer${draggingResize ? ' dragging' : ''}`}
        onMouseDown={startResize}
      />

      {contextMenu && (
        <div
          className="context-menu"
          // Its height depends on what was clicked, so place it once it is drawn.
          ref={(menu) => {
            if (!menu) return;
            menu.style.left = `${Math.max(0, Math.min(contextMenu.x, window.innerWidth - menu.offsetWidth - 8))}px`;
            menu.style.top = `${Math.max(0, Math.min(contextMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`;
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {!contextMenu.isEmptySpace && activeTerminalScope && (
            <>
              {isLockedPath(contextMenu.path) ? (
                <button
                  className="context-menu-item"
                  disabled={Boolean(activeTerminalScope.removeBlocker)}
                  title={activeTerminalScope.removeBlocker ?? undefined}
                  onClick={() => {
                    onRemoveContextPath(activeTerminalScope.sessionId, contextMenu.path);
                    setContextMenu(null);
                  }}
                >
                  <Minus size={12} style={{ color: '#a1a1aa' }} />
                  Remove from {activeTerminalScope.label} context
                </button>
              ) : (
                <button
                  className="context-menu-item"
                  disabled={Boolean(activeTerminalScope.addBlocker)}
                  title={activeTerminalScope.addBlocker ?? undefined}
                  onClick={() => {
                    onAddContextPath(
                      activeTerminalScope.sessionId,
                      contextMenu.path,
                      contextMenu.isDirectory
                    );
                    setContextMenu(null);
                  }}
                >
                  <Plus size={12} style={{ color: '#a1a1aa' }} />
                  Add to {activeTerminalScope.label} context
                </button>
              )}
              <div className="context-menu-sep" />
            </>
          )}
          {contextMenu.isEmptySpace ? (
            <>
              {contextMenu.path && (
                <>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      const target = contextMenu.path;
                      setContextMenu(null);
                      startInlineCreate(target, 'file');
                    }}
                  >
                    <FilePlus size={13} style={{ color: '#a1a1aa' }} />
                    New file...
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      const target = contextMenu.path;
                      setContextMenu(null);
                      startInlineCreate(target, 'folder');
                    }}
                  >
                    <FolderPlus size={13} style={{ color: '#a1a1aa' }} />
                    New folder...
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onOpenNewFolder(contextMenu.path);
                      setContextMenu(null);
                    }}
                  >
                    <Plus size={13} style={{ color: '#a1a1aa' }} />
                    Launch...
                  </button>
                  <div className="context-menu-sep" />
                </>
              )}
              <button
                className="context-menu-item"
                onClick={() => {
                  onPinRoot();
                  setContextMenu(null);
                }}
              >
                <Folder size={13} style={{ color: '#a1a1aa' }} />
                New workspace…
              </button>
              <button
                className="context-menu-item"
                onClick={() => {
                  handleRefreshAll();
                  setContextMenu(null);
                }}
              >
                <RefreshCw size={12} style={{ color: '#a1a1aa' }} />
                Refresh
              </button>
            </>
          ) : contextMenu.isDirectory ? (
            <>
              {contextMenu.isRoot && (
                <>
                  {contextRootServerActive && contextRootServer?.url ? (
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        onOpenDevServerUrl(contextRootServer.url!);
                        setContextMenu(null);
                      }}
                    >
                      <span className="context-server-dot running" />
                      Open Dev Server
                    </button>
                  ) : (
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        onStartDevServer(contextMenu.path);
                        setContextMenu(null);
                      }}
                    >
                      {contextRootServerActive ? (
                        <span className="context-server-dot starting" />
                      ) : (
                        <Play size={12} style={{ color: '#4ade80' }} />
                      )}
                      {contextRootServerActive ? 'Dev Server Starting...' : 'Start Dev Server'}
                    </button>
                  )}
                  {(contextRootHasCachedCmd || contextRootServer) && (
                    <button
                      className="context-menu-item"
                      onClick={() => {
                        onRedetectDevServer(contextMenu.path);
                        setContextMenu(null);
                      }}
                    >
                      <RotateCcw size={12} style={{ color: '#a1a1aa' }} />
                      Reset / Re-detect Dev Server
                    </button>
                  )}
                  <div className="context-menu-sep" />
                </>
              )}
              <button
                className="context-menu-item"
                onClick={() => {
                  api.commands.execute('graph:open', { rootDir: contextMenu.path });
                  setContextMenu(null);
                }}
              >
                <Workflow size={13} style={{ color: '#a1a1aa' }} />
                Open graph from this directory
              </button>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.path;
                  setContextMenu(null);
                  startInlineCreate(target, 'file');
                }}
              >
                <FilePlus size={13} style={{ color: '#a1a1aa' }} />
                New file...
              </button>
              <button
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.path;
                  setContextMenu(null);
                  startInlineCreate(target, 'folder');
                }}
              >
                <FolderPlus size={13} style={{ color: '#a1a1aa' }} />
                New folder...
              </button>
              {!contextMenu.noLaunch && (
                <>
                  <div className="context-menu-sep" />
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'agy', { workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#7aa2f7', display: 'inline-flex' }}>
                      <CliIcon kind="agy" size={13} />
                    </span>
                    Launch agy
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'claude', { workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#e08b58', display: 'inline-flex' }}>
                      <CliIcon kind="claude" size={13} />
                    </span>
                    Launch claude
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'codex', { workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#ffffff', display: 'inline-flex' }}>
                      <CliIcon kind="codex" size={13} />
                    </span>
                    Launch codex
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'shell', { workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#e2e8f0', display: 'inline-flex' }}>
                      <CliIcon kind="shell" size={13} />
                    </span>
                    Open terminal (zsh)
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onOpenCustomCmd(contextMenu.path);
                      setContextMenu(null);
                    }}
                  >
                    <Ellipsis size={13} style={{ color: '#c4b5fd' }} />
                    Custom command...
                  </button>
                  <div className="context-menu-sep" />
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onOpenNewFolder(contextMenu.path);
                      setContextMenu(null);
                    }}
                  >
                    <FolderPlus size={13} style={{ color: '#a1a1aa' }} />
                    Launch...
                  </button>
                </>
              )}
              <button
                className="context-menu-item"
                onClick={() => {
                  loadDir(contextMenu.path);
                  loadGitStatuses();
                  setContextMenu(null);
                }}
              >
                <RefreshCw size={12} style={{ color: '#a1a1aa' }} />
                Refresh
              </button>
            </>
          ) : (
            <>
              {!contextMenu.noLaunch && (
                <>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'agy', { isFile: true, workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#7aa2f7', display: 'inline-flex' }}>
                      <CliIcon kind="agy" size={13} />
                    </span>
                    Launch agy
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'claude', { isFile: true, workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#e08b58', display: 'inline-flex' }}>
                      <CliIcon kind="claude" size={13} />
                    </span>
                    Launch claude
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'codex', { isFile: true, workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#ffffff', display: 'inline-flex' }}>
                      <CliIcon kind="codex" size={13} />
                    </span>
                    Launch codex
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onLaunchCli(contextMenu.path, 'shell', { isFile: true, workspaceId: contextMenu.workspaceId });
                      setContextMenu(null);
                    }}
                  >
                    <span style={{ color: '#e2e8f0', display: 'inline-flex' }}>
                      <CliIcon kind="shell" size={13} />
                    </span>
                    Open terminal (zsh)
                  </button>
                  <button
                    className="context-menu-item"
                    onClick={() => {
                      onOpenCustomCmd(contextMenu.path, { isFile: true });
                      setContextMenu(null);
                    }}
                  >
                    <Ellipsis size={13} style={{ color: '#c4b5fd' }} />
                    Custom command...
                  </button>
                  <div className="context-menu-sep" />
                </>
              )}
              {contextFileMeta && (
                <button
                  className="context-menu-item"
                  onClick={() => {
                    onOpenDiff(contextFileMeta.repoRoot, contextFileMeta.file);
                    setContextMenu(null);
                  }}
                >
                  <FileDiff size={12} style={{ color: '#fbbf24' }} />
                  View git diff
                </button>
              )}
              <button
                className="context-menu-item"
                onClick={() => {
                  api.host.fs.openExternal(contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <ExternalLink size={12} style={{ color: '#a1a1aa' }} />
                Open in default app
              </button>
            </>
          )}

          {!contextMenu.isEmptySpace && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  api.host.fs.revealInFinder(contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <Folder size={12} style={{ color: '#a1a1aa' }} />
                Reveal in Finder
              </button>
              <button
                className="context-menu-item"
                onClick={() => {
                  api.host.clipboard.write(contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <Copy size={12} style={{ color: '#a1a1aa' }} />
                Copy path
              </button>
            </>
          )}

          {contextMenu.attachedTo && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  onWorkspace({ type: 'detach', id: contextMenu.attachedTo!, path: contextMenu.path });
                  setContextMenu(null);
                }}
              >
                <Unlink size={12} style={{ color: '#a1a1aa' }} />
                Detach from workspace
              </button>
            </>
          )}

          {!contextMenu.isEmptySpace && !contextMenu.isRoot && !contextMenu.attachedTo && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  const target = contextMenu.path;
                  const parentPath = dirname(target);
                  setContextMenu(null);
                  setInlineRename({
                    targetPath: target,
                    parentPath,
                    value: basename(target),
                  });
                }}
              >
                <Pencil size={12} style={{ color: '#a1a1aa' }} />
                Rename...
              </button>
              <button
                className="context-menu-item danger"
                onClick={() => {
                  const target = contextMenu.path;
                  setContextMenu(null);
                  handleTrash(target);
                }}
              >
                <Trash2 size={12} />
                Move to Trash
              </button>
            </>
          )}

        </div>
      )}
    </aside>
  );
};
