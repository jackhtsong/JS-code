import type { FolderKey, GraphView } from './graphViewModel';

export type LayoutDirection = 'LR' | 'TB';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Set when a card was stretched horizontally so top/bottom borders accept ports along their span. */
  stretchedX?: boolean;
  /** Set when a card was stretched vertically so left/right borders accept ports along their span. */
  stretchedY?: boolean;
}

export const GROUP_PADDING = 16;
export const GROUP_HEADER = 34;
export const PORT_INSET = 14;

export interface GraphLayout {
  /** Positions of file and closed-folder cards, relative to their parent group (or canvas if top-level). */
  nodes: Map<string, Box>;
  /** Positions of open folder boxes, relative to their parent group (or canvas if top-level). */
  groups: Map<FolderKey, Box>;
  /** Parent open folder for each nested group (absent for top-level groups). */
  groupParents: Map<FolderKey, FolderKey>;
  /** Parent open folder for each node (absent for top-level closed folders). */
  nodeParents: Map<string, FolderKey>;
}

export const groupId = (folder: FolderKey): string => `group:${folder}`;

/** Absolute canvas offset of an open folder box's top-left corner. */
export function absoluteGroupOffset(layout: GraphLayout, folder: FolderKey | undefined): { x: number; y: number } {
  let x = 0;
  let y = 0;
  let cur = folder;
  while (cur !== undefined) {
    const box = layout.groups.get(cur);
    if (!box) break;
    x += box.x;
    y += box.y;
    cur = layout.groupParents.get(cur);
  }
  return { x, y };
}

/** Absolute canvas box of any open folder group. */
export function absoluteGroupBox(layout: GraphLayout, folder: FolderKey): Box | undefined {
  const box = layout.groups.get(folder);
  if (!box) return undefined;
  const offset = absoluteGroupOffset(layout, layout.groupParents.get(folder));
  return { ...box, x: box.x + offset.x, y: box.y + offset.y };
}

/** Absolute canvas box of any file or closed-folder card. */
export function absoluteNodeBox(layout: GraphLayout, id: string): Box | undefined {
  const box = layout.nodes.get(id);
  if (!box) return undefined;
  const offset = absoluteGroupOffset(layout, layout.nodeParents.get(id));
  return { ...box, x: box.x + offset.x, y: box.y + offset.y };
}

export type Side = 'top' | 'right' | 'bottom' | 'left';
export const CARD_SIDES: readonly Side[] = ['top', 'right', 'bottom', 'left'];

export interface Port {
  side: Side;
  x: number;
  y: number;
  /** Optional movable range along the side's axis (x-range for top/bottom, y-range for left/right). */
  min?: number;
  max?: number;
}

export const cardHandleId = (side: Side): string => `card:${side}`;
export const symbolHandleId = (symbolId: string, side: 'left' | 'right'): string =>
  `sym:${symbolId}:${side}`;

const NORMAL: Record<Side, { x: number; y: number }> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};

const SIDE_PRIORITY: Record<LayoutDirection, Record<Side, number>> = {
  LR: { right: 0, left: 1, bottom: 2, top: 3 },
  TB: { bottom: 0, top: 1, right: 2, left: 3 },
};

const FACING_EPS = 0.5;
const TIE_EPS = 0.5;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function closest1D(sMin: number, sMax: number, tMin: number, tMax: number): [number, number] {
  const lo = Math.max(sMin, tMin);
  const hi = Math.min(sMax, tMax);
  if (lo <= hi) {
    const mid = (lo + hi) / 2;
    return [mid, mid];
  }
  if (sMax < tMin) return [sMax, tMin];
  return [sMin, tMax];
}

function resolvePortPair(source: Port, target: Port): { source: Port; target: Port } {
  const sHoriz = source.side === 'top' || source.side === 'bottom';
  const tHoriz = target.side === 'top' || target.side === 'bottom';
  const sMin = source.min ?? (sHoriz ? source.x : source.y);
  const sMax = source.max ?? (sHoriz ? source.x : source.y);
  const tMin = target.min ?? (tHoriz ? target.x : target.y);
  const tMax = target.max ?? (tHoriz ? target.x : target.y);

  let sx = source.x;
  let sy = source.y;
  let tx = target.x;
  let ty = target.y;

  if (sHoriz && tHoriz) {
    [sx, tx] = closest1D(sMin, sMax, tMin, tMax);
  } else if (!sHoriz && !tHoriz) {
    [sy, ty] = closest1D(sMin, sMax, tMin, tMax);
  } else if (sHoriz) {
    sx = clamp(tx + NORMAL[target.side].x * PORT_INSET, sMin, sMax);
    ty = clamp(sy + NORMAL[source.side].y * PORT_INSET, tMin, tMax);
  } else {
    sy = clamp(ty + NORMAL[target.side].y * PORT_INSET, sMin, sMax);
    tx = clamp(sx + NORMAL[source.side].x * PORT_INSET, tMin, tMax);
  }
  return {
    source: { side: source.side, x: sx, y: sy },
    target: { side: target.side, x: tx, y: ty },
  };
}

const TWO_WAY_SHIFT = 5;

/** Moves both ends to one side of the line. The opposite connection moves to the other side. */
function shiftAside(source: Port, target: Port): { source: Port; target: Port } {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const shift = (port: Port): Port =>
    port.side === 'top' || port.side === 'bottom'
      ? { ...port, x: port.x + Math.sign(-dy || dx) * TWO_WAY_SHIFT }
      : { ...port, y: port.y + Math.sign(dx || -dy) * TWO_WAY_SHIFT };
  return { source: shift(source), target: shift(target) };
}

/** Picks the pair of source/target ports closest to each other without turning back through a card.
 *  `isTwoWay` keeps the line clear of one that runs the opposite way between the same ends. */
