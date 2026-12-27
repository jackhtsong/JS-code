import type { GraphCallSite, GraphEdgeKind, GraphSymbol, GraphSymbolKind } from './types';

/** One reference from a file to another, before references are merged into weighted edges. */
export interface Reference extends GraphCallSite {
  kind: GraphEdgeKind;
  sourceFileId: string;
  targetFileId: string;
  sourceSymbolId?: string;
  targetSymbolId?: string;
  label?: string;
  /** Erased before runtime (`import type`), so it can't be part of a circular dependency. */
  typeOnly?: boolean;
}

/** One side of a boundary that no import crosses. Handlers and callers meet by channel or by route. */
interface EndpointBase extends GraphCallSite {
  role: 'handler' | 'caller';
  fileId: string;
  symbolId?: string;
}
export interface IpcEndpoint extends EndpointBase {
  protocol: 'ipc';
  /** The same name can mean two channels: one to the main process, one to the renderer. */
  direction: 'toMain' | 'toRenderer' | 'bridge';
  channel: string;
}
export interface HttpEndpoint extends EndpointBase {
  protocol: 'http';
  method: string;
  /** Path segments. '*' stands for one unknown segment, '**' for any number. */
  segments: string[];
}
export type Endpoint = IpcEndpoint | HttpEndpoint;

export function symbolId(fileId: string, qualifiedName: string): string {
  return `${fileId}#${qualifiedName}`;
}

/** What the language analyzers found. They only report; assemble.ts turns this into the graph. */
export class Analysis {
  readonly symbols = new Map<string, GraphSymbol>();
  readonly references: Reference[] = [];
  readonly endpoints: Endpoint[] = [];
  /** Files their own content marks as run directly, e.g. `if __name__ == "__main__"`. */
  readonly entryFiles = new Set<string>();

  addSymbol(
    fileId: string,
    qualifiedName: string,
    kind: GraphSymbolKind,
    at: { line: number; column: number; exported: boolean; signature?: string }
  ): string {
    let id = symbolId(fileId, qualifiedName);
    // Overloads and redefinitions share a name.
    if (this.symbols.has(id)) id = `${id}:${at.line}:${at.column}`;
    this.symbols.set(id, { id, fileId, name: qualifiedName, kind, ...at });
    return id;
  }

  addReference(ref: Reference): void {
    if (ref.sourceFileId !== ref.targetFileId) this.references.push(ref);
  }
}

const SNIPPET_LENGTH = 120;

export function snippetOf(lines: string[], line: number): string {
  const text = (lines[line - 1] ?? '').trim();
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text;
}

const UNKNOWN = '\u0001';
/** Marks an interpolated value inside a URL while it is still text. */
export const URL_HOLE = UNKNOWN;

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|$)/;

/** Path segments of a URL a client calls. Null when it goes to another site or says nothing about the path. */
export function clientUrlSegments(url: string): string[] | null {
  let rest = url;
  const absolute = /^https?:\/\/([^/]*)(.*)$/.exec(rest);
  if (absolute) {
    if (!LOCAL_HOST.test(absolute[1]) && !absolute[1].startsWith(UNKNOWN)) return null;
    rest = absolute[2];
  } else if (rest.startsWith(UNKNOWN)) {
    rest = rest.slice(1); // `${API_URL}/users`
  }
  if (!rest.startsWith('/')) return null;
  const segments = rest
    .split(/[?#]/)[0]
    .split('/')
    .filter(Boolean)
    .map((s) => (s.includes(UNKNOWN) ? '*' : s));
  return segments.some((s) => s !== '*') ? segments : null;
}

/** Path segments of a server route: Express `:id`, FastAPI `{id}`, Flask and Django `<int:id>`, Next.js `[id]`. */
export function routeSegments(route: string): string[] {
  return route
    .split('/')
    .filter(Boolean)
    .map((s) => {
      if (/^\*|^\[{1,2}\.\.\.|:path[}>]$|^<path:/.test(s)) return '**';
      return /[:{<[]/.test(s) ? '*' : s;
    });
}

export function routeLabel(method: string, segments: string[]): string {
  return `${method} /${segments.join('/')}`;
}
