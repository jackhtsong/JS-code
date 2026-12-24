import { spawn, type ChildProcess, type ChildProcessByStdio } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import type { Readable } from 'stream';
import { stripVTControlCharacters } from 'util';
import { buildEnv, type GitChangesPayload } from '../gitService';

const PROCESS_TIMEOUT_MS = 15 * 60 * 1000;
const KILL_GRACE_MS = 3000;
const PIPE_GRACE_MS = 2000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;

const isWindows = process.platform === 'win32';

/** Posix path relative to the repo root -> changed line numbers. Deleted and binary files have none. */
export type ChangedLines = Map<string, Set<number>>;

export interface CommandResult {
  /** null when the process never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Why it did not start, or why it was killed. */
  error?: string;
}

function toolEnv(): NodeJS.ProcessEnv {
  // buildEnv splits PATH on ':', which breaks Windows drive letters.
  const env = isWindows ? { ...process.env } : buildEnv();
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

export async function findOnPath(name: string): Promise<string | null> {
  const dirs = ((isWindows ? process.env.PATH : buildEnv().PATH) ?? '').split(path.delimiter);
  for (const dir of dirs.filter((d) => path.isAbsolute(d))) {
    const file = path.join(dir, isWindows ? `${name}.exe` : name);
    try {
      await fs.access(file, fs.constants.X_OK);
      // Windows Store aliases can be run but not stat'ed.
      const stat = await fs.stat(file).catch(() => null);
      if (!stat?.isDirectory()) return file;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

function killTree(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (!child.pid) return;
  if (isWindows) {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => child.kill()
    );
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The whole group is already gone.
  }
}

/** Runs an absolute executable without a shell. Never rejects. */
export function runCommand(
  file: string,
  args: string[],
  opts: { cwd: string; signal: AbortSignal; env?: NodeJS.ProcessEnv }
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const notStarted = (error: string) => resolve({ code: null, stdout: '', stderr: '', error });
    if (opts.signal.aborted) return notStarted('Cancelled.');

    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn(file, args, {
        cwd: opts.cwd,
        env: { ...toolEnv(), ...opts.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        // Own process group, so killTree reaches grandchildren.
        detached: !isWindows,
      });
    } catch (err) {
      // spawn throws for some failures, such as a corrupt executable, and emits 'error' for others.
      return notStarted(err instanceof Error ? err.message : 'Could not start.');
    }

    let error: string | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let pipeTimer: NodeJS.Timeout | undefined;
    const stop = (why: string) => {
      if (error) return;
      error = why;
      killTree(child, 'SIGTERM');
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), KILL_GRACE_MS);
    };
    const onAbort = () => stop('Cancelled.');
    const timeout = setTimeout(
      () => stop(`Timed out after ${PROCESS_TIMEOUT_MS / 60000} minutes.`),
      PROCESS_TIMEOUT_MS
    );
    opts.signal.addEventListener('abort', onAbort, { once: true });

    let size = 0;
    const collect = (stream: Readable): Buffer[] => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) stop('Printed too much output.');
        else chunks.push(chunk);
      });
      return chunks;
    };
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);

    const cleanUp = () => {
      clearTimeout(timeout);
      clearTimeout(killTimer);
      clearTimeout(pipeTimer);
      opts.signal.removeEventListener('abort', onAbort);
    };
    const finish = (code: number | null) => {
      cleanUp();
      child.removeAllListeners('close');
      child.stdout.destroy();
      child.stderr.destroy();
      // Sweep background processes the tool left in its group.
      if (!isWindows) killTree(child, 'SIGKILL');
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        error,
      });
    };
    child.on('error', (err) => {
      if (child.pid) return;
      cleanUp();
      notStarted(err.message);
    });
    // 'close' never fires while a leftover grandchild holds the pipes open.
    child.on('exit', (code) => {
      pipeTimer = setTimeout(() => finish(code), PIPE_GRACE_MS);
    });
    child.on('close', finish);
  });
}

/** Short reason for a failed command. The useful part of tool output is at its end. */
export function describeFailure({ code, stdout, stderr, error }: CommandResult): string {
  const output = stripVTControlCharacters(stderr.trim() || stdout.trim()).slice(-800);
  return error ?? (output || `exit code ${code}`);
}

