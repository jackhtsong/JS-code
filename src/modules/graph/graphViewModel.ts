import type {
  CliKind,
  GraphCallSite,
  GraphEdge,
  GraphEdgeKind,
  GraphFileNode,
  GraphSymbol,
  RepoGraph,
  WorkspacePane,
} from '../../types';

/** Folder path relative to the root, or ROOT_FOLDER for files directly in it. */
export type FolderKey = string;
export const ROOT_FOLDER: FolderKey = '.';

/** What the graph is being looked at for. Only one at a time. */
export type GraphLens = 'all' | 'cycles' | 'unused' | 'impact';

export interface GraphSelection {
  fileId: string;
  symbolId?: string;
}

export interface GraphViewState {
  lens: GraphLens;
  /** Edge kinds to draw. `cycles` keeps circular imports visible while other imports are hidden. */
  show: { calls: boolean; apis: boolean; imports: boolean; cycles: boolean };
  /** Only this folder and those below it. Null for the whole graph. */
  scope: FolderKey | null;
  focus: (GraphSelection & { hops: 1 | 2 }) | null;
  collapsed: ReadonlySet<FolderKey>;
  /** File cards that list their symbols. */
  expandedCards: ReadonlySet<string>;
}

export const INITIAL_VIEW: GraphViewState = {
  lens: 'all',
  show: { calls: true, apis: true, imports: false, cycles: true },
  scope: null,
  focus: null,
  collapsed: new Set(),
  expandedCards: new Set(),
};

interface ViewNodeBase {
  id: string;
  dimmed: boolean;
}
export interface FileViewNode extends ViewNodeBase {
  type: 'file';
  file: GraphFileNode;
  folder: FolderKey;
  /** Symbols to list on the card. Empty while it is closed. */
  symbols: GraphSymbol[];
  /** How many more the file has than an open card lists. */
  hiddenSymbolCount: number;
  inCycle: boolean;
}
export interface FolderViewNode extends ViewNodeBase {
  type: 'folder';
  folder: FolderKey;
  fileCount: number;
  loc: number;
  symbolCount: number;
  changedCount: number;
  inCycle: boolean;
}
export type ViewNode = FileViewNode | FolderViewNode;

export interface ViewEdge {
  id: string;
  source: string;
  target: string;
  /** Set when that end is a listed symbol, so the line meets its row and not the card. */
  sourceSymbolId?: string;
  targetSymbolId?: string;
  kind: GraphEdgeKind;
  isCycle: boolean;
  /** Call sites behind this line. */
  weight: number;
  dimmed: boolean;
}

export interface GraphView {
  nodes: ViewNode[];
  edges: ViewEdge[];
  /** Every connection between visible nodes, whatever `show` hides, so filters never move a card. */
  links: Array<[string, string]>;
  /** Active folder scope, or null for the whole graph. */
  scope?: FolderKey | null;
}

export const folderNodeId = (folder: FolderKey): string => `folder:${folder}`;
export const folderOf = (file: GraphFileNode): FolderKey => file.dir || ROOT_FOLDER;

