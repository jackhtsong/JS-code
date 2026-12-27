import type { GitChangedFile } from '../gitService';

export type GraphLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'kotlin'
  | 'ruby'
  | 'php'
  | 'csharp'
  | 'swift'
  | 'c';

export type GraphSymbolKind =
  | 'function'
  | 'class'
  | 'method'
  | 'component'
  | 'hook'
  | 'variable'
  | 'type'
  | 'route'
  | 'ipc';

export type GraphEdgeKind = 'call' | 'ipc' | 'http' | 'import';

export interface GraphSymbol {
  id: string;
  fileId: string;
  name: string;
  kind: GraphSymbolKind;
  exported: boolean;
  line: number;
  column: number;
  signature?: string;
}

export interface GraphFileNode {
  /** Path relative to the graph's root, always with '/'. */
  id: string;
  absPath: string;
  relPath: string;
  dir: string;
  name: string;
  ext: string;
  language: GraphLanguage;
  loc: number;
  gitStatus?: GitChangedFile['status'];
  isEntryPoint: boolean;
  isUnused: boolean;
  symbols: GraphSymbol[];
}

export interface GraphCallSite {
  line: number;
  column: number;
  snippet?: string;
}

export interface GraphEdge {
  id: string;
  sourceFileId: string;
  targetFileId: string;
  sourceSymbolId?: string;
  targetSymbolId?: string;
  kind: GraphEdgeKind;
  label?: string;
  isCycle: boolean;
  weight: number;
  /** Places in the source file. */
  callSites: GraphCallSite[];
}

export interface GraphStats {
  /** Source files found, including any past the cap. */
  totalFiles: number;
  /** Files whose text could not be read, usually for lack of permission. They keep an empty card. */
  unreadable: number;
  symbols: number;
  edges: number;
  pythonParser?: 'ast' | 'fallback';
}

export interface RepoGraph {
  rootDir: string;
  builtAt: number;
  durationMs: number;
  truncated: boolean;
  /** The root is a folder inside a larger repo, whose other files were not scanned. */
  isInsideRepo: boolean;
  files: GraphFileNode[];
  edges: GraphEdge[];
  cycles: string[][];
  stats: GraphStats;
}

export interface GraphBuildOptions {
  rootDir: string;
  maxFiles?: number;
}

export type GraphBuildResult =
  | { ok: true; graph: RepoGraph }
  | { ok: false; cancelled: boolean; error: string };

export interface CachedGraph {
  graph: RepoGraph;
  stale: boolean;
}

export interface GraphProgressEvent {
  rootDir: string;
  stage: 'discover' | 'typescript' | 'python' | 'other' | 'assemble';
  message: string;
}
