import { execFile } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs/promises';
import { buildEnv, getCurrentBranch } from '../gitService';

const execFileAsync = promisify(execFile);

const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;
const BINARY_CHECK_BYTES = 8192;

export interface GitDiffLinesResult {
  ok: boolean;
  repoRoot?: string;
  branch?: string;
  changedFiles: string[];
  changedLines: Map<string, Set<number>>;
  error?: string;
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

/**
 * git reports the repo root with symlinks resolved (e.g. /private/tmp/proj for /tmp/proj).
 * Re-express it relative to the path the caller used, matching electron/gitService.ts.
 */
async function toCallerPath(cwd: string, gitRoot: string): Promise<string> {
  try {
    const realCwd = await fs.realpath(cwd);
    const rel = path.relative(realCwd, gitRoot);
    if (rel === '' || rel.split(path.sep).every((part) => part === '..')) {
      return path.resolve(cwd, rel);
    }
  } catch {
    // Fall through to git's own path.
  }
  return gitRoot;
}

export async function resolveRepoRoot(cwd: string): Promise<string | null> {
  if (!cwd) return null;
  try {
    const rawRoot = (await runGit(['rev-parse', '--show-toplevel'], cwd)).trim();
    if (!rawRoot) return null;
    return await toCallerPath(cwd, rawRoot);
  } catch {
    return null;
  }
}

/**
 * Decode a git C-quoted path (e.g. `"b/dir/file name.ts"` or octal UTF-8 escapes).
 */
function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const next = inner[++i];
    if (next >= '0' && next <= '7') {
      let oct = next;
      if (i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
      if (i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') oct += inner[++i];
      bytes.push(parseInt(oct, 8) & 0xff);
      continue;
    }
    switch (next) {
      case 'a': bytes.push(0x07); break;
      case 'b': bytes.push(0x08); break;
      case 'f': bytes.push(0x0c); break;
      case 'n': bytes.push(0x0a); break;
      case 'r': bytes.push(0x0d); break;
      case 't': bytes.push(0x09); break;
      case 'v': bytes.push(0x0b); break;
      case '\\': bytes.push(0x5c); break;
      case '"': bytes.push(0x22); break;
      default:
        for (const b of Buffer.from(next, 'utf8')) bytes.push(b);
        break;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function normalizeDiffPath(raw: string, stripPrefix?: 'a/' | 'b/'): string | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;
  // Strip optional unified-diff trailing tab/timestamp on unquoted paths.
  if (!cleaned.startsWith('"')) {
    const tabIdx = cleaned.indexOf('\t');
    if (tabIdx !== -1) cleaned = cleaned.slice(0, tabIdx).trim();
  }
  cleaned = unquoteGitPath(cleaned);
  if (cleaned === '/dev/null') return null;
  cleaned = cleaned.replace(/\\/g, '/');
  if (stripPrefix && cleaned.startsWith(stripPrefix)) {
    cleaned = cleaned.slice(stripPrefix.length);
  }
  while (cleaned.startsWith('./')) {
    cleaned = cleaned.slice(2);
  }
  return cleaned || null;
}

/**
 * Extract the destination `b/<path>` from a `diff --git ...` header line.
 * Handles both unquoted paths and C-quoted paths containing spaces.
 */
function parseDiffGitHeaderPath(line: string): string | null {
  const rest = line.slice('diff --git '.length).trim();
  if (!rest) return null;

  // Case 1: second token is quoted, e.g. `a/foo "b/bar baz"` or `"a/foo" "b/bar baz"`
  if (rest.endsWith('"')) {
    // Walk from the start past the first token (quoted or space-delimited)
    let idx = 0;
    if (rest[0] === '"') {
      idx = 1;
      while (idx < rest.length) {
        if (rest[idx] === '\\') {
          idx += 2;
          continue;
        }
        if (rest[idx] === '"') {
          idx++;
          break;
        }
        idx++;
      }
    } else {
      const sp = rest.indexOf(' "b/');
      if (sp !== -1) idx = sp;
    }
    const second = rest.slice(idx).trim();
    if (second.startsWith('"')) {
      return normalizeDiffPath(second, 'b/');
    }
  }

  // Case 2: unquoted tokens; locate the ` b/` separator.
  const bIdx = rest.lastIndexOf(' b/');
  if (bIdx !== -1) {
    return normalizeDiffPath(rest.slice(bIdx + 1), 'b/');
  }
  return null;
}

const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parse a unified diff (e.g. `git diff -U0`) into a map of POSIX relative file paths
 * to sets of 1-based changed/added line numbers in the new file.
 */
export function parseUnifiedDiffLines(diffText: string): Map<string, Set<number>> {
  const result = new Map<string, Set<number>>();
  if (!diffText) return result;

  const lines = diffText.split(/\r?\n/);
  let currentFile: string | null = null;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      currentFile = parseDiffGitHeaderPath(line);
      continue;
    }
    if (line.startsWith('rename to ')) {
      const renamed = normalizeDiffPath(line.slice('rename to '.length));
      if (renamed) currentFile = renamed;
      continue;
    }
    if (line.startsWith('+++ ')) {
      currentFile = normalizeDiffPath(line.slice(4), 'b/');
      continue;
    }
    if (line.startsWith('@@ ') && currentFile) {
      const match = HUNK_RE.exec(line);
      if (!match) continue;
      const newStart = parseInt(match[1], 10);
      const newCount = match[2] === undefined ? 1 : parseInt(match[2], 10);
      if (!Number.isFinite(newStart) || !Number.isFinite(newCount) || newCount <= 0) {
        continue;
      }
      let set = result.get(currentFile);
      if (!set) {
        set = new Set<number>();
        result.set(currentFile, set);
      }
      const start = Math.max(1, newStart);
      for (let ln = start; ln < start + newCount; ln++) {
        set.add(ln);
      }
    }
  }

  return result;
}

function collectDiffHeaderFiles(diffText: string, out: Set<string>): void {
  if (!diffText) return;
  const lines = diffText.split(/\r?\n/);
  let pendingFrom: string | null = null;
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      pendingFrom = null;
      const p = parseDiffGitHeaderPath(line);
      if (p) out.add(p);
    } else if (line.startsWith('rename to ')) {
      const p = normalizeDiffPath(line.slice('rename to '.length));
      if (p) out.add(p);
    } else if (line.startsWith('--- ')) {
      pendingFrom = normalizeDiffPath(line.slice(4), 'a/');
    } else if (line.startsWith('+++ ')) {
      const p = normalizeDiffPath(line.slice(4), 'b/');
      if (p) {
        out.add(p);
      } else if (pendingFrom) {
        // Deleted file (`+++ /dev/null`): keep the deleted path in changedFiles.
        out.add(pendingFrom);
      }
    }
  }
}

