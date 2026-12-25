import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs/promises';
import { buildEnv } from '../gitService';
import type { AuditCoverageTool, AuditFileCoverage, AuditReport } from './types';

const EXISTING_COVERAGE_CANDIDATES = [
  'coverage/lcov.info',
  'coverage/coverage-final.json',
  'coverage/coverage-summary.json',
  'coverage.json',
  'lcov.info',
] as const;

const VITEST_CONFIGS = [
  'vitest.config.ts',
  'vitest.config.mts',
  'vitest.config.cts',
  'vitest.config.js',
  'vitest.config.mjs',
  'vitest.config.cjs',
];

const JEST_CONFIGS = [
  'jest.config.ts',
  'jest.config.mts',
  'jest.config.cts',
  'jest.config.js',
  'jest.config.mjs',
  'jest.config.cjs',
  'jest.config.json',
];

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeRelPath(rawPath: string, repoRoot: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const slashPath = trimmed.replace(/\\/g, '/');
  const resolvedRoot = path.resolve(repoRoot);
  const absPath =
    path.isAbsolute(trimmed) || /^[a-zA-Z]:\//.test(slashPath)
      ? path.resolve(trimmed)
      : path.resolve(resolvedRoot, slashPath);
  let rel = path.relative(resolvedRoot, absPath).split(path.sep).join('/').replace(/\\/g, '/');
  while (rel.startsWith('./')) {
    rel = rel.slice(2);
  }
  return rel || null;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readTextSafe(targetPath: string): Promise<string | null> {
  try {
    return await fs.readFile(targetPath, 'utf8');
  } catch {
    return null;
  }
}

export async function detectCoverageTools(
  repoRoot: string
): Promise<{ coverageTools: AuditCoverageTool[]; existingCoverageFiles: string[] }> {
  if (!repoRoot) {
    return { coverageTools: [], existingCoverageFiles: [] };
  }

  const tools = new Set<AuditCoverageTool>();

  // Inspect package.json for vitest / jest
  const pkgRaw = await readTextSafe(path.join(repoRoot, 'package.json'));
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
      const deps = {
        ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? (pkg.dependencies as Record<string, unknown>) : {}),
        ...(pkg.devDependencies && typeof pkg.devDependencies === 'object'
          ? (pkg.devDependencies as Record<string, unknown>)
          : {}),
      };
      const scripts =
        pkg.scripts && typeof pkg.scripts === 'object'
          ? Object.values(pkg.scripts as Record<string, unknown>)
              .filter((v): v is string => typeof v === 'string')
              .join(' ')
          : '';

      if ('vitest' in deps || /\bvitest\b/.test(scripts)) {
        tools.add('vitest');
      }
      if ('jest' in deps || /\bjest\b/.test(scripts) || 'jest' in pkg) {
        tools.add('jest');
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // Config files for vitest / jest
  if (!tools.has('vitest')) {
    for (const cfg of VITEST_CONFIGS) {
      if (await fileExists(path.join(repoRoot, cfg))) {
        tools.add('vitest');
        break;
      }
    }
  }
  if (!tools.has('jest')) {
    for (const cfg of JEST_CONFIGS) {
      if (await fileExists(path.join(repoRoot, cfg))) {
        tools.add('jest');
        break;
      }
    }
  }

  // Detect pytest
  if (
    (await fileExists(path.join(repoRoot, 'pytest.ini'))) ||
    (await fileExists(path.join(repoRoot, 'conftest.py')))
  ) {
    tools.add('pytest');
  } else {
    const pyproject = await readTextSafe(path.join(repoRoot, 'pyproject.toml'));
    if (pyproject && /\[tool\.pytest/.test(pyproject)) {
      tools.add('pytest');
    } else {
      const setupCfg = await readTextSafe(path.join(repoRoot, 'setup.cfg'));
      if (setupCfg && /\[tool:pytest\]/.test(setupCfg)) {
        tools.add('pytest');
      }
    }
  }

  // Existing coverage files
  const existingCoverageFiles: string[] = [];
  for (const rel of EXISTING_COVERAGE_CANDIDATES) {
    if (await fileExists(path.join(repoRoot, rel))) {
      existingCoverageFiles.push(rel);
    }
  }
  if (existingCoverageFiles.length > 0) {
    tools.add('existing');
  }

  return {
    coverageTools: Array.from(tools),
    existingCoverageFiles,
  };
}

export function parseLcov(raw: string, repoRoot: string): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  if (!raw) return result;

  let currentFile: string | null = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('SF:')) {
      currentFile = normalizeRelPath(line.slice(3), repoRoot);
      continue;
    }
    if (line === 'end_of_record') {
      currentFile = null;
      continue;
    }
    if (line.startsWith('DA:') && currentFile) {
      const parts = line.slice(3).split(',');
      if (parts.length < 2) continue;
      const lineNum = parseInt(parts[0], 10);
      const hits = parseInt(parts[1], 10);
      if (!Number.isFinite(lineNum) || lineNum < 1 || !Number.isFinite(hits) || hits < 0) {
        continue;
      }
      let fileMap = result.get(currentFile);
      if (!fileMap) {
        fileMap = new Map<number, number>();
        result.set(currentFile, fileMap);
      }
      fileMap.set(lineNum, (fileMap.get(lineNum) ?? 0) + hits);
    }
  }

  return result;
}

