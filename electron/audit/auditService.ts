import * as path from 'path';
import { getCurrentBranch } from '../gitService';
import { getGitDiffLines, resolveRepoRoot } from './gitDiffLines';
import { detectLinters, runLinters } from './linters';
import { detectCoverageTools, runTestsAndCoverage } from './coverage';
import type {
  AuditDiagnostic,
  AuditProgressEvent,
  AuditReport,
  AuditRunOptions,
  AuditToolDetection,
} from './types';

export function computeAuditStatus(
  summary: AuditReport['summary'],
  tests: AuditReport['tests']
): AuditReport['status'] {
  if (
    summary.errors > 0 ||
    (tests.ran &&
      ((tests.failed ?? 0) > 0 || (tests.exitCode !== undefined && tests.exitCode !== 0)))
  ) {
    return 'blocked';
  }
  if (
    summary.warnings > 0 ||
    (summary.diffCoveragePct !== null && summary.diffCoveragePct < 80)
  ) {
    return 'warnings';
  }
  return 'ready';
}

function makeFailureReport(
  repoRoot: string,
  branch: string,
  startedAt: number,
  error: string
): AuditReport {
  return {
    ok: false,
    repoRoot,
    branch,
    ranAt: Date.now(),
    durationMs: Date.now() - startedAt,
    status: 'blocked',
    tests: { ran: false },
    summary: {
      errors: 0,
      warnings: 0,
      overallCoveragePct: null,
      diffCoveragePct: null,
    },
    diagnostics: [],
    coverage: [],
    changedFiles: [],
    error,
  };
}

export class AuditService {
  private readonly onProgress: (event: AuditProgressEvent) => void;
  private readonly inFlight = new Map<string, AbortController>();
  private readonly cache = new Map<string, AuditReport>();

  constructor(onProgress: (event: AuditProgressEvent) => void = () => {}) {
    this.onProgress = onProgress;
  }

  private emit(repoRoot: string, stage: AuditProgressEvent['stage'], message: string): void {
    this.onProgress({ repoRoot, stage, message });
  }

  async detect(cwd: string): Promise<AuditToolDetection> {
    const repoRoot = await resolveRepoRoot(cwd);
    if (!repoRoot) {
      return {
        ok: false,
        linters: [],
        coverageTools: [],
        existingCoverageFiles: [],
        error: 'Not a git repository.',
      };
    }

    const [branch, linters, coverageDetection] = await Promise.all([
      getCurrentBranch(repoRoot),
      detectLinters(repoRoot),
      detectCoverageTools(repoRoot),
    ]);

    return {
      ok: true,
      repoRoot,
      branch,
      linters,
      coverageTools: coverageDetection.coverageTools,
      existingCoverageFiles: coverageDetection.existingCoverageFiles,
    };
  }

  async run(opts: AuditRunOptions): Promise<AuditReport> {
    const startedAt = Date.now();
    const repoRoot = await resolveRepoRoot(opts.cwd);
    if (!repoRoot) {
      return makeFailureReport(opts.cwd || '', '', startedAt, 'Not a git repository.');
    }

    const prev = this.inFlight.get(repoRoot);
    if (prev) {
      prev.abort();
    }
    const controller = new AbortController();
    this.inFlight.set(repoRoot, controller);
    const { signal } = controller;

    let branch = '';

    try {
      this.emit(repoRoot, 'git', 'Analyzing git diff...');
      const diff = await getGitDiffLines(repoRoot, opts.baseRef);
      branch = diff.branch ?? '';

      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }
      if (!diff.ok) {
        return makeFailureReport(
          repoRoot,
          branch,
          startedAt,
          diff.error || 'Failed to inspect git diff.'
        );
      }

      const [linters, { coverageTools }] = await Promise.all([
        detectLinters(repoRoot),
        detectCoverageTools(repoRoot),
      ]);

      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }

      let diagnostics: AuditDiagnostic[] = [];
      if (opts.runLinters !== false && linters.length > 0) {
        this.emit(repoRoot, 'linters', `Running linters (${linters.join(', ')})...`);
        diagnostics = await runLinters(repoRoot, linters, diff.changedLines, signal);
      } else {
        this.emit(
          repoRoot,
          'linters',
          opts.runLinters === false ? 'Linters skipped.' : 'No linters detected.'
        );
      }

      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }

      const { tests, coverage, overallCoveragePct, diffCoveragePct } =
        await runTestsAndCoverage(
          repoRoot,
          { runTests: opts.runTests, coverageTools },
          diff.changedLines,
          signal,
          (stage, message) => {
            if (!signal.aborted) {
              this.emit(repoRoot, stage, message);
            }
          }
        );

      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }

      let errors = 0;
      let warnings = 0;
      for (const diag of diagnostics) {
        if (diag.severity === 'error') errors++;
        else warnings++;
      }

      const summary: AuditReport['summary'] = {
        errors,
        warnings,
        overallCoveragePct,
        diffCoveragePct,
      };

      const status = computeAuditStatus(summary, tests);
      const report: AuditReport = {
        ok: true,
        repoRoot,
        branch,
        ranAt: Date.now(),
        durationMs: Date.now() - startedAt,
        status,
        tests,
        summary,
        diagnostics,
        coverage,
        changedFiles: diff.changedFiles,
      };

      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }

      this.cache.set(repoRoot, report);
      this.emit(repoRoot, 'done', 'Audit complete.');
      return report;
    } catch (err) {
      if (signal.aborted) {
        return makeFailureReport(repoRoot, branch, startedAt, 'Audit cancelled.');
      }
      return makeFailureReport(
        repoRoot,
        branch,
        startedAt,
        err instanceof Error ? err.message : 'Audit failed.'
      );
    } finally {
      if (this.inFlight.get(repoRoot) === controller) {
        this.inFlight.delete(repoRoot);
      }
    }
  }

  cancel(repoRoot: string): void {
    const controller = this.inFlight.get(repoRoot);
    if (controller) {
      controller.abort();
      this.inFlight.delete(repoRoot);
    }
  }

  cancelAll(): void {
    for (const controller of this.inFlight.values()) {
      controller.abort();
    }
    this.inFlight.clear();
  }

  async getCached(cwd: string): Promise<AuditReport | null> {
    if (!cwd) return null;
    const direct = this.cache.get(cwd);
    if (direct) return direct;

    const resolved = path.resolve(cwd);
    const byResolved = this.cache.get(resolved);
    if (byResolved) return byResolved;

    const repoRoot = await resolveRepoRoot(cwd);
    if (!repoRoot) return null;
    return this.cache.get(repoRoot) ?? null;
  }
}
