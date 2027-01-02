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
  ChevronRight,
  Unlink,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import {
  ActiveTerminalScope,
  CliKind,
  DevServerCommandConfig,
  DevServerInfo,
  DirEntry,
  GitChangedFile,
  TerminalSession,
  CLI_PRESETS,
  displayCliKind,
} from '../../types';
import { describeAgent, isRunningAgent } from '../agents/agentStates';
import { agentsOnScope } from '../terminal/launchPlan';
import { CliIcon } from '../../components/CliIcons';
import { UsageBar } from './UsageBar';
import { basename, dirname } from '../../paths';
import { IS_MAC } from '../../keybindings';
import { useScrollHover } from '../../hooks/useScrollHover';

interface SidebarProps {
  width: number;
  pinnedRoots: string[];
  showHiddenFiles: boolean;
  activeTerminalScope: ActiveTerminalScope | null;
  /** Every terminal and agent, oldest first. */
  sessions: TerminalSession[];
  inactiveRoots: string[];
  /** Extra folders of each pinned root. */
  attachedFolders: Record<string, string[]>;
  onSetRootActive: (rootPath: string, active: boolean) => void;
  /** Resolves to whether a folder was attached. */
  onAttachFolder: (rootPath: string) => Promise<boolean>;
  onDetachFolder: (rootPath: string, folder: string) => void;
  onOpenSession: (id: string) => void;
  overseerName: string;
  overseerIcon?: string;
  overseerOpen: boolean;
  devServers: DevServerInfo[];
  devServerCommands: Record<string, DevServerCommandConfig>;
  onWidthChange: (nextWidth: number) => void;
  onWidthCommit: (finalWidth: number) => void;
  onPinRoot: () => void;
  onUnpinRoot: (rootPath: string) => void;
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
  /** The pinned root this folder is attached to. */
  attachedTo?: string;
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

export const Sidebar: React.FC<SidebarProps> = ({
  width,
  pinnedRoots,
  showHiddenFiles,
  activeTerminalScope,
  sessions,
  inactiveRoots,
  attachedFolders,
  onSetRootActive,
  onAttachFolder,
  onDetachFolder,
  onOpenSession,
  overseerName,
  overseerIcon,
  overseerOpen,
  devServers,
  devServerCommands,
  onWidthChange,
  onWidthCommit,
  onPinRoot,
  onUnpinRoot,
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
  /** Projects with attached folders, which open and close apart from their root folder. */
  const [openProjects, setOpenProjects] = useState<Record<string, boolean>>({});
  const [showInactive, setShowInactive] = useState(false);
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
    opts?: { isFile?: boolean; fresh?: boolean }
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

  /** The CLIs a click would take the user back to, instead of starting a new session. */
  const openClisOn = (targetPath: string): AgentCli[] => {
    const open = agentsOnScope(sessions, normalizePath(targetPath)).filter(
      (p) => p.lineage.kind !== 'overseer'
    );
    return AGENT_CLIS.filter((cli) => open.some((p) => p.cliKind === cli));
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

  const allRoots = useMemo(
    () => [...new Set([...pinnedRoots, ...pinnedRoots.flatMap((root) => attachedFolders[root] ?? [])])],
    [pinnedRoots, attachedFolders]
  );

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
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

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

  const renderFolderLaunchers = (targetPath: string, isDirectory = true) => {
    const launchOpts = isDirectory ? undefined : { isFile: true };
    const scopeHint = isDirectory ? '' : ' for this file';
    const open = openClisOn(targetPath);
    const agentTitle = (cli: AgentCli) =>
      open.includes(cli)
        ? `Go to the open ${cli} session${scopeHint}. ${IS_MAC ? 'Option' : 'Alt'}-click starts a new one`
        : `Launch ${cli}${scopeHint}`;
    return (
      <div className="folder-launchers" onClick={(e) => e.stopPropagation()}>
        <button
          className="cli-mini-btn agy"
          title={agentTitle('agy')}
          onClick={(e) => onLaunchCli(targetPath, 'agy', { ...launchOpts, fresh: e.altKey })}
        >
          <CliIcon kind="agy" size={13} />
        </button>
        <button
          className="cli-mini-btn claude"
          title={agentTitle('claude')}
          onClick={(e) => onLaunchCli(targetPath, 'claude', { ...launchOpts, fresh: e.altKey })}
        >
          <CliIcon kind="claude" size={13} />
        </button>
        <button
          className="cli-mini-btn codex"
          title={agentTitle('codex')}
          onClick={(e) => onLaunchCli(targetPath, 'codex', { ...launchOpts, fresh: e.altKey })}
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

  /** The sessions on a folder or file. A closed folder also answers for everything inside it. */
  const renderSessions = (targetPath: string, depth: number, includeInside: boolean) => {
    const norm = normalizePath(targetPath);
    const shown = sessions.filter((p) => {
      const scope = p.permittedPaths[0]?.path;
      return scope === norm || (includeInside && scope?.startsWith(`${norm}/`));
    });
    return shown.map((p) => {
      const agent = isRunningAgent(p) ? describeAgent(p) : null;
      const kind = displayCliKind(p);
      const label = agent?.label || (p.status === 'running' ? 'Open' : 'Exited');
      return (
        <button
          key={p.id}
          type="button"
          className="tree-session"
          style={{ paddingLeft: 8 + depth * 14 }}
          data-state={agent?.state ?? undefined}
          onClick={() => onOpenSession(p.id)}
          onContextMenu={(e) => e.stopPropagation()}
          title={[`Go to ${p.label}`, agent?.task, agent?.step].filter(Boolean).join('\n')}
        >
          <span className="tree-session-icon" style={{ color: CLI_PRESETS[kind].accent }}>
            <CliIcon kind={kind} size={12} />
          </span>
          <span className="tree-session-name">{p.label}</span>
          <span className="tree-session-state">{label}</span>
          <ArrowUpRight size={12} className="tree-session-go" />
        </button>
      );
    });
  };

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

  const renderSubtree = (parentPath: string, depth: number) => {
    const content = (
      <>
        {renderInlineCreateRow(parentPath, depth)}
        {renderEntries(childrenMap[parentPath] || [], depth)}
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

  const renderEntries = (entries: DirEntry[], depth: number, attachedTo?: string) =>
    entries.map((entry) => {
      const paddingLeft = 8 + depth * 14;
      if (entry.isDirectory) {
        const isOpen = Boolean(expanded[entry.path]);
        const dirStatus = dirGitMap.get(entry.path);
        const role = getPermittedRole(entry.path);
        const locked = role !== null;
        const row = (
          <div
            className={`tree-row${locked ? ' cli-locked' : ''}${role === 'added' ? ' cli-added' : ''}${locked && isOpen ? ' scope-open' : ''}`}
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
                isRoot: entry.path === attachedTo,
                attachedTo: entry.path === attachedTo ? undefined : attachedTo,
              });
            }}
          >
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
            {inlineRename?.targetPath !== entry.path && renderFolderLaunchers(entry.path)}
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
              {renderSubtree(entry.path, depth + 1)}
            </div>
          );
        }
        return (
          <React.Fragment key={entry.path}>
            {row}
            {renderSessions(entry.path, depth + 1, !isOpen)}
            {isOpen && renderSubtree(entry.path, depth + 1)}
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
            });
          }}
          title={`${entry.path} — click to open in editor`}
        >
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
          {inlineRename?.targetPath !== entry.path && renderFolderLaunchers(entry.path, false)}
        </div>
          {renderSessions(entry.path, depth + 1, false)}
        </React.Fragment>
      );
    });

  const renderRoot = (rootPath: string) => {
    const attached = attachedFolders[rootPath] ?? [];
    // With attached folders, the project lists its root folder next to them.
    const isGroup = attached.length > 0;
    const isOpen = Boolean(isGroup ? openProjects[rootPath] : expanded[rootPath]);
    const rootStatus = dirGitMap.get(rootPath);
    const role = isGroup && isOpen ? null : getPermittedRole(rootPath);
    const locked = role !== null;
    const rootRow = (
      <div
        className={`tree-row root-row${isOpen ? ' is-open' : ''}${locked ? ' cli-locked' : ''}${role === 'added' ? ' cli-added' : ''}${locked && isOpen ? ' scope-open' : ''}`}
        style={
          locked
            ? getAccentStyle({ paddingLeft: 8, ['--row-pad-left' as string]: '8px' })
            : { paddingLeft: 8, ['--row-pad-left' as string]: '8px' }
        }
        onClick={() =>
          isGroup
            ? setOpenProjects((prev) => ({ ...prev, [rootPath]: !isOpen }))
            : toggleExpand(rootPath)
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            path: rootPath,
            isDirectory: true,
            isRoot: true,
          });
        }}
      >
        {renderLeadingIcon(
          rootPath,
          true,
          isOpen ? (
            <OpenFolderIcon color="#ffffff" size={14} />
          ) : (
            <ClosedFolderIcon color="#9a9aa8" size={14} />
          ),
          isGroup && isOpen
        )}
        <span className="tree-name" title={rootPath}>
          {basename(rootPath)}
        </span>
        {rootStatus && (
          <span
            className="tree-git-dot"
            style={{ background: statusDotColor(rootStatus) }}
            title={rootStatus === 'M' ? 'Contains modified files' : 'Contains new files'}
          />
        )}
        {!(isGroup && isOpen) && renderFolderLaunchers(rootPath)}
      </div>
    );
    const attachRow = isOpen && (
      <button
        type="button"
        className="tree-attach"
        onClick={() =>
          void onAttachFolder(rootPath).then((added) => {
            if (added) setOpenProjects((prev) => ({ ...prev, [rootPath]: true }));
          })
        }
      >
        <Plus size={12} />
        Attach folder
      </button>
    );
    return (
      <div className="root-section" key={rootPath}>
        {isGroup ? (
          <>
            {rootRow}
            {isOpen
              ? renderEntries(
                  [rootPath, ...attached].map((path) => ({
                    name: basename(path) || path,
                    path,
                    isDirectory: true,
                  })),
                  1,
                  rootPath
                )
              : [rootPath, ...attached].map((path) => (
                  <React.Fragment key={path}>{renderSessions(path, 1, true)}</React.Fragment>
                ))}
          </>
        ) : locked && isOpen ? (
          <div
            className={`cli-scope-block${role === 'added' ? ' cli-added' : ''}`}
            style={getAccentStyle({})}
          >
            {rootRow}
            {renderSessions(rootPath, 1, false)}
            {renderSubtree(rootPath, 1)}
          </div>
        ) : (
          <>
            {rootRow}
            {renderSessions(rootPath, 1, !isOpen)}
            {isOpen && renderSubtree(rootPath, 1)}
          </>
        )}
        {attachRow}
      </div>
    );
  };

  /** Launching goes back to an open session, so offer a new one next to it. */
  const renderNewSessionItems = (targetPath: string, isFile: boolean) =>
    openClisOn(targetPath).map((cli) => (
      <button
        key={cli}
        className="context-menu-item"
        onClick={() => {
          onLaunchCli(targetPath, cli, { isFile, fresh: true });
          setContextMenu(null);
        }}
      >
        <span style={{ color: CLI_PRESETS[cli].accent, display: 'inline-flex' }}>
          <CliIcon kind={cli} size={13} />
        </span>
        New {cli} session
      </button>
    ));

  const inactive = pinnedRoots.filter((r) => inactiveRoots.includes(r));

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
            <button className="icon-btn" onClick={onPinRoot} title="Pin folder">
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
        {pinnedRoots.length === 0 ? (
          <div className="sidebar-empty">
            <p>Pin a directory to browse folders and spin up CLIs.</p>
            <button className="primary-btn" onClick={onPinRoot}>
              <Plus size={13} /> Pin Folder
            </button>
          </div>
        ) : (
          <>
            {pinnedRoots.filter((r) => !inactiveRoots.includes(r)).map(renderRoot)}
            {inactive.length > 0 && (
              <>
                <button
                  type="button"
                  className="tree-inactive-toggle"
                  aria-expanded={showInactive}
                  onClick={() => setShowInactive((v) => !v)}
                >
                  {showInactive ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  Inactive projects
                  <span>{inactive.length}</span>
                </button>
                {showInactive && inactive.map(renderRoot)}
              </>
            )}
          </>
        )}
      </div>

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
                Pin folder...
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
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  onLaunchCli(contextMenu.path, 'agy');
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
                  onLaunchCli(contextMenu.path, 'claude');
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
                  onLaunchCli(contextMenu.path, 'codex');
                  setContextMenu(null);
                }}
              >
                <span style={{ color: '#ffffff', display: 'inline-flex' }}>
                  <CliIcon kind="codex" size={13} />
                </span>
                Launch codex
              </button>
              {renderNewSessionItems(contextMenu.path, false)}
              <button
                className="context-menu-item"
                onClick={() => {
                  onLaunchCli(contextMenu.path, 'shell');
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
              <button
                className="context-menu-item"
                onClick={() => {
                  onLaunchCli(contextMenu.path, 'agy', { isFile: true });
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
                  onLaunchCli(contextMenu.path, 'claude', { isFile: true });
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
                  onLaunchCli(contextMenu.path, 'codex', { isFile: true });
                  setContextMenu(null);
                }}
              >
                <span style={{ color: '#ffffff', display: 'inline-flex' }}>
                  <CliIcon kind="codex" size={13} />
                </span>
                Launch codex
              </button>
              {renderNewSessionItems(contextMenu.path, true)}
              <button
                className="context-menu-item"
                onClick={() => {
                  onLaunchCli(contextMenu.path, 'shell', { isFile: true });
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
                  onDetachFolder(contextMenu.attachedTo!, contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <Unlink size={12} style={{ color: '#a1a1aa' }} />
                Detach from {basename(contextMenu.attachedTo)}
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

          {contextMenu.isRoot && (
            <>
              <div className="context-menu-sep" />
              <button
                className="context-menu-item"
                onClick={() => {
                  onSetRootActive(contextMenu.path, inactiveRoots.includes(contextMenu.path));
                  setContextMenu(null);
                }}
              >
                {inactiveRoots.includes(contextMenu.path) ? (
                  <Eye size={12} style={{ color: '#a1a1aa' }} />
                ) : (
                  <EyeOff size={12} style={{ color: '#a1a1aa' }} />
                )}
                {inactiveRoots.includes(contextMenu.path) ? 'Mark as active' : 'Mark as inactive'}
              </button>
              <button
                className="context-menu-item danger"
                onClick={() => {
                  onUnpinRoot(contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <Trash2 size={12} />
                Unpin folder
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
};