export function parseIstanbulFinalJson(
  raw: string,
  repoRoot: string
): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  if (!raw || !raw.trim()) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  for (const [key, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    const fileKey = typeof entry.path === 'string' && entry.path ? entry.path : key;
    const relPath = normalizeRelPath(fileKey, repoRoot);
    if (!relPath) continue;

    const lineMap = result.get(relPath) ?? new Map<number, number>();

    if (
      entry.statementMap &&
      typeof entry.statementMap === 'object' &&
      entry.s &&
      typeof entry.s === 'object'
    ) {
      const stmtMap = entry.statementMap as Record<string, unknown>;
      const counts = entry.s as Record<string, unknown>;
      for (const [stmtId, rawLoc] of Object.entries(stmtMap)) {
        if (!rawLoc || typeof rawLoc !== 'object') continue;
        const start = (rawLoc as Record<string, unknown>).start;
        if (!start || typeof start !== 'object') continue;
        const startLine = (start as Record<string, unknown>).line;
        const hits = Number(counts[stmtId] ?? 0);
        if (
          typeof startLine === 'number' &&
          Number.isFinite(startLine) &&
          startLine >= 1 &&
          Number.isFinite(hits) &&
          hits >= 0
        ) {
          const ln = Math.floor(startLine);
          lineMap.set(ln, Math.max(lineMap.get(ln) ?? 0, hits));
        }
      }
    }

    if (entry.l && typeof entry.l === 'object' && !Array.isArray(entry.l)) {
      for (const [lineStr, rawHits] of Object.entries(entry.l as Record<string, unknown>)) {
        const ln = parseInt(lineStr, 10);
        const hits = Number(rawHits);
        if (Number.isFinite(ln) && ln >= 1 && Number.isFinite(hits) && hits >= 0) {
          lineMap.set(ln, Math.max(lineMap.get(ln) ?? 0, hits));
        }
      }
    }

    if (lineMap.size > 0) {
      result.set(relPath, lineMap);
    }
  }

  return result;
}

export function parseIstanbulSummaryJson(raw: string, repoRoot: string): AuditFileCoverage[] {
  if (!raw || !raw.trim()) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];

  const resolvedRoot = path.resolve(repoRoot);
  const files: AuditFileCoverage[] = [];

  for (const [key, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
    if (key === 'total') continue;
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const linesObj = (rawEntry as Record<string, unknown>).lines;
    if (!linesObj || typeof linesObj !== 'object' || Array.isArray(linesObj)) continue;

    const linesRec = linesObj as Record<string, unknown>;
    const rawTotal = Number(linesRec.total);
    const rawCovered = Number(linesRec.covered);
    if (!Number.isFinite(rawTotal) || !Number.isFinite(rawCovered)) continue;

    const relPath = normalizeRelPath(key, repoRoot);
    if (!relPath) continue;

    const linesTotal = Math.max(0, Math.floor(rawTotal));
    const linesCovered = Math.max(0, Math.min(linesTotal, Math.floor(rawCovered)));
    const rawPct = linesRec.pct;
    const pct =
      typeof rawPct === 'number' && Number.isFinite(rawPct)
        ? round1(rawPct)
        : linesTotal > 0
          ? round1((linesCovered / linesTotal) * 100)
          : 100;

    files.push({
      filePath: path.resolve(resolvedRoot, relPath),
      relPath,
      linesTotal,
      linesCovered,
      pct,
      diffLinesTotal: 0,
      diffLinesCovered: 0,
      diffPct: null,
      uncoveredRanges: [],
    });
  }

  files.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return files;
}

