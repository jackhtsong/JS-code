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

/** Dagre adds a point wherever a link crosses a rank, and its time grows steeply with those.
 *  One budget covers every folder, and another the links between folders. */
const MAX_DAGRE_CROSSINGS = 1200;

/** Puts every item after those that link to it. Links that close a loop are left out. */
function rankItems(items: Item[], links: Array<[string, string]>): Map<string, number> {
  const next = new Map<string, string[]>(items.map((i) => [i.id, []]));
  for (const [from, to] of links) next.get(from)!.push(to);
  const done: string[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const forward = new Map<string, string[]>(items.map((i) => [i.id, []]));
  for (const { id: start } of items) {
    if (state.has(start)) continue;
    state.set(start, 'open');
    const stack = [{ id: start, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const target = next.get(top.id)![top.i++];
      if (target === undefined) {
        state.set(top.id, 'done');
        done.push(top.id);
        stack.pop();
      } else if (state.get(target) !== 'open') {
        forward.get(top.id)!.push(target);
        if (!state.has(target)) {
          state.set(target, 'open');
          stack.push({ id: target, i: 0 });
        }
      }
    }
  }
  const ranks = new Map<string, number>(items.map((i) => [i.id, 0]));
  for (const id of done.reverse()) {
    for (const target of forward.get(id)!) ranks.set(target, Math.max(ranks.get(target)!, ranks.get(id)! + 1));
  }
  return ranks;
}

/** A plain layered layout for graphs too dense for dagre: one column or row per rank, wrapped when long. */
function layerItems(
  items: Item[],
  links: Array<[string, string]>,
  ranks: Map<string, number>,
  direction: LayoutDirection,
  gap: number
): Map<string, Box> {
  const sources = new Map<string, string[]>();
  for (const [from, to] of links) {
    if (ranks.get(from)! < ranks.get(to)!) sources.set(to, [...(sources.get(to) ?? []), from]);
  }
  const layers: Item[][] = [];
  for (const item of items) (layers[ranks.get(item.id)!] ??= []).push(item);

  const isLR = direction === 'LR';
  const along = (i: Item) => (isLR ? i.height : i.width);
  const across = (i: Item) => (isLR ? i.width : i.height);
  const area = items.reduce((sum, i) => sum + (i.width + gap) * (i.height + gap), 0);
  const longest = Math.max(Math.sqrt(area), ...items.map(along));
  const boxes = new Map<string, Box>();
  const middle = new Map<string, number>();
  let offset = 0;
  for (const layer of layers) {
    const pull = new Map(
      layer.map((item) => {
        const from = (sources.get(item.id) ?? []).map((id) => middle.get(id)!);
        return [item.id, from.length > 0 ? from.reduce((a, b) => a + b, 0) / from.length : 0];
      })
    );
    let position = 0;
    let thickness = 0;
    for (const item of layer.sort((a, b) => pull.get(a.id)! - pull.get(b.id)!)) {
      if (position > 0 && position + along(item) > longest) {
        offset += thickness + gap;
        position = 0;
        thickness = 0;
      }
      const { width, height } = item;
      boxes.set(item.id, isLR ? { x: offset, y: position, width, height } : { x: position, y: offset, width, height });
      middle.set(item.id, position + along(item) / 2);
      position += along(item) + gap;
      thickness = Math.max(thickness, across(item));
    }
    offset += thickness + gap * 2.5;
  }
  return boxes;
}

function dagreItems(
  items: Item[],
  links: Array<[string, string]>,
  direction: LayoutDirection,
  gap: number
): Map<string, Box> {
  const g = new Graph();
  // Dagre's default ranker can take minutes on a few hundred well-connected cards.
  g.setGraph({ ranker: 'tight-tree', rankdir: direction, nodesep: gap, ranksep: gap * 2.5, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const item of items) g.setNode(item.id, { width: item.width, height: item.height });
  for (const [from, to] of links) g.setEdge(from, to);
  layout(g);
  return new Map(
    items.map(({ id, width, height }) => {
      const at = g.node(id) as { x: number; y: number };
      return [id, { x: at.x - width / 2, y: at.y - height / 2, width, height }];
    })
  );
}

/** Ranks connected items and packs the rest in rows below, instead of in one endless line. */
function arrange(
  items: Item[],
  links: Array<[string, string]>,
  direction: LayoutDirection,
  gap: number,
  budget: { crossings: number }
): { boxes: Map<string, Box>; width: number; height: number } {
  const connected = new Set(links.flat());
  const boxes = new Map<string, Box>();
  let width = 0;
  let height = 0;

  const ranked = items.filter((i) => connected.has(i.id));
  if (ranked.length > 0) {
    const ranks = rankItems(ranked, links);
    const crossings = links.reduce((sum, [a, b]) => sum + Math.abs(ranks.get(a)! - ranks.get(b)!), 0);
    const isAffordable = crossings <= budget.crossings;
    if (isAffordable) budget.crossings -= crossings;
    const placed = isAffordable
      ? dagreItems(ranked, links, direction, gap)
      : layerItems(ranked, links, ranks, direction, gap);
    for (const [id, box] of placed) {
      boxes.set(id, box);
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
  const innerBudget = { crossings: MAX_DAGRE_CROSSINGS };
  for (const [folder, items] of members) {
    const id = groupId(folder);
    const inner = arrange(items, innerLinks.get(id) ?? [], direction, 24, innerBudget);
    for (const [nodeId, box] of inner.boxes) {
      nodes.set(nodeId, { ...box, x: box.x + GROUP_PADDING, y: box.y + GROUP_HEADER });
    }
    outer.push({
      id,
      width: inner.width + GROUP_PADDING * 2,
      height: inner.height + GROUP_HEADER + GROUP_PADDING,
    });
  }

  const { boxes } = arrange(outer, [...outerLinks.values()], direction, 44, {
    crossings: MAX_DAGRE_CROSSINGS,
  });
  const groups = new Map<FolderKey, Box>();
  for (const folder of members.keys()) groups.set(folder, boxes.get(groupId(folder))!);
  for (const node of view.nodes) {
    if (node.type === 'folder') nodes.set(node.id, boxes.get(node.id)!);
  }
  return { nodes, groups };
}

export const groupId = (folder: FolderKey): string => `group:${folder}`;
