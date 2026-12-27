import * as fs from 'fs';
import * as path from 'path';
import { parentPort, workerData } from 'worker_threads';
import { Analysis } from './analysis';
import { assembleGraph, type AnalyzedFile } from './assemble';
import { discoverFiles } from './discover';
import { analyzeLightly } from './lightAnalyzer';
import { analyzePython } from './pythonAnalyzer';
import type { GraphProgressEvent, RepoGraph } from './types';
import { analyzeTypeScript } from './typescriptAnalyzer';

export interface WorkerInput {
  rootDir: string;
  maxFiles: number;
  pythonCommand: string;
}

export type WorkerMessage =
  | { type: 'progress'; stage: GraphProgressEvent['stage']; message: string }
  | { type: 'done'; graph: RepoGraph; fingerprint: string };

const CODE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/** Files named by package.json (main, bin, exports, scripts) or loaded by an index.html. */
function manifestEntryFiles(rootDir: string, manifests: string[], known: Set<string>): Set<string> {
  const entries = new Set<string>();
  const add = (dir: string, ref: string) => {
    const relPath = path.posix.join(dir, ref.replace(/^\//, ''));
    const stem = relPath.replace(/\.[^./]+$/, '');
    const candidates = [relPath, ...CODE_EXTENSIONS.flatMap((e) => [stem + e, `${relPath}/index${e}`])];
    const found = candidates.find((c) => known.has(c));
    if (found) entries.add(found);
  };
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(strings)
        : [];

  for (const manifest of manifests) {
    const dir = path.posix.dirname(manifest);
    const text = fs.readFileSync(path.join(rootDir, manifest), 'utf-8');
    if (manifest.endsWith('index.html')) {
      for (const m of text.matchAll(/<script[^>]+src=["']([^"']+)/g)) add(dir, m[1]);
    } else if (manifest.endsWith('package.json')) {
      try {
        const pkg = JSON.parse(text) as Record<string, unknown>;
        [pkg.main, pkg.module, pkg.browser, pkg.bin, pkg.exports].flatMap(strings).forEach((s) => add(dir, s));
        for (const script of strings(pkg.scripts)) {
          for (const m of script.matchAll(/[\w./-]+\.[cm]?[jt]sx?\b/g)) add(dir, m[0]);
        }
      } catch {
        // A broken package.json names no entry points.
      }
    }
  }
  return entries;
}

function countLines(text: string): number {
  if (!text) return 0;
  const newlines = text.split('\n').length;
  return text.endsWith('\n') ? newlines - 1 : newlines;
}

async function build(
  { rootDir, maxFiles, pythonCommand }: WorkerInput,
  progress: (stage: GraphProgressEvent['stage'], message: string) => void
): Promise<WorkerMessage> {
  const startedAt = Date.now();
  progress('discover', 'Finding source files...');
  const { sources, manifests, fingerprint } = await discoverFiles(rootDir);
  const selected = sources.slice(0, maxFiles);
  // The compiler resolves symlinks, so work on the real path and report the caller's.
  const realRoot = fs.realpathSync(rootDir);

  const files: AnalyzedFile[] = selected.map((f) => ({
    ...f,
    absPath: path.join(rootDir, f.relPath),
    loc: countLines(fs.readFileSync(path.join(realRoot, f.relPath), 'utf-8')),
  }));
  const pathsOf = (...languages: string[]) =>
    selected.filter((f) => languages.includes(f.language)).map((f) => f.relPath);

  const analysis = new Analysis();
  const scripts = pathsOf('typescript', 'javascript');
  if (scripts.length > 0) {
    analyzeTypeScript(realRoot, scripts, manifests, analysis, (m) => progress('typescript', m));
  }
  const python = pathsOf('python');
  let pythonParser: 'ast' | 'fallback' | undefined;
  if (python.length > 0) {
    progress('python', `Parsing ${python.length} Python files...`);
    pythonParser = await analyzePython(realRoot, python, analysis, pythonCommand);
  }
  const others = selected.filter((f) => !['typescript', 'javascript', 'python'].includes(f.language));
  if (others.length > 0) {
    progress('other', `Scanning ${others.length} other files...`);
    analyzeLightly(realRoot, others, analysis);
  }

  progress('assemble', 'Building the graph...');
  const known = new Set(selected.map((f) => f.relPath));
  const { files: nodes, edges, cycles } = assembleGraph(
    files,
    analysis,
    manifestEntryFiles(realRoot, manifests, known)
  );
  return {
    type: 'done',
    fingerprint,
    graph: {
      rootDir,
      builtAt: Date.now(),
      durationMs: Date.now() - startedAt,
      truncated: sources.length > selected.length,
      files: nodes,
      edges,
      cycles,
      stats: {
        totalFiles: sources.length,
        symbols: analysis.symbols.size,
        edges: edges.length,
        pythonParser,
      },
    },
  };
}

const port = parentPort;
if (port) {
  const send = (message: WorkerMessage) => port.postMessage(message);
  // A rejection surfaces as the worker's 'error' event.
  void build(workerData as WorkerInput, (stage, message) => send({ type: 'progress', stage, message })).then(send);
}
