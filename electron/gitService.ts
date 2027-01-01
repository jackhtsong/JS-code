import { execFile } from 'child_process';
import { once } from 'events';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs/promises';

const execFileAsync = promisify(execFile);

export interface GitChangedFile {
  relPath: string;
  absPath: string;
  status: 'M' | 'A' | 'D' | 'R' | '?';
  staged: boolean;
  added: number;
  deleted: number;
}

export interface GitChangesPayload {
  ok: boolean;
  repoRoot?: string;
  branch?: string;
  error?: string;
  files: GitChangedFile[];
}

export interface GitFileDiffPayload {
  ok: boolean;
  diff: string;
  error?: string;
}

export function buildEnv(): NodeJS.ProcessEnv {
  const extraPaths = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const currentPath = process.env.PATH || '';
  const merged = Array.from(new Set([...extraPaths, ...currentPath.split(':').filter(Boolean)])).join(':');
  return { ...process.env, PATH: merged };
}

async function runGit(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: buildEnv(),
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** Has no timeout, because a large repo can take many minutes. Git deletes the partial clone when aborted. */
export async function cloneRepo(
  source: { repoUrl: string; ref?: string },
  dest: string,
  signal: AbortSignal
): Promise<void> {
  const branch = source.ref ? ['--branch', source.ref] : [];
  const clone = execFileAsync('git', ['clone', ...branch, '--', source.repoUrl, dest], {
    env: { ...buildEnv(), GIT_TERMINAL_PROMPT: '0' },
    signal,
  });
  try {
    await clone;
  } catch (err) {
    if (signal.aborted) {
      // The abort is reported before Git exits, and the partial clone is there until it does.
      if (clone.child.exitCode === null && clone.child.signalCode === null) await once(clone.child, 'exit');
      throw new Error('Clone cancelled.');
    }
    const { stderr, message } = err as { stderr?: string; message: string };
    const reason = (stderr || message).split('\n').filter((line) => line.trim() && !line.startsWith('Cloning into'));
    throw new Error(reason.slice(0, 5).join('\n'));
  }
}

const MAX_UNTRACKED_DIFF_BYTES = 2 * 1024 * 1024;

/**
 * Current branch name. Works on an unborn HEAD (fresh `git init`, no commits), where
 * `git rev-parse --abbrev-ref HEAD` fails. Returns '' for unknown states.
 */
export async function getCurrentBranch(cwd: string): Promise<string> {
  try {
    return (await runGit(['symbolic-ref', '--short', '-q', 'HEAD'], cwd)).trim();
  } catch {
    // Detached HEAD (symbolic-ref fails) or other state.
  }
  try {
    return (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).trim();
  } catch {
    return '';
  }
}

/** Parse `git diff --numstat -z` output (paths are raw, unquoted; renames use two NUL fields). */
function parseNumstatZ(raw: string, statsMap: Map<string, { added: number; deleted: number }>): void {
  const fields = raw.split('\0');
  let i = 0;
  while (i < fields.length) {
    const head = fields[i++];
    if (!head) continue;
    const parts = head.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : parseInt(parts[0], 10) || 0;
    const del = parts[1] === '-' ? 0 : parseInt(parts[1], 10) || 0;
    let file = parts.slice(2).join('\t');
    if (file === '') {
      // Rename/copy: "<add>\t<del>\t\0<old>\0<new>\0"
      i++; // old path
      file = fields[i++] ?? '';
    }
    if (!file) continue;
    const prev = statsMap.get(file) || { added: 0, deleted: 0 };
    statsMap.set(file, { added: prev.added + add, deleted: prev.deleted + del });
  }
}

/**
 * git reports the repo root with symlinks resolved (e.g. /private/tmp/proj for /tmp/proj).
 * Re-express it relative to the path the caller used, so absPaths match the caller's tree paths.
 */
async function toCallerPath(cwd: string, gitRoot: string): Promise<string> {
  try {
    const realCwd = await fs.realpath(cwd);
    const rel = path.relative(realCwd, gitRoot);
    // gitRoot must be realCwd itself or one of its ancestors ('', '..', '../..', ...).
    if (rel === '' || rel.split(path.sep).every((part) => part === '..')) {
      return path.resolve(cwd, rel);
    }
  } catch {
    // Fall through to git's own path.
  }
  return gitRoot;
}

export async function getGitWatchDirs(cwd: string): Promise<string[]> {
  if (!cwd) return [];
  try {
    const out = await runGit(['rev-parse', '--git-dir', '--git-common-dir'], cwd);
    const dirs = new Set<string>();
    for (const line of out.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      dirs.add(path.resolve(cwd, trimmed));
    }
    return Array.from(dirs);
  } catch {
    return [];
  }
}

export async function getGitChanges(cwd: string): Promise<GitChangesPayload> {
  if (!cwd) {
    return { ok: false, error: 'Select a folder or open a terminal.', files: [] };
  }

  let repoRoot = '';
  let branch = '';
  try {
    repoRoot = await toCallerPath(cwd, (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim());
  } catch {
    return { ok: false, error: 'Not a git repository.', files: [] };
  }
  branch = await getCurrentBranch(repoRoot);

  try {
    const [statusOut, unstagedNumstat, stagedNumstat] = await Promise.all([
      runGit(['status', '--porcelain=v1', '-uall', '-z'], repoRoot),
      runGit(['diff', '--numstat', '-z'], repoRoot).catch(() => ''),
      runGit(['diff', '--cached', '--numstat', '-z'], repoRoot).catch(() => ''),
    ]);

    const statsMap = new Map<string, { added: number; deleted: number }>();
    parseNumstatZ(unstagedNumstat, statsMap);
    parseNumstatZ(stagedNumstat, statsMap);

    const files: GitChangedFile[] = [];
    // -z format: "XY <path>\0", and for renames/copies "XY <new>\0<old>\0". Paths are never quoted.
    const entries = statusOut.split('\0');
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || entry.length < 4) continue;
      const x = entry[0];
      const y = entry[1];
      const relPath = entry.slice(3);
      if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
        i++; // skip the original path field
      }

      let status: GitChangedFile['status'] = 'M';
      if (x === '?' && y === '?') status = '?';
      else if (x === 'A' || y === 'A') status = 'A';
      else if (x === 'D' || y === 'D') status = 'D';
      else if (x === 'R' || y === 'R') status = 'R';
      else status = 'M';

      const staged = x !== ' ' && x !== '?';
      const absPath = path.join(repoRoot, relPath);
      const stat = statsMap.get(relPath) || { added: 0, deleted: 0 };

      files.push({
        relPath,
        absPath,
        status,
        staged,
        added: stat.added,
        deleted: stat.deleted,
      });
    }

    return { ok: true, repoRoot, branch, files };
  } catch (err) {
    return {
      ok: false,
      repoRoot,
      branch,
      error: err instanceof Error ? err.message : 'Failed to inspect git changes',
      files: [],
    };
  }
}

