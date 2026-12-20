import * as fs from 'fs';
import * as path from 'path';
import { getGitWatchDirs } from './gitService';

const DEBOUNCE_MS = 250;

function shouldIgnoreGitEvent(filename: string | null): boolean {
  if (!filename) return false;
  const normalized = filename.replace(/\\/g, '/');
  // Ignore transient lock files (the subsequent rename/write to the target file fires immediately after)
  // and raw object writes (commit/push/fetch always update refs, HEAD, index, or logs).
  if (normalized.endsWith('.lock')) return true;
  if (normalized === 'objects' || normalized.startsWith('objects/')) return true;
  return false;
}

export class GitWatcher {
  private watchers = new Map<string, fs.FSWatcher[]>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private syncSeq = 0;

  constructor(private readonly onChanged: () => void) {}

  async setRoots(roots: string[]): Promise<void> {
    const seq = ++this.syncSeq;
    const uniqueRoots = Array.from(new Set(roots.filter(Boolean)));
    const resolvedLists = await Promise.all(uniqueRoots.map((root) => getGitWatchDirs(root)));
    if (seq !== this.syncSeq) return;

    const desiredDirs = new Set<string>();
    for (const list of resolvedLists) {
      for (const dir of list) desiredDirs.add(dir);
    }

    // Close watchers for directories no longer pinned
    for (const [dir, dirWatchers] of this.watchers.entries()) {
      if (!desiredDirs.has(dir)) {
        for (const w of dirWatchers) w.close();
        this.watchers.delete(dir);
      }
    }

    // Open watchers for newly discovered git directories
    for (const dir of desiredDirs) {
      if (this.watchers.has(dir)) continue;
      const dirWatchers = this.watchGitDir(dir);
      if (dirWatchers.length > 0) {
        this.watchers.set(dir, dirWatchers);
      }
    }
  }

  private watchGitDir(gitDir: string): fs.FSWatcher[] {
    const created: fs.FSWatcher[] = [];
    const onEvent = (_eventType: string, filename: string | Buffer | null) => {
      const name = filename == null ? null : String(filename);
      if (shouldIgnoreGitEvent(name)) return;
      this.scheduleNotify();
    };

    try {
      const watcher = fs.watch(gitDir, { recursive: true }, onEvent);
      watcher.on('error', () => {
        // Ignore watch errors (e.g. if the repo is deleted or unmounted).
      });
      created.push(watcher);
      return created;
    } catch {
      // Fallback for platforms/filesystems where recursive fs.watch is unavailable.
    }

    const fallbackDirs = [
      gitDir,
      path.join(gitDir, 'refs', 'heads'),
      path.join(gitDir, 'refs', 'remotes'),
    ];
    for (const dir of fallbackDirs) {
      try {
        if (!fs.existsSync(dir)) continue;
        const watcher = fs.watch(dir, onEvent);
        watcher.on('error', () => {});
        created.push(watcher);
      } catch {
        // Skip directories that cannot be watched.
      }
    }
    return created;
  }

  private scheduleNotify(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.onChanged();
    }, DEBOUNCE_MS);
  }

  dispose(): void {
    this.syncSeq++;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const dirWatchers of this.watchers.values()) {
      for (const w of dirWatchers) w.close();
    }
    this.watchers.clear();
  }
}
