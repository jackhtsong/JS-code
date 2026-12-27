import { Graph, layout } from '@dagrejs/dagre';
import type { FolderKey, GraphView, ViewNode } from './graphViewModel';

export type LayoutDirection = 'LR' | 'TB';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface GraphLayout {
  /** Positions are relative to the folder box for files, and absolute for closed folders. */
  nodes: Map<string, Box>;
  /** Boxes around the files of each open folder. */
  groups: Map<FolderKey, Box>;
}

export const CARD_WIDTH = 212;
export const CARD_HEIGHT = 58;
export const SYMBOL_ROW_HEIGHT = 22;
const FOLDER_HEIGHT = 64;
const GROUP_PADDING = 16;
const GROUP_HEADER = 34;

function sizeOf(node: ViewNode): { width: number; height: number } {
  if (node.type === 'folder') return { width: CARD_WIDTH, height: FOLDER_HEIGHT };
  const rows = node.symbols.length + (node.hiddenSymbolCount > 0 ? 1 : 0);
  return { width: CARD_WIDTH, height: CARD_HEIGHT + (rows > 0 ? rows * SYMBOL_ROW_HEIGHT + 8 : 0) };
}

interface Item {
  id: string;
  width: number;
  height: number;
}

/** Ranks connected items with dagre and packs the rest in rows below, instead of in one endless line. */
function arrange(
  items: Item[],
  links: Array<[string, string]>,
  direction: LayoutDirection,
  gap: number
): { boxes: Map<string, Box>; width: number; height: number } {
  const connected = new Set(links.flat());
  const boxes = new Map<string, Box>();
  let width = 0;
  let height = 0;

  const ranked = items.filter((i) => connected.has(i.id));
  if (ranked.length > 0) {
    const g = new Graph();
    g.setGraph({ rankdir: direction, nodesep: gap, ranksep: gap * 2.5, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const item of ranked) g.setNode(item.id, { width: item.width, height: item.height });
    for (const [from, to] of links) g.setEdge(from, to);
    layout(g);
    for (const item of ranked) {
      const at = g.node(item.id) as { x: number; y: number };
      const box = { x: at.x - item.width / 2, y: at.y - item.height / 2, width: item.width, height: item.height };
      boxes.set(item.id, box);
      width = Math.max(width, box.x + box.width);
      height = Math.max(height, box.y + box.height);
    }
  }

  const loose = items.filter((i) => !connected.has(i.id));
  const area = loose.reduce((sum, i) => sum + (i.width + gap) * (i.height + gap), 0);
  const widest = Math.max(0, ...loose.map((i) => i.width));
  const rowWidth = Math.max(width, widest, Math.sqrt(area * 1.6));
  let x = 0;
  let y = height > 0 ? height + gap : 0;
  let rowHeight = 0;
  for (const item of loose) {
    if (x > 0 && x + item.width > rowWidth) {
      x = 0;
      y += rowHeight + gap;
      rowHeight = 0;
    }
    boxes.set(item.id, { x, y, width: item.width, height: item.height });
    x += item.width + gap;
    rowHeight = Math.max(rowHeight, item.height);
    width = Math.max(width, x - gap);
    height = Math.max(height, y + item.height);
  }
  return { boxes, width, height };
}

/** Lays out the files inside each folder first, then the folder boxes among themselves. */
export function layoutGraph(
  view: Pick<GraphView, 'nodes' | 'links'>,
  direction: LayoutDirection
): GraphLayout {
  const outerOf = new Map<string, string>();
  const members = new Map<FolderKey, Item[]>();
  const outer: Item[] = [];
  for (const node of view.nodes) {
    const item = { id: node.id, ...sizeOf(node) };
    if (node.type === 'folder') {
      outerOf.set(node.id, node.id);
      outer.push(item);
      continue;
    }
    outerOf.set(node.id, groupId(node.folder));
    const list = members.get(node.folder);
    if (list) list.push(item);
    else members.set(node.folder, [item]);
  }

  const innerLinks = new Map<string, Array<[string, string]>>();
  const outerLinks = new Map<string, [string, string]>();
  for (const [from, to] of view.links) {
    const a = outerOf.get(from)!;
    const b = outerOf.get(to)!;
    if (a !== b) outerLinks.set(`${a}|${b}`, [a, b]);
    else innerLinks.set(a, [...(innerLinks.get(a) ?? []), [from, to]]);
  }

  const nodes = new Map<string, Box>();
  for (const [folder, items] of members) {
    const id = groupId(folder);
    const inner = arrange(items, innerLinks.get(id) ?? [], direction, 24);
    for (const [nodeId, box] of inner.boxes) {
      nodes.set(nodeId, { ...box, x: box.x + GROUP_PADDING, y: box.y + GROUP_HEADER });
    }
    outer.push({
      id,
      width: inner.width + GROUP_PADDING * 2,
      height: inner.height + GROUP_HEADER + GROUP_PADDING,
    });
  }

  const { boxes } = arrange(outer, [...outerLinks.values()], direction, 44);
  const groups = new Map<FolderKey, Box>();
  for (const folder of members.keys()) groups.set(folder, boxes.get(groupId(folder))!);
  for (const node of view.nodes) {
    if (node.type === 'folder') nodes.set(node.id, boxes.get(node.id)!);
  }
  return { nodes, groups };
}

export const groupId = (folder: FolderKey): string => `group:${folder}`;
