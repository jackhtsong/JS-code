export type AuditLinterTool = 'eslint' | 'biome' | 'tsc' | 'ruff';
export type AuditCoverageTool = 'vitest' | 'jest' | 'pytest' | 'existing';

export interface AuditRunOptions {
  cwd: string;
  baseRef?: string; // defaults to HEAD or merge-base with default branch
  runTests?: boolean; // when false, reads existing coverage artifacts if present
  runLinters?: boolean;
}

export interface AuditToolDetection {
  ok: boolean;
  repoRoot?: string;
  branch?: string;
  linters: AuditLinterTool[];
  coverageTools: AuditCoverageTool[];
  existingCoverageFiles: string[];
  error?: string;
}

export interface AuditDiagnostic {
  tool: AuditLinterTool;
  filePath: string;
  relPath: string;
  line: number;
  column: number;
  severity: 'error' | 'warning';
  rule?: string;
  message: string;
  inDiff: boolean;
}

export interface AuditFileCoverage {
  filePath: string;
  relPath: string;
  linesTotal: number;
  linesCovered: number;
  pct: number;
  diffLinesTotal: number;
  diffLinesCovered: number;
  diffPct: number | null;
  uncoveredRanges: Array<[number, number]>;
}

export interface AuditReport {
  ok: boolean;
  repoRoot: string;
  branch: string;
  ranAt: number;
  durationMs: number;
  status: 'ready' | 'warnings' | 'blocked';
  tests: {
    ran: boolean;
    passed?: number;
    failed?: number;
    exitCode?: number;
    error?: string;
  };
  summary: {
    errors: number;
    warnings: number;
    overallCoveragePct: number | null;
    diffCoveragePct: number | null;
  };
  diagnostics: AuditDiagnostic[];
  coverage: AuditFileCoverage[];
  changedFiles: string[];
  error?: string;
}

export interface AuditProgressEvent {
  repoRoot: string;
  stage: 'git' | 'linters' | 'tests' | 'coverage' | 'done';
  message: string;
}
