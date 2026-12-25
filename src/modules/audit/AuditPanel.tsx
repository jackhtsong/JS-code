import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitBranch,
  Loader2,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Square,
  XCircle,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import type {
  AuditDiagnostic,
  AuditFileCoverage,
  AuditLinterTool,
  AuditProgressEvent,
  AuditReport,
  AuditToolDetection,
} from '../../types';
import { useScrollHover } from '../../hooks/useScrollHover';
import type { SendToAgentResult } from './agentHandoff';
import {
  buildCoverageRows,
  buildOverviewRows,
  filterDiagnostics,
  formatUncoveredRanges,
  groupDiagnosticsByFile,
  type AuditScope,
  type AuditSeverityFilter,
  type AuditTab,
} from './auditViewModel';
import './audit.css';

export interface AuditPanelProps {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
  onClose: () => void;
}

const ALL_LINTER_TOOLS: AuditLinterTool[] = ['eslint', 'biome', 'tsc', 'ruff'];

function normalizeDir(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

function normalizeRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  return `${Math.round(pct)}%`;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function covTier(pct: number): 'good' | 'mid' | 'low' {
  if (pct >= 80) return 'good';
  if (pct >= 50) return 'mid';
  return 'low';
}

function buildFallbackSummary(report: AuditReport): string {
  const lines: string[] = [
    `Audit report for ${report.repoRoot}${report.branch ? ` (${report.branch})` : ''}`,
    `Status: ${report.status} | Errors: ${report.summary.errors} | Warnings: ${report.summary.warnings}` +
      (report.summary.diffCoveragePct !== null
        ? ` | Diff coverage: ${formatPct(report.summary.diffCoveragePct)}`
        : ''),
  ];
  if (report.error) {
    lines.push(`Error: ${report.error}`);
  }
  const topDiags = report.diagnostics.slice(0, 15);
  if (topDiags.length > 0) {
    lines.push('', 'Diagnostics:');
    for (const d of topDiags) {
      const rule = d.rule ? ` [${d.rule}]` : '';
      lines.push(`- ${d.relPath}:${d.line}:${d.column} ${d.severity}${rule}: ${d.message}`);
    }
  }
  const uncovered = report.coverage.filter(
    (c) => c.diffLinesTotal > 0 && c.uncoveredRanges.length > 0
  );
  if (uncovered.length > 0) {
    lines.push('', 'Uncovered changed lines:');
    for (const c of uncovered.slice(0, 15)) {
      lines.push(`- ${c.relPath}: ${formatUncoveredRanges(c.uncoveredRanges)}`);
    }
  }
  return lines.join('\n');
}

export const AuditPanel: React.FC<AuditPanelProps> = ({
  activeCwd,
  availableDirs,
  onSelectDir,
}) => {
  const api = useModuleApi();
  const { host, commands } = api;
  const apiAvailable = Boolean(window.jscode?.runAudit);

  const [tab, setTab] = useState<AuditTab>('overview');
  const [scope, setScope] = useState<AuditScope>('changed');
  const [runTests, setRunTests] = useState(true);
  const [severityFilter, setSeverityFilter] = useState<AuditSeverityFilter>('all');
  const [toolFilter, setToolFilter] = useState<AuditLinterTool | 'all'>('all');

  const [detection, setDetection] = useState<AuditToolDetection | null>(null);
  const [detectLoading, setDetectLoading] = useState(false);
  const [report, setReport] = useState<AuditReport | null>(null);
  const [running, setRunning] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [progress, setProgress] = useState<AuditProgressEvent | null>(null);
  const [expandedFiles, setExpandedFiles] = useState<Record<string, boolean>>({});
  const [handoffFeedback, setHandoffFeedback] = useState<string | null>(null);

  // Sequence guards prevent stale async detect/getCached/run responses from overwriting
  // state when the user switches directories quickly.
  const detectSeqRef = useRef(0);
  const runSeqRef = useRef(0);
  const activeRepoRootRef = useRef('');
  const feedbackTimerRef = useRef<number | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useScrollHover(bodyRef, '.audit-file-card');

  const currentRepoRoot = detection?.repoRoot || report?.repoRoot || activeCwd;
  activeRepoRootRef.current = currentRepoRoot;

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const showFeedback = useCallback((msg: string) => {
    setHandoffFeedback(msg);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setHandoffFeedback(null);
      feedbackTimerRef.current = null;
    }, 2400);
  }, []);

  useEffect(() => {
    const seq = ++detectSeqRef.current;
    runSeqRef.current += 1;
    setRunning(false);
    setCanceling(false);
    setProgress(null);
    setExpandedFiles({});
    setToolFilter('all');

    if (!activeCwd || !apiAvailable) {
      setDetection(null);
      setReport(null);
      setDetectLoading(false);
      return;
    }

    setDetectLoading(true);
    setDetection(null);
    setReport(null);

    const detectPromise = host.audit.detect(activeCwd).catch(
      (err): AuditToolDetection => ({
        ok: false,
        linters: [],
        coverageTools: [],
        existingCoverageFiles: [],
        error: err instanceof Error ? err.message : 'Unable to inspect repository.',
      })
    );
    const cachedPromise = host.audit.getCached(activeCwd).catch(() => null);

    Promise.all([detectPromise, cachedPromise]).then(([det, cached]) => {
      if (seq !== detectSeqRef.current) return;
      setDetection(det);
      setReport(cached);
      setDetectLoading(false);
    });
  }, [activeCwd, apiAvailable, host]);

  useEffect(() => {
    if (!apiAvailable) return;
    return host.audit.onProgress((event) => {
      const activeRoot = activeRepoRootRef.current;
      if (!activeRoot) return;
      if (normalizeDir(event.repoRoot) === normalizeDir(activeRoot)) {
        setProgress(event);
        if (event.stage === 'done') {
          setCanceling(false);
        }
      }
    });
  }, [apiAvailable, host]);

  const handleRunAudit = useCallback(async () => {
    if (!activeCwd || !apiAvailable || running) return;
    const seq = ++runSeqRef.current;
    setRunning(true);
    setCanceling(false);
    setProgress({
      repoRoot: activeRepoRootRef.current || activeCwd,
      stage: 'git',
      message: 'Starting audit...',
    });

    try {
      const res = await host.audit.run({
        cwd: activeCwd,
        runTests,
        runLinters: true,
      });
      if (seq === runSeqRef.current) {
        setReport(res);
      }
    } catch (err) {
      if (seq === runSeqRef.current) {
        setReport({
          ok: false,
          repoRoot: activeRepoRootRef.current || activeCwd,
          branch: detection?.branch || '',
          ranAt: Date.now(),
          durationMs: 0,
          status: 'warnings',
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
          error: err instanceof Error ? err.message : 'Audit run failed.',
        });
      }
    } finally {
      if (seq === runSeqRef.current) {
        setRunning(false);
        setCanceling(false);
      }
    }
  }, [activeCwd, apiAvailable, running, host, runTests, detection]);

  const handleCancelAudit = useCallback(async () => {
    if (!apiAvailable || !running || canceling) return;
    const targetRoot = detection?.repoRoot || report?.repoRoot || activeCwd;
    if (!targetRoot) return;
    setCanceling(true);
    try {
      await host.audit.cancel(targetRoot);
    } catch {
      setCanceling(false);
    }
  }, [apiAvailable, running, canceling, detection, report, activeCwd, host]);

  const handleSendToAgent = useCallback(async () => {
    if (!report) return;
    try {
      const pending = commands.execute<AuditReport, Promise<SendToAgentResult>>(
        'audit:sendToAgent',
        report
      );
      if (pending) {
        const res = await pending;
        if (res?.delivered === 'terminal') {
          showFeedback(`Sent to ${res.targetLabel}`);
          return;
        }
        if (res?.delivered === 'clipboard') {
          showFeedback('Copied');
          return;
        }
      }
      await host.clipboard.write(buildFallbackSummary(report));
      showFeedback('Copied');
    } catch {
      await host.clipboard.write(buildFallbackSummary(report)).catch(() => {});
      showFeedback('Copied');
    }
  }, [report, commands, host, showFeedback]);

  const openInEditor = useCallback(
    (filePath: string, line?: number, column?: number) => {
      if (!filePath) return;
      commands.execute('editor:open', { filePath, line, column });
    },
    [commands]
  );

  const openFileDiff = useCallback(
    (repoRoot: string, relPath: string, absPath: string) => {
      commands.execute('diff:open', {
        repoRoot,
        file: {
          relPath,
          absPath,
          status: 'M',
          staged: false,
          added: 0,
          deleted: 0,
        },
      });
    },
    [commands]
  );

  const toggleExpand = useCallback((relPath: string) => {
    setExpandedFiles((prev) => ({ ...prev, [relPath]: !prev[relPath] }));
  }, []);

  const branchName = report?.branch || detection?.branch || '';

  const changedFileSet = useMemo(() => {
    const set = new Set<string>();
    if (report) {
      for (const rel of report.changedFiles) set.add(normalizeRel(rel));
    }
    return set;
  }, [report]);

  const overviewRows = useMemo(
    () => (report?.ok ? buildOverviewRows(report, scope) : []),
    [report, scope]
  );

  const scopedDiagnosticsCount = useMemo(
    () =>
      report?.ok
        ? filterDiagnostics(report.diagnostics, { scope, severity: 'all', tool: 'all' }).length
        : 0,
    [report, scope]
  );

  const filteredDiagnostics = useMemo(
    () =>
      report?.ok
        ? filterDiagnostics(report.diagnostics, {
            scope,
            severity: severityFilter,
            tool: toolFilter,
          })
        : [],
    [report, scope, severityFilter, toolFilter]
  );

  const diagnosticGroups = useMemo(
    () => groupDiagnosticsByFile(filteredDiagnostics),
    [filteredDiagnostics]
  );

  const coverageRows = useMemo(
    () => (report?.ok ? buildCoverageRows(report, scope) : []),
    [report, scope]
  );

  const availableTools = useMemo(() => {
    const set = new Set<AuditLinterTool>();
    if (detection?.linters) {
      for (const t of detection.linters) set.add(t);
    }
    if (report?.diagnostics) {
      for (const d of report.diagnostics) set.add(d.tool);
    }
    return ALL_LINTER_TOOLS.filter((t) => set.has(t));
  }, [detection, report]);

  const canRun =
    apiAvailable &&
    Boolean(activeCwd) &&
    !detectLoading &&
    (detection === null || detection.ok);

  const renderDiagnosticRow = (diag: AuditDiagnostic, idx: number) => {
    const isError = diag.severity === 'error';
    return (
      <button
        key={`${diag.relPath}:${diag.line}:${diag.column}:${diag.rule || ''}:${idx}`}
        type="button"
        className="audit-diag-item"
        onClick={(e) => {
          e.stopPropagation();
          openInEditor(diag.filePath, diag.line, diag.column);
        }}
        title={`Jump to ${diag.relPath}:${diag.line}:${diag.column}`}
      >
        {isError ? (
          <XCircle size={13} className="audit-diag-icon audit-num-err" />
        ) : (
          <AlertTriangle size={13} className="audit-diag-icon audit-num-warn" />
        )}
        <div className="audit-diag-body">
          <div className="audit-diag-msg">{diag.message}</div>
          <div className="audit-diag-meta">
            <span>
              L{diag.line}:{diag.column}
            </span>
            {diag.rule && <span className="audit-diag-rule">{diag.rule}</span>}
            <span className="audit-pill tool">{diag.tool}</span>
            {scope === 'all' && diag.inDiff && (
              <span className="audit-pill changed">in diff</span>
            )}
          </div>
        </div>
      </button>
    );
  };

  const renderRangeChips = (filePath: string, ranges: Array<[number, number]>) => {
    if (ranges.length === 0) return null;
    return (
      <div className="audit-ranges-wrap" title={`Uncovered: ${formatUncoveredRanges(ranges)}`}>
        <span className="audit-ranges-label">Uncovered:</span>
        {ranges.map((range, idx) => {
          const label = formatUncoveredRanges([range]);
          return (
            <button
              key={`${range[0]}-${range[1]}-${idx}`}
              type="button"
              className="audit-range-chip"
              onClick={(e) => {
                e.stopPropagation();
                openInEditor(filePath, range[0], 1);
              }}
              title={`Jump to line ${range[0]}`}
            >
              {label}
            </button>
          );
        })}
      </div>
    );
  };

  const renderSummaryBanner = (rep: AuditReport) => {
    const statusMeta =
      rep.status === 'ready'
        ? { cls: 'ready', label: 'Ready', icon: <ShieldCheck size={13} /> }
        : rep.status === 'blocked'
          ? { cls: 'blocked', label: 'Blocked', icon: <ShieldX size={13} /> }
          : { cls: 'warnings', label: 'Warnings', icon: <ShieldAlert size={13} /> };

    const diffCov = rep.summary.diffCoveragePct;
    const allCov = rep.summary.overallCoveragePct;
    const covBarPct = diffCov !== null ? diffCov : allCov;

    const testsFailed =
      rep.tests.ran &&
      ((rep.tests.failed ?? 0) > 0 ||
        (rep.tests.exitCode !== undefined && rep.tests.exitCode !== 0));

    return (
      <div className="audit-summary">
        <div className="audit-summary-head">
          <span className={`audit-status-pill ${statusMeta.cls}`}>
            {statusMeta.icon}
            {statusMeta.label}
          </span>
          {rep.durationMs > 0 && (
            <span className="audit-duration">{formatDuration(rep.durationMs)}</span>
          )}
        </div>

        <div className="audit-metrics">
          <div className="audit-metric-card">
            <span className="audit-metric-label">Lint</span>
            <div className="audit-metric-value">
              <span className={rep.summary.errors > 0 ? 'audit-num-err' : 'audit-num-ok'}>
                {rep.summary.errors}E
              </span>
              <span className={rep.summary.warnings > 0 ? 'audit-num-warn' : 'audit-num-muted'}>
                {rep.summary.warnings}W
              </span>
            </div>
            <span className="audit-metric-sub">
              {rep.summary.errors === 0 && rep.summary.warnings === 0 ? 'Clean' : 'Issues'}
            </span>
          </div>

          <div className="audit-metric-card">
            <span className="audit-metric-label">Diff Cov</span>
            <div className="audit-metric-value">
              <span
                className={
                  diffCov === null
                    ? 'audit-num-muted'
                    : diffCov >= 80
                      ? 'audit-num-ok'
                      : diffCov >= 50
                        ? 'audit-num-warn'
                        : 'audit-num-err'
                }
              >
                {formatPct(diffCov)}
              </span>
            </div>
            {covBarPct !== null && (
              <div className="audit-cov-bar">
                <div
                  className={`audit-cov-fill ${covTier(covBarPct)}`}
                  style={{ width: `${Math.max(0, Math.min(100, covBarPct))}%` }}
                />
              </div>
            )}
            <span className="audit-metric-sub">All {formatPct(allCov)}</span>
          </div>

          <div className="audit-metric-card">
            <span className="audit-metric-label">Tests</span>
            <div className="audit-metric-value">
              {!rep.tests.ran ? (
                <span className="audit-num-muted">Not run</span>
              ) : testsFailed ? (
                <span className="audit-num-err">{rep.tests.failed ?? 1} fail</span>
              ) : (
                <span className="audit-num-ok">
                  {rep.tests.passed !== undefined ? `${rep.tests.passed} pass` : 'Pass'}
                </span>
              )}
            </div>
            <span className="audit-metric-sub">
              {!rep.tests.ran
                ? 'Skipped'
                : testsFailed && rep.tests.passed !== undefined
                  ? `${rep.tests.passed} passed`
                  : rep.tests.exitCode !== undefined && rep.tests.exitCode !== 0
                    ? `Exit ${rep.tests.exitCode}`
                    : 'OK'}
            </span>
          </div>
        </div>

        {rep.tests.ran && rep.tests.error && (
          <div className="audit-test-error">{rep.tests.error}</div>
        )}
      </div>
    );
  };

  const isZeroCoveredChangedFile = (cov: AuditFileCoverage): boolean => {
    const isChanged = changedFileSet.has(normalizeRel(cov.relPath)) || cov.diffLinesTotal > 0;
    return (
      (isChanged && cov.linesCovered === 0 && cov.linesTotal > 0) ||
      (cov.diffLinesTotal > 0 && cov.diffLinesCovered === 0)
    );
  };

  return (
    <aside className="gh-panel audit-panel">
      <div className="gh-header audit-header">
        {availableDirs.length > 0 && (
          <div className="gh-dir-row">
            <select
              className="gh-dir-select"
              value={activeCwd}
              onChange={(e) => onSelectDir(e.target.value)}
              title="Select repository directory"
            >
              {availableDirs.map((d) => (
                <option key={d.path} value={d.path}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="audit-meta-row">
          {branchName ? (
            <span className="gh-branch-pill" title={`Current branch: ${branchName}`}>
              <GitBranch size={11} />
              {branchName}
            </span>
          ) : (
            <span className="audit-changed-count">
              {detection && !detection.ok ? 'Not a git repo' : ''}
            </span>
          )}

          <label
            className="audit-tests-toggle"
            title="Run detected test suite and collect coverage during audit"
          >
            <input
              type="checkbox"
              checked={runTests}
              disabled={running}
              onChange={(e) => setRunTests(e.target.checked)}
            />
            Tests
          </label>
        </div>

        <div className="audit-actions-row">
          {running ? (
            <button
              type="button"
              className="audit-action-btn cancel"
              onClick={handleCancelAudit}
              disabled={canceling}
              title="Cancel running audit"
            >
              <Square size={11} />
              {canceling ? 'Canceling...' : 'Cancel'}
            </button>
          ) : (
            <button
              type="button"
              className="audit-action-btn primary"
              onClick={handleRunAudit}
              disabled={!canRun}
              title="Run linters, tests, and diff coverage audit"
            >
              <Play size={11} />
              Run Audit
            </button>
          )}

          <button
            type="button"
            className={`audit-action-btn send${handoffFeedback ? ' feedback' : ''}`}
            onClick={handleSendToAgent}
            disabled={!report}
            title="Send structured audit findings to the active coding agent (or copy to clipboard)"
          >
            {handoffFeedback ? (
              <>
                <Check size={12} />
                {handoffFeedback}
              </>
            ) : (
              <>
                <Send size={11} />
                Send to Agent
              </>
            )}
          </button>
        </div>

        {running && (
          <div className="audit-progress" title={progress?.message || 'Running audit...'}>
            <Loader2 size={12} className="spin" />
            <span>{progress?.message || (canceling ? 'Canceling...' : 'Running audit...')}</span>
          </div>
        )}

        <div className="gh-tabs">
          <button
            type="button"
            className={`gh-tab-btn${tab === 'overview' ? ' active' : ''}`}
            onClick={() => setTab('overview')}
          >
            Overview
            {report?.ok && <span className="gh-tab-count">{overviewRows.length}</span>}
          </button>
          <button
            type="button"
            className={`gh-tab-btn${tab === 'lint' ? ' active' : ''}`}
            onClick={() => setTab('lint')}
          >
            Lint
            {report?.ok && <span className="gh-tab-count">{scopedDiagnosticsCount}</span>}
          </button>
          <button
            type="button"
            className={`gh-tab-btn${tab === 'coverage' ? ' active' : ''}`}
            onClick={() => setTab('coverage')}
          >
            Coverage
            {report?.ok && <span className="gh-tab-count">{coverageRows.length}</span>}
          </button>
        </div>

        <div className="audit-scope-row">
          <div className="audit-segmented" role="group" aria-label="Audit file scope">
            <button
              type="button"
              className={`audit-seg-btn${scope === 'changed' ? ' active' : ''}`}
              onClick={() => setScope('changed')}
            >
              Changed only
            </button>
            <button
              type="button"
              className={`audit-seg-btn${scope === 'all' ? ' active' : ''}`}
              onClick={() => setScope('all')}
            >
              All files
            </button>
          </div>
          {report?.ok && (
            <span className="audit-changed-count">
              {report.changedFiles.length}{' '}
              {report.changedFiles.length === 1 ? 'file changed' : 'files changed'}
            </span>
          )}
        </div>
      </div>

      <div ref={bodyRef} className="gh-body audit-body">
        {!apiAvailable && (
          <div className="gh-status-msg">
            Audit engine is unavailable in this preload build.
          </div>
        )}

        {apiAvailable && availableDirs.length === 0 && (
          <div className="gh-status-msg">
            Open a terminal or pin a git repository to run code audits.
          </div>
        )}

        {apiAvailable && availableDirs.length > 0 && detectLoading && !report && (
          <div className="gh-status-msg">Detecting linters and test tools...</div>
        )}

        {apiAvailable &&
          availableDirs.length > 0 &&
          !detectLoading &&
          detection &&
          !detection.ok &&
          !report && (
            <div className="gh-status-msg">
              {detection.error || 'Selected directory is not inside a git repository.'}
            </div>
          )}

        {apiAvailable && report && (!report.ok || report.error) && (
          <div className="audit-error-banner">
            <XCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{report.error || 'Audit failed.'}</span>
          </div>
        )}

        {apiAvailable &&
          availableDirs.length > 0 &&
          !detectLoading &&
          detection?.ok &&
          !report &&
          !running && (
            <div className="gh-status-msg">
              <div>Click Run Audit to check lint issues and diff coverage.</div>
              <div className="audit-empty-tools">
                Linters:{' '}
                {detection.linters.length > 0 ? detection.linters.join(', ') : 'none detected'}
                <br />
                Coverage:{' '}
                {detection.coverageTools.length > 0
                  ? detection.coverageTools.join(', ')
                  : 'none detected'}
              </div>
            </div>
          )}

        {report?.ok && renderSummaryBanner(report)}

        {report?.ok && tab === 'overview' && (
          <>
            {overviewRows.length === 0 ? (
              <div className="gh-status-msg">
                {scope === 'changed'
                  ? 'No changed files to audit.'
                  : 'No files reported by linters or coverage.'}
              </div>
            ) : (
              overviewRows.map((row) => {
                const expanded = Boolean(expandedFiles[row.relPath]);
                const cov = row.coverage;
                const displayPct =
                  cov !== null
                    ? cov.diffLinesTotal > 0 && cov.diffPct !== null
                      ? cov.diffPct
                      : cov.pct
                    : null;
                return (
                  <div
                    key={row.relPath}
                    className={`audit-file-card${row.isZeroCoveredChanged ? ' zero-changed' : ''}`}
                    onClick={() => toggleExpand(row.relPath)}
                  >
                    <div className="audit-file-top">
                      <span className="audit-chevron">
                        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                      <button
                        type="button"
                        className="audit-file-link"
                        onClick={(e) => {
                          e.stopPropagation();
                          openInEditor(row.filePath);
                        }}
                        title={`Open ${row.relPath}`}
                      >
                        {row.relPath}
                      </button>
                      {row.isZeroCoveredChanged ? (
                        <span className="audit-pill zero" title="0% coverage on changed file">
                          0% changed
                        </span>
                      ) : (
                        row.changed && <span className="audit-pill changed">changed</span>
                      )}
                      {row.changed && (
                        <button
                          type="button"
                          className="icon-btn audit-diff-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            openFileDiff(report.repoRoot, row.relPath, row.filePath);
                          }}
                          title={`View diff for ${row.relPath}`}
                        >
                          <FileDiff size={13} />
                        </button>
                      )}
                    </div>

                    <div className="audit-file-stats">
                      <span className="audit-file-lint">
                        {row.errorCount > 0 && (
                          <span className="audit-num-err">{row.errorCount}E</span>
                        )}
                        {row.warningCount > 0 && (
                          <span className="audit-num-warn">{row.warningCount}W</span>
                        )}
                        {row.errorCount === 0 && row.warningCount === 0 && (
                          <span className="audit-num-ok">
                            <CheckCircle2 size={11} style={{ verticalAlign: '-1px' }} /> clean
                          </span>
                        )}
                      </span>

                      <span className="audit-file-cov">
                        {displayPct !== null ? (
                          <>
                            <div className="audit-cov-bar">
                              <div
                                className={`audit-cov-fill ${covTier(displayPct)}`}
                                style={{ width: `${Math.max(0, Math.min(100, displayPct))}%` }}
                              />
                            </div>
                            <span
                              className={
                                displayPct >= 80
                                  ? 'audit-num-ok'
                                  : displayPct >= 50
                                    ? 'audit-num-warn'
                                    : 'audit-num-err'
                              }
                            >
                              {formatPct(displayPct)}
                            </span>
                          </>
                        ) : (
                          <span className="audit-num-muted">no cov</span>
                        )}
                      </span>
                    </div>

                    {expanded && (
                      <div
                        className="audit-file-details"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {row.diagnostics.length > 0 &&
                          row.diagnostics.map((diag, idx) => renderDiagnosticRow(diag, idx))}
                        {cov && cov.uncoveredRanges.length > 0 &&
                          renderRangeChips(row.filePath, cov.uncoveredRanges)}
                        {row.diagnostics.length === 0 &&
                          (!cov || cov.uncoveredRanges.length === 0) && (
                            <span className="audit-metric-sub">
                              No lint issues or uncovered lines.
                            </span>
                          )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {report?.ok && tab === 'lint' && (
          <>
            <div className="audit-filter-bar">
              <div className="audit-segmented" role="group" aria-label="Severity filter">
                <button
                  type="button"
                  className={`audit-seg-btn${severityFilter === 'all' ? ' active' : ''}`}
                  onClick={() => setSeverityFilter('all')}
                >
                  All
                </button>
                <button
                  type="button"
                  className={`audit-seg-btn${severityFilter === 'error' ? ' active' : ''}`}
                  onClick={() => setSeverityFilter('error')}
                >
                  Errors
                </button>
                <button
                  type="button"
                  className={`audit-seg-btn${severityFilter === 'warning' ? ' active' : ''}`}
                  onClick={() => setSeverityFilter('warning')}
                >
                  Warnings
                </button>
              </div>

              <select
                className="audit-tool-select"
                value={toolFilter}
                onChange={(e) => setToolFilter(e.target.value as AuditLinterTool | 'all')}
                title="Filter by linter tool"
              >
                <option value="all">All tools</option>
                {availableTools.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            {diagnosticGroups.length === 0 ? (
              <div className="gh-status-msg">
                {scope === 'changed'
                  ? 'No matching lint diagnostics in changed lines.'
                  : 'No matching lint diagnostics.'}
              </div>
            ) : (
              diagnosticGroups.map((group) => {
                const errs = group.items.filter((i) => i.severity === 'error').length;
                const warns = group.items.length - errs;
                return (
                  <div key={group.relPath} className="audit-lint-group">
                    <div className="audit-lint-group-head">
                      <button
                        type="button"
                        className="audit-file-link"
                        onClick={() => openInEditor(group.filePath)}
                        title={`Open ${group.relPath}`}
                      >
                        {group.relPath}
                      </button>
                      <span className="audit-file-lint" style={{ fontFamily: 'var(--font-mono)', fontSize: 11 }}>
                        {errs > 0 && <span className="audit-num-err">{errs}E</span>}
                        {warns > 0 && <span className="audit-num-warn">{warns}W</span>}
                      </span>
                    </div>
                    {group.items.map((item, idx) => renderDiagnosticRow(item, idx))}
                  </div>
                );
              })
            )}
          </>
        )}

        {report?.ok && tab === 'coverage' && (
          <>
            {coverageRows.length === 0 ? (
              <div className="gh-status-msg">
                {!report.tests.ran
                  ? 'No coverage data. Enable Tests and run an audit to collect coverage.'
                  : scope === 'changed'
                    ? 'No coverage entries for changed files.'
                    : 'No coverage data reported.'}
              </div>
            ) : (
              coverageRows.map((cov) => {
                const zeroChanged = isZeroCoveredChangedFile(cov);
                const primaryPct =
                  cov.diffLinesTotal > 0 && cov.diffPct !== null ? cov.diffPct : cov.pct;
                return (
                  <div
                    key={cov.relPath}
                    className={`audit-cov-card${zeroChanged ? ' zero-changed' : ''}`}
                  >
                    <div className="audit-cov-head">
                      <button
                        type="button"
                        className="audit-file-link"
                        onClick={() => openInEditor(cov.filePath)}
                        title={`Open ${cov.relPath}`}
                      >
                        {cov.relPath}
                      </button>
                      {zeroChanged && (
                        <span className="audit-pill zero" title="0% covered new or modified file">
                          0% changed
                        </span>
                      )}
                      <span
                        className={`audit-cov-pct ${
                          primaryPct >= 80
                            ? 'audit-num-ok'
                            : primaryPct >= 50
                              ? 'audit-num-warn'
                              : 'audit-num-err'
                        }`}
                      >
                        {formatPct(primaryPct)}
                      </span>
                    </div>

                    <div className="audit-cov-bar">
                      <div
                        className={`audit-cov-fill ${covTier(primaryPct)}`}
                        style={{ width: `${Math.max(0, Math.min(100, primaryPct))}%` }}
                      />
                    </div>

                    <div className="audit-cov-meta">
                      <span>
                        {cov.diffLinesTotal > 0
                          ? `Diff: ${cov.diffLinesCovered}/${cov.diffLinesTotal} (${formatPct(cov.diffPct)})`
                          : 'No changed executable lines'}
                      </span>
                      <span>
                        All: {cov.linesCovered}/{cov.linesTotal} ({formatPct(cov.pct)})
                      </span>
                    </div>

                    {renderRangeChips(cov.filePath, cov.uncoveredRanges)}
                  </div>
                );
              })
            )}
          </>
        )}
      </div>
    </aside>
  );
};