export function parsePytestCovJson(
  raw: string,
  repoRoot: string
): Map<string, Map<number, number>> {
  const result = new Map<string, Map<number, number>>();
  if (!raw || !raw.trim()) return result;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  const filesObj = (parsed as Record<string, unknown>).files;
  if (!filesObj || typeof filesObj !== 'object' || Array.isArray(filesObj)) return result;

  for (const [fileKey, rawEntry] of Object.entries(filesObj as Record<string, unknown>)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
    const relPath = normalizeRelPath(fileKey, repoRoot);
    if (!relPath) continue;

    const entry = rawEntry as Record<string, unknown>;
    const lineMap = result.get(relPath) ?? new Map<number, number>();

    if (Array.isArray(entry.missing_lines)) {
      for (const rawLine of entry.missing_lines) {
        const ln = Number(rawLine);
        if (Number.isFinite(ln) && ln >= 1) {
          const intLn = Math.floor(ln);
          if (!lineMap.has(intLn)) lineMap.set(intLn, 0);
        }
      }
    }

    if (Array.isArray(entry.executed_lines)) {
      for (const rawLine of entry.executed_lines) {
        const ln = Number(rawLine);
        if (Number.isFinite(ln) && ln >= 1) {
          lineMap.set(Math.floor(ln), 1);
        }
      }
    }

    if (lineMap.size > 0) {
      result.set(relPath, lineMap);
    }
  }

  return result;
}

