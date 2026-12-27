import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  ConnectionMode,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  useNodesState,
  useReactFlow,
  useStore,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { RepoGraph } from '../../types';
import { basename } from '../../paths';
import { edgeTypes, type GraphFlowEdge } from './graphEdges';
import {
  absoluteGroupBox,
  absoluteNodeBox,
  groupId,
  layoutGraph,
  type Box,
  type GraphLayout,
} from './graphLayout';
import {
  GraphNodeActionsContext,
  gitColor,
  nodeTypes,
  type GraphFlowNode,
  type GraphNodeActions,
} from './graphNodes';
import {
  agentsAt,
  type GraphSelection,
  type GraphView,
  type ViewEdge,
  type WorkspaceBadges,
} from './graphViewModel';

/** Where the canvas should move next. A new object is a new request. */
export type CameraTarget = { to: 'fit' } | { to: 'node'; id: string };

interface GraphCanvasProps {
  graph: RepoGraph;
  view: GraphView;
  badges: WorkspaceBadges;
  selection: GraphSelection | null;
  camera: CameraTarget;
  drags: DragOffsets;
  isVisible: boolean;
  actions: GraphNodeActions;
  onClearSelection: () => void;
  onCardClick: (fileId: string) => void;
  onNodeMenu: (event: React.MouseEvent, node: GraphFlowNode) => void;
}

const CYCLE_COLOR = '#f87171';
const EDGE_COLORS: Record<ViewEdge['kind'], string> = {
  call: '#7dd3fc',
  ipc: '#f0abfc',
  http: '#fdba74',
  import: '#71717a',
};
const MIN_FOCUS_ZOOM = 0.7;
const MAX_FOCUS_ZOOM = 1.1;
const MINIMAP_MIN_WIDTH = 560;
const VIRTUALIZE_ABOVE = 150;

/** How far the user dragged cards and folder boxes from where the layout puts them, by node id. */
export type DragOffsets = Map<string, { dx: number; dy: number }>;

function applyDrags(layout: GraphLayout, drags: DragOffsets): GraphLayout {
  if (drags.size === 0) return layout;
  const shift = (id: string, box: Box): Box => {
    const { dx, dy } = drags.get(id) ?? { dx: 0, dy: 0 };
    return { ...box, x: box.x + dx, y: box.y + dy };
  };
  return {
    ...layout,
    nodes: new Map([...layout.nodes].map(([id, box]) => [id, shift(id, box)])),
    groups: new Map([...layout.groups].map(([folder, box]) => [folder, shift(groupId(folder), box)])),
  };
}

/** What a card's size and connection points depend on. */
function shapeOf(node: GraphFlowNode): string {
  const rows = node.type === 'file' ? node.data.view.symbols.map((s) => s.id).join() : '';
  return `${node.parentId ?? ''}|${node.width}x${node.height}|${rows}`;
}

function absoluteBox(layout: GraphLayout, id: string): Box | undefined {
  const groupFolder = [...layout.groups.keys()].find((folder) => groupId(folder) === id);
  if (groupFolder !== undefined) return absoluteGroupBox(layout, groupFolder);
  return absoluteNodeBox(layout, id);
}

