import type {
  AuditDiagnostic,
  AuditFileCoverage,
  AuditLinterTool,
  AuditReport,
} from '../../types';

export type AuditScope = 'changed' | 'all';
export type AuditTab = 'overview' | 'lint' | 'coverage';
export type AuditSeverityFilter = 'all' | 'error' | 'warning';

export interface AuditFileRow {
  filePath: string;
  relPath: string;
  changed: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: AuditDiagnostic[];
  coverage: AuditFileCoverage | null;
  isZeroCoveredChanged: boolean;
}

export interface DiagnosticFileGroup {
  relPath: string;
  filePath: string;
  items: AuditDiagnostic[];
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function joinRepoPath(repoRoot: string, relPath: string): string {
  if (!repoRoot) return relPath;
  const trimmedRoot = repoRoot.replace(/[\\/]+$/, '');
  const cleanRel = relPath.replace(/^[\\/]+/, '');
  return trimmedRoot ? `${trimmedRoot}/${cleanRel}` : cleanRel;
}

function compareRelPath(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareDiagnostics(a: AuditDiagnostic, b: AuditDiagnostic): number {
  if (a.severity !== b.severity) {
    return a.severity === 'error' ? -1 : 1;
  }
  if (a.line !== b.line) return a.line - b.line;
  if (a.column !== b.column) return a.column - b.column;
  return compareRelPath(a.message, b.message);
}

function overviewDiffPctRank(cov: AuditFileCoverage | null): number {
  if (!cov) return Number.POSITIVE_INFINITY;
  if (cov.diffPct !== null && Number.isFinite(cov.diffPct)) return cov.diffPct;
  if (cov.diffLinesTotal > 0) {
    return (cov.diffLinesCovered / cov.diffLinesTotal) * 100;
  }
  return Number.POSITIVE_INFINITY;
}

function coverageRowPct(cov: AuditFileCoverage): number {
  if (cov.diffPct !== null && Number.isFinite(cov.diffPct)) return cov.diffPct;
  if (cov.diffLinesTotal > 0) {
    return (cov.diffLinesCovered / cov.diffLinesTotal) * 100;
  }
  return Number.isFinite(cov.pct) ? cov.pct : 0;
}

export function formatUncoveredRanges(ranges: ReadonlyArray<readonly [number, number]>): string {
  return ranges
    .map(([start, end]) => (start === end ? `L${start}` : `L${start}-${end}`))
    .join(', ');
}

export function buildOverviewRows(report: AuditReport, scope: AuditScope): AuditFileRow[] {
  const changedSet = new Set<string>();
  for (const rawRel of report.changedFiles) {
    const rel = normalizeRelPath(rawRel);
    if (rel) changedSet.add(rel);
  }

  const byRel = new Map<
    string,
    {
      relPath: string;
      filePath: string;
      changed: boolean;
      diagnostics: AuditDiagnostic[];
      coverage: AuditFileCoverage | null;
    }
  >();

  const ensureEntry = (rawRelPath: string, filePath?: string) => {
    const relPath = normalizeRelPath(rawRelPath);
    let entry = byRel.get(relPath);
    if (!entry) {
      entry = {
        relPath,
        filePath: filePath || joinRepoPath(report.repoRoot, relPath),
        changed: changedSet.has(relPath),
        diagnostics: [],
        coverage: null,
      };
      byRel.set(relPath, entry);
    } else if (filePath && (!entry.filePath || entry.filePath === relPath)) {
      entry.filePath = filePath;
    }
    return entry;
  };

  for (const relPath of changedSet) {
    ensureEntry(relPath);
  }

  for (const diag of report.diagnostics) {
    const entry = ensureEntry(diag.relPath, diag.filePath);
    entry.diagnostics.push(diag);
    if (diag.inDiff) {
      entry.changed = true;
    }
  }

  for (const cov of report.coverage) {
    const entry = ensureEntry(cov.relPath, cov.filePath);
    entry.coverage = cov;
    if (cov.diffLinesTotal > 0) {
      entry.changed = true;
    }
  }

  const rows: AuditFileRow[] = [];
  for (const entry of byRel.values()) {
    if (scope === 'changed' && !entry.changed) {
      continue;
    }

    const sortedDiagnostics = [...entry.diagnostics].sort(compareDiagnostics);
    let errorCount = 0;
    let warningCount = 0;
    for (const diag of sortedDiagnostics) {
      if (diag.severity === 'error') errorCount += 1;
      else warningCount += 1;
    }

    const cov = entry.coverage;
    const isZeroCoveredChanged = Boolean(
      cov !== null &&
        ((entry.changed && cov.linesCovered === 0 && cov.linesTotal > 0) ||
          (cov.diffLinesTotal > 0 && cov.diffLinesCovered === 0))
    );

    rows.push({
      filePath: entry.filePath,
      relPath: entry.relPath,
      changed: entry.changed,
      errorCount,
      warningCount,
      diagnostics: sortedDiagnostics,
      coverage: cov,
      isZeroCoveredChanged,
    });
  }

  rows.sort((a, b) => {
    if (a.errorCount !== b.errorCount) return b.errorCount - a.errorCount;
    const rankA = overviewDiffPctRank(a.coverage);
    const rankB = overviewDiffPctRank(b.coverage);
    if (rankA !== rankB) return rankA < rankB ? -1 : 1;
    if (a.warningCount !== b.warningCount) return b.warningCount - a.warningCount;
    return compareRelPath(a.relPath, b.relPath);
  });

  return rows;
}

export function filterDiagnostics(
  diagnostics: ReadonlyArray<AuditDiagnostic>,
  opts: {
    scope: AuditScope;
    severity: AuditSeverityFilter;
    tool: AuditLinterTool | 'all';
  }
): AuditDiagnostic[] {
  return diagnostics.filter((diag) => {
    if (opts.scope === 'changed' && !diag.inDiff) return false;
    if (opts.severity !== 'all' && diag.severity !== opts.severity) return false;
    if (opts.tool !== 'all' && diag.tool !== opts.tool) return false;
    return true;
  });
}

export function groupDiagnosticsByFile(
  diagnostics: ReadonlyArray<AuditDiagnostic>
): DiagnosticFileGroup[] {
  const groups = new Map<
    string,
    { relPath: string; filePath: string; items: AuditDiagnostic[]; errorCount: number }
  >();

  for (const diag of diagnostics) {
    const relPath = normalizeRelPath(diag.relPath);
    let group = groups.get(relPath);
    if (!group) {
      group = {
        relPath,
        filePath: diag.filePath,
        items: [],
        errorCount: 0,
      };
      groups.set(relPath, group);
    }
    group.items.push(diag);
    if (diag.severity === 'error') {
      group.errorCount += 1;
    }
  }

  const result = Array.from(groups.values());
  for (const group of result) {
    group.items.sort(compareDiagnostics);
  }

  result.sort((a, b) => {
    if (a.errorCount !== b.errorCount) return b.errorCount - a.errorCount;
    return compareRelPath(a.relPath, b.relPath);
  });

  return result.map(({ relPath, filePath, items }) => ({ relPath, filePath, items }));
}

export function buildCoverageRows(
  report: AuditReport,
  scope: AuditScope
): AuditFileCoverage[] {
  const changedSet = new Set<string>();
  for (const rawRel of report.changedFiles) {
    const rel = normalizeRelPath(rawRel);
    if (rel) changedSet.add(rel);
  }

  const filtered = report.coverage.filter((item) => {
    if (scope === 'all') return true;
    const rel = normalizeRelPath(item.relPath);
    return item.diffLinesTotal > 0 || changedSet.has(rel);
  });

  return [...filtered].sort((a, b) => {
    const pctA = coverageRowPct(a);
    const pctB = coverageRowPct(b);
    if (pctA !== pctB) return pctA - pctB;

    const hasDiffA = a.diffLinesTotal > 0 ? 1 : 0;
    const hasDiffB = b.diffLinesTotal > 0 ? 1 : 0;
    if (hasDiffA !== hasDiffB) return hasDiffB - hasDiffA;

    const relA = normalizeRelPath(a.relPath);
    const relB = normalizeRelPath(b.relPath);
    const changedA = changedSet.has(relA) ? 1 : 0;
    const changedB = changedSet.has(relB) ? 1 : 0;
    if (changedA !== changedB) return changedB - changedA;

    if (a.pct !== b.pct) return a.pct - b.pct;
    return compareRelPath(relA, relB);
  });
}
