import * as path from 'path';
import { Worker } from 'worker_threads';
import { getGitChanges, type GitChangedFile } from '../gitService';
import { discoverFiles } from './discover';
import type { WorkerInput, WorkerMessage } from './graphWorker';
import type {
  CachedGraph,
  GraphBuildOptions,
  GraphBuildResult,
  GraphProgressEvent,
  RepoGraph,
} from './types';

export const DEFAULT_MAX_FILES = 2000;
const MAX_CACHED_GRAPHS = 6;

interface ActiveBuild {
  maxFiles: number;
  worker: Worker;
  result: Promise<GraphBuildResult>;
}

async function withGitStatus(graph: RepoGraph): Promise<RepoGraph> {
  const changes = await getGitChanges(graph.rootDir);
  const statuses = new Map<string, GitChangedFile['status']>(
    changes.files.map((f) => [f.absPath, f.status])
  );
  return {
    ...graph,
    files: graph.files.map((f) => ({ ...f, gitStatus: statuses.get(f.absPath) })),
  };
}

export class GraphService {
  private readonly active = new Map<string, ActiveBuild>();
  /** Least recently used first. */
  private readonly cache = new Map<string, { graph: RepoGraph; fingerprint: string }>();

  constructor(
    private readonly onProgress: (event: GraphProgressEvent) => void = () => {},
    private readonly pythonCommand = 'python3'
  ) {}

  async build(opts: GraphBuildOptions): Promise<GraphBuildResult> {
    const rootDir = path.resolve(opts.rootDir);
    const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
    const running = this.active.get(rootDir);
    if (running?.maxFiles === maxFiles) return running.result;
    this.cancel(rootDir);

    const input: WorkerInput = { rootDir, maxFiles, pythonCommand: this.pythonCommand };
    const worker = new Worker(path.join(__dirname, 'graphWorker.js'), {
      workerData: input,
      // Generated code can nest deeper than the default 4 MB stack lets the compiler follow.
      resourceLimits: { stackSizeMb: 32 },
    });
    const result = new Promise<GraphBuildResult>((resolve) => {
      let finished = false;
      worker.on('message', (message: WorkerMessage) => {
        // Sent just before the build was cancelled.
        if (this.active.get(rootDir)?.worker !== worker) return;
        if (message.type === 'progress') {
          this.onProgress({ rootDir, stage: message.stage, message: message.message });
          return;
        }
        finished = true;
        // Frees the compiler's memory now. A leftover timer in the worker could hold it for minutes.
        void worker.terminate();
        this.remember(rootDir, { graph: message.graph, fingerprint: message.fingerprint });
        withGitStatus(message.graph).then(
          (graph) => resolve({ ok: true, graph }),
          () => resolve({ ok: true, graph: message.graph })
        );
      });
      worker.on('error', (err) => resolve({ ok: false, cancelled: false, error: err.message }));
      worker.on('exit', () => {
        if (this.active.get(rootDir)?.worker === worker) this.active.delete(rootDir);
        // Resolving again after an error does nothing.
        if (!finished) resolve({ ok: false, cancelled: true, error: 'Graph scan cancelled.' });
      });
    });
    this.active.set(rootDir, { maxFiles, worker, result });
    return result;
  }

  private remember(rootDir: string, entry: { graph: RepoGraph; fingerprint: string }): void {
    this.cache.delete(rootDir);
    this.cache.set(rootDir, entry);
    for (const oldest of this.cache.keys()) {
      if (this.cache.size <= MAX_CACHED_GRAPHS) break;
      this.cache.delete(oldest);
    }
  }

  /** The last graph of a folder with its current Git status, and whether its files have changed since. */
  async getCached(dir: string): Promise<CachedGraph | null> {
    const rootDir = path.resolve(dir);
    const entry = this.cache.get(rootDir);
    if (!entry) return null;
    const [graph, { fingerprint }] = await Promise.all([
      withGitStatus(entry.graph),
      discoverFiles(rootDir),
    ]);
    return { graph, stale: fingerprint !== entry.fingerprint };
  }

  cancel(dir: string): void {
    const rootDir = path.resolve(dir);
    const build = this.active.get(rootDir);
    if (!build) return;
    this.active.delete(rootDir);
    void build.worker.terminate();
  }

  cancelAll(): void {
    for (const rootDir of [...this.active.keys()]) this.cancel(rootDir);
  }
}