function boundsOf(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

/** What a fit should show: the highlighted cards, or everything when nothing is dimmed. */
function litBoxes(layout: GraphLayout, view: GraphView): Box[] {
  const lit = view.nodes.filter((n) => !n.dimmed);
  const isPartial = lit.length > 0 && lit.length < view.nodes.length;
  const boxes = (isPartial ? lit : view.nodes).map((n) => absoluteBox(layout, n.id)!);
  if (isPartial) return boxes;
  const groupBoxes = [...layout.groups.keys()].map((folder) => absoluteGroupBox(layout, folder)!);
  return [...boxes, ...groupBoxes];
}

function toFlowNodes(
  view: GraphView,
  layout: GraphLayout,
  graph: RepoGraph,
  badges: WorkspaceBadges,
  selection: GraphSelection | null
): GraphFlowNode[] {
  const rootName = basename(graph.rootDir);
  const nodes: GraphFlowNode[] = [];
  const depthOf = (folder: string) => {
    let depth = 0;
    let cur = layout.groupParents.get(folder);
    while (cur !== undefined) {
      depth++;
      cur = layout.groupParents.get(cur);
    }
    return depth;
  };
  // Parents must come before their children in the React Flow nodes array.
  const orderedGroups = [...layout.groups].sort(([a], [b]) => depthOf(a) - depthOf(b));
  for (const [folder, box] of orderedGroups) {
    const parent = layout.groupParents.get(folder);
    nodes.push({
      id: groupId(folder),
      type: 'folderBox',
      parentId: parent !== undefined ? groupId(parent) : undefined,
      position: { x: box.x, y: box.y },
      width: box.width,
      height: box.height,
      zIndex: -100 + depthOf(folder),
      data: {
        folder,
        parentFolder: parent ?? null,
        rootName,
        agents: agentsAt(badges.agents, folder, false),
      },
    });
  }
  for (const node of view.nodes) {
    const box = layout.nodes.get(node.id)!;
    const parent = layout.nodeParents.get(node.id);
    const shared = {
      id: node.id,
      parentId: parent !== undefined ? groupId(parent) : undefined,
      position: { x: box.x, y: box.y },
      width: box.width,
      height: box.height,
    };
    if (node.type === 'folder') {
      nodes.push({
        ...shared,
        type: 'folder',
        data: {
          view: node,
          parentFolder: parent ?? null,
          rootName,
          agents: agentsAt(badges.agents, node.folder, true),
          stretchedX: box.stretchedX,
          stretchedY: box.stretchedY,
        },
      });
    } else {
      nodes.push({
        ...shared,
        type: 'file',
        data: {
          view: node,
          isOpen: badges.openFiles.has(node.file.id),
          selected: selection?.fileId === node.file.id ? selection : null,
          stretchedX: box.stretchedX,
          stretchedY: box.stretchedY,
        },
      });
    }
  }
  return nodes;
}

function countLabel({ kind, weight }: ViewEdge): string {
  const isCountable = kind === 'call' || kind === 'import';
  return `${weight} ${kind}${isCountable && weight !== 1 ? 's' : ''}`;
}

const sourceEnd = (e: ViewEdge) => e.sourceSymbolId ?? e.source;
const targetEnd = (e: ViewEdge) => e.targetSymbolId ?? e.target;

/** Lines from one end to another lie on top of each other, so they share one label. */
function edgeLabels(edges: ViewEdge[]): Map<string, string> {
  const byEnds = new Map<string, ViewEdge[]>();
  for (const e of edges) {
    const ends = `${sourceEnd(e)}|${targetEnd(e)}`;
    byEnds.set(ends, [...(byEnds.get(ends) ?? []), e]);
  }
  return new Map([...byEnds.values()].map((group) => [group[0].id, group.map(countLabel).join(', ')]));
}

function toFlowEdge(edge: ViewEdge, label: string | undefined, isTwoWay: boolean): GraphFlowEdge {
  const color = edge.isCycle ? CYCLE_COLOR : EDGE_COLORS[edge.kind];
  const isBoundary = edge.kind === 'ipc' || edge.kind === 'http';
  return {
    id: edge.id,
    type: 'nearest',
    source: edge.source,
    target: edge.target,
    data: {
      sourceSymbolId: edge.sourceSymbolId,
      targetSymbolId: edge.targetSymbolId,
      isTwoWay,
    },
    label,
    className: edge.dimmed ? 'graph-edge dimmed' : 'graph-edge',
    interactionWidth: 14,
    markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14, markerUnits: 'userSpaceOnUse' },
    style: {
      stroke: color,
      strokeWidth: Math.min(4, 1.2 + Math.log2(edge.weight) * 0.8),
      strokeDasharray: isBoundary ? '6 4' : undefined,
      opacity: edge.dimmed ? 0.06 : edge.kind === 'import' && !edge.isCycle ? 0.45 : 0.8,
    },
  };
}

