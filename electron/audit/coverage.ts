import * as fs from 'fs/promises';
import * as path from 'path';
import {
  describeFailure,
  runCommand,
  type ChangedLines,
  type CommandResult,
  type PathMapper,
} from './gitDiffLines';
import {
  anyFileMentions,
  findPythonTool,
  fromJson,
  listRootFiles,
  nodeCommand,
  type AuditContext,
  type Command,
} from './linters';
import type { AuditCoverageTool, AuditFileCoverage, AuditReport } from './types';

export type LineHits = Map<number, number>;
/** A file's hits per executable line, or only its totals when the report has no lines. */
export type FileCoverage = LineHits | { total: number; covered: number };
/** Keyed by the path as the tool wrote it. */
export type CoverageData = Map<string, FileCoverage>;

type TestCounts = { passed: number; failed: number };
type Tests = AuditReport['tests'];

/** Floored to two decimals, so 100 always means everything. */
export function percent(covered: number, total: number): number | null {
  return total > 0 ? Math.floor((covered * 10000) / total) / 100 : null;
}

function nonEmpty(data: CoverageData | null): CoverageData | null {
  return data?.size ? data : null;
}

/** coverage-final.json. A line's hits are the most of any statement that starts on it. */
export function parseIstanbul(text: string): CoverageData | null {
  return nonEmpty(
    fromJson(text, (json): CoverageData => {
      const data: CoverageData = new Map();
      for (const [key, file] of Object.entries<any>(json)) {
        const lines: LineHits = new Map();
        for (const [id, statement] of Object.entries<any>(file.statementMap)) {
          const line = statement.start.line;
          lines.set(line, Math.max(lines.get(line) ?? 0, file.s[id] ?? 0));
        }
        data.set(file.path ?? key, lines);
      }
      return data;
    })
  );
}

/** coverage-summary.json. */
export function parseIstanbulSummary(text: string): CoverageData | null {
  return nonEmpty(
    fromJson(
      text,
      ({ total: _total, ...files }): CoverageData =>
        new Map(
          Object.entries<any>(files).map(([file, { lines }]) => [
            file,
            { total: Number(lines.total), covered: Number(lines.covered) },
          ])
        )
    )
  );
}

export function parseLcov(text: string): CoverageData | null {
  const data = new Map<string, LineHits>();
  let lines: LineHits = new Map();
  for (const row of text.split(/\r?\n/)) {
    if (row.startsWith('SF:')) {
      // A file has one section per test name.
      lines = data.get(row.slice(3)) ?? new Map();
      data.set(row.slice(3), lines);
      continue;
    }
    const hit = /^DA:(\d+),(\d+)/.exec(row);
    if (hit) lines.set(Number(hit[1]), (lines.get(Number(hit[1])) ?? 0) + Number(hit[2]));
  }
  return nonEmpty(data);
}

/** pytest-cov's coverage.json. */
export function parsePytestCoverage(text: string): CoverageData | null {
  return nonEmpty(
    fromJson(
      text,
      ({ files }): CoverageData =>
        new Map(
          Object.entries<any>(files).map(([file, { executed_lines, missing_lines }]) => [
            file,
            new Map<number, number>([
              ...executed_lines.map((line: number) => [line, 1] as const),
              ...missing_lines.map((line: number) => [line, 0] as const),
            ]),
          ])
        )
    )
  );
}

/** The JSON report of vitest and jest. */
export function parseJestCounts(text: string): TestCounts | null {
  const counts = fromJson(text, (json) => ({ passed: json.numPassedTests, failed: json.numFailedTests }));
  return Number.isInteger(counts?.passed) && Number.isInteger(counts?.failed) ? counts : null;
}

export function parseJunitCounts(xml: string): TestCounts | null {
  const suite = /<testsuite\s[^>]*>/.exec(xml)?.[0];
  if (!suite) return null;
  const count = (name: string) => Number(new RegExp(`\\s${name}="(\\d+)"`).exec(suite)?.[1] ?? 0);
  const failed = count('failures') + count('errors');
  return { passed: count('tests') - failed - count('skipped'), failed };
}

