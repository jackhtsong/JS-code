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

/** Loaded by Next.js by name or place, without an import. */
const NEXT_FILE =
  /^(src\/)?(pages\/.+|app\/(.+\/)?(page|layout|route|loading|error|global-error|not-found|template|default|icon|sitemap|robots|manifest|opengraph-image|twitter-image)|middleware|proxy|instrumentation|instrumentation-client)\.[jt]sx?$/;

type ReadResult = { text: string } | { missing: boolean };

function readText(absPath: string): ReadResult {
  try {
    const bytes = fs.readFileSync(absPath);
    const isUtf16 = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
    return { text: bytes.toString(isUtf16 ? 'utf16le' : 'utf-8').replace(/^\uFEFF/, '') };
  } catch (err) {
    return { missing: (err as NodeJS.ErrnoException).code === 'ENOENT' };
  }
}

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
    const read = readText(path.join(rootDir, manifest));
    const text = 'text' in read ? read.text : '';
    if (manifest.endsWith('index.html')) {
      for (const m of text.matchAll(/<script[^>]+src=["']([^"']+)/g)) add(dir, m[1]);
    } else if (manifest.endsWith('package.json')) {
      try {
        const pkg = JSON.parse(text) as Record<string, unknown>;
        [pkg.main, pkg.module, pkg.browser, pkg.bin, pkg.exports].flatMap(strings).forEach((s) => add(dir, s));
        for (const script of strings(pkg.scripts)) {
          for (const m of script.matchAll(/[\w./-]+\.[cm]?[jt]sx?\b/g)) add(dir, m[0]);
        }
        if ('next' in { ...(pkg.dependencies as object), ...(pkg.devDependencies as object) }) {
          const prefix = dir === '.' ? '' : `${dir}/`;
          for (const file of known) {
            if (file.startsWith(prefix) && NEXT_FILE.test(file.slice(prefix.length))) entries.add(file);
          }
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

/** Whether a Git repo starts above this folder and not in it. */
function isInsideRepo(root: string): boolean {
  const hasGit = (dir: string) => fs.existsSync(path.join(dir, '.git'));
  if (hasGit(root)) return false;
  for (let dir = root; dir !== path.dirname(dir); ) {
    dir = path.dirname(dir);
    if (hasGit(dir)) return true;
  }
  return false;
}

async function build(
  { rootDir, maxFiles, pythonCommand }: WorkerInput,
  progress: (stage: GraphProgressEvent['stage'], message: string) => void
): Promise<WorkerMessage> {
  const startedAt = Date.now();
  progress('discover', 'Finding source files...');
  const { sources, manifests, fingerprint } = await discoverFiles(rootDir);
  // The compiler resolves symlinks, so work on the real path and report the caller's.
  const realRoot = fs.realpathSync(rootDir);

  const truncated = sources.length > maxFiles;
  const insideRepo = isInsideRepo(realRoot);
  const texts = new Map<string, string>();
  let unreadable = 0;
  const selected = sources.slice(0, maxFiles).filter(({ relPath }) => {
    const read = readText(path.join(realRoot, relPath));
    if ('text' in read) texts.set(relPath, read.text);
    else if (read.missing) return false; // deleted since it was listed
    else {
      texts.set(relPath, '');
      unreadable++;
    }
    return true;
  });
  const files: AnalyzedFile[] = selected.map((f) => ({
    ...f,
    absPath: path.join(rootDir, f.relPath),
    loc: countLines(texts.get(f.relPath)!),
  }));
  const pathsOf = (...languages: string[]) =>
    selected.filter((f) => languages.includes(f.language)).map((f) => f.relPath);

  const analysis = new Analysis();
  const scripts = pathsOf('typescript', 'javascript');
  if (scripts.length > 0) {
    analyzeTypeScript(realRoot, scripts, texts, manifests, analysis, (m) => progress('typescript', m));
  }
  const python = pathsOf('python');
  let pythonParser: 'ast' | 'fallback' | undefined;
  if (python.length > 0) {
    progress('python', `Parsing ${python.length} Python files...`);
    pythonParser = await analyzePython(realRoot, python, texts, analysis, pythonCommand);
  }
  const others = selected.filter((f) => !['typescript', 'javascript', 'python'].includes(f.language));
  if (others.length > 0) {
    progress('other', `Scanning ${others.length} other files...`);
    analyzeLightly(others, texts, analysis);
  }

  progress('assemble', 'Building the graph...');
  const known = new Set(selected.map((f) => f.relPath));
  const { files: nodes, edges, cycles } = assembleGraph(
    files,
    analysis,
    manifestEntryFiles(realRoot, manifests, known),
    truncated || unreadable > 0 || insideRepo
  );
  return {
    type: 'done',
    fingerprint,
    graph: {
      rootDir,
      builtAt: Date.now(),
      durationMs: Date.now() - startedAt,
      truncated,
      isInsideRepo: insideRepo,
      files: nodes,
      edges,
      cycles,
      stats: {
        totalFiles: sources.length,
        unreadable,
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
