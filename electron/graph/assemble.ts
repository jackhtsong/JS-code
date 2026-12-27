import * as path from 'path';
import type { Analysis, Endpoint, HttpEndpoint, Reference } from './analysis';
import { routeLabel } from './analysis';
import type { SourceFile } from './discover';
import type { GraphEdge, GraphFileNode, GraphSymbol } from './types';

export interface AnalyzedFile extends SourceFile {
  absPath: string;
  loc: number;
}

/** How well a client path fits a route: static segments matched, or -1 for no match. */
function matchSegments(client: string[], route: string[]): number {
  let score = 0;
  for (let i = 0; i < route.length; i++) {
    if (route[i] === '**') return score;
    if (i >= client.length) return -1;
    if (route[i] === '*') continue;
    if (route[i] !== client[i]) return -1;
    score++;
  }
  return client.length === route.length ? score : -1;
}

function findRoutes(call: HttpEndpoint, routes: HttpEndpoint[]): HttpEndpoint[] {
  const usable = routes.filter(
    (r) => r.method === call.method || r.method === 'ANY' || call.method === 'ANY'
  );
  let best: HttpEndpoint[] = [];
  let bestScore = 0;
  for (const route of usable) {
    const score = matchSegments(call.segments, route.segments);
    if (score < 0 || score < bestScore) continue;
    if (score > bestScore) best = [];
    bestScore = score;
    best.push(route);
  }
  if (best.length > 0) return best;
  // A client's base URL, or a prefix set in deployment, can hide the start of the path.
  const bySuffix = usable.filter(
    (r) =>
      r.segments.length > call.segments.length &&
      matchSegments(call.segments, r.segments.slice(-call.segments.length)) > 0
  );
  return bySuffix.length === 1 ? bySuffix : [];
}

function connectEndpoints(endpoints: Endpoint[]): Reference[] {
  const refs: Reference[] = [];
  const connect = (caller: Endpoint, handler: Endpoint, label: string) =>
    refs.push({
      kind: caller.protocol,
      sourceFileId: caller.fileId,
      targetFileId: handler.fileId,
      sourceSymbolId: caller.symbolId,
      targetSymbolId: handler.symbolId,
      label,
      line: caller.line,
      column: caller.column,
      snippet: caller.snippet,
    });

  const channels = new Map<string, Endpoint[]>();
  const routes: HttpEndpoint[] = [];
  for (const e of endpoints) {
    if (e.role !== 'handler') continue;
    if (e.protocol === 'http') {
      routes.push(e);
    } else {
      const key = `${e.direction}:${e.channel}`;
      channels.set(key, [...(channels.get(key) ?? []), e]);
    }
  }
  for (const e of endpoints) {
    if (e.role !== 'caller') continue;
    if (e.protocol === 'http') {
      for (const route of findRoutes(e, routes)) {
        connect(e, route, routeLabel(route.method, route.segments));
      }
    } else {
      for (const handler of channels.get(`${e.direction}:${e.channel}`) ?? []) {
        connect(e, handler, e.channel);
      }
    }
  }
  return refs.filter((r) => r.sourceFileId !== r.targetFileId);
}

function mergeReferences(references: Reference[]): GraphEdge[] {
  const edges = new Map<string, GraphEdge>();
  for (const ref of references) {
    const id = [
      ref.kind,
      ref.sourceSymbolId ?? ref.sourceFileId,
      ref.targetSymbolId ?? ref.targetFileId,
      ref.label ?? '',
    ].join('|');
    let edge = edges.get(id);
    if (!edge) {
      edge = {
        id,
        sourceFileId: ref.sourceFileId,
        targetFileId: ref.targetFileId,
        sourceSymbolId: ref.sourceSymbolId,
        targetSymbolId: ref.targetSymbolId,
        kind: ref.kind,
        label: ref.label,
        isCycle: false,
        weight: 0,
        callSites: [],
      };
      edges.set(id, edge);
    }
    edge.weight++;
    edge.callSites.push({ line: ref.line, column: ref.column, snippet: ref.snippet });
  }
  return [...edges.values()];
}

