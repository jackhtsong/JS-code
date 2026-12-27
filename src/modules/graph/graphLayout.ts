import { Graph, layout } from '@dagrejs/dagre';
import {
  isInFolder,
  parentFolder,
  type FolderKey,
  type GraphView,
  type ViewNode,
} from './graphViewModel.ts';
import {
  CARD_SIDES,
  GROUP_HEADER,
  GROUP_PADDING,
  PORT_INSET,
  absoluteGroupBox,
  absoluteGroupOffset,
  absoluteNodeBox,
  cardHandleId,
  groupId,
  measureLayoutCrossings,
  minimizeCrossings,
  pickNearestPorts,
  symbolHandleId,
  type Box,
  type GraphLayout,
  type LayoutCrossingMetrics,
  type LayoutDirection,
  type Port,
  type Side,
} from './graphCrossing.ts';

export {
  CARD_SIDES,
  PORT_INSET,
  absoluteGroupBox,
  absoluteGroupOffset,
  absoluteNodeBox,
  cardHandleId,
  groupId,
  measureLayoutCrossings,
  pickNearestPorts,
  symbolHandleId,
  type Box,
  type GraphLayout,
  type LayoutCrossingMetrics,
  type LayoutDirection,
  type Port,
  type Side,
};

export const CARD_WIDTH = 212;
export const CARD_HEIGHT = 58;
export const SYMBOL_ROW_HEIGHT = 22;
const FOLDER_HEIGHT = 64;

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

type WeightedLink = [from: string, to: string, weight: number];

/** Dagre adds a point wherever a link crosses a rank, and its time grows steeply with those.
 *  One budget covers nested folders, and another the top-level layout. */
const MAX_DAGRE_CROSSINGS = 1200;

