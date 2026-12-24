import type { ModuleApi } from '../../core';
import { displayCliKind, type TerminalSession, type WorkspacePane } from '../../types';
import type { WorkspaceController } from '../workspace';

/** The parts of an audit report the prompt needs. The full AuditReport is assignable to it. */
export interface AuditReportLike {
  repoRoot?: string;
  branch?: string;
  error?: string;
  tests?: {
    ran?: boolean;
    passed?: number;
    failed?: number;
    exitCode?: number;
    error?: string;
  };
  diagnostics?: ReadonlyArray<{
    relPath: string;
    line: number;
    severity: 'error' | 'warning';
    rule?: string;
    message: string;
    inDiff?: boolean;
  }>;
  coverage?: ReadonlyArray<{
    relPath: string;
    diffLinesTotal?: number;
    diffLinesCovered?: number;
    uncoveredRanges?: ReadonlyArray<readonly [number, number]>;
  }>;
}

export interface AgentHandoffResult {
  delivered: 'terminal' | 'clipboard';
  targetLabel?: string;
}

// Together these keep the prompt under about 8,000 characters.
const MAX_LINT_ITEMS = 15;
const MAX_COVERAGE_FILES = 10;
const MAX_RANGES = 6;
const MAX_PATH = 100;
const MAX_NAME = 40;
const MAX_MESSAGE = 120;
const MAX_ERROR = 300;

/** Report text is untrusted and ends up in a pty: no newline or escape sequence may survive. */
function toOneLine(text: string): string {
  return text.replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
}

function clip(text: string, max: number): string {
  const line = toOneLine(text);
  return line.length > max ? `${line.slice(0, max - 3)}...` : line;
}

