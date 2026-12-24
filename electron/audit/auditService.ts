import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { getGitChanges, type GitChangesPayload } from '../gitService';
import { buildFileCoverage, detectCoverage, percent, readExistingCoverage, runTests } from './coverage';
import { createPathMapper, getChangedLines } from './gitDiffLines';
import { detectLinters, runLinters } from './linters';
import type { AuditProgressEvent, AuditReport, AuditRunOptions, AuditToolDetection } from './types';

const MIN_DIFF_COVERAGE_PCT = 80;
const CANCELLED = 'Audit cancelled.';

type OnProgress = (event: AuditProgressEvent) => void;

interface LiveRun {
  controller: AbortController;
  /** Resolves once the run knows its repo; null when it is not in one. */
  key: Promise<string | null>;
  report: Promise<AuditReport>;
}

const liveRuns = new Set<LiveRun>();
const reports = new Map<string, AuditReport>();

/** One key per repo, however the caller spelled the path. */
async function repoKey(repoRoot: string | undefined): Promise<string | null> {
  return repoRoot ? fs.realpath(repoRoot).catch(() => path.resolve(repoRoot)) : null;
}

/** Aborts the runs of one repo and waits until their processes are gone. */
async function stopRuns(runs: LiveRun[], key: string | null): Promise<void> {
  await Promise.all(
    runs.map(async (run) => {
      if (key === null || (await run.key) !== key) return;
      run.controller.abort();
      await run.report;
    })
  );
}

function deriveStatus(report: Pick<AuditReport, 'tests' | 'summary' | 'error'>): AuditReport['status'] {
  const { tests, summary, error } = report;
  if (summary.errors > 0 || tests.failed || tests.exitCode) return 'blocked';
  const lowCoverage = summary.diffCoveragePct !== null && summary.diffCoveragePct < MIN_DIFF_COVERAGE_PCT;
  return summary.warnings > 0 || error || tests.error || lowCoverage ? 'warnings' : 'ready';
}

async function audit(
  repoRoot: string,
  changes: GitChangesPayload,
  opts: AuditRunOptions,
  signal: AbortSignal,
  emit: (stage: AuditProgressEvent['stage'], message: string) => void
): Promise<Pick<AuditReport, 'status' | 'tests' | 'summary' | 'diagnostics' | 'coverage' | 'changedFiles' | 'error'>> {
  emit('git', 'Finding changed lines');
  if (!changes.ok) throw new Error(changes.error);
  const changed = await getChangedLines(repoRoot, changes, opts.baseRef, signal);
  const toRelPath = await createPathMapper(repoRoot);

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-audit-'));
  try {
    const ctx = { repoRoot, tempDir, signal };
    let linted: Awaited<ReturnType<typeof runLinters>> = { diagnostics: [], notes: [] };
    if (opts.runLinters !== false) {
      emit('linters', 'Running linters');
      linted = await runLinters(ctx, changed, toRelPath);
      signal.throwIfAborted();
    }
    const fresh = opts.runTests !== false;
    if (fresh) emit('tests', 'Running tests');
    const { tests, coverage: data } = fresh ? await runTests(ctx) : await readExistingCoverage(repoRoot);
    signal.throwIfAborted();

    emit('coverage', 'Measuring coverage');
    const coverage = await buildFileCoverage(repoRoot, data, changed, toRelPath);
    const total = (field: 'linesCovered' | 'linesTotal' | 'diffLinesCovered' | 'diffLinesTotal') =>
      coverage.reduce((sum, file) => sum + file[field], 0);
    const errors = linted.diagnostics.filter((d) => d.severity === 'error').length;
    const result = {
      tests,
      summary: {
        errors,
        warnings: linted.diagnostics.length - errors,
        overallCoveragePct: percent(total('linesCovered'), total('linesTotal')),
        diffCoveragePct: percent(total('diffLinesCovered'), total('diffLinesTotal')),
      },
      error: linted.notes.join('\n') || undefined,
    };
    return {
      ...result,
      status: deriveStatus(result),
      diagnostics: linted.diagnostics,
      coverage,
      changedFiles: [...changed.keys()],
    };
  } finally {
    // Windows can hold files of a killed process for a moment.
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

/** Never rejects. */
async function runToReport(
  opts: AuditRunOptions,
  git: Promise<GitChangesPayload>,
  key: Promise<string | null>,
  older: LiveRun[],
  signal: AbortSignal,
  onProgress: OnProgress
): Promise<AuditReport> {
  const ranAt = Date.now();
  const changes = await git;
  const { repoRoot = '', branch = '' } = changes;
  const emit = (stage: AuditProgressEvent['stage'], message: string) => {
    if (repoRoot) onProgress({ repoRoot, stage, message });
  };
  let report: AuditReport;
  try {
    const repo = await key;
    await stopRuns(older, repo);
    signal.throwIfAborted();
    const result = await audit(repoRoot, changes, opts, signal, emit);
    signal.throwIfAborted();
    report = { ok: true, repoRoot, branch, ranAt, durationMs: Date.now() - ranAt, ...result };
    if (repo) reports.set(repo, report);
  } catch (err) {
    report = {
      ok: false,
      repoRoot,
      branch,
      ranAt,
      durationMs: Date.now() - ranAt,
      status: 'blocked',
      tests: { ran: false },
      summary: { errors: 0, warnings: 0, overallCoveragePct: null, diffCoveragePct: null },
      diagnostics: [],
      coverage: [],
      changedFiles: [],
      error: signal.aborted ? CANCELLED : err instanceof Error ? err.message : 'The audit failed.',
    };
  }
  emit('done', report.error ?? 'Audit finished');
  return report;
}

export function runAudit(opts: AuditRunOptions, onProgress: OnProgress): Promise<AuditReport> {
  const controller = new AbortController();
  const git = getGitChanges(opts.cwd);
  const key = git.then((changes) => repoKey(changes.repoRoot));
  const report = runToReport(opts, git, key, [...liveRuns], controller.signal, onProgress);
  const run: LiveRun = { controller, key, report };
  liveRuns.add(run);
  return report.finally(() => liveRuns.delete(run));
}

export async function cancelAudit(repoRoot: string): Promise<void> {
  const runs = [...liveRuns];
  await stopRuns(runs, await repoKey(repoRoot));
}

export function cancelAllAudits(): void {
  for (const run of liveRuns) run.controller.abort();
}

export async function getCachedAudit(cwd: string): Promise<AuditReport | null> {
  const key = await repoKey((await getGitChanges(cwd)).repoRoot);
  return (key && reports.get(key)) || null;
}

export async function detectAudit(cwd: string): Promise<AuditToolDetection> {
  const { ok, repoRoot, branch, error } = await getGitChanges(cwd);
  if (!ok || !repoRoot) {
    return { ok: false, repoRoot, branch, linters: [], coverageTools: [], existingCoverageFiles: [], error };
  }
  const [linters, coverage] = await Promise.all([detectLinters(repoRoot), detectCoverage(repoRoot)]);
  return { ok: true, repoRoot, branch, linters, ...coverage };
}