/** A folder and those above it, outermost first. */
function lineage(folder: FolderKey): FolderKey[] {
  if (folder === ROOT_FOLDER) return [ROOT_FOLDER];
  const parts = folder.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

export function isInFolder(folder: FolderKey, ancestor: FolderKey): boolean {
  return folder === ancestor || folder.startsWith(`${ancestor}/`);
}

export function parentFolder(folder: FolderKey): FolderKey | null {
  const cut = folder.lastIndexOf('/');
  return cut < 0 ? null : folder.slice(0, cut);
}

export function listFolders(graph: RepoGraph): FolderKey[] {
  return [...new Set(graph.files.flatMap((f) => lineage(folderOf(f))))].sort();
}

function collapsedAncestor(folder: FolderKey, collapsed: ReadonlySet<FolderKey>): FolderKey | null {
  return lineage(folder).find((f) => collapsed.has(f)) ?? null;
}

// ---------------------------------------------------------------------------
// Collapsing folders

/** About as many cards as stay readable in one pane. */
const MAX_INITIAL_NODES = 24;
const KEEP_CHILDREN_CLOSED_ABOVE = 20;
/** Fewer cards than this say nothing about a repo, so a crowded start is better, up to a limit. */
const MIN_INITIAL_NODES = 4;
const MAX_CROWDED_NODES = 150;

export function topLevelFolders(graph: RepoGraph): Set<FolderKey> {
  return new Set(graph.files.map((f) => lineage(folderOf(f))[0]));
}

/** Opens one folder. When it holds many files, the folders inside stay closed. */
export function expandFolder(
  graph: RepoGraph,
  collapsed: ReadonlySet<FolderKey>,
  folder: FolderKey
): Set<FolderKey> {
  const next = new Set(collapsed);
  next.delete(folder);
  const inside = graph.files.map(folderOf).filter((f) => isInFolder(f, folder));
  if (inside.length > KEEP_CHILDREN_CLOSED_ABOVE) {
    const depth = folder.split('/').length;
    for (const f of inside) {
      if (f !== folder) next.add(f.split('/').slice(0, depth + 1).join('/'));
    }
  }
  return next;
}

/** Closes a folder. Folders inside it open again with it. */
export function collapseFolder(collapsed: ReadonlySet<FolderKey>, folder: FolderKey): Set<FolderKey> {
  const next = new Set([...collapsed].filter((f) => !isInFolder(f, folder)));
  return next.add(folder);
}

/** Opens folders until a file is on the canvas. */
export function revealFile(
  graph: RepoGraph,
  collapsed: ReadonlySet<FolderKey>,
  fileId: string
): ReadonlySet<FolderKey> {
  const file = graph.files.find((f) => f.id === fileId);
  let next = collapsed;
  for (let closed = file && collapsedAncestor(folderOf(file), next); closed; ) {
    next = expandFolder(graph, next, closed);
    closed = collapsedAncestor(folderOf(file!), next);
  }
  return next;
}

/** Small graphs start open. Large ones start closed, then open their biggest folders while they stay readable. */
export function initialCollapsed(graph: RepoGraph): ReadonlySet<FolderKey> {
  if (graph.files.length <= MAX_INITIAL_NODES) return new Set();
  const nodeCount = (collapsed: ReadonlySet<FolderKey>) =>
    new Set(graph.files.map((f) => collapsedAncestor(folderOf(f), collapsed) ?? f.id)).size;
  const sizeOf = (folder: FolderKey) =>
    graph.files.filter((f) => isInFolder(folderOf(f), folder)).length;

  let collapsed: ReadonlySet<FolderKey> = topLevelFolders(graph);
  for (;;) {
    const candidates = [...collapsed].sort((a, b) => sizeOf(b) - sizeOf(a) || (a < b ? -1 : 1));
    const limit = nodeCount(collapsed) < MIN_INITIAL_NODES ? MAX_CROWDED_NODES : MAX_INITIAL_NODES;
    const opened = candidates
      .map((folder) => expandFolder(graph, collapsed, folder))
      .find((next) => nodeCount(next) <= limit);
    if (!opened) return collapsed;
    collapsed = opened;
  }
}

/** Keeps folding across a refresh. Folders that arrive with many new files stay closed. */
export function carryCollapsed(
  previous: RepoGraph,
  graph: RepoGraph,
  collapsed: ReadonlySet<FolderKey>
): ReadonlySet<FolderKey> {
  if (previous.truncated && !graph.truncated) return initialCollapsed(graph);
  const previousIds = new Set(previous.files.map((f) => f.id));
  const added = graph.files.filter((f) => !previousIds.has(f.id));
  if (added.length <= KEEP_CHILDREN_CLOSED_ABOVE) return collapsed;
  const known = new Set(listFolders(previous));
  const next = new Set(collapsed);
  for (const file of added) {
    const newFolder = lineage(folderOf(file)).find((f) => !known.has(f));
    if (newFolder) next.add(newFolder);
  }
  return next;
}

const MAX_REVEALED_CYCLE_FILES = 150;

/** Opens the folders that hide circular dependencies, unless that is too much to look at. */
export function revealCycles(graph: RepoGraph, collapsed: ReadonlySet<FolderKey>): ReadonlySet<FolderKey> {
  const cyclic = graph.cycles.flat();
  if (cyclic.length > MAX_REVEALED_CYCLE_FILES) return collapsed;
  return cyclic.reduce((next, fileId) => revealFile(graph, next, fileId), collapsed);
}

// ---------------------------------------------------------------------------
// What to highlight

/** Whether an end of an edge is the selection. A class stands for its methods too. */
function isEnd(selection: GraphSelection, fileId: string, symbolId: string | undefined): boolean {
  if (selection.fileId !== fileId) return false;
  if (!selection.symbolId) return true;
  return symbolId === selection.symbolId || Boolean(symbolId?.startsWith(`${selection.symbolId}.`));
}

interface Highlight {
  files: Set<string>;
  edges: Set<string>;
}

/** Callers of callers, and callees of callees, up to `hops` away. */
export function neighborhood(
  edges: GraphEdge[],
  start: GraphSelection,
  hops: 1 | 2
): Highlight {
  const files = new Set([start.fileId]);
  const lit = new Set<string>();
  for (const direction of ['callers', 'callees'] as const) {
    let frontier: GraphSelection[] = [start];
    for (let hop = 0; hop < hops; hop++) {
      const next = new Map<string, GraphSelection>();
      for (const e of edges) {
        const near = direction === 'callers' ? [e.targetFileId, e.targetSymbolId] : [e.sourceFileId, e.sourceSymbolId];
        const far = direction === 'callers' ? [e.sourceFileId, e.sourceSymbolId] : [e.targetFileId, e.targetSymbolId];
        if (!frontier.some((s) => isEnd(s, near[0]!, near[1]))) continue;
        lit.add(e.id);
        files.add(far[0]!);
        // Following a function leads to functions. A call from outside any function ends there:
        // going on from its whole file would light everything that file is used for.
        if (start.symbolId && !far[1]) continue;
        const reached = { fileId: far[0]!, symbolId: start.symbolId && far[1] };
        next.set(reached.symbolId ?? reached.fileId, reached);
      }
      frontier = [...next.values()];
    }
  }
  return { files, edges: lit };
}

/** Changed files, and every file that depends on one, directly or through others. */
export function impactedFiles(graph: RepoGraph): Set<string> {
  const dependents = new Map<string, string[]>();
  for (const e of graph.edges) {
    const list = dependents.get(e.targetFileId);
    if (list) list.push(e.sourceFileId);
    else dependents.set(e.targetFileId, [e.sourceFileId]);
  }
  const reached = new Set(graph.files.filter((f) => f.gitStatus).map((f) => f.id));
  for (const id of reached) {
    // A Set visits what is added while it is being walked.
    for (const dependent of dependents.get(id) ?? []) reached.add(dependent);
  }
  return reached;
}

function isShown(edge: GraphEdge, state: GraphViewState): boolean {
  if (state.lens === 'cycles') return edge.isCycle;
  const { calls, apis, imports, cycles } = state.show;
  switch (edge.kind) {
    case 'call':
      return calls || (cycles && edge.isCycle);
    case 'import':
      return imports || (cycles && edge.isCycle);
    case 'ipc':
    case 'http':
      return apis;
  }
}

/** Null when everything is lit. */
function highlight(
  graph: RepoGraph,
  inScope: GraphEdge[],
  shown: GraphEdge[],
  state: GraphViewState
): Highlight | null {
  // Links that are not drawn count too, so the lit cards are the ones the inspector lists.
  if (state.focus) return neighborhood(inScope, state.focus, state.focus.hops);
  let files: Set<string>;
  if (state.lens === 'impact') files = impactedFiles(graph);
  else if (state.lens === 'unused') files = new Set(graph.files.filter((f) => f.isUnused).map((f) => f.id));
  else return null;
  const lit = shown.filter((e) => files.has(e.sourceFileId) && files.has(e.targetFileId));
  return { files, edges: new Set(lit.map((e) => e.id)) };
}

// ---------------------------------------------------------------------------
// The view

const MAX_LISTED_SYMBOLS = 14;

/** The rows of an open card, in file order. When there are too many, the focused and exported ones win. */
function listedSymbols(file: GraphFileNode, focusedId: string | undefined): GraphSymbol[] {
  if (file.symbols.length <= MAX_LISTED_SYMBOLS) return file.symbols;
  const rank = (s: GraphSymbol) => (s.id === focusedId ? 0 : s.exported ? 1 : 2);
  const ranked = [...file.symbols].sort((a, b) => rank(a) - rank(b));
  const kept = new Set(ranked.slice(0, MAX_LISTED_SYMBOLS));
  return file.symbols.filter((s) => kept.has(s));
}

export function deriveView(graph: RepoGraph, state: GraphViewState): GraphView {
  const cyclic = new Set(graph.cycles.flat());
  const files = graph.files.filter(
    (f) =>
      (state.scope === null || isInFolder(folderOf(f), state.scope)) &&
      (state.lens !== 'cycles' || cyclic.has(f.id))
  );
  const present = new Set(files.map((f) => f.id));
  const edges = graph.edges.filter((e) => present.has(e.sourceFileId) && present.has(e.targetFileId));
  const shown = edges.filter((e) => isShown(e, state));
  const lit = highlight(graph, edges, shown, state);

  const nodeOf = new Map<string, string>();
  const fileNodes: FileViewNode[] = [];
  const folderNodes = new Map<FolderKey, FolderViewNode>();
  for (const file of files) {
    const folder = folderOf(file);
    const isLit = !lit || lit.files.has(file.id);
    const closed = collapsedAncestor(folder, state.collapsed);
    if (closed === null) {
      nodeOf.set(file.id, file.id);
      const symbols = state.expandedCards.has(file.id) ? listedSymbols(file, state.focus?.symbolId) : [];
      fileNodes.push({
        type: 'file',
        id: file.id,
        file,
        folder,
        symbols,
        hiddenSymbolCount: symbols.length > 0 ? file.symbols.length - symbols.length : 0,
        inCycle: cyclic.has(file.id),
        dimmed: !isLit,
      });
      continue;
    }
    const id = folderNodeId(closed);
    nodeOf.set(file.id, id);
    let node = folderNodes.get(closed);
    if (!node) {
      node = {
        type: 'folder',
        id,
        folder: closed,
        fileCount: 0,
        loc: 0,
        symbolCount: 0,
        changedCount: 0,
        inCycle: false,
        dimmed: true,
      };
      folderNodes.set(closed, node);
    }
    node.fileCount++;
    node.loc += file.loc;
    node.symbolCount += file.symbols.length;
    if (file.gitStatus) node.changedCount++;
    if (cyclic.has(file.id)) node.inCycle = true;
    if (isLit) node.dimmed = false;
  }

  const listed = new Set(fileNodes.flatMap((n) => n.symbols.map((s) => s.id)));
  const merged = new Map<string, ViewEdge>();
  for (const e of shown) {
    const source = nodeOf.get(e.sourceFileId)!;
    const target = nodeOf.get(e.targetFileId)!;
    if (source === target) continue;
    const sourceSymbolId = e.sourceSymbolId && listed.has(e.sourceSymbolId) ? e.sourceSymbolId : undefined;
    const targetSymbolId = e.targetSymbolId && listed.has(e.targetSymbolId) ? e.targetSymbolId : undefined;
    const id = [e.kind, sourceSymbolId ?? source, targetSymbolId ?? target].join('|');
    const dimmed = Boolean(lit) && !lit!.edges.has(e.id);
    const edge = merged.get(id);
    if (edge) {
      edge.weight += e.weight;
      edge.isCycle ||= e.isCycle;
      edge.dimmed &&= dimmed;
    } else {
      merged.set(id, {
        id,
        source,
        target,
        sourceSymbolId,
        targetSymbolId,
        kind: e.kind,
        isCycle: e.isCycle,
        weight: e.weight,
        dimmed,
      });
    }
  }

  const links = new Map<string, [string, string]>();
  for (const e of edges) {
    const link: [string, string] = [nodeOf.get(e.sourceFileId)!, nodeOf.get(e.targetFileId)!];
    if (link[0] !== link[1]) links.set(link.join('|'), link);
  }
  return {
    nodes: [...folderNodes.values(), ...fileNodes],
    edges: [...merged.values()],
    links: [...links.values()],
    scope: state.scope,
  };
}

/** Changes a view as little as it takes to put a file, and maybe one symbol of it, on the canvas. */
export function revealInView<T extends Omit<GraphViewState, 'focus'>>(
  graph: RepoGraph,
  state: T,
  target: GraphSelection
): T {
  const file = graph.files.find((f) => f.id === target.fileId);
  if (!file) return state;
  const inCycle = graph.cycles.some((cycle) => cycle.includes(file.id));
  return {
    ...state,
    scope: state.scope !== null && isInFolder(folderOf(file), state.scope) ? state.scope : null,
    lens: state.lens === 'cycles' && !inCycle ? 'all' : state.lens,
    collapsed: revealFile(graph, state.collapsed, file.id),
    expandedCards: target.symbolId ? new Set([...state.expandedCards, file.id]) : state.expandedCards,
  };
}

// ---------------------------------------------------------------------------
// Search

export interface SearchHit extends GraphSelection {
  label: string;
  detail: string;
}

export function searchGraph(graph: RepoGraph, query: string, limit = 30): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: Array<SearchHit & { rank: number }> = [];
  const rankOf = (name: string): number => {
    const lower = name.toLowerCase();
    if (lower === q) return 0;
    if (lower.startsWith(q)) return 1;
    return lower.includes(q) ? 2 : -1;
  };
  for (const file of graph.files) {
    let rank = rankOf(file.name);
    if (rank < 0 && file.relPath.toLowerCase().includes(q)) rank = 4;
    if (rank >= 0) hits.push({ fileId: file.id, label: file.name, detail: file.dir || ROOT_FOLDER, rank });
    for (const symbol of file.symbols) {
      const symbolRank = rankOf(symbol.name);
      if (symbolRank < 0) continue;
      hits.push({
        fileId: file.id,
        symbolId: symbol.id,
        label: symbol.name,
        detail: file.relPath,
        rank: symbolRank + 0.5,
      });
    }
  }
  return hits
    .sort((a, b) => a.rank - b.rank || a.label.length - b.label.length || (a.detail < b.detail ? -1 : 1))
    .slice(0, limit)
    .map(({ rank: _rank, ...hit }) => hit);
}