export function pickNearestPorts(
  sourcePorts: readonly Port[],
  targetPorts: readonly Port[],
  direction: LayoutDirection = 'TB',
  isTwoWay = false
): { source: Port; target: Port } {
  const priority = SIDE_PRIORITY[direction];
  const pairs: Array<{ source: Port; target: Port; dist: number; back: number; isForward: boolean }> = [];
  for (const rawSource of sourcePorts) {
    const ns = NORMAL[rawSource.side];
    for (const rawTarget of targetPorts) {
      const nt = NORMAL[rawTarget.side];
      const { source, target } = resolvePortPair(rawSource, rawTarget);
      const dx = target.x - source.x;
      const dy = target.y - source.y;
      const sBack = Math.max(0, -(dx * ns.x + dy * ns.y));
      const tBack = Math.max(0, dx * nt.x + dy * nt.y);
      pairs.push({
        source,
        target,
        dist: Math.hypot(dx, dy),
        back: sBack + tBack,
        isForward: sBack <= FACING_EPS && tBack <= FACING_EPS,
      });
    }
  }
  const forward = pairs.filter((p) => p.isForward);
  const candidates = forward.length > 0 ? forward : pairs;
  const cost = (p: (typeof pairs)[number]) => (forward.length > 0 ? p.dist : p.dist + p.back * 2);
  let minCost = Infinity;
  for (const p of candidates) minCost = Math.min(minCost, cost(p));
  let best = candidates[0];
  let bestCost = cost(best);
  for (const p of candidates) {
    const c = cost(p);
    if (c > minCost + TIE_EPS) continue;
    if (
      bestCost > minCost + TIE_EPS ||
      priority[p.source.side] < priority[best.source.side] ||
      (priority[p.source.side] === priority[best.source.side] &&
        priority[p.target.side] < priority[best.target.side])
    ) {
      best = p;
      bestCost = c;
    }
  }
  return isTwoWay ? shiftAside(best.source, best.target) : { source: best.source, target: best.target };
}

export interface LayoutCrossingMetrics {
  crossings: number;
  cardOverlaps: number;
  totalLength: number;
}

interface LinkEntry {
  from: string;
  to: string;
  sSide: Side;
  tSide: Side;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  len: number;
}

interface Lane {
  container: FolderKey | null;
  order: string[];
  origin: number;
  gaps: number[];
  mainPos: Map<string, number>;
  sizes: Map<string, { width: number; height: number; stretchedX?: boolean; stretchedY?: boolean }>;
}

const MAX_EXACT_LINKS = 350;
const MAX_CHECK_BUDGET = 300_000;
const MAX_STRETCH_BUDGET = 150_000;
const MAX_PASSES = 4;
const MAX_LANE_SIFT = 20;
const CROSSING_WEIGHT = 100_000;
const EPS = 1e-6;

const MAX_CROSS_WIDTH = 920;
const MAX_CROSS_HEIGHT_EXTRA = 360;
const MAX_CROSS_HEIGHT_FLOOR = 480;
const MAX_MAIN_WIDTH = 560;
const MAX_MAIN_HEIGHT_EXTRA = 240;
const MAX_MAIN_HEIGHT_FLOOR = 320;
const MIN_STRETCH_DELTA = 12;
const CONGESTION_GAP = 18;
const CONGESTION_BONUS = 60;
const SOFT_STRETCH_COST = 0.3;
const MIN_SOFT_GAIN = 60;
const HARD_STRETCH_COST = 0.25;
const MAX_STRETCH_TARGETS = 6;
const MAX_STRETCH_PASSES = 2;

export function boxPorts(box: Box): Port[] {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const xSpan =
    box.stretchedX && box.width > PORT_INSET * 2
      ? { min: box.x + PORT_INSET, max: box.x + box.width - PORT_INSET }
      : undefined;
  const ySpan =
    box.stretchedY && box.height > PORT_INSET * 2
      ? { min: box.y + PORT_INSET, max: box.y + box.height - PORT_INSET }
      : undefined;
  return [
    { side: 'top', x: cx, y: box.y, ...xSpan },
    { side: 'right', x: box.x + box.width, y: cy, ...ySpan },
    { side: 'bottom', x: cx, y: box.y + box.height, ...xSpan },
    { side: 'left', x: box.x, y: cy, ...ySpan },
  ];
}

function boxesOverlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

function cross2d(px: number, py: number, qx: number, qy: number, rx: number, ry: number): number {
  return (qx - px) * (ry - py) - (qy - py) * (rx - px);
}

function onSegment(px: number, py: number, qx: number, qy: number, rx: number, ry: number): boolean {
  return (
    rx >= Math.min(px, qx) - EPS &&
    rx <= Math.max(px, qx) + EPS &&
    ry >= Math.min(py, qy) - EPS &&
    ry <= Math.max(py, qy) + EPS
  );
}

/** True when two segments between distinct cards cross or overlap. */
function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  if (
    Math.max(ax, bx) < Math.min(cx, dx) - EPS ||
    Math.max(cx, dx) < Math.min(ax, bx) - EPS ||
    Math.max(ay, by) < Math.min(cy, dy) - EPS ||
    Math.max(cy, dy) < Math.min(ay, by) - EPS
  ) {
    return false;
  }
  const d1 = cross2d(ax, ay, bx, by, cx, cy);
  const d2 = cross2d(ax, ay, bx, by, dx, dy);
  const d3 = cross2d(cx, cy, dx, dy, ax, ay);
  const d4 = cross2d(cx, cy, dx, dy, bx, by);
  if (
    ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
    ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
  ) {
    return true;
  }
  if (Math.abs(d1) <= EPS && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(d2) <= EPS && onSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(d3) <= EPS && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(d4) <= EPS && onSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

/** True when a connector segment cuts through the interior of another card's box. */
function segmentHitsBox(ax: number, ay: number, bx: number, by: number, box: Box): boolean {
  const minX = box.x + 1;
  const maxX = box.x + box.width - 1;
  const minY = box.y + 1;
  const maxY = box.y + box.height - 1;
  if (minX >= maxX || minY >= maxY) return false;
  if (
    Math.max(ax, bx) < minX ||
    Math.min(ax, bx) > maxX ||
    Math.max(ay, by) < minY ||
    Math.min(ay, by) > maxY
  ) {
    return false;
  }
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, ax - minX) && clip(dx, maxX - ax) && clip(-dy, ay - minY) && clip(dy, maxY - ay);
}

