import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs/promises';
import { buildEnv } from '../gitService';
import type { AuditDiagnostic, AuditLinterTool } from './types';

export interface LinterSpec {
  tool: AuditLinterTool;
  bin: string;
  useNpxFallback: boolean;
  args: string[];
  configFiles: string[];
  combineStderr?: boolean;
  detectExtra?: (repoRoot: string) => Promise<boolean>;
  parse: (
    raw: string,
    repoRoot: string,
    changedLines: Map<string, Set<number>>
  ) => AuditDiagnostic[];
}

function clampPos(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

function resolveDiagnosticPaths(
  rawPath: unknown,
  repoRoot: string
): { filePath: string; relPath: string } | null {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  const slashPath = trimmed.replace(/\\/g, '/');
  const resolvedRoot = path.resolve(repoRoot);
  const filePath =
    path.isAbsolute(trimmed) || /^[a-zA-Z]:\//.test(slashPath)
      ? path.resolve(trimmed)
      : path.resolve(resolvedRoot, slashPath);

  let relPath = path.relative(resolvedRoot, filePath).split(path.sep).join('/').replace(/\\/g, '/');
  while (relPath.startsWith('./')) {
    relPath = relPath.slice(2);
  }
  return { filePath, relPath };
}

function tryParseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fallback: extract outer JSON array or object if preamble/trailing noise exists.
  }
  const firstArr = trimmed.indexOf('[');
  const firstObj = trimmed.indexOf('{');
  const candidates: Array<[number, number]> = [];
  if (firstArr !== -1) {
    const lastArr = trimmed.lastIndexOf(']');
    if (lastArr > firstArr) candidates.push([firstArr, lastArr]);
  }
  if (firstObj !== -1) {
    const lastObj = trimmed.lastIndexOf('}');
    if (lastObj > firstObj) candidates.push([firstObj, lastObj]);
  }
  candidates.sort((a, b) => a[0] - b[0]);
  for (const [start, end] of candidates) {
    try {
      return JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function offsetToLineCol(source: string, byteOffset: number): { line: number; column: number } {
  const clamped = Math.max(0, Math.floor(byteOffset));
  const buf = Buffer.from(source, 'utf8');
  const prefix = buf.subarray(0, Math.min(clamped, buf.length)).toString('utf8');
  let line = 1;
  let lastNewlineIdx = -1;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] === '\n') {
      line++;
      lastNewlineIdx = i;
    }
  }
  return { line, column: prefix.length - lastNewlineIdx };
}

export function parseEslintJson(
  raw: string,
  repoRoot: string,
  changedLines: Map<string, Set<number>>
): AuditDiagnostic[] {
  const parsed = tryParseJson(raw);
  if (!Array.isArray(parsed)) return [];

  const diagnostics: AuditDiagnostic[] = [];
  for (const fileEntry of parsed) {
    if (!fileEntry || typeof fileEntry !== 'object') continue;
    const entry = fileEntry as Record<string, unknown>;
    const resolved = resolveDiagnosticPaths(entry.filePath, repoRoot);
    if (!resolved) continue;
    const messages = entry.messages;
    if (!Array.isArray(messages)) continue;

    for (const rawMsg of messages) {
      if (!rawMsg || typeof rawMsg !== 'object') continue;
      const msg = rawMsg as Record<string, unknown>;
      const rawSev = msg.severity;
      if (rawSev === 0 || rawSev === 'off') continue;
      const severity: 'error' | 'warning' =
        rawSev === 2 || rawSev === 'error' ? 'error' : 'warning';
      const line = clampPos(msg.line);
      const column = clampPos(msg.column);
      const rule = typeof msg.ruleId === 'string' && msg.ruleId ? msg.ruleId : undefined;
      const message = typeof msg.message === 'string' ? msg.message : String(msg.message ?? '');
      const inDiff = changedLines.get(resolved.relPath)?.has(line) ?? false;

      diagnostics.push({
        tool: 'eslint',
        filePath: resolved.filePath,
        relPath: resolved.relPath,
        line,
        column,
        severity,
        ...(rule ? { rule } : {}),
        message,
        inDiff,
      });
    }
  }
  return diagnostics;
}

