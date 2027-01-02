export interface AuditDiagnosticLike {
  tool?: string;
  filePath?: string;
  relPath: string;
  line: number;
  column?: number;
  severity: 'error' | 'warning' | string;
  rule?: string;
  message: string;
  inDiff?: boolean;
}

export interface AuditFileCoverageLike {
  filePath?: string;
  relPath: string;
  linesTotal?: number;
  linesCovered?: number;
  pct?: number;
  diffLinesTotal: number;
  diffLinesCovered?: number;
  diffPct?: number | null;
  uncoveredRanges: ReadonlyArray<readonly [number, number]>;
}

export interface AuditReportLike {
  ok?: boolean;
  repoRoot?: string;
  branch?: string;
  ranAt?: number;
  durationMs?: number;
  status?: string;
  tests?: {
    ran: boolean;
    passed?: number;
    failed?: number;
    exitCode?: number;
    error?: string;
  };
  summary?: {
    errors: number;
    warnings: number;
    overallCoveragePct?: number | null;
    diffCoveragePct?: number | null;
  };
  diagnostics?: ReadonlyArray<AuditDiagnosticLike>;
  coverage?: ReadonlyArray<AuditFileCoverageLike>;
  changedFiles?: ReadonlyArray<string>;
  error?: string;
}

export interface HandoffPaneLike {
  kind: string;
  id: string;
  tabId: string;
  label: string;
  minimized?: boolean;
  status?: string;
  cliKind?: string;
  viewMode?: string;
}

export interface HandoffApiLike {
  readonly commands: {
    register<TPayload = void, TResult = void>(
      id: string,
      handler: (payload: TPayload) => TResult
    ): () => void;
  };
  readonly events: {
    emit(event: 'chat:prompt', payload: { paneId: string; text: string; draft?: boolean }): void;
  };
  readonly host: {
    readonly clipboard: {
      write: (text: string) => Promise<void> | void;
    };
    readonly pty: {
      write: (id: string, data: string) => void;
    };
  };
}

export interface HandoffWorkspaceLike {
  readonly panesRef: { readonly current: ReadonlyArray<HandoffPaneLike> };
  readonly activeTabIdRef: { readonly current: string };
  readonly focusedIdRef: { readonly current: string | null };
  focusExistingPane: (paneId: string) => void;
}

export type SendToAgentResult =
  | { delivered: 'terminal'; targetLabel: string }
  | { delivered: 'clipboard' };

function diagnosticPriority(diag: AuditDiagnosticLike): number {
  const isError = diag.severity === 'error';
  const inDiff = Boolean(diag.inDiff);
  if (isError && inDiff) return 0;
  if (isError) return 1;
  if (inDiff) return 2;
  return 3;
}

function formatDiagnosticLine(diag: AuditDiagnosticLike): string {
  const col = typeof diag.column === 'number' && Number.isFinite(diag.column) ? diag.column : 1;
  const loc = `${diag.relPath}:${diag.line}:${col}`;
  const rulePart = diag.rule ? ` [${diag.rule}]` : '';
  const diffPart = diag.inDiff ? ' (in diff)' : '';
  return `- ${loc} ${diag.severity}${rulePart}${diffPart}: ${diag.message}`;
}

function formatUncoveredRanges(ranges: ReadonlyArray<readonly [number, number]>): string {
  return ranges
    .map(([start, end]) => (start === end ? `L${start}` : `L${start}-${end}`))
    .join(', ');
}