function uniqueUndirectedLinks(links: Array<[string, string]>): Array<[string, string]> {
  const seen = new Set<string>();
  const unique: Array<[string, string]> = [];
  for (const [a, b] of links) {
    if (a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push([a, b]);
  }
  return unique;
}

function buildLinkGeometry(
  from: string,
  to: string,
  fromBox: Box,
  toBox: Box,
  direction: LayoutDirection
): LinkEntry {
  const { source, target } = pickNearestPorts(boxPorts(fromBox), boxPorts(toBox), direction);
  return {
    from,
    to,
    sSide: source.side,
    tSide: target.side,
    sx: source.x,
    sy: source.y,
    tx: target.x,
    ty: target.y,
    len: Math.hypot(target.x - source.x, target.y - source.y),
  };
}

function absoluteCardBoxes(view: Pick<GraphView, 'nodes'>, layout: GraphLayout): Map<string, Box> {
  const boxes = new Map<string, Box>();
  for (const node of view.nodes) {
    const abs = absoluteNodeBox(layout, node.id);
    if (abs) boxes.set(node.id, abs);
  }
  return boxes;
}

/** Measures connector crossings, connector-through-card overlaps, and total connector length. */
export function measureLayoutCrossings(
  view: Pick<GraphView, 'nodes' | 'links'>,
  layout: GraphLayout,
  direction: LayoutDirection
): LayoutCrossingMetrics {
  const boxes = absoluteCardBoxes(view, layout);
  const links = uniqueUndirectedLinks(view.links)
    .filter(([a, b]) => boxes.has(a) && boxes.has(b))
    .map(([a, b]) => buildLinkGeometry(a, b, boxes.get(a)!, boxes.get(b)!, direction));
  let crossings = 0;
  let cardOverlaps = 0;
  let totalLength = 0;
  for (let i = 0; i < links.length; i++) {
    const e1 = links[i];
    totalLength += e1.len;
    for (let j = i + 1; j < links.length; j++) {
      const e2 = links[j];
      if (e1.from === e2.from || e1.from === e2.to || e1.to === e2.from || e1.to === e2.to) continue;
      if (segmentsCross(e1.sx, e1.sy, e1.tx, e1.ty, e2.sx, e2.sy, e2.tx, e2.ty)) crossings++;
    }
    for (const [cardId, box] of boxes) {
      if (cardId === e1.from || cardId === e1.to) continue;
      if (segmentHitsBox(e1.sx, e1.sy, e1.tx, e1.ty, box)) cardOverlaps++;
    }
  }
  return { crossings, cardOverlaps, totalLength };
}

/** Groups sibling items sharing a rank band (same column in LR, same row in TB) into reorderable lanes. */
function extractLanes(
  container: FolderKey | null,
  entries: Array<{ id: string; box: Box }>,
  direction: LayoutDirection
): Lane[] {
  if (entries.length < 2) return [];
  const isLR = direction === 'LR';
  const mainStart = (b: Box) => (isLR ? b.x : b.y);
  const mainEnd = (b: Box) => (isLR ? b.x + b.width : b.y + b.height);
  const crossStart = (b: Box) => (isLR ? b.y : b.x);
  const crossEnd = (b: Box) => (isLR ? b.y + b.height : b.x + b.width);

  const byMain = [...entries].sort((a, b) => mainStart(a.box) - mainStart(b.box));
  const clusters: Array<Array<{ id: string; box: Box }>> = [[byMain[0]]];
  let clusterEnd = mainEnd(byMain[0].box);
  for (let i = 1; i < byMain.length; i++) {
    const entry = byMain[i];
    if (mainStart(entry.box) < clusterEnd - 1) {
      clusters[clusters.length - 1].push(entry);
      clusterEnd = Math.max(clusterEnd, mainEnd(entry.box));
    } else {
      clusters.push([entry]);
      clusterEnd = mainEnd(entry.box);
    }
  }

  const lanes: Lane[] = [];
  for (const cluster of clusters) {
    if (cluster.length < 2) continue;
    cluster.sort((a, b) => crossStart(a.box) - crossStart(b.box));
    let clean = true;
    for (let i = 1; i < cluster.length; i++) {
      if (crossEnd(cluster[i - 1].box) > crossStart(cluster[i].box) + 1) {
        clean = false;
        break;
      }
    }
    if (!clean) continue;
    const gaps: number[] = [];
    for (let i = 0; i < cluster.length - 1; i++) {
      gaps.push(crossStart(cluster[i + 1].box) - crossEnd(cluster[i].box));
    }
    lanes.push({
      container,
      order: cluster.map((e) => e.id),
      origin: crossStart(cluster[0].box),
      gaps,
      mainPos: new Map(cluster.map((e) => [e.id, mainStart(e.box)])),
      sizes: new Map(
        cluster.map((e) => [
          e.id,
          {
            width: e.box.width,
            height: e.box.height,
            stretchedX: e.box.stretchedX,
            stretchedY: e.box.stretchedY,
          },
        ])
      ),
    });
  }
  return lanes;
}

function reflowLane(lane: Lane, order: string[], direction: LayoutDirection): Map<string, Box> {
  const isLR = direction === 'LR';
  const result = new Map<string, Box>();
  let cursor = lane.origin;
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const main = lane.mainPos.get(id)!;
    const { width, height, stretchedX, stretchedY } = lane.sizes.get(id)!;
    const box: Box = isLR
      ? { x: main, y: cursor, width, height }
      : { x: cursor, y: main, width, height };
    if (stretchedX) box.stretchedX = true;
    if (stretchedY) box.stretchedY = true;
    result.set(id, box);
    cursor += (isLR ? height : width) + (lane.gaps[i] ?? 0);
  }
  return result;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sampleSorted(values: number[], maxCount: number): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const unique: number[] = [];
  for (const v of sorted) {
    if (unique.length === 0 || v - unique[unique.length - 1] >= 2) unique.push(v);
  }
  if (unique.length <= maxCount) return unique;
  const out: number[] = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * (unique.length - 1)) / (maxCount - 1));
    out.push(unique[idx]);
  }
  return out;
}