function extractBiomeMessage(diag: Record<string, unknown>): string {
  if (typeof diag.description === 'string' && diag.description.trim()) {
    return diag.description.trim();
  }
  if (typeof diag.message === 'string' && diag.message.trim()) {
    return diag.message.trim();
  }
  if (Array.isArray(diag.message)) {
    const text = diag.message
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).content === 'string') {
          return (part as Record<string, unknown>).content as string;
        }
        return '';
      })
      .join('')
      .trim();
    if (text) return text;
  }
  return '';
}

export function parseBiomeJson(
  raw: string,
  repoRoot: string,
  changedLines: Map<string, Set<number>>
): AuditDiagnostic[] {
  const parsed = tryParseJson(raw);
  if (!parsed || typeof parsed !== 'object') return [];

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>).diagnostics)
      ? ((parsed as Record<string, unknown>).diagnostics as unknown[])
      : [];

  const diagnostics: AuditDiagnostic[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const diag = item as Record<string, unknown>;
    const location =
      diag.location && typeof diag.location === 'object'
        ? (diag.location as Record<string, unknown>)
        : null;

    let rawPath: unknown;
    if (location) {
      if (typeof location.path === 'string') {
        rawPath = location.path;
      } else if (location.path && typeof location.path === 'object') {
        rawPath = (location.path as Record<string, unknown>).file;
      }
    }
    if (!rawPath) rawPath = diag.path ?? diag.filePath;

    const resolved = resolveDiagnosticPaths(rawPath, repoRoot);
    if (!resolved) continue;

    let line = 1;
    let column = 1;
    if (location) {
      const startObj =
        location.start && typeof location.start === 'object'
          ? (location.start as Record<string, unknown>)
          : null;
      if (typeof location.line === 'number') {
        line = clampPos(location.line);
        column = clampPos(location.column);
      } else if (startObj && typeof startObj.line === 'number') {
        line = clampPos(startObj.line);
        column = clampPos(startObj.column);
      } else if (
        Array.isArray(location.span) &&
        typeof location.span[0] === 'number'
      ) {
        if (typeof location.sourceCode === 'string') {
          const pos = offsetToLineCol(location.sourceCode, location.span[0]);
          line = clampPos(pos.line);
          column = clampPos(pos.column);
        }
      }
    }

    const sevStr = typeof diag.severity === 'string' ? diag.severity.toLowerCase() : '';
    const severity: 'error' | 'warning' =
      sevStr === 'error' || sevStr === 'fatal' ? 'error' : 'warning';
    const rule = typeof diag.category === 'string' && diag.category ? diag.category : undefined;
    const message = extractBiomeMessage(diag);
    const inDiff = changedLines.get(resolved.relPath)?.has(line) ?? false;

    diagnostics.push({
      tool: 'biome',
      filePath: resolved.filePath,
      relPath: resolved.relPath,
      line,
      column,
      severity,
      ...(rule ? { rule } : {}),
      message,
      inDiff,
    });
  }
  return diagnostics;
}

const TSC_PAREN_RE = /^(.+?)\((\d+),(\d+)\):\s*(error|warning)\s+(TS\d+):\s*(.+)$/;
const TSC_COLON_RE = /^(.+?):(\d+):(\d+)\s*-\s*(error|warning)\s+(TS\d+):\s*(.+)$/;

