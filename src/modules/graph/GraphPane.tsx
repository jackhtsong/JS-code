import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ReactFlowProvider } from '@xyflow/react';
import {
  ArrowDown,
  ArrowRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  FileCode2,
  Maximize,
  Maximize2,
  Minimize2,
  Minus,
  RotateCw,
  Search,
  Workflow,
  X,
} from 'lucide-react';
import { useModuleApi, type PaneRenderProps } from '../../core';
import { CliIcon } from '../../components/CliIcons';
import { CLI_PRESETS, type CliKind, type GraphSession, type RepoGraph, type WorkspacePane } from '../../types';
import { basename, dirname, formatShortPath } from '../../paths';
import { GraphCanvas, type CameraTarget, type DragOffsets } from './GraphCanvas';
import { GraphInspector } from './GraphInspector';
import { groupId, type LayoutDirection } from './graphLayout';
import type { GraphFlowNode, GraphNodeActions } from './graphNodes';
import {
  INITIAL_VIEW,
  agentsOffCanvas,
  carryCollapsed,
  collapseFolder,
  deriveBadges,
  deriveView,
  expandFolder,
  isInFolder,
  folderNodeId,
  initialCollapsed,
  inspect,
  listFolders,
  parentFolder,
  revealCycles,
  revealInView,
  searchGraph,
  topLevelFolders,
  type FolderKey,
  type GraphLens,
  type GraphSelection,
  type GraphViewState,
} from './graphViewModel';
import { ALL_FILES, useRepoGraph } from './useRepoGraph';
import './graph.css';

interface GraphPaneProps extends PaneRenderProps<GraphSession> {
  panes: WorkspacePane[];
}

interface NodeMenu {
  x: number;
  y: number;
  target: { kind: 'file'; fileId: string } | { kind: 'folder'; folder: FolderKey; isOpen: boolean };
}

const LENSES: Array<{ id: GraphLens; label: string; title: string }> = [
  { id: 'all', label: 'All', title: 'Show the whole graph' },
  { id: 'impact', label: 'Impact', title: 'Changed files and everything that depends on them' },
  { id: 'cycles', label: 'Cycles', title: 'Only files in circular dependencies' },
  { id: 'unused', label: 'Unused', title: 'Highlight files nothing refers to' },
];

const EDGE_TOGGLES: Array<{ id: keyof GraphViewState['show']; label: string; title: string }> = [
  { id: 'calls', label: 'Calls', title: 'Function calls between files' },
  { id: 'apis', label: 'APIs', title: 'IPC channels and HTTP routes' },
  { id: 'imports', label: 'Imports', title: 'Plain imports' },
  { id: 'cycles', label: 'Cycles', title: 'Circular dependencies, in red' },
];

const LAUNCHABLE: CliKind[] = ['agy', 'claude', 'codex', 'shell'];
const MENU_EDGE_GAP = 8;
const MENU_WHEEL_GRACE_MS = 200;