function portCongestion(
  cardId: string,
  edgeIndices: readonly number[],
  getEdge: (idx: number) => LinkEntry
): number {
  const bySide: Record<Side, number[]> = { top: [], right: [], bottom: [], left: [] };
  for (const idx of edgeIndices) {
    const e = getEdge(idx);
    const isFrom = e.from === cardId;
    const side = isFrom ? e.sSide : e.tSide;
    const coord =
      side === 'top' || side === 'bottom' ? (isFrom ? e.sx : e.tx) : isFrom ? e.sy : e.ty;
    bySide[side].push(coord);
  }
  let congestion = 0;
  for (const side of CARD_SIDES) {
    const coords = bySide[side];
    if (coords.length < 2) continue;
    coords.sort((a, b) => a - b);
    for (let i = 1; i < coords.length; i++) {
      if (coords[i] - coords[i - 1] < CONGESTION_GAP) congestion++;
    }
  }
  return congestion;
}

function stretchedSideStats(
  cardId: string,
  axis: 'x' | 'y',
  edgeIndices: readonly number[],
  getEdge: (idx: number) => LinkEntry
): { count: number; spread: number } {
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const idx of edgeIndices) {
    const e = getEdge(idx);
    const isFrom = e.from === cardId;
    const side = isFrom ? e.sSide : e.tSide;
    const matches =
      axis === 'x' ? side === 'top' || side === 'bottom' : side === 'left' || side === 'right';
    if (!matches) continue;
    const coord = axis === 'x' ? (isFrom ? e.sx : e.tx) : isFrom ? e.sy : e.ty;
    count++;
    if (coord < min) min = coord;
    if (coord > max) max = coord;
  }
  return { count, spread: count >= 2 ? max - min : 0 };
}