/** Groups of files that import each other in a loop (Tarjan, iterative so deep chains can't overflow). */
export function findCycles(fileIds: string[], edges: Array<[string, string]>): string[][] {
  const next = new Map<string, string[]>(fileIds.map((id) => [id, []]));
  for (const [from, to] of edges) next.get(from)?.push(to);

  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  const enter = (id: string) => {
    index.set(id, index.size);
    low.set(id, index.get(id)!);
    stack.push(id);
    onStack.add(id);
    return { id, i: 0 };
  };
  for (const start of fileIds) {
    if (index.has(start)) continue;
    const work = [enter(start)];
    while (work.length > 0) {
      const frame = work[work.length - 1];
      const targets = next.get(frame.id)!;
      if (frame.i < targets.length) {
        const target = targets[frame.i++];
        if (!next.has(target)) continue;
        if (!index.has(target)) work.push(enter(target));
        else if (onStack.has(target)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, index.get(target)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
      if (low.get(frame.id) !== index.get(frame.id)) continue;
      const group: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        group.push(member);
      } while (member !== frame.id);
      if (group.length > 1) cycles.push(group.sort());
    }
  }
  return cycles;
}

const APP_ENTRY = /^(main|app|server|cli|manage|wsgi|asgi|__main__|preload|program)$/i;
/** Loaded by a tool or a framework by file name, so nothing in the repo refers to them. */
const RUN_BY_TOOL =
  /(\.(test|spec|config|stories|setup|d)\.[^.]+$)|(^|\/)(tests?|__tests__|spec|e2e|migrations|scripts?|bin)\/|(^|\/)(conftest|setup|test_[^/]*|[^/]*_test|build|page|layout|middleware|lib|gulpfile|gruntfile)\.[^./]+$|worker\.[^./]+$|(^|\/)\.[^/]+$/i;

function isEntryPoint(file: SourceFile, manifestEntries: Set<string>, imported: boolean): boolean {
  const { relPath } = file;
  if (manifestEntries.has(relPath)) return true;
  const stem = path.posix.basename(relPath).replace(/\..*$/, '');
  const depth = relPath.split('/').length - 1;
  if (APP_ENTRY.test(stem) && (depth <= 2 || !imported)) return true;
  return !imported && (/^(index|__init__|mod)$/.test(stem) || RUN_BY_TOOL.test(relPath));
}

export function assembleGraph(
  files: AnalyzedFile[],
  analysis: Analysis,
  manifestEntries: Set<string>,
  /** Files left out by the cap could be the ones that use a file, so nothing is called unused. */
  truncated: boolean
): { files: GraphFileNode[]; edges: GraphEdge[]; cycles: string[][] } {
  const references = [...analysis.references, ...connectEndpoints(analysis.endpoints)];
  const edges = mergeReferences(references);

  const runtimeImports = references
    .filter((r) => r.kind === 'import' && !r.deferred)
    .map((r): [string, string] => [r.sourceFileId, r.targetFileId]);
  const cycles = findCycles(files.map((f) => f.relPath), runtimeImports);
  const cycleOf = new Map<string, number>();
  cycles.forEach((group, i) => group.forEach((id) => cycleOf.set(id, i)));
  const inCycle = new Set(
    runtimeImports
      .filter(([from, to]) => cycleOf.has(from) && cycleOf.get(from) === cycleOf.get(to))
      .map(([from, to]) => `${from}|${to}`)
  );
  for (const edge of edges) {
    edge.isCycle =
      (edge.kind === 'import' || edge.kind === 'call') &&
      inCycle.has(`${edge.sourceFileId}|${edge.targetFileId}`);
  }

  const referenced = new Set(edges.map((e) => e.targetFileId));
  const imported = new Set(
    edges.filter((e) => e.kind === 'import' || e.kind === 'call').map((e) => e.targetFileId)
  );
  const symbolsByFile = new Map<string, GraphSymbol[]>();
  const servesRoutes = new Set<string>();
  for (const symbol of analysis.symbols.values()) {
    symbolsByFile.set(symbol.fileId, [...(symbolsByFile.get(symbol.fileId) ?? []), symbol]);
    if (symbol.kind === 'route') servesRoutes.add(symbol.fileId);
  }

  const nodes = files.map((file): GraphFileNode => {
    const { relPath } = file;
    const isEntry =
      servesRoutes.has(relPath) ||
      analysis.entryFiles.has(relPath) ||
      isEntryPoint(file, manifestEntries, imported.has(relPath));
    const dir = path.posix.dirname(relPath);
    return {
      id: relPath,
      absPath: file.absPath,
      relPath,
      dir: dir === '.' ? '' : dir,
      name: path.posix.basename(relPath),
      ext: path.posix.extname(relPath),
      language: file.language,
      loc: file.loc,
      isEntryPoint: isEntry,
      isUnused: !truncated && !isEntry && !referenced.has(relPath),
      symbols: (symbolsByFile.get(relPath) ?? []).sort((a, b) => a.line - b.line),
    };
  });
  return { files: nodes, edges, cycles };
}