type Ecosystem = 'js' | 'python';

interface TestRunner {
  tool: AuditCoverageTool;
  ecosystem: Ecosystem;
  detect: (repoRoot: string, rootFiles: string[]) => Promise<boolean>;
  /** Writes counts to `report`, and coverage to coverage-final.json in `coverageDir` when given. */
  command: (repoRoot: string, report: string, coverageDir?: string) => Promise<Command | null>;
  parseCounts: (text: string) => TestCounts | null;
  parseCoverage: (text: string) => CoverageData | null;
  /** Output that means the runner itself is not installed. */
  missing?: RegExp;
  /** Output that means only its coverage add-on is not installed. */
  coverageMissing?: RegExp;
  noTestsExitCode?: number;
}

const COVERAGE_FILE = 'coverage-final.json';

async function dependsOn(repoRoot: string, pkg: string): Promise<boolean> {
  const manifest = await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8').catch(() => '');
  return fromJson(manifest, (json) => pkg in { ...json.dependencies, ...json.devDependencies }) ?? false;
}

/** In order of preference: only the first one found per ecosystem runs. */
const TEST_RUNNERS: TestRunner[] = [
  {
    tool: 'vitest',
    ecosystem: 'js',
    detect: async (root, files) =>
      files.some((f) => /^vitest\.(config|workspace)\./.test(f)) || dependsOn(root, 'vitest'),
    command: async (root, report, coverageDir) => {
      const command = await nodeCommand(root, 'vitest', 'vitest', [
        'run',
        '--passWithNoTests',
        '--reporter=json',
        `--outputFile=${report}`,
        ...(coverageDir
          ? [
              '--coverage.enabled',
              '--coverage.reporter=json',
              '--coverage.reportOnFailure',
              `--coverage.reportsDirectory=${coverageDir}`,
            ]
          : ['--coverage.enabled=false']),
      ]);
      // Outside CI, vitest writes new snapshots into the repo.
      return command && { ...command, env: { ...command.env, CI: 'true' } };
    },
    parseCounts: parseJestCounts,
    parseCoverage: parseIstanbul,
    coverageMissing: /Cannot find dependency '@vitest\/coverage-/,
  },
  {
    tool: 'jest',
    ecosystem: 'js',
    detect: async (root, files) => files.some((f) => /^jest\.config\./.test(f)) || dependsOn(root, 'jest'),
    command: (root, report, coverageDir) =>
      nodeCommand(root, 'jest', 'jest', [
        '--ci',
        '--json',
        `--outputFile=${report}`,
        '--passWithNoTests',
        ...(coverageDir ? ['--coverage', '--coverageReporters=json', `--coverageDirectory=${coverageDir}`] : []),
      ]),
    parseCounts: parseJestCounts,
    parseCoverage: parseIstanbul,
  },
  {
    tool: 'pytest',
    ecosystem: 'python',
    detect: async (root, files) =>
      files.some((f) => /^(\.?pytest\.ini|conftest\.py)$/.test(f)) ||
      anyFileMentions(
        root,
        ['pyproject.toml', 'setup.cfg', 'tox.ini', 'requirements.txt', 'requirements-dev.txt'],
        /\bpytest\b/
      ),
    command: async (root, report, coverageDir) => {
      // On Windows, python3 is usually only the Microsoft Store stub.
      const python = await findPythonTool(root, process.platform === 'win32' ? ['python'] : ['python3', 'python']);
      if (!python) return null;
      return {
        file: python,
        args: [
          '-m',
          'pytest',
          `--junitxml=${report}`,
          '-o',
          `cache_dir=${report}-cache`,
          ...(coverageDir ? ['--cov=.', `--cov-report=json:${path.join(coverageDir, COVERAGE_FILE)}`] : []),
        ],
        env: { PYTHONDONTWRITEBYTECODE: '1', COVERAGE_FILE: `${report}-data` },
      };
    },
    parseCounts: parseJunitCounts,
    parseCoverage: parsePytestCoverage,
    missing: /No module named '?pytest\b|Python was not found/,
    coverageMissing: /unrecognized arguments:.*--cov/,
    noTestsExitCode: 5,
  },
];