export function parseTscOutput(
  raw: string,
  repoRoot: string,
  changedLines: Map<string, Set<number>>
): AuditDiagnostic[] {
  if (!raw) return [];
  const diagnostics: AuditDiagnostic[] = [];
  const lines = raw.split(/\r?\n/);

  for (const rawLine of lines) {
    const match = TSC_PAREN_RE.exec(rawLine) ?? TSC_COLON_RE.exec(rawLine);
    if (!match) continue;

    const [, filePart, lineStr, colStr, sevStr, code, message] = match;
    const resolved = resolveDiagnosticPaths(filePart, repoRoot);
    if (!resolved) continue;

    const line = clampPos(parseInt(lineStr, 10));
    const column = clampPos(parseInt(colStr, 10));
    const severity: 'error' | 'warning' = sevStr === 'warning' ? 'warning' : 'error';
    const inDiff = changedLines.get(resolved.relPath)?.has(line) ?? false;

    diagnostics.push({
      tool: 'tsc',
      filePath: resolved.filePath,
      relPath: resolved.relPath,
      line,
      column,
      severity,
      rule: code,
      message: message.trim(),
      inDiff,
    });
  }
  return diagnostics;
}

export function parseRuffJson(
  raw: string,
  repoRoot: string,
  changedLines: Map<string, Set<number>>
): AuditDiagnostic[] {
  const parsed = tryParseJson(raw);
  if (!Array.isArray(parsed)) return [];

  const diagnostics: AuditDiagnostic[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const diag = item as Record<string, unknown>;
    const resolved = resolveDiagnosticPaths(diag.filename, repoRoot);
    if (!resolved) continue;

    const loc =
      diag.location && typeof diag.location === 'object'
        ? (diag.location as Record<string, unknown>)
        : null;
    const line = clampPos(loc?.row);
    const column = clampPos(loc?.column);
    const severity: 'error' | 'warning' =
      diag.severity === 'warning' ? 'warning' : 'error';
    const rule = typeof diag.code === 'string' && diag.code ? diag.code : undefined;
    const message = typeof diag.message === 'string' ? diag.message : String(diag.message ?? '');
    const inDiff = changedLines.get(resolved.relPath)?.has(line) ?? false;

    diagnostics.push({
      tool: 'ruff',
      filePath: resolved.filePath,
      relPath: resolved.relPath,
      line,
      column,
      severity,
      ...(rule ? { rule } : {}),
      message,
      inDiff,
    });
  }
  return diagnostics;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function hasPyprojectRuff(repoRoot: string): Promise<boolean> {
  try {
    const content = await fs.readFile(path.join(repoRoot, 'pyproject.toml'), 'utf8');
    return /\[tool\.ruff(\]|\.)/.test(content);
  } catch {
    return false;
  }
}

export const LINTER_SPECS: readonly LinterSpec[] = [
  {
    tool: 'eslint',
    bin: 'eslint',
    useNpxFallback: true,
    args: ['--format', 'json', '.'],
    configFiles: [
      'eslint.config.js',
      'eslint.config.mjs',
      'eslint.config.cjs',
      'eslint.config.ts',
      'eslint.config.mts',
      'eslint.config.cts',
      '.eslintrc',
      '.eslintrc.js',
      '.eslintrc.cjs',
      '.eslintrc.json',
      '.eslintrc.yml',
      '.eslintrc.yaml',
    ],
    parse: parseEslintJson,
  },
  {
    tool: 'biome',
    bin: 'biome',
    useNpxFallback: true,
    args: ['check', '--reporter=json', '.'],
    configFiles: ['biome.json', 'biome.jsonc'],
    parse: parseBiomeJson,
  },
  {
    tool: 'tsc',
    bin: 'tsc',
    useNpxFallback: true,
    args: ['--noEmit', '--pretty', 'false'],
    configFiles: ['tsconfig.json'],
    combineStderr: true,
    parse: parseTscOutput,
  },
  {
    tool: 'ruff',
    bin: 'ruff',
    useNpxFallback: false,
    args: ['check', '--output-format', 'json', '.'],
    configFiles: ['ruff.toml', '.ruff.toml'],
    detectExtra: hasPyprojectRuff,
    parse: parseRuffJson,
  },
];

const SPEC_BY_TOOL = new Map<AuditLinterTool, LinterSpec>(
  LINTER_SPECS.map((spec) => [spec.tool, spec])
);

export async function detectLinters(repoRoot: string): Promise<AuditLinterTool[]> {
  if (!repoRoot) return [];
  const detected: AuditLinterTool[] = [];

  for (const spec of LINTER_SPECS) {
    let found = false;
    for (const cfg of spec.configFiles) {
      if (await fileExists(path.join(repoRoot, cfg))) {
        found = true;
        break;
      }
    }
    if (!found && spec.detectExtra) {
      found = await spec.detectExtra(repoRoot);
    }
    if (found) {
      detected.push(spec.tool);
    }
  }

  return detected;
}

const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const LINTER_TIMEOUT_MS = 120_000;

interface SpawnOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  spawnFailed: boolean;
}