const GraphBody: React.FC<{
  graph: RepoGraph;
  panes: WorkspacePane[];
  isVisible: boolean;
  onScanAll: () => void;
}> = ({ graph, panes, isVisible, onScanAll }) => {
  const api = useModuleApi();
  const [settings, setSettings] = useState<Omit<GraphViewState, 'focus'>>(() => ({
    ...INITIAL_VIEW,
    collapsed: initialCollapsed(graph),
  }));
  const [selection, setSelection] = useState<GraphSelection | null>(null);
  const [hops, setHops] = useState<1 | 2>(1);
  const [direction, setDirection] = useState<LayoutDirection>('TB');
  // Written by the canvas on each drag. They only make sense for the direction they were made in.
  const drags = useMemo<DragOffsets>(() => new Map(), [direction]);
  const [camera, setCamera] = useState<CameraTarget>({ to: 'fit' });
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<NodeMenu | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [shownGraph, setShownGraph] = useState(graph);
  if (shownGraph !== graph) {
    setShownGraph(graph);
    const collapsed = carryCollapsed(shownGraph, graph, settings.collapsed);
    if (collapsed !== settings.collapsed) setSettings({ ...settings, collapsed });
  }

  const patch = (next: Partial<typeof settings>) => setSettings((prev) => ({ ...prev, ...next }));
  const fit = () => setCamera({ to: 'fit' });
  const setScope = (scope: FolderKey | null) => {
    patch({ scope });
    const file = selection && graph.files.find((f) => f.id === selection.fileId);
    if (scope !== null && file && !isInFolder(file.dir || '.', scope)) setSelection(null);
    fit();
  };

  // The first click opens the inspector, which can slide under the pointer before the second one.
  const lastCardClickRef = useRef<string | null>(null);
  const onCardClick = (fileId: string) => {
    lastCardClickRef.current = fileId;
    setSelection({ fileId });
  };
  const onStageClick = (e: React.MouseEvent) => {
    const fileId = lastCardClickRef.current;
    lastCardClickRef.current = null;
    if (e.detail !== 2 || !fileId) return; // `detail` follows the system's double-click speed
    e.stopPropagation();
    openFileId(fileId);
  };

  const inspection = useMemo(() => selection && inspect(graph, selection), [graph, selection]);
  // A refresh can remove the selected file.
  const focused = inspection ? selection : null;
  const view = useMemo(
    () => deriveView(graph, { ...settings, focus: focused && { ...focused, hops } }),
    [graph, settings, focused, hops]
  );
  const badges = useMemo(() => deriveBadges(graph.rootDir, panes), [graph.rootDir, panes]);
  const folders = useMemo(() => listFolders(graph), [graph]);
  const hits = useMemo(() => searchGraph(graph, query), [graph, query]);

  const openFile = useCallback(
    (filePath: string, line?: number, column?: number) =>
      api.commands.execute('editor:open', { filePath, line, column }),
    [api]
  );
  const openFileId = (fileId: string) => {
    const file = graph.files.find((f) => f.id === fileId);
    if (file) openFile(file.absPath);
  };

  /** Selects something that may be hidden, and moves to it. */
  const goTo = (target: GraphSelection) => {
    setSettings((prev) => revealInView(graph, prev, target));
    setSelection(target);
    setCamera({ to: 'node', id: target.fileId });
  };

  const actions = useMemo<GraphNodeActions>(
    () => ({
      direction,
      onSelect: setSelection,
      onToggleCard: (fileId) =>
        setSettings((prev) => {
          const expandedCards = new Set(prev.expandedCards);
          if (!expandedCards.delete(fileId)) expandedCards.add(fileId);
          return { ...prev, expandedCards };
        }),
      onExpandFolder: (folder) => {
        setSettings((prev) => ({ ...prev, collapsed: expandFolder(graph, prev.collapsed, folder) }));
        setCamera({ to: 'node', id: groupId(folder) });
      },
      onCollapseFolder: (folder) => {
        setSettings((prev) => ({ ...prev, collapsed: collapseFolder(prev.collapsed, folder) }));
        setCamera({ to: 'node', id: folderNodeId(folder) });
      },
    }),
    [direction, graph]
  );

  const openMenu = (e: React.MouseEvent, node: GraphFlowNode) => {
    const target: NodeMenu['target'] =
      node.type === 'file'
        ? { kind: 'file', fileId: node.id }
        : node.type === 'folder'
          ? { kind: 'folder', folder: node.data.view.folder, isOpen: false }
          : { kind: 'folder', folder: node.data.folder, isOpen: true };
    setMenu({ x: e.clientX, y: e.clientY, target });
  };

  useEffect(() => {
    if (!menu) return;
    const openedAt = performance.now();
    const closeOnMouse = (e: Event) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const closeOnWheel = (e: Event) => {
      // Ignore residual macOS trackpad momentum right after opening the menu.
      if (performance.now() - openedAt < MENU_WHEEL_GRACE_MS) return;
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    // Capture: React Flow stops these events before they reach the window.
    window.addEventListener('mousedown', closeOnMouse, true);
    window.addEventListener('wheel', closeOnWheel, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', closeOnMouse, true);
      window.removeEventListener('wheel', closeOnWheel, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!menu || !el) return;
    el.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - el.offsetWidth - MENU_EDGE_GAP))}px`;
    el.style.top = `${Math.max(0, Math.min(menu.y, window.innerHeight - el.offsetHeight - MENU_EDGE_GAP))}px`;
  }, [menu]);

  const menuItem = (key: string, icon: React.ReactNode, label: string, run: () => void) => (
    <button
      key={key}
      className="context-menu-item"
      onClick={() => {
        setMenu(null);
        run();
      }}
    >
      {icon}
      {label}
    </button>
  );

  const renderMenu = ({ x, y, target }: NodeMenu) => {
    const file = target.kind === 'file' ? graph.files.find((f) => f.id === target.fileId) : undefined;
    const separator = api.host.platform === 'win32' ? '\\' : '/';
    const cwd = file
      ? dirname(file.absPath)
      : target.kind === 'folder' && target.folder !== '.'
        ? [graph.rootDir.replace(/[\\/]+$/, ''), ...target.folder.split('/')].join(separator)
        : graph.rootDir;
    const parent = target.kind === 'folder' ? parentFolder(target.folder) : null;
    return createPortal(
      <div
        className="context-menu"
        style={{ left: x, top: y }}
        ref={menuRef}
      >
        {file && (
          <>
            {menuItem('open', <FileCode2 size={13} />, 'Open in editor', () => openFile(file.absPath))}
            {menuItem('focus', <Crosshair size={13} />, 'Focus neighborhood', () => goTo({ fileId: file.id }))}
          </>
        )}
        {target.kind === 'folder' &&
          (target.isOpen
            ? menuItem('collapse', <ChevronsDownUp size={13} />, 'Collapse folder', () =>
                actions.onCollapseFolder(target.folder)
              )
            : menuItem('expand', <ChevronsUpDown size={13} />, 'Open folder', () =>
                actions.onExpandFolder(target.folder)
              ))}
        {parent &&
          menuItem('parent', <ChevronsDownUp size={13} />, `Collapse ${basename(parent)}`, () =>
            actions.onCollapseFolder(parent)
          )}
        {target.kind === 'folder' &&
          menuItem('scope', <Crosshair size={13} />, 'Show only this folder', () => {
            setScope(target.folder);
          })}
        {target.kind === 'folder' &&
          target.folder !== '.' &&
          menuItem('open-graph', <Workflow size={13} />, 'Open graph from this directory', () => {
            api.commands.execute('graph:open', { rootDir: cwd });
          })}
        <div className="context-menu-sep" />
        {LAUNCHABLE.map((kind) =>
          menuItem(
            kind,
            <CliIcon kind={kind} size={13} />,
            kind === 'shell' ? 'Open terminal here' : `Launch ${CLI_PRESETS[kind].name} here`,
            () =>
              kind === 'shell'
                ? api.commands.execute('terminal:launch', { cwd, cliKind: kind })
                : api.commands.execute('agent:launch', { path: cwd, cliKind: kind })
          )
        )}
      </div>,
      document.body
    );
  };

  const isPartial = graph.truncated || graph.stats.unreadable > 0 || graph.isInsideRepo;
  const counts: Partial<Record<GraphLens, number>> = {
    cycles: graph.cycles.length,
    unused: isPartial ? undefined : graph.files.filter((f) => f.isUnused).length,
    impact: graph.files.filter((f) => f.gitStatus).length,
  };

  return (
    <>
      <div className="graph-toolbar">
        <div className="graph-search">
          <Search size={12} />
          <input
            value={query}
            placeholder="Find a file or function"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
              if (e.key === 'Enter' && hits[0]) {
                goTo(hits[0]);
                setQuery('');
              }
            }}
          />
          {query.trim() && (
            <div className="graph-search-hits">
              {hits.length === 0 && <p>No matches</p>}
              {hits.map((hit) => (
                <button
                  key={hit.symbolId ?? hit.fileId}
                  onClick={() => {
                    goTo(hit);
                    setQuery('');
                  }}
                >
                  <span>{hit.label}</span>
                  <em>{hit.detail}</em>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="graph-segments" role="group" aria-label="What to look at">
          {LENSES.map((lens) => (
            <button
              key={lens.id}
              title={
                lens.id === 'unused' && isPartial
                  ? 'Not known: files that were not scanned could use these'
                  : lens.title
              }
              disabled={lens.id === 'unused' && isPartial}
              className={settings.lens === lens.id ? 'active' : undefined}
              onClick={() => {
                patch({
                  lens: lens.id,
                  collapsed:
                    lens.id === 'cycles' ? revealCycles(graph, settings.collapsed) : settings.collapsed,
                });
                setSelection(null);
                fit();
              }}
            >
              {lens.label}
              {counts[lens.id] !== undefined && <span>{counts[lens.id]}</span>}
            </button>
          ))}
        </div>

        <div className="graph-toggles" role="group" aria-label="Connections to show">
          {EDGE_TOGGLES.map(({ id, label, title }) => (
            <button
              key={id}
              title={title}
              aria-pressed={settings.show[id]}
              className={`graph-toggle ${id}`}
              disabled={settings.lens === 'cycles'}
              onClick={() => patch({ show: { ...settings.show, [id]: !settings.show[id] } })}
            >
              <i />
              {label}
            </button>
          ))}
        </div>

        <select
          className="graph-scope"
          title="Show one folder"
          value={settings.scope ?? ''}
          onChange={(e) => {
            setScope(e.target.value || null);
          }}
        >
          <option value="">All folders</option>
          {folders.map((f) => (
            <option key={f} value={f}>
              {f === '.' ? `${basename(graph.rootDir)} (top level)` : f}
            </option>
          ))}
        </select>

        <div className="graph-toolbar-end">
          {agentsOffCanvas(badges.agents, view).map(({ folder, kinds }) => (
            <span
              key={folder}
              className="graph-agents-elsewhere"
              title={`${kinds.join(', ')} running in ${folder === '.' ? basename(graph.rootDir) : folder}`}
            >
              {kinds.map((kind) => (
                <CliIcon key={kind} kind={kind} size={13} />
              ))}
            </span>
          ))}
          <button
            className="icon-btn"
            title={direction === 'LR' ? 'Switch to top-to-bottom' : 'Switch to left-to-right'}
            onClick={() => {
              setDirection((d) => (d === 'LR' ? 'TB' : 'LR'));
              fit();
            }}
          >
            {direction === 'LR' ? <ArrowRight size={13} /> : <ArrowDown size={13} />}
          </button>
          <button
            className="icon-btn"
            title="Collapse all folders"
            onClick={() => {
              patch({ collapsed: topLevelFolders(graph) });
              fit();
            }}
          >
            <ChevronsDownUp size={13} />
          </button>
          <button
            className="icon-btn"
            title="Open all folders"
            onClick={() => {
              patch({ collapsed: new Set() });
              fit();
            }}
          >
            <ChevronsUpDown size={13} />
          </button>
          <button className="icon-btn" title="Fit graph to pane" onClick={fit}>
            <Maximize size={13} />
          </button>
        </div>
      </div>

      {graph.truncated && (
        <div className="graph-notice">
          Showing {graph.files.length} of {graph.stats.totalFiles} files, starting from the top folders.
          <button onClick={onScanAll}>Scan all {graph.stats.totalFiles}</button>
        </div>
      )}

      {settings.lens === 'impact' && counts.impact === 0 && (
        <div className="graph-notice">No changed files, so nothing is affected.</div>
      )}
      {settings.lens === 'unused' && counts.unused === 0 && (
        <div className="graph-notice">No unused files found.</div>
      )}
      {graph.stats.unreadable > 0 && (
        <div className="graph-notice">
          {graph.stats.unreadable} files could not be read, so their connections are missing.
        </div>
      )}

      <div className="graph-stage" onClickCapture={onStageClick}>
        <div className="graph-canvas">
          {view.nodes.length === 0 ? (
            <div className="graph-message">
              {graph.files.length === 0
                ? 'No source files found in this folder.'
                : settings.lens === 'cycles'
                  ? 'No circular dependencies here.'
                  : 'Nothing to show in this folder.'}
            </div>
          ) : (
            <ReactFlowProvider>
              <GraphCanvas
                graph={graph}
                view={view}
                badges={badges}
                selection={focused}
                camera={camera}
                drags={drags}
                isVisible={isVisible}
                actions={actions}
                onClearSelection={() => setSelection(null)}
                onCardClick={onCardClick}
                onNodeMenu={openMenu}
              />
            </ReactFlowProvider>
          )}
        </div>
        {inspection && (
          <GraphInspector
            inspection={inspection}
            hops={hops}
            onHopsChange={setHops}
            onSelect={goTo}
            onOpen={openFile}
            onClose={() => setSelection(null)}
          />
        )}
      </div>
      {menu && renderMenu(menu)}
    </>
  );
};

export const GraphPane: React.FC<GraphPaneProps> = ({
  pane,
  panes,
  homeDir,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  gridArea,
  gridOrder,
  onFocus,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
}) => {
  const { state, build, cancel, checkOnHover } = useRepoGraph(pane.rootDir);
  const { graph } = state;
  const isBuilding = state.phase === 'building';
  const isStale = !isBuilding && state.stale;

  const headerButton = (title: string, icon: React.ReactNode, run: () => void) => (
    <button
      className="icon-btn"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        run();
      }}
    >
      {icon}
    </button>
  );

  return (
    <div
      data-pane-id={pane.id}
      className={`terminal-pane graph-pane${!isVisible ? ' hidden-pane' : ''}${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}`}
      style={{ order: gridOrder, gridArea }}
      onMouseDown={() => onFocus(pane.id)}
      onMouseEnter={checkOnHover}
    >
      <div
        className="pane-header"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('text/jscode-pane', pane.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStartPane(pane.id);
        }}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          <span className="pane-cli-mark" style={{ color: '#7dd3fc' }}>
            <Workflow size={14} />
          </span>
          <span className="pane-label" style={{ cursor: 'default' }}>
            {pane.label}
          </span>
          <span className="pane-inline-meta" style={{ color: '#7dd3fc' }}>
            graph
          </span>
          <span className="pane-cwd" title={pane.rootDir}>
            {formatShortPath(pane.rootDir, homeDir)}
          </span>
        </div>
        {isStale && (
          <button
            className="graph-stale"
            title="Files changed since this graph was built"
            onClick={(e) => {
              e.stopPropagation();
              void build();
            }}
          >
            <RotateCw size={11} /> Out of date, refresh
          </button>
        )}
        {isBuilding && graph && (
          <button className="graph-stale" title="Stop scanning" onClick={cancel}>
            <RotateCw size={11} className="spin" /> {state.message} Cancel
          </button>
        )}
        <div className="pane-actions">
          {!isBuilding && headerButton('Rebuild graph', <RotateCw size={12} />, () => void build())}
          {headerButton('Minimize to tray', <Minus size={13} />, () => onMinimize(pane.id))}
          {headerButton(
            isMaximized ? 'Restore grid' : 'Maximize',
            isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />,
            () => onToggleMaximize(pane.id)
          )}
          {headerButton('Close graph', <X size={13} />, () => onClose(pane.id))}
        </div>
      </div>

      {state.phase === 'failed' && graph && (
        <div className="graph-notice">
          {state.cancelled ? 'Refresh cancelled. This is the earlier graph.' : `Refresh failed: ${state.error}`}
        </div>
      )}
      {graph ? (
        <GraphBody
          graph={graph}
          panes={panes}
          isVisible={isVisible}
          onScanAll={() => void build(ALL_FILES)}
        />
      ) : (
        <div className="graph-message">
          {state.phase === 'building' && (
            <>
              <RotateCw size={16} className="spin" />
              <p>{state.message}</p>
              <button className="secondary-btn" onClick={cancel}>
                Cancel
              </button>
            </>
          )}
          {state.phase === 'failed' && (
            <>
              <p>{state.cancelled ? 'Scan cancelled.' : state.error}</p>
              <button className="secondary-btn" onClick={() => void build()}>
                Scan again
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