const EXISTING_FILES: Array<{
  file: string;
  ecosystem: Ecosystem;
  parse: (text: string) => CoverageData | null;
}> = [
  { file: 'coverage/coverage-final.json', ecosystem: 'js', parse: parseIstanbul },
  { file: 'coverage/lcov.info', ecosystem: 'js', parse: parseLcov },
  { file: 'coverage/coverage-summary.json', ecosystem: 'js', parse: parseIstanbulSummary },
  { file: 'coverage.json', ecosystem: 'python', parse: parsePytestCoverage },
];

async function detectRunners(repoRoot: string): Promise<TestRunner[]> {
  const files = await listRootFiles(repoRoot);
  const found = await Promise.all(TEST_RUNNERS.map((runner) => runner.detect(repoRoot, files)));
  return TEST_RUNNERS.filter((_runner, i) => found[i]);
}

export async function detectCoverage(
  repoRoot: string
): Promise<{ coverageTools: AuditCoverageTool[]; existingCoverageFiles: string[] }> {
  const runners = await detectRunners(repoRoot);
  const stats = await Promise.all(
    EXISTING_FILES.map(({ file }) => fs.stat(path.join(repoRoot, file)).catch(() => null))
  );
  const existingCoverageFiles = EXISTING_FILES.filter((_entry, i) => stats[i]?.isFile()).map(({ file }) => file);
  return {
    coverageTools: [
      ...runners.map(({ tool }) => tool),
      ...(existingCoverageFiles.length ? (['existing'] as const) : []),
    ],
    existingCoverageFiles,
  };
}

export interface TestRun {
  tests: Tests;
  coverage: CoverageData;
}

/** Reads the reports already in the repo: the first readable one per ecosystem. */
export async function readExistingCoverage(repoRoot: string): Promise<TestRun> {
  const coverage: CoverageData = new Map();
  const unreadable: string[] = [];
  const done = new Set<Ecosystem>();
  for (const { file, ecosystem, parse } of EXISTING_FILES) {
    if (done.has(ecosystem)) continue;
    const text = await fs.readFile(path.join(repoRoot, file), 'utf8').catch(() => null);
    if (text === null) continue;
    const data = parse(text);
    if (!data) {
      unreadable.push(file);
      continue;
    }
    done.add(ecosystem);
    for (const [name, lines] of data) coverage.set(name, lines);
  }
  const error =
    !coverage.size && unreadable.length ? `No coverage data could be read from ${unreadable.join(', ')}.` : undefined;
  return { tests: { ran: false, error }, coverage };
}

async function runTestRunner(runner: TestRunner, ctx: AuditContext): Promise<TestRun> {
  const { tool } = runner;
  const notRun = (error: string): TestRun => ({ tests: { ran: false, error }, coverage: new Map() });
  const report = path.join(ctx.tempDir, `${tool}-report`);
  const coverageDir = path.join(ctx.tempDir, `${tool}-coverage`);
  await fs.mkdir(coverageDir, { recursive: true });
  const attempt = async (dir?: string): Promise<CommandResult | null> => {
    const command = await runner.command(ctx.repoRoot, report, dir);
    return (
      command &&
      runCommand(command.file, command.args, { cwd: ctx.repoRoot, signal: ctx.signal, env: command.env })
    );
  };
  const printed = (result: CommandResult | null, pattern?: RegExp) =>
    !!result && result.code !== 0 && !!pattern?.test(result.stderr + result.stdout);
  const read = (file: string) => fs.readFile(file, 'utf8').catch(() => '');

  let result = await attempt(coverageDir);
  let counts = runner.parseCounts(await read(report));
  // A runner that wrote its report did run, so any match is text from the repo's own tests.
  const noCoverageTool = !counts && printed(result, runner.coverageMissing);
  if (noCoverageTool) {
    result = await attempt();
    counts = runner.parseCounts(await read(report));
  }
  if (!result || (!counts && printed(result, runner.missing))) return notRun(`${tool} is configured but not installed.`);
  if (result.code === null) return notRun(`${tool} could not start: ${describeFailure(result)}`);

  const coverage = runner.parseCoverage(await read(path.join(coverageDir, COVERAGE_FILE)));
  // Having no tests is not a failure.
  const exitCode = result.code === runner.noTestsExitCode ? 0 : result.code;

  let error: string | undefined;
  if (result.error || (exitCode !== 0 && !counts?.failed)) error = `${tool} failed: ${describeFailure(result)}`;
  else if (noCoverageTool) error = `${tool} ran without coverage, because its coverage plugin is not installed.`;
  else if (!counts) error = `${tool} wrote no test report.`;
  else if (!coverage && counts.passed + counts.failed > 0) error = `${tool} produced no coverage data.`;
  return { tests: { ran: true, ...counts, exitCode, error }, coverage: coverage ?? new Map() };
}