// ---------------------------------------------------------------------------
// Inspector

export interface InspectorSite extends GraphCallSite {
  filePath: string;
}
export interface InspectorLink extends GraphSelection {
  edgeId: string;
  /** The function, route, or channel at the other end, else its file name. */
  label: string;
  relPath: string;
  kind: GraphEdgeKind;
  isCycle: boolean;
  weight: number;
  sites: InspectorSite[];
}
export interface Inspection {
  file: GraphFileNode;
  symbol?: GraphSymbol;
  /** Exported symbols of the file. */
  exports: GraphSymbol[];
  callers: InspectorLink[];
  callees: InspectorLink[];
}

export function inspect(graph: RepoGraph, selection: GraphSelection): Inspection | null {
  const byId = new Map(graph.files.map((f) => [f.id, f]));
  const file = byId.get(selection.fileId);
  if (!file) return null;

  const toLink = (e: GraphEdge, fileId: string, symbolId: string | undefined): InspectorLink => {
    const other = byId.get(fileId)!;
    const source = byId.get(e.sourceFileId)!;
    return {
      edgeId: e.id,
      fileId,
      symbolId,
      label: other.symbols.find((s) => s.id === symbolId)?.name ?? other.name,
      relPath: other.relPath,
      kind: e.kind,
      isCycle: e.isCycle,
      weight: e.weight,
      // Call sites are in the calling file, whichever end is selected.
      sites: e.callSites.map((site) => ({ ...site, filePath: source.absPath })),
    };
  };
  const byWeight = (a: InspectorLink, b: InspectorLink) =>
    Number(a.kind === 'import') - Number(b.kind === 'import') ||
    b.weight - a.weight ||
    (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0);
  return {
    file,
    symbol: file.symbols.find((s) => s.id === selection.symbolId),
    exports: file.symbols.filter((s) => s.exported),
    callers: graph.edges
      .filter((e) => isEnd(selection, e.targetFileId, e.targetSymbolId))
      .map((e) => toLink(e, e.sourceFileId, e.sourceSymbolId))
      .sort(byWeight),
    callees: graph.edges
      .filter((e) => isEnd(selection, e.sourceFileId, e.sourceSymbolId))
      .map((e) => toLink(e, e.targetFileId, e.targetSymbolId))
      .sort(byWeight),
  };
}