export const GraphCanvas: React.FC<GraphCanvasProps> = ({
  graph,
  view,
  badges,
  selection,
  camera,
  drags,
  isVisible,
  actions,
  onClearSelection,
  onCardClick,
  onNodeMenu,
}) => {
  const flow = useReactFlow<GraphFlowNode, GraphFlowEdge>();
  const canvasWidth = useStore((s) => s.width);
  const canvasHeight = useStore((s) => s.height);
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);

  // Dimming, badges, and filters change the view all the time. Only its shape changes the layout.
  const shape = `${view.scope ?? ''}\n${view.nodes
    .map((n) => (n.type === 'file' ? `${n.id}:${n.symbols.length}` : n.id))
    .join('\n')}\n\n${view.links.map((l) => l.join('>')).join('\n')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const layout = useMemo(() => layoutGraph(view, actions.direction), [shape, actions.direction]);

  const [nodes, setNodes, onNodesChange] = useNodesState<GraphFlowNode>([]);
  const shapesRef = useRef(new Map<string, string>());
  useEffect(() => {
    const next = toFlowNodes(view, applyDrags(layout, drags), graph, badges, selection);
    const shapes = new Map(next.map((n) => [n.id, shapeOf(n)]));
    const previousShapes = shapesRef.current;
    shapesRef.current = shapes;
    setNodes((prev) => {
      // React Flow draws and measures every card that has no measured size, visible or not. So keep
      // it, except where the connection points moved and must be measured again.
      const measured = new Map(prev.map((n) => [n.id, n.measured]));
      return next.map((n) =>
        previousShapes.get(n.id) === shapes.get(n.id) ? { ...n, measured: measured.get(n.id) } : n
      );
    });
  }, [view, layout, drags, graph, badges, selection, setNodes]);

  const edges = useMemo(() => {
    const labels = edgeLabels(
      view.edges.filter((e) => e.id === hoveredEdge || (selection !== null && !e.dimmed))
    );
    const drawn = new Set(view.edges.map((e) => `${sourceEnd(e)}|${targetEnd(e)}`));
    return view.edges.map((e) =>
      toFlowEdge(e, labels.get(e.id), drawn.has(`${targetEnd(e)}|${sourceEnd(e)}`))
    );
  }, [view.edges, hoveredEdge, selection]);

  // Holds the camera until the user moves it, so opening the inspector or resizing the pane
  // does not push the target out of view. A hidden pane has no size, so its request waits.
  const heldCameraRef = useRef<CameraTarget | null>(null);
  const seenCameraRef = useRef<CameraTarget | null>(null);
  const shownCameraRef = useRef<CameraTarget | null>(null);
  if (seenCameraRef.current !== camera) {
    seenCameraRef.current = camera;
    heldCameraRef.current = camera;
  }
  // Read from a ref: a new view alone, such as one with fresh badges, must not move the camera.
  const viewRef = useRef(view);
  viewRef.current = view;
  useEffect(() => {
    const held = heldCameraRef.current;
    if (!isVisible || !canvasWidth || !canvasHeight || !held) return;
    // Only a new request glides. Following a new size must not: React Flow animates from its last
    // known size, which is zero right after the pane was hidden.
    const duration = shownCameraRef.current === held ? 0 : 220;
    shownCameraRef.current = held;
    const placed = applyDrags(layout, drags);
    const target = held.to === 'node' ? absoluteBox(placed, held.id) : undefined;
    const zoom = Math.min(MAX_FOCUS_ZOOM, Math.max(MIN_FOCUS_ZOOM, flow.getZoom()));
    if (target && target.width * zoom < canvasWidth && target.height * zoom < canvasHeight) {
      void flow.setCenter(target.x + target.width / 2, target.y + target.height / 2, { zoom, duration });
      return;
    }
    const box = target ?? boundsOf(litBoxes(placed, viewRef.current));
    void flow.fitBounds(box, { padding: 0.06, duration });
  }, [camera, isVisible, canvasWidth, canvasHeight, layout, flow]);

  return (
    <GraphNodeActionsContext.Provider value={actions}>
      <ReactFlow<GraphFlowNode, GraphFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionMode={ConnectionMode.Loose}
        onNodesChange={onNodesChange}
        onNodeClick={(_e, node) => {
          heldCameraRef.current = null; // the user is looking at this card, so it must stay put
          if (node.type === 'file') onCardClick(node.id);
        }}
        onNodeDragStop={(_e, _node, dragged) => {
          for (const n of dragged) {
            const box = n.type === 'folderBox' ? layout.groups.get(n.data.folder) : layout.nodes.get(n.id);
            if (box) drags.set(n.id, { dx: n.position.x - box.x, dy: n.position.y - box.y });
          }
        }}
        onNodeDoubleClick={(_e, node) => {
          if (node.type === 'folder') actions.onExpandFolder(node.data.view.folder);
        }}
        onNodeContextMenu={(e, node) => {
          e.preventDefault();
          onNodeMenu(e, node);
        }}
        onMoveStart={(event) => {
          if (event) heldCameraRef.current = null;
        }}
        onPointerDownCapture={(event) => {
          // The zoom buttons and the minimap move the view without an onMoveStart event.
          const target = event.target as Element;
          if (target.closest('.react-flow__controls, .react-flow__minimap')) heldCameraRef.current = null;
        }}
        onPaneClick={onClearSelection}
        onPaneContextMenu={(e) => e.preventDefault()}
        onEdgeMouseEnter={(_e, edge) => setHoveredEdge(edge.id)}
        onEdgeMouseLeave={() => setHoveredEdge(null)}
        nodesConnectable={false}
        elementsSelectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        zoomOnDoubleClick={false}
        onlyRenderVisibleElements={view.nodes.length > VIRTUALIZE_ABOVE}
        deleteKeyCode={null}
        minZoom={0.03}
        maxZoom={2}
        colorMode="dark"
      >
        <Background gap={24} size={1} color="rgba(255, 255, 255, 0.06)" />
        <Controls showInteractive={false} />
        {canvasWidth >= MINIMAP_MIN_WIDTH && (
          <MiniMap<GraphFlowNode>
            pannable
            zoomable
            nodeColor={(node) => {
              if (node.type === 'folderBox') return 'rgba(255, 255, 255, 0.05)';
              if (node.type === 'folder') return '#52525b';
              const { file, inCycle } = node.data.view;
              if (inCycle) return CYCLE_COLOR;
              return file.gitStatus ? gitColor(file.gitStatus) : '#71717a';
            }}
          />
        )}
      </ReactFlow>
    </GraphNodeActionsContext.Provider>
  );
};

