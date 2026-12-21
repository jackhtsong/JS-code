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
  Check,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { ActiveTerminalScope, CliKind, DirEntry, GitChangedFile, PendingAccessRequest } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { UsageBar } from './UsageBar';
import { basename, dirname, trimTrailingSep } from '../../paths';
import { useScrollHover } from '../../hooks/useScrollHover';

interface SidebarProps {
  width: number;
  pinnedRoots: string[];
  showHiddenFiles: boolean;
  activeTerminalScope: ActiveTerminalScope | null;
  pendingAccessRequests: PendingAccessRequest[];
  cliCountByDir: Record<string, number>;
  onFocusPane: (paneId: string) => void;
  onWidthChange: (nextWidth: number) => void;
  onWidthCommit: (finalWidth: number) => void;
  onPinRoot: () => void;
  onUnpinRoot: (rootPath: string) => void;
  onToggleHidden: () => void;
  onOpenCustomCmd: (targetPath: string, opts?: { isFile?: boolean }) => void;
  onOpenNewFolder: (parentDir: string) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  path: string;
  isDirectory: boolean;
  isRoot: boolean;
  isEmptySpace?: boolean;
}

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
  pendingAccessRequests,
  cliCountByDir,
  onFocusPane,
  onWidthChange,
  onWidthCommit,
  onPinRoot,
  onUnpinRoot,
  onToggleHidden,
  onOpenCustomCmd,
  onOpenNewFolder,
}) => {
  const api = useModuleApi();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [childrenMap, setChildrenMap] = useState<Record<string, DirEntry[]>>({});
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [inlineCreate, setInlineCreate] = useState<InlineCreateState | null>(null);
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null);
  const [draggingResize, setDraggingResize] = useState(false);

  const [fileGitMap, setFileGitMap] = useState<Map<string, FileGitMeta>>(() => new Map());
  const [dirGitMap, setDirGitMap] = useState<Map<string, GitChangedFile['status']>>(() => new Map());
  // Only the newest git-status request may update the maps (avoids skipped or stale loads).
  const gitSeqRef = useRef(0);
  const lastHoverRefreshRef = useRef(0);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const autoExpandedPendingRef = useRef<Set<string>>(new Set());

  useScrollHover(treeRef, '.tree-row:not(.inline-create-row):not(:has(.tree-inline-input))');

  const pendingByPath = useMemo(() => {
    const map = new Map<string, PendingAccessRequest[]>();
    for (const req of pendingAccessRequests) {
      const key = normalizePath(req.path);
      const list = map.get(key);
      if (list) list.push(req);
      else map.set(key, [req]);
    }
    return map;
  }, [pendingAccessRequests]);

  const onLaunchCli = (targetPath: string, cliKind: CliKind, opts?: { isFile?: boolean }) => {
    api.commands.execute(
      'terminal:launch',
      opts?.isFile
        ? { cwd: dirname(targetPath), cliKind, initialFile: targetPath }
        : { cwd: targetPath, cliKind }
    );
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
  const onApproveAccess = (sessionId: string, targetPath: string) =>
    api.commands.execute('terminal:approveAccess', { sessionId, targetPath });

  const loadDir = useCallback(
    async (dirPath: string) => {
      const entries = await api.host.fs.readDir(dirPath, showHiddenFiles);
      setChildrenMap((prev) => ({ ...prev, [dirPath]: entries }));
    },
    [api, showHiddenFiles]
  );

  const loadGitStatuses = useCallback(async () => {
    const seq = ++gitSeqRef.current;
    if (pinnedRoots.length === 0) {
      setFileGitMap(new Map());
      setDirGitMap(new Map());
      return;
    }
    {
      const results = await Promise.all(
        pinnedRoots.map((root) => api.host.git.getChanges(root).catch(() => null))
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
  }, [api, pinnedRoots]);

  useEffect(() => {
    const dirsToRefresh = new Set<string>();
    for (const [dir, isExp] of Object.entries(expanded)) {
      if (isExp) dirsToRefresh.add(dir);
    }
    dirsToRefresh.forEach((dir) => {
      loadDir(dir);
    });
    loadGitStatuses();
  }, [pinnedRoots, showHiddenFiles, loadDir, loadGitStatuses]);

  // Auto-expand ancestor folders in the tree whenever a CLI requests access to a folder.
  useEffect(() => {
    const activeKeys = new Set(
      pendingAccessRequests.map((req) => `${req.sessionId}:${normalizePath(req.path)}`)
    );
    for (const key of Array.from(autoExpandedPendingRef.current)) {
      if (!activeKeys.has(key)) autoExpandedPendingRef.current.delete(key);
    }

    const dirsToExpand = new Set<string>();
    for (const req of pendingAccessRequests) {
      const normReq = normalizePath(req.path);
      const key = `${req.sessionId}:${normReq}`;
      if (autoExpandedPendingRef.current.has(key)) continue;

      for (const root of pinnedRoots) {
        const normRoot = normalizePath(root);
        if (normReq === normRoot || normReq.startsWith(`${normRoot}/`)) {
          autoExpandedPendingRef.current.add(key);
          if (normReq !== normRoot) {
            let cur = dirname(normReq);
            while (cur && cur.length >= normRoot.length) {
              dirsToExpand.add(cur);
              if (normalizePath(cur) === normRoot) break;
              const parent = dirname(cur);
              if (parent === cur) break;
              cur = parent;
            }
          }
          break;
        }
      }
    }

    if (dirsToExpand.size > 0) {
      setExpanded((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const dir of dirsToExpand) {
          if (!next[dir]) {
            next[dir] = true;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      for (const dir of dirsToExpand) {
        void loadDir(dir);
      }
    }
  }, [pendingAccessRequests, pinnedRoots, loadDir]);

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
    void api.host.git.watchRoots(pinnedRoots);
  }, [api, pinnedRoots]);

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
          <CliIcon kind="claude" size={12} />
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

  const getAccentStyle = (baseStyle: React.CSSProperties, accentOverride?: string): React.CSSProperties => {
    const accent = accentOverride ?? activeTerminalScope?.accent;
    if (!accent) return baseStyle;
    return {
      ...baseStyle,
      ['--cli-accent' as string]: accent,
    };
  };

  const renderPendingBadge = (reqs: PendingAccessRequest[]) => {
    const primary = reqs[0];
    const extraCount = reqs.length - 1;
    const tooltip = reqs
      .map((r) => `${r.label} (${r.cliKind}) is asking for access`)
      .join('\n');
    return (
      <span
        className="tree-pending-group"
        style={{ ['--cli-accent' as string]: primary.accent }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="tree-pending-badge"
          title={`${tooltip}\nClick to focus pane`}
          onClick={() => onFocusPane(primary.sessionId)}
        >
          <CliIcon kind={primary.cliKind} size={11} />
          <span className="tree-pending-label">
            {primary.label}
            {extraCount > 0 ? ` +${extraCount}` : ''}
          </span>
        </button>
        <button
          className="tree-pending-approve"
          title={`Allow ${primary.label} access to "${basename(primary.path)}"`}
          onClick={() => onApproveAccess(primary.sessionId, primary.path)}
        >
          <Check size={11} strokeWidth={2.8} />
        </button>
      </span>
    );
  };

  const renderContextToggle = (targetPath: string, isDirectory: boolean) => {
    if (!activeTerminalScope) return null;
    const permitted = isLockedPath(targetPath);
    const canRemove = activeTerminalScope.permittedPaths.length > 1;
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
              : 'At least 1 folder or file must stay active'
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
        className="context-toggle-btn add"
        style={getAccentStyle({})}
        title={`Add "${name}" to ${activeTerminalScope.label} context`}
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
        {renderChildren(parentPath, depth)}
      </>
    );
    const role = getPermittedRole(parentPath);
    if (role) {
      return (
        <div
          className={`cli-scope-group${role === 'added' ? ' cli-added' : ''}`}
          style={getAccentStyle({})}
        >
          {content}
        </div>
      );
    }
    return content;
  };

  const renderChildren = (parentPath: string, depth: number) => {
    const entries = childrenMap[parentPath] || [];
    return entries.map((entry) => {
      const paddingLeft = 8 + depth * 14;
      if (entry.isDirectory) {
        const isOpen = Boolean(expanded[entry.path]);
        const dirStatus = dirGitMap.get(entry.path);
        const role = getPermittedRole(entry.path);
        const locked = role !== null;
        const pendingReqs = pendingByPath.get(normalizePath(entry.path));
        const isPending = Boolean(pendingReqs && pendingReqs.length > 0);
        const cliCount = cliCountByDir[trimTrailingSep(entry.path) || entry.path] || 0;
        const row = (
          <div
            className={`tree-row${locked ? ' cli-locked' : ''}${role === 'added' ? ' cli-added' : ''}${isPending ? ' cli-pending' : ''}${locked && isOpen ? ' scope-open' : ''}`}
            style={
              isPending
                ? getAccentStyle(
                    { paddingLeft, ['--row-pad-left' as string]: `${paddingLeft}px` },
                    pendingReqs![0].accent
                  )
                : locked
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
                isRoot: false,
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
            {pendingReqs && renderPendingBadge(pendingReqs)}
            {cliCount > 0 && (
              <span className="tree-cli-count" title={`${cliCount} CLI${cliCount > 1 ? 's' : ''} open here`}>
                {cliCount}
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
              {renderSubtree(entry.path, depth + 1)}
            </div>
          );
        }
        return (
          <React.Fragment key={entry.path}>
            {row}
            {isOpen && renderSubtree(entry.path, depth + 1)}
          </React.Fragment>
        );
      }

      const fileMeta = fileGitMap.get(entry.path);
      const fileRole = getPermittedRole(entry.path);
      const lockedFile = fileRole !== null;
      const cliCount = cliCountByDir[normalizePath(entry.path)] || 0;
      return (
        <div
          key={entry.path}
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
          {cliCount > 0 && (
            <span className="tree-cli-count" title={`${cliCount} CLI${cliCount > 1 ? 's' : ''} active here`}>
              {cliCount}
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
      );
    });
  };

  const contextFileMeta = contextMenu && !contextMenu.isDirectory ? fileGitMap.get(contextMenu.path) : undefined;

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
        <span className="app-brand">JS Code</span>
        <div className="sidebar-toolbar">
          <button className="icon-btn" onClick={onPinRoot} title="Pin folder">
            <Plus size={14} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              const target = pinnedRoots.find((r) => expanded[r]) || pinnedRoots[0] || '';
              if (target) startInlineCreate(target, 'file');
            }}
            title="New file"
          >
            <FilePlus size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={() => {
              const target = pinnedRoots.find((r) => expanded[r]) || pinnedRoots[0] || '';
              if (target) startInlineCreate(target, 'folder');
              else onOpenNewFolder('');
            }}
            title="New folder"
          >
            <FolderPlus size={13} />
          </button>
          <button
            className={`icon-btn${showHiddenFiles ? ' active' : ''}`}
            onClick={onToggleHidden}
            title={showHiddenFiles ? 'Hide dotfiles' : 'Show dotfiles'}
          >
            {showHiddenFiles ? <Eye size={13} /> : <EyeOff size={13} />}
          </button>
        </div>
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
          pinnedRoots.map((rootPath) => {
            const isOpen = Boolean(expanded[rootPath]);
            const rootStatus = dirGitMap.get(rootPath);
            const role = getPermittedRole(rootPath);
            const locked = role !== null;
            const pendingReqs = pendingByPath.get(normalizePath(rootPath));
            const isPending = Boolean(pendingReqs && pendingReqs.length > 0);
            const cliCount = cliCountByDir[trimTrailingSep(rootPath) || rootPath] || 0;
            const rootRow = (
              <div
                className={`tree-row root-row${isOpen ? ' is-open' : ''}${locked ? ' cli-locked' : ''}${role === 'added' ? ' cli-added' : ''}${isPending ? ' cli-pending' : ''}${locked && isOpen ? ' scope-open' : ''}`}
                style={
                  isPending
                    ? getAccentStyle(
                        { paddingLeft: 8, ['--row-pad-left' as string]: '8px' },
                        pendingReqs![0].accent
                      )
                    : locked
                      ? getAccentStyle({ paddingLeft: 8, ['--row-pad-left' as string]: '8px' })
                      : { paddingLeft: 8, ['--row-pad-left' as string]: '8px' }
                }
                onClick={() => toggleExpand(rootPath)}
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
                  )
                )}
                <span className="tree-name" title={rootPath}>
                  {basename(rootPath)}
                </span>
                {pendingReqs && renderPendingBadge(pendingReqs)}
                {cliCount > 0 && (
                  <span className="tree-cli-count" title={`${cliCount} CLI${cliCount > 1 ? 's' : ''} open here`}>
                    {cliCount}
                  </span>
                )}
                {rootStatus && (
                  <span
                    className="tree-git-dot"
                    style={{ background: statusDotColor(rootStatus) }}
                    title={rootStatus === 'M' ? 'Contains modified files' : 'Contains new files'}
                  />
                )}
                {renderFolderLaunchers(rootPath)}
              </div>
            );
            return (
              <div className="root-section" key={rootPath}>
                {locked && isOpen ? (
                  <div
                    className={`cli-scope-block${role === 'added' ? ' cli-added' : ''}`}
                    style={getAccentStyle({})}
                  >
                    {rootRow}
                    {renderSubtree(rootPath, 1)}
                  </div>
                ) : (
                  <>
                    {rootRow}
                    {isOpen && renderSubtree(rootPath, 1)}
                  </>
                )}
              </div>
            );
          })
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
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 204),
            top: Math.min(contextMenu.y, window.innerHeight - 260),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {!contextMenu.isEmptySpace && activeTerminalScope && (
            <>
              {isLockedPath(contextMenu.path) ? (
                <button
                  className="context-menu-item"
                  disabled={activeTerminalScope.permittedPaths.length <= 1}
                  title={
                    activeTerminalScope.permittedPaths.length <= 1
                      ? 'At least 1 folder or file must stay active'
                      : undefined
                  }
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

          {!contextMenu.isEmptySpace && !contextMenu.isRoot && (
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