export async function getGitFileDiff(
  repoRoot: string,
  relPath: string,
  status: string
): Promise<GitFileDiffPayload> {
  try {
    if (status === '?') {
      const absPath = path.join(repoRoot, relPath);
      const { size } = await fs.stat(absPath);
      if (size > MAX_UNTRACKED_DIFF_BYTES) {
        return {
          ok: true,
          diff: `File too large to diff (untracked, ${(size / (1024 * 1024)).toFixed(1)} MB): ${relPath}`,
        };
      }
      const buf = await fs.readFile(absPath);
      const checkLen = Math.min(buf.length, 8192);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          return { ok: true, diff: `Binary file (untracked): ${relPath}` };
        }
      }
      const text = buf.toString('utf-8');
      const lines = text.split('\n');
      // A trailing newline terminates the last line; it does not start a new one.
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      const range = lines.length === 0 ? '+0,0' : `+1,${lines.length}`;
      const header = `--- /dev/null\n+++ b/${relPath}\n@@ -0,0 ${range} @@\n`;
      const body = lines.map((l) => `+${l}`).join('\n');
      return { ok: true, diff: header + body };
    }

    // Try diff against HEAD first (covers both staged + unstaged); fallback to plain diff if unborn HEAD
    // Literal, so that a name like [id].tsx is not read as a pattern that also matches i.tsx.
    const diffFile = (...args: string[]) =>
      runGit(['--literal-pathspecs', 'diff', ...args, '--', relPath], repoRoot);
    let diff = '';
    try {
      diff = await diffFile('HEAD');
    } catch {
      diff = await diffFile();
    }
    if (!diff.trim()) {
      diff = await diffFile('--cached').catch(() => '');
    }
    return { ok: true, diff: diff || 'No text diff available.' };
  } catch (err) {
    return {
      ok: false,
      diff: '',
      error: err instanceof Error ? err.message : 'Failed to load diff',
    };
  }
}