function relativeInside(root: string, file: string): string | null {
  const rel = path.relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

/** Maps a path reported by a tool to a posix path in the repo, or null when it is outside. */
export type PathMapper = (file: string) => Promise<string | null>;

export async function createPathMapper(repoRoot: string): Promise<PathMapper> {
  const realRoot = await fs.realpath(repoRoot);
  const cache = new Map<string, Promise<string | null>>();
  const map = async (file: string) => {
    const abs = path.resolve(repoRoot, file);
    // The real path has the on-disk case and no symlinks, like git's own paths.
    const real = await fs.realpath(abs).catch(() => abs);
    return relativeInside(realRoot, real) ?? relativeInside(realRoot, abs) ?? relativeInside(repoRoot, abs);
  };
  return (file) => {
    const known = cache.get(file) ?? map(file);
    cache.set(file, known);
    return known;
  };
}

/** Undo git's C-style quoting, whose octal escapes are UTF-8 bytes. */
function unquotePath(raw: string): string {
  if (!raw.startsWith('"')) return raw.replace(/\t$/, '');
  const escapes: Record<string, string> = { a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };
  const bytes = Buffer.from(raw.slice(1, raw.lastIndexOf('"')), 'utf8')
    .toString('latin1')
    .replace(/\\([0-7]{3}|.)/g, (_match, esc: string) =>
      esc.length === 3 ? String.fromCharCode(parseInt(esc, 8)) : (escapes[esc] ?? esc)
    );
  return Buffer.from(bytes, 'latin1').toString('utf8');
}

/** Added and modified line numbers per file in a unified diff with `a/` and `b/` prefixes. */
export function parseDiffLines(diff: string): ChangedLines {
  const changed: ChangedLines = new Map();
  let lines = new Set<number>();
  let next = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split('\n')) {
    // Hunk bodies are consumed by count, because content can look like a header.
    if (oldLeft > 0 || newLeft > 0) {
      if (line[0] === '\\') continue;
      if (line[0] === '+') lines.add(next);
      if (line[0] !== '-') {
        next++;
        newLeft--;
      }
      if (line[0] !== '+') oldLeft--;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const name = unquotePath(line.slice(4));
      lines = new Set();
      if (name !== '/dev/null') changed.set(name.replace(/^b\//, ''), lines);
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      next = Number(hunk[2]);
      newLeft = Number(hunk[3] ?? 1);
    }
  }
  return changed;
}

type Git = (...args: string[]) => Promise<CommandResult>;

async function resolveBase(git: Git, branch: string, baseRef?: string): Promise<string> {
  const read = async (...args: string[]) => {
    const { code, stdout } = await git(...args);
    return code === 0 ? stdout.trim() : '';
  };
  const commit = (ref: string) => read('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`);

  if (baseRef) {
    const base = await commit(baseRef);
    if (!base) throw new Error(`Unknown base "${baseRef}".`);
    return base;
  }
  const head = await commit('HEAD');
  if (!head) return read('hash-object', '-t', 'tree', '--stdin');

  const defaults = [
    await read('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'),
    'refs/heads/main',
    'refs/heads/master',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
  ];
  for (const ref of defaults.filter(Boolean)) {
    if (!(await commit(ref))) continue;
    if (ref.replace(/^refs\/(heads|remotes\/origin)\//, '') === branch) return head;
    return (await read('merge-base', head, ref)) || head;
  }
  return head;
}

async function untrackedLines(absPath: string): Promise<Set<number>> {
  try {
    const { size } = await fs.stat(absPath);
    if (size > MAX_UNTRACKED_BYTES) return new Set();
    const content = await fs.readFile(absPath);
    if (content.subarray(0, 8192).includes(0)) return new Set();
    const lines = content.toString('utf8').split('\n');
    // A trailing newline ends the last line; it does not start a new one.
    if (lines[lines.length - 1] === '') lines.pop();
    return new Set(lines.map((_line, i) => i + 1));
  } catch {
    return new Set();
  }
}

/** Every changed file between the base and the working tree. Throws a readable error. */
export async function getChangedLines(
  repoRoot: string,
  { branch = '', files }: GitChangesPayload,
  baseRef: string | undefined,
  signal: AbortSignal
): Promise<ChangedLines> {
  const gitPath = await findOnPath('git');
  if (!gitPath) throw new Error('git was not found.');
  const git: Git = (...args) => runCommand(gitPath, args, { cwd: repoRoot, signal });

  const base = await resolveBase(git, branch, baseRef);
  // Every flag here overrides a user setting that would change the output.
  const [names, patch] = await Promise.all([
    git('diff', '--name-only', '-z', '-M', '--no-ext-diff', base, '--'),
    git(
      'diff',
      '-U0',
      '-M',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--submodule=short',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      base,
      '--'
    ),
  ]);
  for (const result of [names, patch]) {
    if (result.code !== 0 || result.error) throw new Error(`git diff failed: ${describeFailure(result)}`);
  }

  const changed: ChangedLines = new Map(
    names.stdout
      .split('\0')
      .filter(Boolean)
      .map((name) => [name, new Set<number>()])
  );
  for (const [name, lines] of parseDiffLines(patch.stdout)) changed.set(name, lines);
  // A trailing slash is a nested repository, not a file.
  for (const file of files.filter((f) => f.status === '?' && !f.relPath.endsWith('/'))) {
    changed.set(file.relPath, await untrackedLines(file.absPath));
  }
  return changed;
}