export function mergeLineRanges(lines: number[]): Array<[number, number]> {
  const unique = Array.from(
    new Set(lines.filter((n) => Number.isFinite(n) && n >= 1).map((n) => Math.floor(n)))
  ).sort((a, b) => a - b);

  if (unique.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  let start = unique[0];
  let end = unique[0];

  for (let i = 1; i < unique.length; i++) {
    const n = unique[i];
    if (n === end + 1) {
      end = n;
    } else {
      ranges.push([start, end]);
      start = n;
      end = n;
    }
  }
  ranges.push([start, end]);
  return ranges;
}

export function computeCoverageReport(
  lineHits: Map<string, Map<number, number>>,
  repoRoot: string,
  changedLines: Map<string, Set<number>>
): {
  files: AuditFileCoverage[];
  overallCoveragePct: number | null;
  diffCoveragePct: number | null;
} {
  const resolvedRoot = path.resolve(repoRoot);
  const files: AuditFileCoverage[] = [];

  let totalLines = 0;
  let totalCovered = 0;
  let totalDiffLines = 0;
  let totalDiffCovered = 0;

  const sortedEntries = Array.from(lineHits.entries()).sort(([a], [b]) => a.localeCompare(b));

  for (const [relPath, hits] of sortedEntries) {
    const linesTotal = hits.size;
    if (linesTotal === 0) continue;

    let linesCovered = 0;
    const allUncovered: number[] = [];
    let diffLinesTotal = 0;
    let diffLinesCovered = 0;
    const diffUncovered: number[] = [];
    const fileChanged = changedLines.get(relPath);

    for (const [line, count] of hits) {
      const covered = count > 0;
      if (covered) {
        linesCovered++;
      } else {
        allUncovered.push(line);
      }
      if (fileChanged?.has(line)) {
        diffLinesTotal++;
        if (covered) {
          diffLinesCovered++;
        } else {
          diffUncovered.push(line);
        }
      }
    }

    const pct = round1((linesCovered / linesTotal) * 100);
    const diffPct = diffLinesTotal > 0 ? round1((diffLinesCovered / diffLinesTotal) * 100) : null;
    const uncoveredRanges = mergeLineRanges(diffLinesTotal > 0 ? diffUncovered : allUncovered);

    files.push({
      filePath: path.resolve(resolvedRoot, relPath),
      relPath,
      linesTotal,
      linesCovered,
      pct,
      diffLinesTotal,
      diffLinesCovered,
      diffPct,
      uncoveredRanges,
    });

    totalLines += linesTotal;
    totalCovered += linesCovered;
    totalDiffLines += diffLinesTotal;
    totalDiffCovered += diffLinesCovered;
  }

  const overallCoveragePct = totalLines > 0 ? round1((totalCovered / totalLines) * 100) : null;
  const diffCoveragePct =
    totalDiffLines > 0 ? round1((totalDiffCovered / totalDiffLines) * 100) : null;

  return { files, overallCoveragePct, diffCoveragePct };
}

const MAX_TEST_OUTPUT_BYTES = 16 * 1024 * 1024;
const TEST_RUNNER_TIMEOUT_MS = 5 * 60 * 1000;

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function parseTestCounts(
  runner: 'vitest' | 'jest' | 'pytest',
  output: string
): { passed?: number; failed?: number } {
  const clean = stripAnsi(output);
  if (runner === 'vitest') {
    const match = clean.match(/^\s*Tests\s+(.+)$/m);
    if (match) {
      const line = match[1];
      const passedMatch = line.match(/(\d+)\s+passed/);
      const failedMatch = line.match(/(\d+)\s+failed/);
      return {
        ...(passedMatch ? { passed: parseInt(passedMatch[1], 10) } : {}),
        ...(failedMatch ? { failed: parseInt(failedMatch[1], 10) } : {}),
      };
    }
  } else if (runner === 'jest') {
    const match = clean.match(/^\s*Tests:\s+(.+)$/m);
    if (match) {
      const line = match[1];
      const passedMatch = line.match(/(\d+)\s+passed/);
      const failedMatch = line.match(/(\d+)\s+failed/);
      return {
        ...(passedMatch ? { passed: parseInt(passedMatch[1], 10) } : {}),
        ...(failedMatch ? { failed: parseInt(failedMatch[1], 10) } : {}),
      };
    }
  } else if (runner === 'pytest') {
    const summaryMatch =
      clean.match(/=+\s*([^=\n]+?\s+in\s+[\d.]+s)\s*=+/) ??
      clean.match(/([^\n]*(?:\d+\s+(?:passed|failed))[^\n]*in\s+[\d.]+s)/);
    if (summaryMatch) {
      const line = summaryMatch[1];
      const passedMatch = line.match(/(\d+)\s+passed/);
      const failedMatch = line.match(/(\d+)\s+failed/);
      return {
        ...(passedMatch ? { passed: parseInt(passedMatch[1], 10) } : {}),
        ...(failedMatch ? { failed: parseInt(failedMatch[1], 10) } : {}),
      };
    }
  }
  return {};
}

async function resolveTestRunnerCommand(
  repoRoot: string,
  runner: 'vitest' | 'jest' | 'pytest'
): Promise<{ command: string; args: string[] }> {
  const isWin = process.platform === 'win32';
  if (runner === 'pytest') {
    return { command: 'pytest', args: ['--cov', '--cov-report=json'] };
  }
  const args = runner === 'vitest' ? ['run', '--coverage'] : ['--coverage'];
  const localBin = path.join(
    repoRoot,
    'node_modules',
    '.bin',
    isWin ? `${runner}.cmd` : runner
  );
  if (await fileExists(localBin)) {
    return { command: localBin, args };
  }
  return {
    command: isWin ? 'npx.cmd' : 'npx',
    args: ['--no', runner, ...args],
  };
}

function runCommandWithAbort(
  command: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal
): Promise<{ stdout: string; stderr: string; exitCode: number | null; error?: string }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ stdout: '', stderr: '', exitCode: null });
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

    const finish = (res: {
      stdout: string;
      stderr: string;
      exitCode: number | null;
      error?: string;
    }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    const onAbort = () => {
      killChild();
      finish({ stdout: '', stderr: '', exitCode: null });
    };

    const timeoutId = setTimeout(() => {
      killChild();
      finish({ stdout, stderr, exitCode: null, error: 'Test runner timed out.' });
    }, TEST_RUNNER_TIMEOUT_MS);
    timeoutId.unref();

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= MAX_TEST_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_TEST_OUTPUT_BYTES - stdoutBytes);
      stdoutBytes += slice.length;
      stdout += slice.toString('utf8');
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_TEST_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_TEST_OUTPUT_BYTES - stderrBytes);
      stderrBytes += slice.length;
      stderr += slice.toString('utf8');
    });

    child.on('error', (err) => {
      finish({
        stdout: '',
        stderr: '',
        exitCode: null,
        error: err.message || `Failed to run ${command}.`,
      });
    });

    child.on('close', (code) => {
      finish({ stdout, stderr, exitCode: code });
    });
  });
}