/** Puts every item after those that link to it. Links that close a loop are left out. */
function rankItems(items: Item[], links: WeightedLink[]): Map<string, number> {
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

function pairCrossings(
  aNeighbors: Array<{ pos: number; weight: number }>,
  bNeighbors: Array<{ pos: number; weight: number }>
): number {
  let count = 0;
  for (const a of aNeighbors) {
    for (const b of bNeighbors) {
      if (a.pos > b.pos) count += a.weight * b.weight;
    }
  }
  return count;
}

/** A plain layered layout for graphs too dense for dagre, with barycenter + adjacent-swap crossing reduction. */
function layerItems(
  items: Item[],
  links: WeightedLink[],
  ranks: Map<string, number>,
  direction: LayoutDirection,
  gap: number
): Map<string, Box> {
  const layers: Item[][] = [];
  for (const item of items) (layers[ranks.get(item.id)!] ??= []).push(item);

  const inAdj = new Map<string, Array<{ id: string; weight: number }>>();
  const outAdj = new Map<string, Array<{ id: string; weight: number }>>();
  for (const [from, to, weight] of links) {
    const rFrom = ranks.get(from)!;
    const rTo = ranks.get(to)!;
    if (rFrom < rTo) {
      inAdj.set(to, [...(inAdj.get(to) ?? []), { id: from, weight }]);
      outAdj.set(from, [...(outAdj.get(from) ?? []), { id: to, weight }]);
    } else if (rTo < rFrom) {
      inAdj.set(from, [...(inAdj.get(from) ?? []), { id: to, weight }]);
      outAdj.set(to, [...(outAdj.get(to) ?? []), { id: from, weight }]);
    }
  }

  const orderPos = new Map<string, number>();
  const syncPositions = () => {
    for (const layer of layers) {
      if (!layer) continue;
      const denom = Math.max(1, layer.length - 1);
      layer.forEach((item, idx) => orderPos.set(item.id, idx / denom));
    }
  };
  syncPositions();

  const sortLayer = (layer: Item[], adj: Map<string, Array<{ id: string; weight: number }>>) => {
    const pull = new Map<string, number>();
    layer.forEach((item, idx) => {
      const list = adj.get(item.id);
      if (!list || list.length === 0) {
        pull.set(item.id, orderPos.get(item.id) ?? idx);
        return;
      }
      let sum = 0;
      let total = 0;
      for (const { id, weight } of list) {
        sum += (orderPos.get(id) ?? 0) * weight;
        total += weight;
      }
      pull.set(item.id, total > 0 ? sum / total : idx);
    });
    const prevIdx = new Map(layer.map((item, idx) => [item.id, idx]));
    layer.sort((a, b) => pull.get(a.id)! - pull.get(b.id)! || prevIdx.get(a.id)! - prevIdx.get(b.id)!);
  };

  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < layers.length; r++) {
      if (layers[r]?.length > 1) {
        sortLayer(layers[r], inAdj);
        syncPositions();
      }
    }
    for (let r = layers.length - 2; r >= 0; r--) {
      if (layers[r]?.length > 1) {
        sortLayer(layers[r], outAdj);
        syncPositions();
      }
    }
  }

  for (let pass = 0; pass < 2; pass++) {
    let swappedAny = false;
    for (const layer of layers) {
      if (!layer || layer.length < 2 || layer.length > 80) continue;
      for (let i = 0; i < layer.length - 1; i++) {
        const a = layer[i];
        const b = layer[i + 1];
        const aIn = (inAdj.get(a.id) ?? []).map((n) => ({ pos: orderPos.get(n.id) ?? 0, weight: n.weight }));
        const bIn = (inAdj.get(b.id) ?? []).map((n) => ({ pos: orderPos.get(n.id) ?? 0, weight: n.weight }));
        const aOut = (outAdj.get(a.id) ?? []).map((n) => ({ pos: orderPos.get(n.id) ?? 0, weight: n.weight }));
        const bOut = (outAdj.get(b.id) ?? []).map((n) => ({ pos: orderPos.get(n.id) ?? 0, weight: n.weight }));
        const keep = pairCrossings(aIn, bIn) + pairCrossings(aOut, bOut);
        const swap = pairCrossings(bIn, aIn) + pairCrossings(bOut, aOut);
        if (swap < keep) {
          layer[i] = b;
          layer[i + 1] = a;
          swappedAny = true;
        }
      }
      if (swappedAny) syncPositions();
    }
    if (!swappedAny) break;
  }

  const isLR = direction === 'LR';
  const along = (i: Item) => (isLR ? i.height : i.width);
  const across = (i: Item) => (isLR ? i.width : i.height);
  const area = items.reduce((sum, i) => sum + (i.width + gap) * (i.height + gap), 0);
  const longest = Math.max(Math.sqrt(area), ...items.map(along));
  const boxes = new Map<string, Box>();
  let offset = 0;
  for (const layer of layers) {
    if (!layer || layer.length === 0) continue;
    let position = 0;
    let thickness = 0;
    for (const item of layer) {
      if (position > 0 && position + along(item) > longest) {
        offset += thickness + gap;
        position = 0;
        thickness = 0;
      }
      const { width, height } = item;
      boxes.set(
        item.id,
        isLR ? { x: offset, y: position, width, height } : { x: position, y: offset, width, height }
      );
      position += along(item) + gap;
      thickness = Math.max(thickness, across(item));
    }
    offset += thickness + gap * 2.5;
  }
  return boxes;
}

