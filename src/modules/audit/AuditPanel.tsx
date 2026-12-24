import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FileDiff,
  GitBranch,
  Play,
  RefreshCw,
  Send,
  Square,
  XCircle,
} from 'lucide-react';
import { useModuleApi, type HostClient, type ModuleApi } from '../../core';
import type {
  AuditDiagnostic,
  AuditFileCoverage,
  AuditLinterTool,
  AuditReport,
  AuditToolDetection,
  GitChangedFile,
  GitChangesPayload,
} from '../../types';
import { basename, trimTrailingSep } from '../../paths';
import { useScrollHover } from '../../hooks/useScrollHover';
import './audit.css';

export interface AuditPanelProps {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
}

export type AuditScope = 'changed' | 'all';
export type SeverityFilter = 'all' | AuditDiagnostic['severity'];
export type ToolFilter = 'all' | AuditLinterTool;
type AuditTab = 'overview' | 'lint' | 'coverage';

export interface AuditFileRow {
  relPath: string;
  filePath: string;
  changed: boolean;
  /** Working-tree change, if any. Files changed only in commits have none. */
  git: GitChangedFile | null;
  errors: number;
  warnings: number;
  diagnostics: AuditDiagnostic[];
  coverage: AuditFileCoverage | null;
}

// ---------------------------------------------------------------------------
// Derivations
// ---------------------------------------------------------------------------

function joinRepoPath(repoRoot: string, relPath: string): string {
  const root = trimTrailingSep(repoRoot);
  return root.includes('\\') ? `${root}\\${relPath.replace(/\//g, '\\')}` : `${root}/${relPath}`;
}