function spawnWithAbort(
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal
): Promise<SpawnOutput> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ stdout: '', stderr: '', exitCode: null, spawnFailed: false });
      return;
    }

    const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    let settled = false;
    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;

    const child = spawn(command, args, {
      cwd,
      env: buildEnv(),
      shell: useShell,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Already exited.
      }
      const forceTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already exited.
        }
      }, 2000);
      forceTimer.unref();
    };

    const finish = (result: SpawnOutput) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    const onAbort = () => {
      killChild();
      finish({ stdout: '', stderr: '', exitCode: null, spawnFailed: false });
    };

    const timeoutId = setTimeout(() => {
      killChild();
      finish({ stdout, stderr, exitCode: null, spawnFailed: false });
    }, LINTER_TIMEOUT_MS);
    timeoutId.unref();

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stdoutBytes);
      stdoutBytes += slice.length;
      stdout += slice.toString('utf8');
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stderrBytes);
      stderrBytes += slice.length;
      stderr += slice.toString('utf8');
    });

    child.on('error', () => {
      finish({ stdout: '', stderr: '', exitCode: null, spawnFailed: true });
    });

    child.on('close', (code) => {
      finish({ stdout, stderr, exitCode: code, spawnFailed: false });
    });
  });
}

async function resolveLinterCommand(
  repoRoot: string,
  spec: LinterSpec
): Promise<{ command: string; args: string[] }> {
  const isWin = process.platform === 'win32';
  const localBin = path.join(
    repoRoot,
    'node_modules',
    '.bin',
    isWin ? `${spec.bin}.cmd` : spec.bin
  );
  if (await fileExists(localBin)) {
    return { command: localBin, args: spec.args };
  }
  if (spec.useNpxFallback) {
    return {
      command: isWin ? 'npx.cmd' : 'npx',
      args: ['--no', spec.bin, ...spec.args],
    };
  }
  return { command: spec.bin, args: spec.args };
}

export async function runLinters(
  repoRoot: string,
  tools: AuditLinterTool[],
  changedLines: Map<string, Set<number>>,
  signal?: AbortSignal
): Promise<AuditDiagnostic[]> {
  if (!repoRoot || tools.length === 0 || signal?.aborted) return [];

  const results = await Promise.all(
    tools.map(async (tool): Promise<AuditDiagnostic[]> => {
      const spec = SPEC_BY_TOOL.get(tool);
      if (!spec || signal?.aborted) return [];

      const { command, args } = await resolveLinterCommand(repoRoot, spec);
      if (signal?.aborted) return [];

      const out = await spawnWithAbort(command, args, repoRoot, signal);
      if (signal?.aborted || out.spawnFailed) return [];

      const raw = spec.combineStderr
        ? [out.stdout, out.stderr].filter(Boolean).join('\n')
        : out.stdout;
      if (!raw.trim()) return [];

      return spec.parse(raw, repoRoot, changedLines);
    })
  );

  return results.flat();
}
