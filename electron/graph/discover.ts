import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import { buildEnv } from '../gitService';
import type { GraphLanguage } from './types';

const execFileAsync = promisify(execFile);

/** Never source code, even when a repo tracks them. */
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'bower_components',
  'dist',
  'dist-electron',
  '.venv',
  'venv',
  '__pycache__',
  'site-packages',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.tox',
]);
/** Usually generated, but also plausible source folders. Skipped only without a .gitignore to decide. */
const LIKELY_GENERATED_DIRS = new Set(['build', 'builds', 'out', 'target', 'vendor', 'coverage', 'env']);

const LANGUAGE_BY_EXT: Record<string, GraphLanguage> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.rb': 'ruby',
  '.php': 'php',
  '.cs': 'csharp',
  '.swift': 'swift',
  '.c': 'c',
  '.h': 'c',
  '.cc': 'c',
  '.cpp': 'c',
  '.hpp': 'c',
};

/** Bundled or generated files this large say nothing about how the repo is structured. */
const MAX_SOURCE_BYTES = 1024 * 1024;
const STAT_BATCH = 64;

export interface SourceFile {
  relPath: string;
  language: GraphLanguage;
}

export interface Discovery {
  /** Shallowest first, so a file cap keeps the top of the tree. */
  sources: SourceFile[];
  /** Files that shape resolution and entry points: package.json, tsconfig*.json, go.mod, index.html. */
  manifests: string[];
  /** Changes when any file above is added, removed, or edited. */
  fingerprint: string;
}

function isManifest(name: string): boolean {
  return (
    name === 'package.json' ||
    name === 'jsconfig.json' ||
    name === 'go.mod' ||
    name === 'index.html' ||
    /^tsconfig.*\.json$/.test(name)
  );
}

export function languageOf(relPath: string): GraphLanguage | undefined {
  if (/\.min\.[cm]?js$/.test(relPath)) return undefined;
  return LANGUAGE_BY_EXT[path.extname(relPath).toLowerCase()];
}

/** Files git tracks or would track. Null when `dir` is not the top of, or inside, a git repo. */
async function gitListFiles(dir: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileAsync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: dir,
      env: buildEnv(),
      timeout: 30000,
      maxBuffer: 256 * 1024 * 1024,
    });
    return stdout.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

/** A folder like that with nothing listed is one its repo ignores, and still worth showing when pinned. */
async function isBelowRepoTop(dir: string): Promise<boolean> {
  return execFileAsync('git', ['rev-parse', '--show-prefix'], { cwd: dir, env: buildEnv() }).then(
    ({ stdout }) => stdout.trim() !== '',
    () => false
  );
}

/** False for a symlink: it can lead back into this repo, or out to another one. */
async function isRepoFolder(dir: string): Promise<boolean> {
  try {
    return (await fs.lstat(dir)).isDirectory() && Boolean(await fs.stat(path.join(dir, '.git')));
  } catch {
    return false;
  }
}

/** Every candidate file under `dir`. Repos nested in a plain folder, or in another repo, use their own ignore rules. */
async function listFiles(dir: string, prefix: string, tryGit: boolean): Promise<string[]> {
  if (tryGit) {
    const listed = await gitListFiles(dir);
    if (listed && (listed.length > 0 || !(await isBelowRepoTop(dir)))) {
      // A submodule's name can look like a source file: libs/three.js
      const gitmodules = listed.includes('.gitmodules')
        ? await fs.readFile(path.join(dir, '.gitmodules'), 'utf-8').catch(() => '')
        : '';
      const submodules = new Set([...gitmodules.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]));
      const files: string[] = [];
      for (const rel of new Set(listed)) {
        const segments = rel.split('/').filter(Boolean);
        if (segments.some((s) => IGNORED_DIRS.has(s))) continue;
        // git lists an embedded repo as one entry, "name/", and a submodule as a bare "name".
        const isNestedRepo =
          rel.endsWith('/') ||
          ((!path.extname(rel) || submodules.has(rel)) &&
            (await isRepoFolder(path.join(dir, rel))));
        if (isNestedRepo) {
          const nested = segments.join('/');
          files.push(...(await listFiles(path.join(dir, nested), `${prefix}${nested}/`, true)));
        } else {
          files.push(prefix + rel);
        }
      }
      return files;
    }
  }

  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.isFile()) {
      files.push(prefix + entry.name);
    } else if (
      entry.isDirectory() &&
      !IGNORED_DIRS.has(entry.name) &&
      !LIKELY_GENERATED_DIRS.has(entry.name)
    ) {
      const child = path.join(dir, entry.name);
      files.push(...(await listFiles(child, `${prefix}${entry.name}/`, await isRepoFolder(child))));
    }
  }
  return files;
}

function byDepthThenPath(a: string, b: string): number {
  return a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0);
}

export async function discoverFiles(rootDir: string): Promise<Discovery> {
  const candidates = (await listFiles(rootDir, '', true))
    .filter((rel) => languageOf(rel) || isManifest(path.posix.basename(rel)))
    .sort(byDepthThenPath);

  const sources: SourceFile[] = [];
  const manifests: string[] = [];
  const stamps: string[] = [];
  for (let i = 0; i < candidates.length; i += STAT_BATCH) {
    const batch = candidates.slice(i, i + STAT_BATCH);
    // lstat: a symlinked source would show the same file twice.
    const stats = await Promise.all(
      batch.map((rel) => fs.lstat(path.join(rootDir, rel)).catch(() => null))
    );
    batch.forEach((relPath, j) => {
      const stat = stats[j];
      if (!stat?.isFile() || stat.size > MAX_SOURCE_BYTES) return;
      stamps.push(`${relPath}:${stat.mtimeMs}:${stat.size}`);
      const language = languageOf(relPath);
      if (language) sources.push({ relPath, language });
      else manifests.push(relPath);
    });
  }
  return { sources, manifests, fingerprint: stamps.join('\n') };
}