function formatPct(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded}%`;
}

function hasFailingTests(report: AuditReportLike): boolean {
  const tests = report.tests;
  if (!tests?.ran) return false;
  return (tests.failed ?? 0) > 0 || (tests.exitCode !== undefined && tests.exitCode !== 0);
}

interface PromptSection {
  heading: string;
  items: string[];
}

export function formatAuditPrompt(report: AuditReportLike, maxChars = 6000): string {
  const limit = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 6000;
  if (limit === 0) return '';

  const diagnostics = report.diagnostics ?? [];
  const sortedDiagnostics = [...diagnostics].sort(
    (a, b) => diagnosticPriority(a) - diagnosticPriority(b)
  );
  const uncoveredFiles = (report.coverage ?? []).filter(
    (file) => file.diffLinesTotal > 0 && file.uncoveredRanges.length > 0
  );
  const testsFailed = hasFailingTests(report);

  const errorCount =
    report.summary?.errors ?? diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount =
    report.summary?.warnings ?? diagnostics.filter((d) => d.severity === 'warning').length;
  const status =
    report.status ??
    (testsFailed || errorCount > 0 ? 'blocked' : warningCount > 0 ? 'warnings' : 'ready');

  const repoLabel = report.repoRoot?.trim() || 'workspace';
  const branchSuffix = report.branch?.trim() ? ` (branch: ${report.branch.trim()})` : '';
  const summaryParts = [`Status: ${status}`, `Errors: ${errorCount}`, `Warnings: ${warningCount}`];
  if (report.summary?.diffCoveragePct !== undefined && report.summary.diffCoveragePct !== null) {
    summaryParts.push(`Diff coverage: ${formatPct(report.summary.diffCoveragePct)}`);
  }

  const headerLines = [`Audit report for ${repoLabel}${branchSuffix}`, summaryParts.join(' | ')];
  if (report.error?.trim()) {
    headerLines.push(`Audit error: ${report.error.trim()}`);
  }
  const header = headerLines.join('\n');

  if (!testsFailed && sortedDiagnostics.length === 0 && uncoveredFiles.length === 0) {
    const cleanText = `${header}\nNo failing tests, lint issues, or uncovered changed lines were reported.`;
    return cleanText.length <= limit ? cleanText : cleanText.slice(0, limit);
  }

  const sections: PromptSection[] = [];

  if (testsFailed && report.tests) {
    const testParts: string[] = [];
    if (report.tests.failed !== undefined) {
      testParts.push(`${report.tests.failed} failed`);
    }
    if (report.tests.passed !== undefined) {
      testParts.push(`${report.tests.passed} passed`);
    }
    if (report.tests.exitCode !== undefined && report.tests.exitCode !== 0) {
      testParts.push(`exit code ${report.tests.exitCode}`);
    }
    const testItems: string[] = [`- ${testParts.join(', ') || 'Test suite failed'}`];
    const errText = report.tests.error?.trim();
    if (errText) {
      const maxErrLen = Math.min(1200, Math.max(80, Math.floor(limit * 0.35)));
      const clipped =
        errText.length > maxErrLen ? `${errText.slice(0, Math.max(0, maxErrLen - 3))}...` : errText;
      testItems.push(`- Error: ${clipped}`);
    }
    sections.push({ heading: 'Failing tests:', items: testItems });
  }

  if (sortedDiagnostics.length > 0) {
    sections.push({
      heading: 'Lint diagnostics:',
      items: sortedDiagnostics.map(formatDiagnosticLine),
    });
  }

  if (uncoveredFiles.length > 0) {
    sections.push({
      heading: 'Uncovered changed lines:',
      items: uncoveredFiles.map(
        (file) => `- ${file.relPath}: ${formatUncoveredRanges(file.uncoveredRanges)}`
      ),
    });
  }

  const totalItems = sections.reduce((sum, s) => sum + s.items.length, 0);
  const totalSummaryParts = [
    `${errorCount} ${errorCount === 1 ? 'error' : 'errors'}`,
    `${warningCount} ${warningCount === 1 ? 'warning' : 'warnings'}`,
    `${uncoveredFiles.length} uncovered ${uncoveredFiles.length === 1 ? 'file' : 'files'}`,
  ];
  if (testsFailed) {
    totalSummaryParts.unshift('failing tests');
  }
  const totalSummary = totalSummaryParts.join(', ');
  const makeFooter = (omitted: number) =>
    `\n... (${omitted} more ${omitted === 1 ? 'item' : 'items'} omitted; total: ${totalSummary})`;

  let output = header;
  if (output.length > limit) {
    return output.slice(0, limit);
  }

  let includedItems = 0;
  let truncated = false;

  for (const section of sections) {
    let sectionStarted = false;
    for (const item of section.items) {
      const prefix = sectionStarted ? '\n' : `\n\n${section.heading}\n`;
      const addition = `${prefix}${item}`;
      const remainingAfter = totalItems - (includedItems + 1);
      const reservedFooterLen = remainingAfter > 0 ? makeFooter(remainingAfter).length : 0;

      if (output.length + addition.length + reservedFooterLen <= limit) {
        output += addition;
        sectionStarted = true;
        includedItems += 1;
      } else {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }

  if (truncated) {
    const omitted = totalItems - includedItems;
    const footer = makeFooter(omitted);
    if (output.length + footer.length <= limit) {
      output += footer;
    } else if (footer.length <= limit) {
      output = `${output.slice(0, limit - footer.length)}${footer}`;
    } else {
      output = output.slice(0, limit);
    }
  }

  return output.length <= limit ? output : output.slice(0, limit);
}

function isEligibleAgentTerminal(pane: HandoffPaneLike): boolean {
  return (
    pane.kind === 'terminal' &&
    pane.status === 'running' &&
    (pane.cliKind === 'claude' || pane.cliKind === 'codex' || pane.cliKind === 'agy')
  );
}

export function pickTargetAgentTerminal(
  panes: ReadonlyArray<HandoffPaneLike>,
  activeTabId: string,
  focusedId: string | null
): HandoffPaneLike | null {
  if (focusedId !== null) {
    const focused = panes.find(
      (pane) =>
        pane.id === focusedId &&
        pane.tabId === activeTabId &&
        !pane.minimized &&
        isEligibleAgentTerminal(pane)
    );
    if (focused) return focused;
  }

  const visible = panes.find(
    (pane) => pane.tabId === activeTabId && !pane.minimized && isEligibleAgentTerminal(pane)
  );
  return visible ?? null;
}

export function registerAgentHandoff(
  api: HandoffApiLike,
  ws: HandoffWorkspaceLike
): () => void {
  const unsubFormat = api.commands.register<AuditReportLike, string>(
    'audit:formatPrompt',
    (report) => formatAuditPrompt(report)
  );

  const unsubCopy = api.commands.register<AuditReportLike, Promise<boolean>>(
    'audit:copyPrompt',
    async (report) => {
      await api.host.clipboard.write(formatAuditPrompt(report));
      return true;
    }
  );

  const unsubSend = api.commands.register<AuditReportLike, Promise<SendToAgentResult>>(
    'audit:sendToAgent',
    async (report) => {
      const prompt = formatAuditPrompt(report);
      const target = pickTargetAgentTerminal(
        ws.panesRef.current,
        ws.activeTabIdRef.current,
        ws.focusedIdRef.current
      );
      if (target) {
        // Either way it waits for the user to send it.
        if (target.viewMode === 'chat') {
          api.events.emit('chat:prompt', { paneId: target.id, text: prompt, draft: true });
        } else {
          api.host.pty.write(target.id, prompt);
        }
        ws.focusExistingPane(target.id);
        return { delivered: 'terminal', targetLabel: target.label };
      }
      await api.host.clipboard.write(prompt);
      return { delivered: 'clipboard' };
    }
  );

  return () => {
    unsubSend();
    unsubCopy();
    unsubFormat();
  };
}