function mergeLineMaps(target: Map<string, Set<number>>, source: Map<string, Set<number>>): void {
  for (const [file, lines] of source) {
    let set = target.get(file);
    if (!set) {
      set = new Set<number>();
      target.set(file, set);
    }
    for (const ln of lines) set.add(ln);
  }
}

function normalizePosixRel(relPath: string): string {
  let normalized = relPath.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  return normalized;
}

export async function getGitDiffLines(
  cwd: string,
  baseRef?: string
): Promise<GitDiffLinesResult> {
  const repoRoot = await resolveRepoRoot(cwd);
  if (!repoRoot) {
    return {
      ok: false,
      changedFiles: [],
      changedLines: new Map(),
      error: 'Not a git repository.',
    };
  }

  const branch = await getCurrentBranch(repoRoot);
  const changedLines = new Map<string, Set<number>>();
  const changedFileSet = new Set<string>();
  const effectiveBase = baseRef?.trim() || 'HEAD';

  try {
    let diffOutput = '';
    try {
      diffOutput = await runGit(['-c', 'core.quotepath=false', 'diff', '-U0', effectiveBase, '--'], repoRoot);
      mergeLineMaps(changedLines, parseUnifiedDiffLines(diffOutput));
      collectDiffHeaderFiles(diffOutput, changedFileSet);
    } catch (err) {
      if (effectiveBase !== 'HEAD') {
        return {
          ok: false,
          repoRoot,
          branch,
          changedFiles: [],
          changedLines: new Map(),
          error: err instanceof Error ? err.message : `Failed to diff against ${effectiveBase}.`,
        };
      }
      // Unborn HEAD fallback: combine staged and unstaged diffs.
      const [cachedDiff, unstagedDiff] = await Promise.all([
        runGit(['-c', 'core.quotepath=false', 'diff', '--cached', '-U0'], repoRoot).catch(() => ''),
        runGit(['-c', 'core.quotepath=false', 'diff', '-U0'], repoRoot).catch(() => ''),
      ]);
      mergeLineMaps(changedLines, parseUnifiedDiffLines(cachedDiff));
      mergeLineMaps(changedLines, parseUnifiedDiffLines(unstagedDiff));
      collectDiffHeaderFiles(cachedDiff, changedFileSet);
      collectDiffHeaderFiles(unstagedDiff, changedFileSet);
    }

    // Collect deleted/renamed/status paths via porcelain status when comparing against HEAD,
    // or name-only diff for a custom baseRef.
    if (effectiveBase === 'HEAD') {
      const statusOut = await runGit(['status', '--porcelain=v1', '-uall', '-z'], repoRoot).catch(() => '');
      const entries = statusOut.split('\0');
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (!entry || entry.length < 4) continue;
        const x = entry[0];
        const y = entry[1];
        const rel = normalizePosixRel(entry.slice(3));
        if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
          i++; // skip original path
        }
        if (rel) changedFileSet.add(rel);
      }
    } else {
      const nameOut = await runGit(
        ['-c', 'core.quotepath=false', 'diff', '--name-only', '-z', effectiveBase, '--'],
        repoRoot
      ).catch(() => '');
      for (const rawName of nameOut.split('\0')) {
        const rel = normalizePosixRel(rawName);
        if (rel) changedFileSet.add(rel);
      }
    }

    // Untracked files
    const untrackedOut = await runGit(
      ['ls-files', '--others', '--exclude-standard', '-z'],
      repoRoot
    ).catch(() => '');
    const untrackedPaths = untrackedOut
      .split('\0')
      .map(normalizePosixRel)
      .filter(Boolean);

    for (const relPath of untrackedPaths) {
      changedFileSet.add(relPath);
      const absPath = path.join(repoRoot, relPath);
      try {
        const stat = await fs.stat(absPath);
        if (!stat.isFile() || stat.size > MAX_UNTRACKED_BYTES) continue;
        const buf = await fs.readFile(absPath);
        const checkLen = Math.min(buf.length, BINARY_CHECK_BYTES);
        let isBinary = false;
        for (let i = 0; i < checkLen; i++) {
          if (buf[i] === 0) {
            isBinary = true;
            break;
          }
        }
        if (isBinary) continue;
        const text = buf.toString('utf8');
        const lines = text.split('\n');
        if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
        if (lines.length > 0) {
          let set = changedLines.get(relPath);
          if (!set) {
            set = new Set<number>();
            changedLines.set(relPath, set);
          }
          for (let ln = 1; ln <= lines.length; ln++) {
            set.add(ln);
          }
        }
      } catch {
        // Ignore unreadable or vanishing untracked files.
      }
    }

    for (const file of changedLines.keys()) {
      changedFileSet.add(file);
    }

    const changedFiles = Array.from(changedFileSet).sort();
    return {
      ok: true,
      repoRoot,
      branch,
      changedFiles,
      changedLines,
    };
  } catch (err) {
    return {
      ok: false,
      repoRoot,
      branch,
      changedFiles: [],
      changedLines: new Map(),
      error: err instanceof Error ? err.message : 'Failed to inspect git diff.',
    };
  }
}