// ---------------------------------------------------------------------------
// Live workspace badges

export interface WorkspaceBadges {
  /** Files open in an editor pane. */
  openFiles: Set<string>;
  /** Folders with a running agent, and which agents. */
  agents: Map<FolderKey, CliKind[]>;
}

function relativeTo(rootDir: string, absPath: string): string | null {
  const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const root = normalize(rootDir);
  const target = normalize(absPath);
  if (target === root) return '';
  return target.startsWith(`${root}/`) ? target.slice(root.length + 1) : null;
}

export function deriveBadges(rootDir: string, panes: WorkspacePane[]): WorkspaceBadges {
  const openFiles = new Set<string>();
  const agents = new Map<FolderKey, CliKind[]>();
  for (const pane of panes) {
    if (pane.kind === 'editor') {
      const rel = relativeTo(rootDir, pane.filePath);
      if (rel) openFiles.add(rel);
    } else if (pane.kind === 'terminal' && pane.status === 'running') {
      const cli = pane.lineage.kind === 'overlord' ? 'claude' : pane.cliKind;
      if (cli !== 'claude' && cli !== 'codex' && cli !== 'agy') continue;
      const rel = relativeTo(rootDir, pane.cwd);
      if (rel === null) continue;
      const folder = rel || ROOT_FOLDER;
      const kinds = agents.get(folder) ?? [];
      if (!kinds.includes(cli)) agents.set(folder, [...kinds, cli]);
    }
  }
  return { openFiles, agents };
}

/** Agents to show on a folder box, or on a closed folder, which also speaks for the folders inside it. */
export function agentsAt(
  agents: WorkspaceBadges['agents'],
  folder: FolderKey,
  isClosed: boolean
): CliKind[] {
  const kinds = new Set<CliKind>();
  for (const [at, list] of agents) {
    if (at === folder || (isClosed && isInFolder(at, folder))) list.forEach((k) => kinds.add(k));
  }
  return [...kinds];
}

/** Agents in folders that have no box, such as a root without source files. */
export function agentsOffCanvas(
  agents: WorkspaceBadges['agents'],
  view: Pick<GraphView, 'nodes' | 'scope'>
): Array<{ folder: FolderKey; kinds: CliKind[] }> {
  // Every folder above a card has a box too, up to the scope.
  const hasBox = (at: FolderKey) =>
    (!view.scope || isInFolder(at, view.scope)) && view.nodes.some((n) => isInFolder(n.folder, at));
  return [...agents]
    .filter(([at]) => !hasBox(at) && !view.nodes.some((n) => n.type === 'folder' && isInFolder(at, n.folder)))
    .map(([folder, kinds]) => ({ folder, kinds }));
}
