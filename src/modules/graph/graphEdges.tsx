import React, { useCallback, useContext } from 'react';
import {
  BaseEdge,
  Position,
  getBezierPath,
  useStore,
  type Edge,
  type EdgeProps,
  type Handle,
  type InternalNode,
} from '@xyflow/react';
import {
  CARD_SIDES,
  PORT_INSET,
  cardHandleId,
  pickNearestPorts,
  symbolHandleId,
  type Port,
  type Side,
} from './graphLayout';
import { GraphNodeActionsContext } from './graphNodes';

export interface GraphEdgeData extends Record<string, unknown> {
  sourceSymbolId?: string;
  targetSymbolId?: string;
  /** Another line runs the opposite way between the same two ends. */
  isTwoWay: boolean;
}

export type GraphFlowEdge = Edge<GraphEdgeData, 'nearest'>;

interface ResolvedEndpoints {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sourcePosition: Position;
  targetPosition: Position;
}

const SIDE_TO_POSITION: Record<Side, Position> = {
  top: Position.Top,
  right: Position.Right,
  bottom: Position.Bottom,
  left: Position.Left,
};

function handleToPort(node: InternalNode, handle: Handle, side: Side): Port {
  const x = node.internals.positionAbsolute.x + handle.x;
  const y = node.internals.positionAbsolute.y + handle.y;
  switch (side) {
    case 'top':
      return { side, x: x + handle.width / 2, y };
    case 'right':
      return { side, x: x + handle.width, y: y + handle.height / 2 };
    case 'bottom':
      return { side, x: x + handle.width / 2, y: y + handle.height };
    case 'left':
      return { side, x, y: y + handle.height / 2 };
  }
}

function portsOf(node: InternalNode, symbolId: string | undefined): Port[] {
  const data = node.data as { stretchedX?: boolean; stretchedY?: boolean } | undefined;
  const { x, y } = node.internals.positionAbsolute;
  const width = node.measured?.width ?? node.width ?? 0;
  const height = node.measured?.height ?? node.height ?? 0;
  const xSpan =
    data?.stretchedX && width > PORT_INSET * 2
      ? { min: x + PORT_INSET, max: x + width - PORT_INSET }
      : undefined;
  const ySpan =
    data?.stretchedY && height > PORT_INSET * 2
      ? { min: y + PORT_INSET, max: y + height - PORT_INSET }
      : undefined;

  const handles = node.internals.handleBounds?.source;
  if (handles && handles.length > 0) {
    if (symbolId) {
      const symbolPorts: Port[] = [];
      for (const side of ['left', 'right'] as const) {
        const handle = handles.find((h) => h.id === symbolHandleId(symbolId, side));
        if (handle) symbolPorts.push(handleToPort(node, handle, side));
      }
      if (symbolPorts.length > 0) return symbolPorts;
    }
    const cardPorts: Port[] = [];
    for (const side of CARD_SIDES) {
      const handle = handles.find((h) => h.id === cardHandleId(side));
      if (handle) {
        const base = handleToPort(node, handle, side);
        const span = side === 'top' || side === 'bottom' ? xSpan : ySpan;
        cardPorts.push(span ? { ...base, ...span } : base);
      }
    }
    if (cardPorts.length > 0) return cardPorts;
  }
  return [
    { side: 'top', x: x + width / 2, y, ...xSpan },
    { side: 'right', x: x + width, y: y + height / 2, ...ySpan },
    { side: 'bottom', x: x + width / 2, y: y + height, ...xSpan },
    { side: 'left', x, y: y + height / 2, ...ySpan },
  ];
}

function sameEndpoints(a: ResolvedEndpoints | null, b: ResolvedEndpoints | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.sourceX === b.sourceX &&
    a.sourceY === b.sourceY &&
    a.targetX === b.targetX &&
    a.targetY === b.targetY &&
    a.sourcePosition === b.sourcePosition &&
    a.targetPosition === b.targetPosition
  );
}

const NearestEdge: React.FC<EdgeProps<GraphFlowEdge>> = ({
  id,
  source,
  target,
  data,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  style,
  markerStart,
  markerEnd,
  interactionWidth,
}) => {
  const direction = useContext(GraphNodeActionsContext)?.direction ?? 'TB';
  const sourceSymbolId = data?.sourceSymbolId;
  const targetSymbolId = data?.targetSymbolId;
  const isTwoWay = data?.isTwoWay ?? false;

  const endpoints = useStore(
    useCallback(
      (s): ResolvedEndpoints | null => {
        const sourceNode = s.nodeLookup.get(source);
        const targetNode = s.nodeLookup.get(target);
        if (!sourceNode || !targetNode) return null;
        const { source: sPort, target: tPort } = pickNearestPorts(
          portsOf(sourceNode, sourceSymbolId),
          portsOf(targetNode, targetSymbolId),
          direction,
          isTwoWay
        );
        return {
          sourceX: sPort.x,
          sourceY: sPort.y,
          targetX: tPort.x,
          targetY: tPort.y,
          sourcePosition: SIDE_TO_POSITION[sPort.side],
          targetPosition: SIDE_TO_POSITION[tPort.side],
        };
      },
      [source, target, sourceSymbolId, targetSymbolId, direction, isTwoWay]
    ),
    sameEndpoints
  );

  if (!endpoints) return null;
  const [path, middleX, middleY] = getBezierPath(endpoints);
  // Near its own source, so the labels of the two directions stay apart.
  const { sourceX, sourceY, targetX, targetY } = endpoints;
  const labelX = isTwoWay ? sourceX + (targetX - sourceX) * 0.28 : middleX;
  const labelY = isTwoWay ? sourceY + (targetY - sourceY) * 0.28 : middleY;
  return (
    <BaseEdge
      id={id}
      path={path}
      labelX={labelX}
      labelY={labelY}
      label={label}
      labelStyle={labelStyle}
      labelShowBg={labelShowBg}
      labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
      style={style}
      markerStart={markerStart}
      markerEnd={markerEnd}
      interactionWidth={interactionWidth}
    />
  );
};

export const edgeTypes = {
  nearest: React.memo(NearestEdge),
};