/** Reorders items within rank lanes at every folder nesting level and stretches cards when it reduces tangling. */
export function minimizeCrossings(
  view: Pick<GraphView, 'nodes' | 'links'>,
  layout: GraphLayout,
  direction: LayoutDirection
): void {
  const rawLinks = uniqueUndirectedLinks(view.links);
  if (rawLinks.length === 0) return;

  const isLR = direction === 'LR';
  const crossCenter = (b: Box) => (isLR ? b.y + b.height / 2 : b.x + b.width / 2);
  const absBoxes = absoluteCardBoxes(view, layout);

  const folderByGroupId = new Map<string, FolderKey>();
  const childrenOf = new Map<FolderKey | null, string[]>([[null, []]]);
  for (const folder of layout.groups.keys()) {
    const gid = groupId(folder);
    folderByGroupId.set(gid, folder);
    childrenOf.set(folder, []);
  }
  for (const folder of layout.groups.keys()) {
    const parent = layout.groupParents.get(folder) ?? null;
    childrenOf.get(parent)!.push(groupId(folder));
  }
  for (const node of view.nodes) {
    const parent = layout.nodeParents.get(node.id) ?? null;
    childrenOf.get(parent)!.push(node.id);
  }

  // Descendant leaf cards under every item (a leaf card owns itself; a group owns all cards inside it).
  const cardsUnder = new Map<string, string[]>();
  const cardMembership = new Map<string, Set<string>>();
  for (const node of view.nodes) {
    cardsUnder.set(node.id, [node.id]);
    cardMembership.set(node.id, new Set([node.id]));
    let cur = layout.nodeParents.get(node.id);
    while (cur !== undefined) {
      const gid = groupId(cur);
      const list = cardsUnder.get(gid);
      if (list) list.push(node.id);
      else cardsUnder.set(gid, [node.id]);
      const set = cardMembership.get(gid);
      if (set) set.add(node.id);
      else cardMembership.set(gid, new Set([node.id]));
      cur = layout.groupParents.get(cur);
    }
  }

  const linkedCards = new Set<string>();
  const neighbors = new Map<string, string[]>();
  for (const [a, b] of rawLinks) {
    if (!absBoxes.has(a) || !absBoxes.has(b)) continue;
    linkedCards.add(a);
    linkedCards.add(b);
    neighbors.set(a, [...(neighbors.get(a) ?? []), b]);
    neighbors.set(b, [...(neighbors.get(b) ?? []), a]);
  }

  const localBoxOf = (itemId: string): Box => {
    const folder = folderByGroupId.get(itemId);
    return folder !== undefined ? layout.groups.get(folder)! : layout.nodes.get(itemId)!;
  };
  const setLocalBox = (itemId: string, box: Box) => {
    const folder = folderByGroupId.get(itemId);
    if (folder !== undefined) layout.groups.set(folder, box);
    else layout.nodes.set(itemId, box);
  };

  // Collect lanes top-down (root canvas first, then outer folders down to deepest folders).
  const depthOf = (folder: FolderKey): number => {
    let d = 0;
    let cur = layout.groupParents.get(folder);
    while (cur !== undefined) {
      d++;
      cur = layout.groupParents.get(cur);
    }
    return d;
  };
  const containers: Array<FolderKey | null> = [
    null,
    ...[...layout.groups.keys()].sort((a, b) => depthOf(a) - depthOf(b)),
  ];

  const buildLanes = (skipStretched = false): Lane[] => {
    const result: Lane[] = [];
    for (const container of containers) {
      const linkedChildren = (childrenOf.get(container) ?? [])
        .filter((id) => (cardsUnder.get(id) ?? []).some((c) => linkedCards.has(c)))
        .map((id) => ({ id, box: localBoxOf(id) }));
      for (const lane of extractLanes(container, linkedChildren, direction)) {
        if (
          skipStretched &&
          lane.order.some((id) => {
            const b = localBoxOf(id);
            return Boolean(b.stretchedX || b.stretchedY);
          })
        ) {
          continue;
        }
        result.push(lane);
      }
    }
    return result;
  };
  const lanes = buildLanes();

  const barycenterOrder = (lane: Lane): string[] => {
    const scores = new Map<string, number>();
    lane.order.forEach((itemId, index) => {
      const own = cardMembership.get(itemId)!;
      let sum = 0;
      let count = 0;
      for (const cardId of cardsUnder.get(itemId) ?? []) {
        for (const other of neighbors.get(cardId) ?? []) {
          if (own.has(other)) continue;
          sum += crossCenter(absBoxes.get(other)!);
          count++;
        }
      }
      if (count > 0) {
        scores.set(itemId, sum / count);
      } else {
        const ownCards = cardsUnder.get(itemId) ?? [];
        const fallback =
          ownCards.length > 0
            ? ownCards.reduce((s, c) => s + crossCenter(absBoxes.get(c)!), 0) / ownCards.length
            : crossCenter(localBoxOf(itemId));
        scores.set(itemId, fallback + index * 1e-4);
      }
    });
    const originalIndex = new Map(lane.order.map((id, i) => [id, i]));
    return [...lane.order].sort(
      (a, b) => scores.get(a)! - scores.get(b)! || originalIndex.get(a)! - originalIndex.get(b)!
    );
  };

  const lanePlacement = (
    lane: Lane,
    order: string[]
  ): { local: Map<string, Box>; cards: Map<string, Box> } | null => {
    const nextLocal = reflowLane(lane, order, direction);
    const laneSet = new Set(order);
    const parentBox = lane.container !== null ? layout.groups.get(lane.container)! : null;
    const siblings = childrenOf.get(lane.container) ?? [];
    for (const [, moved] of nextLocal) {
      if (
        parentBox &&
        (moved.x < 0 ||
          moved.y < 0 ||
          moved.x + moved.width > parentBox.width + 0.5 ||
          moved.y + moved.height > parentBox.height + 0.5)
      ) {
        return null;
      }
      for (const siblingId of siblings) {
        if (!laneSet.has(siblingId) && boxesOverlap(moved, localBoxOf(siblingId))) return null;
      }
    }
    const cards = new Map<string, Box>();
    for (const [itemId, nextBox] of nextLocal) {
      const prevBox = localBoxOf(itemId);
      const dx = nextBox.x - prevBox.x;
      const dy = nextBox.y - prevBox.y;
      if (dx === 0 && dy === 0) continue;
      for (const cardId of cardsUnder.get(itemId) ?? []) {
        const prevAbs = absBoxes.get(cardId)!;
        cards.set(cardId, { ...prevAbs, x: prevAbs.x + dx, y: prevAbs.y + dy });
      }
    }
    return { local: nextLocal, cards };
  };

  const commitLane = (
    lane: Lane,
    order: string[],
    placed: { local: Map<string, Box>; cards: Map<string, Box> }
  ) => {
    lane.order = order;
    for (const [itemId, box] of placed.local) setLocalBox(itemId, box);
    for (const [cardId, box] of placed.cards) absBoxes.set(cardId, box);
  };

  if (rawLinks.length > MAX_EXACT_LINKS) {
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      let changed = false;
      for (const lane of lanes) {
        const order = barycenterOrder(lane);
        if (sameOrder(order, lane.order)) continue;
        const placed = lanePlacement(lane, order);
        if (placed && placed.cards.size > 0) {
          commitLane(lane, order, placed);
          changed = true;
        }
      }
      if (!changed) break;
    }
    return;
  }

  // Exact 2D crossing + card-overlap + edge-length delta evaluator.
  const edges: LinkEntry[] = rawLinks
    .filter(([a, b]) => absBoxes.has(a) && absBoxes.has(b))
    .map(([a, b]) => buildLinkGeometry(a, b, absBoxes.get(a)!, absBoxes.get(b)!, direction));
  const incident = new Map<string, number[]>();
  edges.forEach((e, idx) => {
    incident.set(e.from, [...(incident.get(e.from) ?? []), idx]);
    incident.set(e.to, [...(incident.get(e.to) ?? []), idx]);
  });
  const allCardIds = [...absBoxes.keys()];
  let budgetUsed = 0;

  const evaluateDelta = (
    movedCards: Map<string, Box>
  ): {
    delta: number;
    deltaCrossings: number;
    deltaOverlaps: number;
    deltaLength: number;
    updatedEdges: Map<number, LinkEntry>;
  } => {
    const affectedSet = new Set<number>();
    for (const cardId of movedCards.keys()) {
      for (const idx of incident.get(cardId) ?? []) affectedSet.add(idx);
    }
    const updatedEdges = new Map<number, LinkEntry>();
    let deltaLength = 0;
    for (const idx of affectedSet) {
      const old = edges[idx];
      const next = buildLinkGeometry(
        old.from,
        old.to,
        movedCards.get(old.from) ?? absBoxes.get(old.from)!,
        movedCards.get(old.to) ?? absBoxes.get(old.to)!,
        direction
      );
      updatedEdges.set(idx, next);
      deltaLength += next.len - old.len;
    }

    let deltaCrossings = 0;
    for (const i of affectedSet) {
      const oldI = edges[i];
      const newI = updatedEdges.get(i)!;
      for (let j = 0; j < edges.length; j++) {
        if (j === i || (affectedSet.has(j) && j < i)) continue;
        const oldJ = edges[j];
        if (oldI.from === oldJ.from || oldI.from === oldJ.to || oldI.to === oldJ.from || oldI.to === oldJ.to) {
          continue;
        }
        const newJ = updatedEdges.get(j) ?? oldJ;
        const was = segmentsCross(oldI.sx, oldI.sy, oldI.tx, oldI.ty, oldJ.sx, oldJ.sy, oldJ.tx, oldJ.ty);
        const now = segmentsCross(newI.sx, newI.sy, newI.tx, newI.ty, newJ.sx, newJ.sy, newJ.tx, newJ.ty);
        if (was !== now) deltaCrossings += now ? 1 : -1;
        budgetUsed++;
      }
    }

    let deltaOverlaps = 0;
    for (const i of affectedSet) {
      const oldI = edges[i];
      const newI = updatedEdges.get(i)!;
      for (const cardId of allCardIds) {
        if (cardId === oldI.from || cardId === oldI.to) continue;
        const oldBox = absBoxes.get(cardId)!;
        const newBox = movedCards.get(cardId) ?? oldBox;
        const was = segmentHitsBox(oldI.sx, oldI.sy, oldI.tx, oldI.ty, oldBox);
        const now = segmentHitsBox(newI.sx, newI.sy, newI.tx, newI.ty, newBox);
        if (was !== now) deltaOverlaps += now ? 1 : -1;
        budgetUsed++;
      }
    }
    for (const [cardId, newBox] of movedCards) {
      const oldBox = absBoxes.get(cardId)!;
      for (let j = 0; j < edges.length; j++) {
        if (affectedSet.has(j)) continue;
        const edge = edges[j];
        if (edge.from === cardId || edge.to === cardId) continue;
        const was = segmentHitsBox(edge.sx, edge.sy, edge.tx, edge.ty, oldBox);
        const now = segmentHitsBox(edge.sx, edge.sy, edge.tx, edge.ty, newBox);
        if (was !== now) deltaOverlaps += now ? 1 : -1;
        budgetUsed++;
      }
    }

    return {
      delta: (deltaCrossings + deltaOverlaps) * CROSSING_WEIGHT + deltaLength,
      deltaCrossings,
      deltaOverlaps,
      deltaLength,
      updatedEdges,
    };
  };

  const tryLaneOrder = (lane: Lane, order: string[]): boolean => {
    if (sameOrder(order, lane.order)) return false;
    const placed = lanePlacement(lane, order);
    if (!placed || placed.cards.size === 0) return false;
    const { delta, updatedEdges } = evaluateDelta(placed.cards);
    if (delta >= -0.5) return false;
    commitLane(lane, order, placed);
    for (const [idx, next] of updatedEdges) edges[idx] = next;
    return true;
  };

  const optimizeLanes = (targetLanes: Lane[], maxPasses: number, budgetLimit: number) => {
    for (let pass = 0; pass < maxPasses && budgetUsed < budgetLimit; pass++) {
      let improved = false;
      for (const lane of targetLanes) {
        if (tryLaneOrder(lane, barycenterOrder(lane))) improved = true;
        const k = lane.order.length;
        if (k < 2 || k > MAX_LANE_SIFT || budgetUsed >= budgetLimit) continue;
        for (let i = 0; i < k && budgetUsed < budgetLimit; i++) {
          for (let j = i + 1; j < k && budgetUsed < budgetLimit; j++) {
            const swapped = [...lane.order];
            [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
            if (tryLaneOrder(lane, swapped)) improved = true;
          }
        }
        if (k >= 3) {
          for (let i = 0; i < k && budgetUsed < budgetLimit; i++) {
            const item = lane.order[i];
            for (let target = 0; target < k && budgetUsed < budgetLimit; target++) {
              if (Math.abs(target - i) <= 1) continue;
              const shifted = [...lane.order];
              shifted.splice(i, 1);
              shifted.splice(target, 0, item);
              if (tryLaneOrder(lane, shifted)) {
                improved = true;
                break;
              }
            }
          }
        }
      }
      if (!improved) break;
    }
  };

  if (lanes.length > 0) optimizeLanes(lanes, MAX_PASSES, MAX_CHECK_BUDGET);

  // Stretch individual cards (primarily along the cross-axis) when it eliminates crossings,
  // card overlaps, or crowded diagonal fans without colliding with neighbors or folder boxes.
  const baseSizes = new Map<string, { width: number; height: number }>();
  for (const [cardId, box] of absBoxes) {
    baseSizes.set(cardId, { width: box.width, height: box.height });
  }

  const containerGap = (container: FolderKey | null): number => {
    if (container === null) return 44;
    const kids = childrenOf.get(container) ?? [];
    return kids.some((id) => folderByGroupId.has(id)) ? 32 : 24;
  };

  const absBoxOfItem = (itemId: string): Box => {
    const folder = folderByGroupId.get(itemId);
    return folder !== undefined ? absoluteGroupBox(layout, folder)! : absBoxes.get(itemId)!;
  };

  const freeSpan = (cardId: string, axis: 'x' | 'y'): [number, number] => {
    const startOf = (b: Box) => (axis === 'x' ? b.x : b.y);
    const endOf = (b: Box) => (axis === 'x' ? b.x + b.width : b.y + b.height);
    const perpStart = (b: Box) => (axis === 'x' ? b.y : b.x);
    const perpEnd = (b: Box) => (axis === 'x' ? b.y + b.height : b.x + b.width);

    const siblingBounds = (itemId: string, container: FolderKey | null): [number, number] => {
      const box = absBoxOfItem(itemId);
      const bStart = startOf(box);
      const bEnd = endOf(box);
      const bpStart = perpStart(box);
      const bpEnd = perpEnd(box);
      const gap = containerGap(container);
      let leftLimit = -Infinity;
      let rightLimit = Infinity;
      for (const sibId of childrenOf.get(container) ?? []) {
        if (sibId === itemId) continue;
        const sib = absBoxOfItem(sibId);
        if (perpEnd(sib) + gap <= bpStart + 0.5 || perpStart(sib) - gap >= bpEnd - 0.5) continue;
        const sStart = startOf(sib);
        const sEnd = endOf(sib);
        if (sEnd <= bStart + 0.5) leftLimit = Math.max(leftLimit, sEnd + gap);
        else if (sStart >= bEnd - 0.5) rightLimit = Math.min(rightLimit, sStart - gap);
        else return [bStart, bEnd];
      }
      return [Math.min(bStart, leftLimit), Math.max(bEnd, rightLimit)];
    };

    const parent = layout.nodeParents.get(cardId) ?? null;
    let [freeMin, freeMax] = siblingBounds(cardId, parent);

    let curFolder: FolderKey | undefined = layout.nodeParents.get(cardId);
    let startPad = 0;
    let endPad = 0;
    while (curFolder !== undefined) {
      startPad += axis === 'x' ? GROUP_PADDING : GROUP_HEADER;
      endPad += GROUP_PADDING;
      const curParent = layout.groupParents.get(curFolder) ?? null;
      const [gMin, gMax] = siblingBounds(groupId(curFolder), curParent);
      freeMin = Math.max(freeMin, gMin + startPad);
      freeMax = Math.min(freeMax, gMax - endPad);
      curFolder = layout.groupParents.get(curFolder);
    }
    return [freeMin, freeMax];
  };

  const applyCardStretch = (cardId: string, newAbsBox: Box) => {
    let reqLeft = newAbsBox.x;
    let reqRight = newAbsBox.x + newAbsBox.width;
    let reqTop = newAbsBox.y;
    let reqBottom = newAbsBox.y + newAbsBox.height;

    let curFolder = layout.nodeParents.get(cardId);
    while (curFolder !== undefined) {
      const fAbs = absoluteGroupBox(layout, curFolder)!;
      const needLeft = reqLeft - GROUP_PADDING;
      const needRight = reqRight + GROUP_PADDING;
      const needTop = reqTop - GROUP_HEADER;
      const needBottom = reqBottom + GROUP_PADDING;
      const dLeft = Math.max(0, fAbs.x - needLeft);
      const dRight = Math.max(0, needRight - (fAbs.x + fAbs.width));
      const dTop = Math.max(0, fAbs.y - needTop);
      const dBottom = Math.max(0, needBottom - (fAbs.y + fAbs.height));
      if (dLeft > 0 || dRight > 0 || dTop > 0 || dBottom > 0) {
        const local = layout.groups.get(curFolder)!;
        layout.groups.set(curFolder, {
          ...local,
          x: local.x - dLeft,
          y: local.y - dTop,
          width: local.width + dLeft + dRight,
          height: local.height + dTop + dBottom,
        });
        if (dLeft > 0 || dTop > 0) {
          for (const childId of childrenOf.get(curFolder) ?? []) {
            const b = localBoxOf(childId);
            setLocalBox(childId, { ...b, x: b.x + dLeft, y: b.y + dTop });
          }
        }
      }
      reqLeft = Math.min(fAbs.x, needLeft);
      reqRight = Math.max(fAbs.x + fAbs.width, needRight);
      reqTop = Math.min(fAbs.y, needTop);
      reqBottom = Math.max(fAbs.y + fAbs.height, needBottom);
      curFolder = layout.groupParents.get(curFolder);
    }

    const parentOffset = absoluteGroupOffset(layout, layout.nodeParents.get(cardId));
    layout.nodes.set(cardId, {
      ...newAbsBox,
      x: newAbsBox.x - parentOffset.x,
      y: newAbsBox.y - parentOffset.y,
    });
    absBoxes.set(cardId, newAbsBox);
  };

  const stretchBudgetLimit = budgetUsed + MAX_STRETCH_BUDGET;
  const primaryAxis: 'x' | 'y' = direction === 'TB' ? 'x' : 'y';
  const secondaryAxis: 'x' | 'y' = direction === 'TB' ? 'y' : 'x';
  const stretchAxes: Array<'x' | 'y'> = [primaryAxis, secondaryAxis];

  const cardOrder = [...linkedCards].sort(
    (a, b) => (incident.get(b)?.length ?? 0) - (incident.get(a)?.length ?? 0) || (a < b ? -1 : 1)
  );

  const tryStretchCardOnAxis = (cardId: string, axis: 'x' | 'y'): boolean => {
    const inc = incident.get(cardId);
    if (!inc || inc.length === 0) return false;
    const curBox = absBoxes.get(cardId)!;
    const curStart = axis === 'x' ? curBox.x : curBox.y;
    const curSize = axis === 'x' ? curBox.width : curBox.height;
    const curEnd = curStart + curSize;
    const base = baseSizes.get(cardId)!;
    const baseSize = axis === 'x' ? base.width : base.height;
    const isPrimary = axis === primaryAxis;
    const maxSize =
      axis === 'x'
        ? Math.max(baseSize, isPrimary ? MAX_CROSS_WIDTH : MAX_MAIN_WIDTH)
        : Math.max(
            baseSize + (isPrimary ? MAX_CROSS_HEIGHT_EXTRA : MAX_MAIN_HEIGHT_EXTRA),
            isPrimary ? MAX_CROSS_HEIGHT_FLOOR : MAX_MAIN_HEIGHT_FLOOR
          );
    if (curSize >= maxSize - MIN_STRETCH_DELTA) return false;

    const [freeMin, freeMax] = freeSpan(cardId, axis);
    if (freeMax - freeMin <= curSize + MIN_STRETCH_DELTA) return false;

    const rawLefts: number[] = [];
    const rawRights: number[] = [];
    const curCenter = curStart + curSize / 2;
    for (const otherId of neighbors.get(cardId) ?? []) {
      const other = absBoxes.get(otherId);
      if (!other) continue;
      const oStart = axis === 'x' ? other.x : other.y;
      const oSize = axis === 'x' ? other.width : other.height;
      const oStretched = axis === 'x' ? Boolean(other.stretchedX) : Boolean(other.stretchedY);
      const targetCoord =
        oStretched && oSize > PORT_INSET * 2
          ? clamp(curCenter, oStart + PORT_INSET, oStart + oSize - PORT_INSET)
          : oStart + oSize / 2;
      if (targetCoord - PORT_INSET < curStart - 2) {
        const s = clamp(targetCoord - PORT_INSET, freeMin, curStart);
        if (curStart - s >= MIN_STRETCH_DELTA) rawLefts.push(s);
      }
      if (targetCoord + PORT_INSET > curEnd + 2) {
        const e = clamp(targetCoord + PORT_INSET, curEnd, freeMax);
        if (e - curEnd >= MIN_STRETCH_DELTA) rawRights.push(e);
      }
    }
    if (rawLefts.length === 0 && rawRights.length === 0) return false;

    const lefts = [curStart, ...sampleSorted(rawLefts, MAX_STRETCH_TARGETS)];
    const rights = [curEnd, ...sampleSorted(rawRights, MAX_STRETCH_TARGETS)];
    const candidatePairs: Array<[number, number]> = [];
    const seenPairs = new Set<string>();
    const addPair = (s: number, e: number) => {
      if (s > curStart + 0.5 || e < curEnd - 0.5) return;
      if (e - s <= curSize + MIN_STRETCH_DELTA || e - s > maxSize + 0.5) return;
      const key = `${Math.round(s)}|${Math.round(e)}`;
      if (seenPairs.has(key)) return;
      seenPairs.add(key);
      candidatePairs.push([s, e]);
    };

    for (const s of lefts) {
      for (const e of rights) {
        if (e - s <= maxSize) {
          addPair(s, e);
        } else {
          const mid = (s + e) / 2;
          let cs = clamp(mid - maxSize / 2, Math.max(freeMin, s), curStart);
          const ce = Math.min(freeMax, e, cs + maxSize);
          cs = Math.max(freeMin, s, Math.min(curStart, ce - maxSize));
          addPair(cs, ce);
        }
      }
    }
    if (candidatePairs.length === 0) return false;

    const beforeCong = portCongestion(cardId, inc, (idx) => edges[idx]);
    const spreadThreshold = baseSize * (axis === 'x' ? 1.45 : 1.55);
    let best: { score: number; box: Box; updatedEdges: Map<number, LinkEntry> } | null = null;

    for (const [s, e] of candidatePairs) {
      if (budgetUsed >= stretchBudgetLimit) break;
      const candidateBox: Box =
        axis === 'x'
          ? { ...curBox, x: s, width: e - s, stretchedX: true }
          : { ...curBox, y: s, height: e - s, stretchedY: true };
      const { deltaCrossings, deltaOverlaps, deltaLength, updatedEdges } = evaluateDelta(
        new Map([[cardId, candidateBox]])
      );
      const deltaTangle = deltaCrossings + deltaOverlaps;
      const grow = e - s - curSize;
      let score: number | null = null;
      if (deltaTangle < 0) {
        score = deltaTangle * CROSSING_WEIGHT + deltaLength + grow * HARD_STRETCH_COST;
      } else if (deltaTangle === 0 && isPrimary) {
        const afterStats = stretchedSideStats(
          cardId,
          axis,
          inc,
          (idx) => updatedEdges.get(idx) ?? edges[idx]
        );
        if (afterStats.count >= 3 || (afterStats.count >= 2 && afterStats.spread >= spreadThreshold)) {
          const afterCong = portCongestion(
            cardId,
            inc,
            (idx) => updatedEdges.get(idx) ?? edges[idx]
          );
          const deltaCong = afterCong - beforeCong;
          const softGain = -deltaLength + -deltaCong * CONGESTION_BONUS;
          const threshold = grow * SOFT_STRETCH_COST + MIN_SOFT_GAIN;
          if (softGain > threshold) {
            score = -(softGain - grow * SOFT_STRETCH_COST);
          }
        }
      }
      if (score !== null && (best === null || score < best.score - 0.5)) {
        best = { score, box: candidateBox, updatedEdges };
      }
    }

    if (!best) return false;
    applyCardStretch(cardId, best.box);
    for (const [idx, next] of best.updatedEdges) edges[idx] = next;
    return true;
  };

  let stretchedAny = false;
  for (let pass = 0; pass < MAX_STRETCH_PASSES && budgetUsed < stretchBudgetLimit; pass++) {
    let changed = false;
    for (const cardId of cardOrder) {
      if (budgetUsed >= stretchBudgetLimit) break;
      for (const axis of stretchAxes) {
        if (budgetUsed >= stretchBudgetLimit) break;
        if (tryStretchCardOnAxis(cardId, axis)) {
          changed = true;
          stretchedAny = true;
        }
      }
    }
    if (!changed) break;
  }

  if (stretchedAny) {
    const refinedLanes = buildLanes(true);
    if (refinedLanes.length > 0 && budgetUsed < stretchBudgetLimit) {
      optimizeLanes(refinedLanes, 1, stretchBudgetLimit);
    }
    // Keep top-level coordinates non-negative if any root folder box expanded past 0.
    let minX = 0;
    let minY = 0;
    for (const itemId of childrenOf.get(null) ?? []) {
      const box = localBoxOf(itemId);
      if (box.x < minX) minX = box.x;
      if (box.y < minY) minY = box.y;
    }
    if (minX < 0 || minY < 0) {
      for (const itemId of childrenOf.get(null) ?? []) {
        const box = localBoxOf(itemId);
        setLocalBox(itemId, { ...box, x: box.x - minX, y: box.y - minY });
      }
    }
  }
}