function dagreItems(
  items: Item[],
  links: WeightedLink[],
  direction: LayoutDirection,
  gap: number
): Map<string, Box> {
  const g = new Graph();
  // Dagre's default ranker can take minutes on a few hundred well-connected cards.
  g.setGraph({ ranker: 'tight-tree', rankdir: direction, nodesep: gap, ranksep: gap * 2.5, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const item of items) g.setNode(item.id, { width: item.width, height: item.height });
  for (const [from, to, weight] of links) g.setEdge(from, to, { weight });
  layout(g);
  return new Map(
    items.map(({ id, width, height }) => {
      const at = g.node(id) as { x: number; y: number };
      return [id, { x: at.x - width / 2, y: at.y - height / 2, width, height }];
    })
  );
}

/** Ranks connected items, lays out cross-folder-only items along the cross-axis, and packs isolated items in rows. */
function arrange(
  items: Item[],
  links: WeightedLink[],
  direction: LayoutDirection,
  gap: number,
  budget: { crossings: number },
  externalIds?: ReadonlySet<string>
): { boxes: Map<string, Box>; width: number; height: number } {
  const connected = new Set<string>();
  for (const [from, to] of links) {
    connected.add(from);
    connected.add(to);
  }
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

  // Items that only connect across folders stay on the cross-axis so their flow-axis borders are unobstructed.
  const external = items.filter((i) => !connected.has(i.id) && externalIds?.has(i.id));
  if (external.length > 0) {
    const isLR = direction === 'LR';
    const maxPerLine = isLR
      ? Math.max(6, Math.ceil(Math.sqrt(external.length * 2.5)))
      : Math.max(4, Math.ceil(Math.sqrt(external.length)));
    const startX = isLR ? 0 : width > 0 ? width + gap : 0;
    const startY = isLR ? (height > 0 ? height + gap : 0) : 0;
    let x = startX;
    let y = startY;
    let lineThickness = 0;
    let inLine = 0;
    for (const item of external) {
      if (inLine >= maxPerLine) {
        if (isLR) {
          x += lineThickness + gap;
          y = startY;
        } else {
          y += lineThickness + gap;
          x = startX;
        }
        lineThickness = 0;
        inLine = 0;
      }
      boxes.set(item.id, { x, y, width: item.width, height: item.height });
      width = Math.max(width, x + item.width);
      height = Math.max(height, y + item.height);
      if (isLR) {
        y += item.height + gap;
        lineThickness = Math.max(lineThickness, item.width);
      } else {
        x += item.width + gap;
        lineThickness = Math.max(lineThickness, item.height);
      }
      inLine++;
    }
  }

  const loose = items.filter((i) => !connected.has(i.id) && !externalIds?.has(i.id));
  const area = loose.reduce((sum, i) => sum + (i.width + gap) * (i.height + gap), 0);
  const widest = Math.max(0, ...loose.map((i) => i.width));
  const aspect = direction === 'TB' ? 0.9 : 1.6;
  const rowWidth = Math.max(width, widest, Math.sqrt(area * aspect));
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

function ancestorsInScope(folder: FolderKey, scope: FolderKey | null): FolderKey[] {
  const result: FolderKey[] = [];
  let cur: FolderKey | null = folder;
  while (cur !== null) {
    if (scope !== null && !isInFolder(cur, scope)) break;
    result.push(cur);
    if (cur === scope) break;
    cur = parentFolder(cur);
  }
  return result;
}

/** Lays out nested folders bottom-up so every open folder keeps all subfolders inside its border, then minimizes crossings. */
export function layoutGraph(
  view: Pick<GraphView, 'nodes' | 'links' | 'scope'>,
  direction: LayoutDirection
): GraphLayout {
  const scope = view.scope ?? null;
  const openFolders = new Set<FolderKey>();
  const nodeParents = new Map<string, FolderKey>();
  const groupParents = new Map<FolderKey, FolderKey>();

  for (const node of view.nodes) {
    if (node.type === 'file') {
      nodeParents.set(node.id, node.folder);
      for (const f of ancestorsInScope(node.folder, scope)) openFolders.add(f);
    } else {
      const parent = parentFolder(node.folder);
      if (parent !== null && (scope === null || isInFolder(parent, scope))) {
        nodeParents.set(node.id, parent);
        for (const f of ancestorsInScope(parent, scope)) openFolders.add(f);
      }
    }
  }

  for (const folder of openFolders) {
    const parent = parentFolder(folder);
    if (parent !== null && openFolders.has(parent)) groupParents.set(folder, parent);
  }

  type ChildEntry = { id: string; kind: 'group'; folder: FolderKey } | { id: string; kind: 'node'; node: ViewNode };
  const childrenOf = new Map<FolderKey | null, ChildEntry[]>([[null, []]]);
  for (const folder of openFolders) childrenOf.set(folder, []);
  for (const folder of openFolders) {
    childrenOf.get(groupParents.get(folder) ?? null)!.push({ id: groupId(folder), kind: 'group', folder });
  }
  for (const node of view.nodes) {
    childrenOf.get(nodeParents.get(node.id) ?? null)!.push({ id: node.id, kind: 'node', node });
  }

  // Chain from outermost container (`null`) down to each leaf node: [{ container, childId }, ...].
  type Step = { container: FolderKey | null; childId: string };
  const chainOf = new Map<string, Step[]>();
  for (const node of view.nodes) {
    const steps: Step[] = [];
    let childId = node.id;
    let container: FolderKey | null = nodeParents.get(node.id) ?? null;
    while (container !== null) {
      steps.push({ container, childId });
      childId = groupId(container);
      container = groupParents.get(container) ?? null;
    }
    steps.push({ container: null, childId });
    chainOf.set(node.id, steps.reverse());
  }

  const linksAt = new Map<FolderKey | null, Map<string, WeightedLink>>();
  const externalAt = new Map<FolderKey | null, Set<string>>();
  const addLink = (container: FolderKey | null, from: string, to: string) => {
    let map = linksAt.get(container);
    if (!map) {
      map = new Map();
      linksAt.set(container, map);
    }
    const key = `${from}|${to}`;
    const existing = map.get(key);
    if (existing) existing[2]++;
    else map.set(key, [from, to, 1]);
  };
  const markExternal = (container: FolderKey | null, childId: string) => {
    let set = externalAt.get(container);
    if (!set) {
      set = new Set();
      externalAt.set(container, set);
    }
    set.add(childId);
  };

  for (const [from, to] of view.links) {
    const aChain = chainOf.get(from);
    const bChain = chainOf.get(to);
    if (!aChain || !bChain) continue;
    let lcaIndex = 0;
    while (
      lcaIndex < aChain.length &&
      lcaIndex < bChain.length &&
      aChain[lcaIndex].childId === bChain[lcaIndex].childId
    ) {
      lcaIndex++;
    }
    if (lcaIndex >= aChain.length || lcaIndex >= bChain.length) continue;
    addLink(aChain[lcaIndex].container, aChain[lcaIndex].childId, bChain[lcaIndex].childId);
    for (let i = lcaIndex + 1; i < aChain.length; i++) {
      markExternal(aChain[i].container, aChain[i].childId);
    }
    for (let i = lcaIndex + 1; i < bChain.length; i++) {
      markExternal(bChain[i].container, bChain[i].childId);
    }
  }

  const depthOf = (folder: FolderKey): number => {
    let d = 0;
    let cur = groupParents.get(folder);
    while (cur !== undefined) {
      d++;
      cur = groupParents.get(cur);
    }
    return d;
  };

  const nodes = new Map<string, Box>();
  const groups = new Map<FolderKey, Box>();
  const groupSizes = new Map<FolderKey, { width: number; height: number }>();
  const innerBudget = { crossings: MAX_DAGRE_CROSSINGS };

  // Bottom-up: lay out deepest folders first so each parent knows its subfolders' exact sizes.
  const bottomUp = [...openFolders].sort((a, b) => depthOf(b) - depthOf(a));
  for (const folder of bottomUp) {
    const children = childrenOf.get(folder)!;
    const hasSubgroups = children.some((c) => c.kind === 'group');
    const items: Item[] = children.map((c) =>
      c.kind === 'group' ? { id: c.id, ...groupSizes.get(c.folder)! } : { id: c.id, ...sizeOf(c.node) }
    );
    const inner = arrange(
      items,
      [...(linksAt.get(folder)?.values() ?? [])],
      direction,
      hasSubgroups ? 32 : 24,
      innerBudget,
      externalAt.get(folder)
    );
    for (const child of children) {
      const box = inner.boxes.get(child.id)!;
      const positioned: Box = { ...box, x: box.x + GROUP_PADDING, y: box.y + GROUP_HEADER };
      if (child.kind === 'group') groups.set(child.folder, positioned);
      else nodes.set(child.id, positioned);
    }
    groupSizes.set(folder, {
      width: inner.width + GROUP_PADDING * 2,
      height: inner.height + GROUP_HEADER + GROUP_PADDING,
    });
  }

  // Top-level canvas items (top-level groups and top-level closed folders).
  const rootChildren = childrenOf.get(null)!;
  const rootItems: Item[] = rootChildren.map((c) =>
    c.kind === 'group' ? { id: c.id, ...groupSizes.get(c.folder)! } : { id: c.id, ...sizeOf(c.node) }
  );
  const { boxes } = arrange(rootItems, [...(linksAt.get(null)?.values() ?? [])], direction, 44, {
    crossings: MAX_DAGRE_CROSSINGS,
  });
  for (const child of rootChildren) {
    const box = boxes.get(child.id)!;
    if (child.kind === 'group') groups.set(child.folder, box);
    else nodes.set(child.id, box);
  }

  const result: GraphLayout = { nodes, groups, groupParents, nodeParents };
  minimizeCrossings(view, result, direction);
  return result;
}