/** Keeps the end of a long path, where the file name is. */
function clipPath(path: string): string {
  const line = toOneLine(path);
  return line.length > MAX_PATH ? `...${line.slice(3 - MAX_PATH)}` : line;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function andMore(total: number, max: number): string[] {
  return total > max ? [`...and ${total - max} more`] : [];
}

function formatTests(tests: AuditReportLike['tests']): string | null {
  if (!tests || !(tests.failed || tests.exitCode || tests.error)) return null;
  const facts = [
    tests.failed !== undefined && `${tests.failed} failed`,
    tests.passed !== undefined && `${tests.passed} passed`,
    tests.exitCode !== undefined && `exit code ${tests.exitCode}`,
  ].filter(Boolean);
  const title = tests.ran === false ? 'Tests did not run' : 'Failing tests';
  return [
    `${title}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}:`,
    ...(tests.error ? [clip(tests.error, MAX_ERROR)] : []),
    'Run the test suite for details.',
  ].join('\n');
}

function formatLint(diagnostics: NonNullable<AuditReportLike['diagnostics']>): string | null {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  // Warnings are listed only when there is no error to fix first.
  const listed = errors.length > 0 ? errors : diagnostics;
  if (listed.length === 0) return null;
  const unlisted = diagnostics.length - listed.length;

  const inDiff = listed.filter((d) => d.inDiff);
  const byLocation = new Map<string, string[]>();
  for (const d of [...inDiff, ...listed.filter((e) => !e.inDiff)].slice(0, MAX_LINT_ITEMS)) {
    const location = `- ${clipPath(d.relPath)}:${d.line}${d.inDiff ? ' (changed line)' : ''}`;
    const rule = d.rule ? `${clip(d.rule, MAX_NAME)}: ` : '';
    const items = byLocation.get(location) ?? [];
    items.push(`  - ${rule}${clip(d.message, MAX_MESSAGE)}`);
    byLocation.set(location, items);
  }
  return [
    `Lint ${errors.length > 0 ? 'errors' : 'warnings'} (${listed.length} total, ${inDiff.length} on changed lines):`,
    ...[...byLocation].flatMap(([location, items]) => [location, ...items]),
    ...andMore(listed.length, MAX_LINT_ITEMS),
    ...(unlisted > 0 ? [`Also ${plural(unlisted, 'lint warning')}, not listed.`] : []),
  ].join('\n');
}

function formatCoverage(coverage: NonNullable<AuditReportLike['coverage']>): string | null {
  const files = coverage.flatMap(({ relPath, diffLinesTotal, diffLinesCovered, uncoveredRanges }) => {
    const changedLinesCovered =
      diffLinesTotal !== undefined &&
      diffLinesCovered !== undefined &&
      diffLinesCovered >= diffLinesTotal;
    return uncoveredRanges?.length && !changedLinesCovered ? [{ relPath, uncoveredRanges }] : [];
  });
  if (files.length === 0) return null;
  return [
    `Uncovered changed lines (${plural(files.length, 'file')}):`,
    ...files.slice(0, MAX_COVERAGE_FILES).map(({ relPath, uncoveredRanges }) => {
      const ranges = uncoveredRanges
        .slice(0, MAX_RANGES)
        .map(([start, end]) => (start === end ? `L${start}` : `L${start}-${end}`));
      return `- ${clipPath(relPath)}: ${[...ranges, ...andMore(uncoveredRanges.length, MAX_RANGES)].join(', ')}`;
    }),
    ...andMore(files.length, MAX_COVERAGE_FILES),
  ].join('\n');
}

export function formatAuditPrompt(report: AuditReportLike): string {
  const repo = report.repoRoot ? ` of ${clipPath(report.repoRoot)}` : '';
  const branch = report.branch ? ` (branch ${clip(report.branch, MAX_NAME)})` : '';
  const sections = [
    report.error ? `Audit error: ${clip(report.error, MAX_ERROR)}` : null,
    formatTests(report.tests),
    formatLint(report.diagnostics ?? []),
    formatCoverage(report.coverage ?? []),
  ].filter((section) => section !== null);
  if (sections.length === 0) return `The code audit${repo}${branch} found no issues.`;
  return [`Please fix the issues found by the code audit${repo}${branch}.`, ...sections].join('\n\n');
}

function canReceivePrompt(p: TerminalSession): boolean {
  const cli = displayCliKind(p);
  return (
    p.status === 'running' &&
    // Chat mode has no pty to write to.
    p.viewMode === 'terminal' &&
    (cli === 'claude' || cli === 'codex' || cli === 'agy') &&
    // Typing would answer an open question, including the one a pending /add-dir asks.
    !(p.chatState && (p.chatState.asking || p.requestedContext?.length))
  );
}

export function registerAgentHandoff(
  api: ModuleApi,
  ws: WorkspaceController<WorkspacePane>
): () => void {
  const findAgent = (): TerminalSession | undefined => {
    const maximizedId = ws.maximizedIdRef.current;
    const agents = ws.panesRef.current.filter(
      (p): p is TerminalSession =>
        p.kind === 'terminal' &&
        p.tabId === ws.activeTabIdRef.current &&
        (maximizedId ? p.id === maximizedId : !p.minimized) &&
        canReceivePrompt(p)
    );
    return agents.find((p) => p.id === ws.focusedIdRef.current) ?? agents[0];
  };

  const unsubFormat = api.commands.register('audit:formatPrompt', formatAuditPrompt);

  const unsubCopy = api.commands.register(
    'audit:copyPrompt',
    async (report: AuditReportLike): Promise<boolean> => {
      const prompt = formatAuditPrompt(report);
      try {
        await api.host.clipboard.write(prompt);
        return true;
      } catch {
        return false;
      }
    }
  );

  const unsubSend = api.commands.register(
    'audit:sendToAgent',
    async (report: AuditReportLike): Promise<AgentHandoffResult> => {
      const prompt = formatAuditPrompt(report);
      const agent = findAgent();
      if (!agent) {
        await api.host.clipboard.write(prompt);
        return { delivered: 'clipboard' };
      }
      // A bracketed paste without Enter: the user reviews the prompt and submits it.
      api.host.pty.write(agent.id, `\x1b[200~${prompt}\x1b[201~`);
      return { delivered: 'terminal', targetLabel: agent.label };
    }
  );

  return () => {
    unsubSend();
    unsubCopy();
    unsubFormat();
  };
}