function sum(values: Array<number | undefined>): number | undefined {
  const known = values.filter((value) => value !== undefined);
  return known.length ? known.reduce((a, b) => a + b, 0) : undefined;
}

/** Runs the repo's tests. Reads existing reports only when there is no test runner to ask. */
export async function runTests(ctx: AuditContext): Promise<TestRun> {
  const detected = await detectRunners(ctx.repoRoot);
  const runners = detected.filter(
    (runner) => detected.find(({ ecosystem }) => ecosystem === runner.ecosystem) === runner
  );
  if (!runners.length) return readExistingCoverage(ctx.repoRoot);

  const runs: TestRun[] = [];
  for (const runner of runners) runs.push(await runTestRunner(runner, ctx));
  const tests = runs.map((run) => run.tests);
  return {
    tests: {
      ran: tests.some((t) => t.ran),
      passed: sum(tests.map((t) => t.passed)),
      failed: sum(tests.map((t) => t.failed)),
      exitCode: tests.find((t) => t.exitCode)?.exitCode ?? tests.find((t) => t.ran)?.exitCode,
      error: tests.flatMap((t) => t.error ?? []).join('\n') || undefined,
    },
    coverage: new Map(runs.flatMap((run) => [...run.coverage])),
  };
}

/** Uncovered executable lines, joined unless a covered line lies between them. */
export function uncoveredRanges(lines: LineHits): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let open = false;
  for (const [line, hits] of [...lines].sort(([a], [b]) => a - b)) {
    if (hits > 0) open = false;
    else if (open) ranges[ranges.length - 1][1] = line;
    else {
      ranges.push([line, line]);
      open = true;
    }
  }
  return ranges;
}

function measure(
  file: FileCoverage,
  changed: Set<number>
): Omit<AuditFileCoverage, 'filePath' | 'relPath' | 'pct' | 'diffPct'> {
  if (!(file instanceof Map)) {
    return {
      linesTotal: file.total,
      linesCovered: file.covered,
      diffLinesTotal: 0,
      diffLinesCovered: 0,
      uncoveredRanges: [],
    };
  }
  const covered = (entries: Array<[number, number]>) => entries.filter(([, hits]) => hits > 0).length;
  const all = [...file];
  const inDiff = all.filter(([line]) => changed.has(line));
  return {
    linesTotal: all.length,
    linesCovered: covered(all),
    diffLinesTotal: inDiff.length,
    diffLinesCovered: covered(inDiff),
    uncoveredRanges: uncoveredRanges(file),
  };
}

export async function buildFileCoverage(
  repoRoot: string,
  coverage: CoverageData,
  changed: ChangedLines,
  toRelPath: PathMapper
): Promise<AuditFileCoverage[]> {
  const files: AuditFileCoverage[] = [];
  for (const [name, file] of coverage) {
    const relPath = await toRelPath(name);
    if (!relPath) continue;
    const lines = measure(file, changed.get(relPath) ?? new Set());
    files.push({
      filePath: path.join(repoRoot, relPath),
      relPath,
      ...lines,
      pct: percent(lines.linesCovered, lines.linesTotal) ?? 100,
      diffPct: percent(lines.diffLinesCovered, lines.diffLinesTotal),
    });
  }
  return files.sort((a, b) => a.relPath.localeCompare(b.relPath));
}