export async function runTestsAndCoverage(
  repoRoot: string,
  opts: { runTests?: boolean; coverageTools: AuditCoverageTool[] },
  changedLines: Map<string, Set<number>>,
  signal?: AbortSignal,
  onProgress?: (stage: 'tests' | 'coverage', message: string) => void
): Promise<{
  tests: AuditReport['tests'];
  coverage: AuditFileCoverage[];
  overallCoveragePct: number | null;
  diffCoveragePct: number | null;
}> {
  let tests: AuditReport['tests'] = { ran: false };

  if (opts.runTests && !signal?.aborted) {
    const runner = opts.coverageTools.find(
      (tool): tool is 'vitest' | 'jest' | 'pytest' =>
        tool === 'vitest' || tool === 'jest' || tool === 'pytest'
    );
    if (runner) {
      onProgress?.('tests', `Running ${runner} with coverage...`);
      const { command, args } = await resolveTestRunnerCommand(repoRoot, runner);
      const res = await runCommandWithAbort(command, args, repoRoot, signal);
      if (signal?.aborted) {
        return { tests, coverage: [], overallCoveragePct: null, diffCoveragePct: null };
      }
      const counts = parseTestCounts(runner, `${res.stdout}\n${res.stderr}`);
      tests = {
        ran: true,
        ...(counts.passed !== undefined ? { passed: counts.passed } : {}),
        ...(counts.failed !== undefined ? { failed: counts.failed } : {}),
        ...(res.exitCode !== null ? { exitCode: res.exitCode } : {}),
        ...(res.error ? { error: res.error } : {}),
      };
    }
  }

  if (signal?.aborted) {
    return { tests, coverage: [], overallCoveragePct: null, diffCoveragePct: null };
  }

  onProgress?.('coverage', 'Parsing coverage reports...');

  // Priority order:
  // 1. lcov.info / coverage/lcov.info
  // 2. coverage/coverage-final.json
  // 3. coverage.json (pytest-cov)
  // 4. fallback: coverage/coverage-summary.json
  const lineBasedParsers: Array<{
    relPath: string;
    parse: (raw: string, root: string) => Map<string, Map<number, number>>;
  }> = [
    { relPath: 'coverage/lcov.info', parse: parseLcov },
    { relPath: 'lcov.info', parse: parseLcov },
    { relPath: 'coverage/coverage-final.json', parse: parseIstanbulFinalJson },
    { relPath: 'coverage.json', parse: parsePytestCovJson },
  ];

  for (const candidate of lineBasedParsers) {
    if (signal?.aborted) {
      return { tests, coverage: [], overallCoveragePct: null, diffCoveragePct: null };
    }
    const raw = await readTextSafe(path.join(repoRoot, candidate.relPath));
    if (!raw) continue;
    const lineHits = candidate.parse(raw, repoRoot);
    if (lineHits.size > 0) {
      const report = computeCoverageReport(lineHits, repoRoot, changedLines);
      return {
        tests,
        coverage: report.files,
        overallCoveragePct: report.overallCoveragePct,
        diffCoveragePct: report.diffCoveragePct,
      };
    }
  }

  // Fallback: coverage/coverage-summary.json
  const summaryRaw = await readTextSafe(path.join(repoRoot, 'coverage/coverage-summary.json'));
  if (summaryRaw) {
    const files = parseIstanbulSummaryJson(summaryRaw, repoRoot);
    if (files.length > 0) {
      const totalLines = files.reduce((acc, f) => acc + f.linesTotal, 0);
      const totalCovered = files.reduce((acc, f) => acc + f.linesCovered, 0);
      const overallCoveragePct =
        totalLines > 0 ? round1((totalCovered / totalLines) * 100) : null;
      return {
        tests,
        coverage: files,
        overallCoveragePct,
        diffCoveragePct: null,
      };
    }
  }

  return {
    tests,
    coverage: [],
    overallCoveragePct: null,
    diffCoveragePct: null,
  };
}