function compareNullLast(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return a - b;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareByRisk(a: AuditFileRow, b: AuditFileRow): number {
  return (
    b.errors - a.errors ||
    compareNullLast(a.coverage?.diffPct ?? null, b.coverage?.diffPct ?? null) ||
    b.warnings - a.warnings ||
    compareText(a.relPath, b.relPath)
  );
}

/** One row per file in the report (changed, linted or covered), riskiest first. */
export function buildFileRows(report: AuditReport, gitFiles: GitChangedFile[]): AuditFileRow[] {
  const gitByPath = new Map(gitFiles.map((f) => [f.relPath, f]));
  const changed = new Set(report.changedFiles);
  const rows = new Map<string, AuditFileRow>();

  const rowFor = (relPath: string, filePath?: string): AuditFileRow => {
    let row = rows.get(relPath);
    if (!row) {
      const git = gitByPath.get(relPath) ?? null;
      row = {
        relPath,
        filePath: filePath ?? git?.absPath ?? joinRepoPath(report.repoRoot, relPath),
        changed: changed.has(relPath),
        git,
        errors: 0,
        warnings: 0,
        diagnostics: [],
        coverage: null,
      };
      rows.set(relPath, row);
    }
    return row;
  };

  for (const d of report.diagnostics) {
    const row = rowFor(d.relPath, d.filePath);
    row.diagnostics.push(d);
    if (d.severity === 'error') row.errors += 1;
    else row.warnings += 1;
  }
  for (const c of report.coverage) rowFor(c.relPath, c.filePath).coverage = c;
  for (const relPath of changed) rowFor(relPath);

  const list = Array.from(rows.values());
  for (const row of list) {
    row.diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  }
  return list.sort(compareByRisk);
}

export function filterScope(rows: AuditFileRow[], scope: AuditScope): AuditFileRow[] {
  return scope === 'all' ? rows : rows.filter((r) => r.changed);
}

/** Files that still have diagnostics after filtering, each with only the matching ones. */
export function filterLint(
  rows: AuditFileRow[],
  severity: SeverityFilter,
  tool: ToolFilter
): AuditFileRow[] {
  return rows
    .map((row) => ({
      ...row,
      diagnostics: row.diagnostics.filter(
        (d) =>
          (severity === 'all' || d.severity === severity) && (tool === 'all' || d.tool === tool)
      ),
    }))
    .filter((row) => row.diagnostics.length > 0);
}

export function countDiagnostics(rows: AuditFileRow[]): number {
  return rows.reduce((sum, row) => sum + row.diagnostics.length, 0);
}

export function isChangedUncovered(row: AuditFileRow): boolean {
  return row.changed && !!row.coverage && row.coverage.linesTotal > 0 && row.coverage.pct === 0;
}

/** Files with coverage data: untested changed files first, then lowest coverage. */
export function coverageRows(rows: AuditFileRow[]): AuditFileRow[] {
  return rows
    .filter((r) => r.coverage)
    .sort(
      (a, b) =>
        Number(isChangedUncovered(b)) - Number(isChangedUncovered(a)) ||
        compareNullLast(a.coverage!.diffPct, b.coverage!.diffPct) ||
        a.coverage!.pct - b.coverage!.pct ||
        compareText(a.relPath, b.relPath)
    );
}

export function formatRange([start, end]: [number, number]): string {
  return start === end ? `L${start}` : `L${start}-${end}`;
}

/** Rounds down, so 99.6% never reads as fully covered. */
export function formatPct(pct: number | null): string {
  if (pct === null) return 'n/a';
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.floor(pct)}%`;
}

export function describeTests(tests: AuditReport['tests']): {
  tone: 'success' | 'failure' | 'draft';
  label: string;
  detail?: string;
} {
  if (!tests.ran) return { tone: 'draft', label: 'Not run', detail: tests.error };
  const passed = tests.passed === undefined ? undefined : `${tests.passed} passed`;
  if (tests.failed) return { tone: 'failure', label: `${tests.failed} failed`, detail: passed };
  if (tests.error || tests.exitCode) {
    return {
      tone: 'failure',
      label: 'Failed',
      detail: tests.error || `Exit code ${tests.exitCode}`,
    };
  }
  return { tone: 'success', label: passed ?? 'Passed' };
}

export function emptyMessage(what: string, scope: AuditScope, hidden: number): string {
  if (scope === 'all') return `No ${what}.`;
  return `No ${what} in changed files.${hidden > 0 ? ` ${hidden} hidden by "Changed only".` : ''}`;
}

export function isInside(dir: string, root: string): boolean {
  const normalize = (p: string) => `${trimTrailingSep(p).replace(/\\/g, '/')}/`;
  return normalize(dir).startsWith(normalize(root));
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

interface AuditRun {
  repoRoot: string;
  promise: Promise<AuditReport>;
  message: string;
  canceled: boolean;
}

// Keyed by repo root. Module-level because a run outlives repo switches and closing the panel.
const inFlightRuns = new Map<string, AuditRun>();
// Why each repo's latest run failed, so a failure still shows if nobody was looking at it.
const lastFailures = new Map<string, string>();

function startRun(host: HostClient, repoRoot: string, cwd: string): AuditRun {
  const unsubscribe = host.audit.onProgress((event) => {
    if (event.repoRoot === repoRoot) run.message = event.message;
  });
  const run: AuditRun = {
    repoRoot,
    message: 'Starting audit...',
    canceled: false,
    promise: host.audit.run({ cwd, runLinters: true, runTests: true }).finally(() => {
      unsubscribe();
      inFlightRuns.delete(repoRoot);
    }),
  };
  inFlightRuns.set(repoRoot, run);
  lastFailures.delete(repoRoot);
  return run;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

interface EditorTarget {
  filePath: string;
  line?: number;
  column?: number;
}

function openInEditor(api: ModuleApi, target: EditorTarget): void {
  try {
    api.commands.execute<EditorTarget>('editor:open', target);
  } catch {
    // Until #8 merges, 'editor:open' takes only a path and throws on an object.
    api.commands.execute<string>('editor:open', target.filePath);
  }
}

function errorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  return err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') || fallback;
}

// ---------------------------------------------------------------------------
// Report view
// ---------------------------------------------------------------------------

const GIT_STATUS: Record<GitChangedFile['status'], { letter: string; title: string; tone: string }> = {
  M: { letter: 'M', title: 'Modified', tone: 'pending' },
  A: { letter: 'A', title: 'Added', tone: 'success' },
  D: { letter: 'D', title: 'Deleted', tone: 'failure' },
  R: { letter: 'R', title: 'Renamed', tone: 'draft' },
  '?': { letter: '?', title: 'Untracked', tone: 'success' },
};

const GitMark: React.FC<{ row: AuditFileRow }> = ({ row }) => {
  if (row.git) {
    const { letter, title, tone } = GIT_STATUS[row.git.status];
    return (
      <span className={`gh-status-tag ${tone}`} title={title}>
        {letter}
      </span>
    );
  }
  if (!row.changed) return null;
  return (
    <span className="gh-status-tag draft" title="Changed in commits on this branch">
      changed
    </span>
  );
};

const CoverageBar: React.FC<{ pct: number | null }> = ({ pct }) => (
  <span className="audit-bar" aria-hidden="true">
    {pct !== null && (
      <span
        className={pct >= 80 ? 'high' : pct >= 50 ? 'mid' : 'low'}
        style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
      />
    )}
  </span>
);

const LintBadges: React.FC<{ errors: number; warnings: number }> = ({ errors, warnings }) => (
  <>
    {errors > 0 && (
      <span className="gh-status-tag failure audit-count" title={`${errors} lint errors`}>
        <XCircle size={11} />
        {errors}
      </span>
    )}
    {warnings > 0 && (
      <span className="gh-status-tag pending audit-count" title={`${warnings} lint warnings`}>
        <AlertTriangle size={11} />
        {warnings}
      </span>
    )}
  </>
);

/** File name (opens the editor), git mark and diff button; the directory goes on its own line. */
const FileTitle: React.FC<{ row: AuditFileRow; repoRoot: string }> = ({ row, repoRoot }) => {
  const api = useModuleApi();
  const { git } = row;
  const name = basename(row.relPath);
  return (
    <>
      {git?.status === 'D' ? (
        <span className="audit-file-name deleted" title={`${row.relPath} (deleted)`}>
          {name}
        </span>
      ) : (
        <button
          className="audit-file-name"
          onClick={() => openInEditor(api, { filePath: row.filePath })}
          title={`Open ${row.relPath}`}
        >
          {name}
        </button>
      )}
      <GitMark row={row} />
      {git && (
        <button
          className="icon-btn audit-diff-btn"
          onClick={() => api.commands.execute('diff:open', { repoRoot, file: git })}
          title="Open diff"
          aria-label={`Open diff of ${row.relPath}`}
        >
          <FileDiff size={13} />
        </button>
      )}
    </>
  );
};

const FileDir: React.FC<{ relPath: string }> = ({ relPath }) => (
  <span className="audit-file-dir" title={relPath}>
    {relPath.slice(0, relPath.length - basename(relPath).length)}
  </span>
);

const DiagnosticList: React.FC<{ row: AuditFileRow }> = ({ row }) => {
  const api = useModuleApi();
  return (
    <>
      {row.diagnostics.map((d, i) => (
        <button
          key={i}
          className="audit-diagnostic"
          disabled={row.git?.status === 'D'}
          onClick={() =>
            openInEditor(api, { filePath: d.filePath, line: d.line, column: d.column })
          }
        >
          {d.severity === 'error' ? (
            <XCircle size={12} className="audit-error" aria-label="Error" />
          ) : (
            <AlertTriangle size={12} className="audit-warning" aria-label="Warning" />
          )}
          <span className="audit-diagnostic-text">
            <span>{d.message}</span>
            <span className="audit-diagnostic-meta">
              {d.line}:{d.column} {d.tool}
              {d.rule && ` ${d.rule}`}
              {d.inDiff && (
                <span className="gh-branch-text" title="On a line changed in this diff">
                  {' '}
                  changed line
                </span>
              )}
            </span>
          </span>
        </button>
      ))}
    </>
  );
};

const MAX_COLLAPSED_RANGES = 12;

const RangeList: React.FC<{ row: AuditFileRow }> = ({ row }) => {
  const api = useModuleApi();
  const [showAll, setShowAll] = useState(false);
  const ranges = row.coverage?.uncoveredRanges ?? [];
  if (ranges.length === 0) return null;
  const shown = showAll ? ranges : ranges.slice(0, MAX_COLLAPSED_RANGES);
  return (
    <div className="audit-ranges">
      <span>Uncovered</span>
      {shown.map((range) => (
        <button
          key={range[0]}
          className="audit-range"
          disabled={row.git?.status === 'D'}
          onClick={() => openInEditor(api, { filePath: row.filePath, line: range[0], column: 1 })}
          title={`Open at line ${range[0]}`}
        >
          {formatRange(range)}
        </button>
      ))}
      {shown.length < ranges.length && (
        <button className="audit-range" onClick={() => setShowAll(true)}>
          +{ranges.length - shown.length} more
        </button>
      )}
    </div>
  );
};

const OverviewRow: React.FC<{
  row: AuditFileRow;
  repoRoot: string;
  expanded: boolean;
  onToggle: (relPath: string) => void;
}> = ({ row, repoRoot, expanded, onToggle }) => {
  const { coverage } = row;
  const pct = coverage ? (coverage.diffPct ?? coverage.pct) : null;
  const pctTitle = !coverage
    ? 'No coverage data'
    : coverage.diffPct !== null
      ? `Diff coverage ${formatPct(coverage.diffPct)}, whole file ${formatPct(coverage.pct)}`
      : `File coverage ${formatPct(coverage.pct)}; no measurable changed lines`;
  const hasDetails = row.diagnostics.length > 0 || !!coverage?.uncoveredRanges.length;
  return (
    <div className="audit-row">
      <div
        className="audit-row-head expandable"
        onClick={(e) => {
          const button = (e.target as Element).closest('button');
          if (!button || button.classList.contains('audit-expander')) onToggle(row.relPath);
        }}
      >
        <div className="audit-row-line">
          <button
            className="audit-expander"
            aria-expanded={expanded}
            aria-label={`Details for ${row.relPath}`}
          >
            <ChevronRight size={13} />
          </button>
          <FileTitle row={row} repoRoot={repoRoot} />
        </div>
        <div className="audit-row-line audit-row-sub">
          <FileDir relPath={row.relPath} />
          <LintBadges errors={row.errors} warnings={row.warnings} />
          <span className="audit-coverage" title={pctTitle}>
            <CoverageBar pct={pct} />
            <span className="audit-pct">{formatPct(pct)}</span>
          </span>
        </div>
      </div>
      {expanded && (
        <div className="audit-details">
          <DiagnosticList row={row} />
          <RangeList row={row} />
          {!hasDetails && (
            <span className="audit-note">
              {coverage
                ? 'No lint findings or uncovered lines.'
                : 'No lint findings. No coverage data for this file.'}
            </span>
          )}
        </div>
      )}
    </div>
  );
};

const CoverageRow: React.FC<{ row: AuditFileRow; repoRoot: string }> = ({ row, repoRoot }) => {
  const coverage = row.coverage!;
  const untested = isChangedUncovered(row);
  return (
    <div className={`audit-row${untested ? ' untested' : ''}`}>
      <div className="audit-row-head">
        <div className="audit-row-line">
          <FileTitle row={row} repoRoot={repoRoot} />
        </div>
        <div className="audit-row-line audit-row-sub">
          <FileDir relPath={row.relPath} />
          {untested && <span className="gh-status-tag failure">untested</span>}
          <span className="audit-coverage">
            <CoverageBar pct={coverage.pct} />
            <span className="audit-pct">{formatPct(coverage.pct)}</span>
          </span>
        </div>
        <div className="audit-note">
          {coverage.linesCovered}/{coverage.linesTotal} lines
          {coverage.diffPct !== null &&
            `, ${coverage.diffLinesCovered}/${coverage.diffLinesTotal} changed lines (${formatPct(coverage.diffPct)})`}
        </div>
      </div>
      <RangeList row={row} />
    </div>
  );
};

const SummaryBanner: React.FC<{ report: AuditReport }> = ({ report }) => {
  const { summary } = report;
  const tests = describeTests(report.tests);
  const statusLabel = { ready: 'Ready', warnings: 'Warnings', blocked: 'Blocked' }[report.status];
  return (
    <section className="audit-banner" aria-label="Merge readiness">
      <div className="audit-banner-top">
        <span>Merge readiness</span>
        <span className={`audit-status ${report.status}`}>{statusLabel}</span>
      </div>
      <div className="audit-cards">
        <div className="audit-card">
          <span className="audit-card-label">Lint</span>
          <span className={`gh-status-tag ${summary.errors > 0 ? 'failure' : 'success'}`}>
            {summary.errors} {summary.errors === 1 ? 'error' : 'errors'}
          </span>
          <span className={`gh-status-tag ${summary.warnings > 0 ? 'pending' : 'draft'}`}>
            {summary.warnings} {summary.warnings === 1 ? 'warning' : 'warnings'}
          </span>
        </div>
        <div className="audit-card">
          <span className="audit-card-label">Diff coverage</span>
          <span className="audit-card-value">{formatPct(summary.diffCoveragePct)}</span>
          <CoverageBar pct={summary.diffCoveragePct} />
          <span className="audit-note">Overall {formatPct(summary.overallCoveragePct)}</span>
        </div>
        <div className="audit-card">
          <span className="audit-card-label">Tests</span>
          <span className={`gh-status-tag ${tests.tone}`}>{tests.label}</span>
          {tests.detail && (
            <span className="audit-note audit-clamp" title={tests.detail}>
              {tests.detail}
            </span>
          )}
        </div>
      </div>
      {report.error && <div className="audit-notice error">{report.error}</div>}
    </section>
  );
};

const SEVERITY_FILTERS: { value: SeverityFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'error', label: 'Errors' },
  { value: 'warning', label: 'Warnings' },
];

const AuditReportView: React.FC<{
  report: AuditReport;
  changes: GitChangesPayload | null;
  scope: AuditScope;
  hasLinters: boolean;
}> = memo(({ report, changes, scope, hasLinters }) => {
  const [tab, setTab] = useState<AuditTab>('overview');
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [severity, setSeverity] = useState<SeverityFilter>('all');
  const [toolChoice, setTool] = useState<ToolFilter>('all');
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useScrollHover(bodyRef, '.audit-row-head.expandable');

  const repoRoot = changes?.repoRoot ?? report.repoRoot;
  const allRows = useMemo(() => buildFileRows(report, changes?.files ?? []), [report, changes]);
  const rows = useMemo(() => filterScope(allRows, scope), [allRows, scope]);

  const tools = useMemo(
    () => Array.from(new Set(report.diagnostics.map((d) => d.tool))).sort(),
    [report]
  );
  // A new report may no longer contain the chosen tool.
  const tool = toolChoice !== 'all' && tools.includes(toolChoice) ? toolChoice : 'all';
  const lintAll = useMemo(() => filterLint(allRows, severity, tool), [allRows, severity, tool]);
  const lint = useMemo(() => filterScope(lintAll, scope), [lintAll, scope]);

  const coverageAll = useMemo(() => coverageRows(allRows), [allRows]);
  const coverage = useMemo(() => filterScope(coverageAll, scope), [coverageAll, scope]);

  const toggle = useCallback((relPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(relPath)) next.add(relPath);
      return next;
    });
  }, []);

  const lintFiltered = severity !== 'all' || tool !== 'all';
  const tabs: { id: AuditTab; label: string; count: number }[] = [
    { id: 'overview', label: 'Overview', count: rows.length },
    { id: 'lint', label: 'Lint', count: countDiagnostics(rows) },
    { id: 'coverage', label: 'Coverage', count: coverage.length },
  ];

  return (
    <>
      <div className="audit-subheader">
        <SummaryBanner report={report} />
        <div className="gh-tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              className={`gh-tab-btn${tab === t.id ? ' active' : ''}`}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
              <span className="gh-tab-count">{t.count}</span>
            </button>
          ))}
        </div>
        {tab === 'lint' && report.diagnostics.length > 0 && (
          <div className="audit-filters">
            <div className="settings-segmented" role="group" aria-label="Severity">
              {SEVERITY_FILTERS.map((f) => (
                <button
                  key={f.value}
                  className={`settings-seg-btn${severity === f.value ? ' active' : ''}`}
                  aria-pressed={severity === f.value}
                  onClick={() => setSeverity(f.value)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <select
              className="gh-dir-select"
              value={tool}
              onChange={(e) => setTool(e.target.value as ToolFilter)}
              aria-label="Linter"
            >
              <option value="all">All tools</option>
              {tools.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div ref={bodyRef} className="gh-body">
        {tab === 'overview' &&
          (rows.length > 0 ? (
            rows.map((row) => (
              <OverviewRow
                key={row.relPath}
                row={row}
                repoRoot={repoRoot}
                expanded={expanded.has(row.relPath)}
                onToggle={toggle}
              />
            ))
          ) : (
            <div className="gh-status-msg">
              {emptyMessage('files to review', scope, allRows.length)}
            </div>
          ))}

        {tab === 'lint' &&
          (lint.length > 0 ? (
            lint.map((row) => (
              <div key={row.relPath} className="audit-row">
                <div className="audit-row-head">
                  <div className="audit-row-line">
                    <FileTitle row={row} repoRoot={repoRoot} />
                  </div>
                  <div className="audit-row-line audit-row-sub">
                    <FileDir relPath={row.relPath} />
                    <LintBadges errors={row.errors} warnings={row.warnings} />
                  </div>
                </div>
                <DiagnosticList row={row} />
              </div>
            ))
          ) : (
            <div className="gh-status-msg">
              {!hasLinters && report.diagnostics.length === 0
                ? 'No supported linter was detected in this repository.'
                : emptyMessage(
                    lintFiltered ? 'matching lint findings' : 'lint findings',
                    scope,
                    countDiagnostics(lintAll)
                  )}
            </div>
          ))}

        {tab === 'coverage' &&
          (coverage.length > 0 ? (
            coverage.map((row) => <CoverageRow key={row.relPath} row={row} repoRoot={repoRoot} />)
          ) : (
            <div className="gh-status-msg">
              {emptyMessage('coverage data', scope, coverageAll.length)}
            </div>
          ))}
      </div>
    </>
  );
});

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

type Phase =
  | { kind: 'loading' }
  | { kind: 'idle' }
  | { kind: 'running'; message: string; canceling: boolean };

interface RepoView {
  phase: Phase;
  detection: AuditToolDetection | null;
  report: AuditReport | null;
  changes: GitChangesPayload | null;
  notice: { tone: 'info' | 'error'; text: string } | null;
}

const IDLE_VIEW: RepoView = {
  phase: { kind: 'idle' },
  detection: null,
  report: null,
  changes: null,
  notice: null,
};

function runningPhase(run: AuditRun): Phase {
  return { kind: 'running', message: run.message, canceling: run.canceled };
}

export const AuditPanel: React.FC<AuditPanelProps> = ({ activeCwd, availableDirs, onSelectDir }) => {
  const api = useModuleApi();
  const { host } = api;
  const available = host.audit.available;
  const cwd = availableDirs.length > 0 ? activeCwd : '';

  const [view, setView] = useState<RepoView>(IDLE_VIEW);
  const [scope, setScope] = useState<AuditScope>('changed');
  const [sending, setSending] = useState(false);
  // Only the latest load may update the view, so a slow reply for a previously selected
  // directory can't overwrite the current one.
  const requestSeqRef = useRef(0);

  /** Shows a run's outcome, unless another load has taken over the view by then. */
  const followRun = useCallback(
    async (run: AuditRun, runCwd: string, seq: number) => {
      let report: AuditReport | null = null;
      let notice: RepoView['notice'] = null;
      try {
        const result = await run.promise;
        if (result.ok) report = result;
        else notice = { tone: 'error', text: result.error || 'The audit failed.' };
      } catch (err) {
        notice = { tone: 'error', text: errorText(err, 'The audit failed.') };
      }
      if (run.canceled && !report) notice = { tone: 'info', text: 'Audit canceled.' };
      if (notice?.tone === 'error') lastFailures.set(run.repoRoot, notice.text);
      if (seq !== requestSeqRef.current) return;
      setView((prev) => ({
        ...prev,
        phase: { kind: 'idle' },
        report: report ?? prev.report,
        notice,
      }));
      const changes = await host.git.getChanges(runCwd).catch(() => null);
      if (changes && seq === requestSeqRef.current) setView((prev) => ({ ...prev, changes }));
    },
    [host]
  );

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (!available || !cwd) {
      setView(IDLE_VIEW);
      return;
    }
    // Opening a file from this panel focuses its pane, which selects that file's folder. Keep
    // what is on screen when the new folder is in the same repo.
    setView((prev) => {
      const root = prev.detection?.repoRoot;
      if (!root || !isInside(cwd, root)) return { ...IDLE_VIEW, phase: { kind: 'loading' } };
      return prev.phase.kind === 'running' ? prev : { ...prev, phase: { kind: 'loading' } };
    });

    let detection: AuditToolDetection;
    try {
      detection = await host.audit.detect(cwd);
    } catch (err) {
      detection = {
        ok: false,
        linters: [],
        coverageTools: [],
        existingCoverageFiles: [],
        error: errorText(err, 'Unable to inspect this folder.'),
      };
    }
    if (seq !== requestSeqRef.current) return;

    const repoRoot = detection.ok ? detection.repoRoot : undefined;
    if (!repoRoot) {
      setView({ ...IDLE_VIEW, detection: { ...detection, ok: false } });
      return;
    }

    // Looked up before reading the cache: a run that ends in between is still followed below.
    const run = inFlightRuns.get(repoRoot);
    setView((prev) => ({
      ...(prev.detection?.repoRoot === repoRoot ? prev : IDLE_VIEW),
      detection,
      phase: run ? runningPhase(run) : { kind: 'loading' },
    }));

    const [cached, changes] = await Promise.allSettled([
      host.audit.getCached(cwd),
      host.git.getChanges(cwd),
    ]);
    if (seq !== requestSeqRef.current) return;

    setView((prev) => {
      const next: RepoView = { ...prev, phase: run ? prev.phase : { kind: 'idle' } };
      if (changes.status === 'fulfilled') next.changes = changes.value;
      if (cached.status === 'rejected') {
        next.notice = {
          tone: 'error',
          text: errorText(cached.reason, 'Unable to load the last audit.'),
        };
      } else if (cached.value?.ok) {
        next.report = cached.value;
      } else if (cached.value) {
        next.notice = { tone: 'error', text: cached.value.error || 'The last audit failed.' };
      }
      const failure = lastFailures.get(repoRoot);
      if (failure && !run) next.notice = { tone: 'error', text: failure };
      return next;
    });
    if (run) void followRun(run, cwd, seq);
  }, [host, available, cwd, followRun]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

  useEffect(() => {
    if (!available) return;
    return host.audit.onProgress(({ repoRoot, message }) => {
      setView((prev) =>
        prev.phase.kind === 'running' && prev.detection?.repoRoot === repoRoot
          ? { ...prev, phase: { ...prev.phase, message } }
          : prev
      );
    });
  }, [host, available]);

  const { phase, detection, report, changes, notice } = view;
  const repoRoot = detection?.ok ? detection.repoRoot : undefined;

  const updateRepoView = (root: string, patch: Partial<RepoView>) =>
    setView((prev) => (prev.detection?.repoRoot === root ? { ...prev, ...patch } : prev));

  const handleRun = () => {
    if (!repoRoot || phase.kind !== 'idle') return;
    const run = inFlightRuns.get(repoRoot) ?? startRun(host, repoRoot, cwd);
    setView((prev) => ({ ...prev, phase: runningPhase(run), notice: null }));
    void followRun(run, cwd, requestSeqRef.current);
  };

  const handleCancel = async () => {
    const run = repoRoot && inFlightRuns.get(repoRoot);
    if (!repoRoot || !run) return;
    run.canceled = true;
    updateRepoView(repoRoot, { phase: runningPhase(run), notice: null });
    try {
      await host.audit.cancel(repoRoot);
    } catch (err) {
      if (inFlightRuns.get(repoRoot) !== run) return;
      run.canceled = false;
      updateRepoView(repoRoot, {
        phase: runningPhase(run),
        notice: { tone: 'error', text: errorText(err, 'Unable to cancel the audit.') },
      });
    }
  };

  const canSend = api.commands.has('audit:sendToAgent');
  const handleSend = async () => {
    if (!report || !repoRoot) return;
    setSending(true);
    let result: RepoView['notice'];
    try {
      const sent = await api.commands.execute<
        AuditReport,
        Promise<{ delivered: 'terminal' | 'clipboard'; targetLabel?: string }>
      >('audit:sendToAgent', report);
      result = {
        tone: 'info',
        text:
          sent?.delivered === 'terminal'
            ? `Sent to ${sent.targetLabel || 'agent'}.`
            : 'No running agent terminal found. Copied to the clipboard instead.',
      };
    } catch (err) {
      result = { tone: 'error', text: errorText(err, 'Unable to send the report.') };
    }
    setSending(false);
    updateRepoView(repoRoot, { notice: result });
  };

  const renderBody = () => {
    if (!available) {
      return (
        <div className="gh-status-msg">
          Audits are not available in this build of JS Code. Update the app to run linters and test
          coverage here.
        </div>
      );
    }
    if (!cwd) {
      return (
        <div className="gh-status-msg">
          Open a terminal or pin a git repository to audit its lint results and test coverage.
        </div>
      );
    }
    if (detection && !detection.ok) {
      return <div className="gh-status-msg">{detection.error || 'Not a git repository.'}</div>;
    }
    if (report) {
      return (
        <AuditReportView
          key={report.repoRoot}
          report={report}
          changes={changes}
          scope={scope}
          hasLinters={!!detection?.linters.length}
        />
      );
    }
    if (phase.kind === 'loading') return <div className="gh-status-msg">Loading audit...</div>;
    if (phase.kind === 'running') {
      return <div className="gh-status-msg">Results appear here when the audit finishes.</div>;
    }
    const tools = [...(detection?.linters ?? []), ...(detection?.coverageTools ?? [])];
    return (
      <div className="gh-status-msg">
        No audit yet. Run one to check lint results and test coverage before merging.
        <br />
        {tools.length > 0
          ? `Detected: ${tools.join(', ')}`
          : 'No supported linters or coverage tools were detected.'}
      </div>
    );
  };

  return (
    <aside className="gh-panel audit-panel">
      <div className="gh-header">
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
            {available && (
              <button className="icon-btn" onClick={load} title="Reload audit data">
                <RefreshCw size={13} className={phase.kind === 'loading' ? 'spin' : undefined} />
              </button>
            )}
          </div>
        )}

        {repoRoot && (
          <>
            <div className="audit-toolbar">
              {detection?.branch ? (
                <span className="gh-branch-pill" title={`Current branch: ${detection.branch}`}>
                  <GitBranch size={11} />
                  <span className="audit-ellipsis">{detection.branch}</span>
                </span>
              ) : (
                <span />
              )}
              <div className="settings-segmented" role="group" aria-label="Files to show">
                {(['changed', 'all'] as const).map((s) => (
                  <button
                    key={s}
                    className={`settings-seg-btn${scope === s ? ' active' : ''}`}
                    aria-pressed={scope === s}
                    onClick={() => setScope(s)}
                  >
                    {s === 'changed' ? 'Changed only' : 'All files'}
                  </button>
                ))}
              </div>
            </div>

            <div className="audit-actions">
              {phase.kind === 'running' ? (
                <button
                  className="secondary-btn"
                  onClick={handleCancel}
                  disabled={phase.canceling}
                >
                  <Square size={11} />
                  Cancel
                </button>
              ) : (
                <button
                  className="primary-btn"
                  onClick={handleRun}
                  disabled={phase.kind === 'loading'}
                >
                  <Play size={12} />
                  Run Audit
                </button>
              )}
              <button
                className="secondary-btn"
                onClick={handleSend}
                disabled={!canSend || !report || sending}
                title={
                  !canSend
                    ? 'Sending to an agent is not available in this build'
                    : !report
                      ? 'Run an audit first'
                      : 'Send the audit summary to an agent terminal'
                }
              >
                <Send size={12} />
                Send to Agent
              </button>
            </div>

            <div className="audit-progress" role="status">
              {phase.kind === 'running' ? (
                <>
                  <RefreshCw size={11} className="spin" />
                  <span className="audit-ellipsis" title={phase.message}>
                    {phase.canceling ? 'Canceling...' : phase.message}
                  </span>
                </>
              ) : (
                report && (
                  <span className="audit-ellipsis">
                    Last run {new Date(report.ranAt).toLocaleString()} (
                    {Math.max(1, Math.round(report.durationMs / 1000))}s)
                  </span>
                )
              )}
            </div>
            {notice && (
              <div className={`audit-notice ${notice.tone}`} role="status">
                {notice.text}
              </div>
            )}
          </>
        )}
      </div>

      {renderBody()}
    </aside>
  );
};
