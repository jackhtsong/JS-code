import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { parseUnifiedDiffLines, getGitDiffLines } from '../dist-electron/audit/gitDiffLines.js';
import {
  parseEslintJson,
  parseBiomeJson,
  parseTscOutput,
  parseRuffJson,
} from '../dist-electron/audit/linters.js';
import {
  parseLcov,
  parseIstanbulFinalJson,
  parseIstanbulSummaryJson,
  parsePytestCovJson,
  mergeLineRanges,
  computeCoverageReport,
} from '../dist-electron/audit/coverage.js';
import { computeAuditStatus, AuditService } from '../dist-electron/audit/auditService.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout;
}

async function createTempDir(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function createTempGitRepo(t, files) {
  const repoDir = await createTempDir(t, 'jscode-audit-repo-');
  await runGit(repoDir, ['init']);
  await runGit(repoDir, ['config', 'user.name', 'Test User']);
  await runGit(repoDir, ['config', 'user.email', 'test@example.com']);

  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }

  await runGit(repoDir, ['add', '.']);
  await runGit(repoDir, ['-c', 'commit.gpgsign=false', 'commit', '-m', 'initial commit']);
  return repoDir;
}

// ---------------------------------------------------------------------------
// 1. parseUnifiedDiffLines
// ---------------------------------------------------------------------------

test('parseUnifiedDiffLines: parses multi-file hunks, single-line hunks, deletions-only, renames, and /dev/null', () => {
  const diff = [
    'diff --git a/src/alpha.ts b/src/alpha.ts',
    'index 1111111..2222222 100644',
    '--- a/src/alpha.ts',
    '+++ b/src/alpha.ts',
    '@@ -3,0 +4,2 @@',
    '+const a = 1;',
    '+const b = 2;',
    '@@ -10 +12 @@',
    '-old()',
    '+new()',
    '@@ -20,3 +22,0 @@',
    '-removed1()',
    '-removed2()',
    '-removed3()',
    'diff --git a/src/oldName.ts b/src/newName.ts',
    'similarity index 85%',
    'rename from src/oldName.ts',
    'rename to src/newName.ts',
    '--- a/src/oldName.ts',
    '+++ b/src/newName.ts',
    '@@ -1,1 +1,2 @@',
    '-export const x = 1;',
    '+export const x = 2;',
    '+export const y = 3;',
    'diff --git a/src/deleted.ts b/src/deleted.ts',
    'deleted file mode 100644',
    'index 3333333..0000000',
    '--- a/src/deleted.ts',
    '+++ /dev/null',
    '@@ -1,4 +0,0 @@',
    '-line 1',
    '-line 2',
    '-line 3',
    '-line 4',
    'diff --git a/src/onlyDeletedLines.ts b/src/onlyDeletedLines.ts',
    '--- a/src/onlyDeletedLines.ts',
    '+++ b/src/onlyDeletedLines.ts',
    '@@ -5,2 +4,0 @@',
    '-bye 1',
    '-bye 2',
  ].join('\n');

  const map = parseUnifiedDiffLines(diff);

  assert.deepEqual([...(map.get('src/alpha.ts') ?? [])].sort((a, b) => a - b), [4, 5, 12]);
  assert.deepEqual([...(map.get('src/newName.ts') ?? [])].sort((a, b) => a - b), [1, 2]);
  assert.equal(map.has('src/oldName.ts'), false);
  assert.equal(map.has('src/deleted.ts'), false);
  assert.equal(map.has('/dev/null'), false);
  assert.equal(map.has('src/onlyDeletedLines.ts'), false);
});

test('parseUnifiedDiffLines: handles quoted paths with spaces and empty input', () => {
  assert.equal(parseUnifiedDiffLines('').size, 0);

  const quotedDiff = [
    'diff --git "a/dir/my file.ts" "b/dir/my file.ts"',
    '--- "a/dir/my file.ts"',
    '+++ "b/dir/my file.ts"',
    '@@ -1,0 +10 @@',
    '+export const spaced = true;',
  ].join('\n');

  const map = parseUnifiedDiffLines(quotedDiff);
  assert.deepEqual([...(map.get('dir/my file.ts') ?? [])], [10]);
});

// ---------------------------------------------------------------------------
// 2. getGitDiffLines
// ---------------------------------------------------------------------------

test('getGitDiffLines: clean repo, modified file, untracked text/binary/empty files, and invalid baseRef', async (t) => {
  const repoDir = await createTempGitRepo(t, {
    'src/app.ts': ['line 1', 'line 2', 'line 3', 'line 4'].join('\n') + '\n',
    'src/untouched.ts': 'export const ok = true;\n',
  });

  // Clean working tree
  const clean = await getGitDiffLines(repoDir);
  assert.equal(clean.ok, true);
  assert.ok(clean.repoRoot);
  assert.equal(typeof clean.branch, 'string');
  assert.deepEqual(clean.changedFiles, []);
  assert.equal(clean.changedLines.size, 0);

  // Modify tracked file (replace line 2 and append line 5)
  await fs.writeFile(
    path.join(repoDir, 'src/app.ts'),
    ['line 1', 'line 2 modified', 'line 3', 'line 4', 'line 5 added'].join('\n') + '\n',
    'utf8'
  );

  // Add untracked text file, untracked empty file, and untracked binary file
  await fs.writeFile(
    path.join(repoDir, 'src/newFile.ts'),
    'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    'utf8'
  );
  await fs.writeFile(path.join(repoDir, 'src/empty.txt'), '', 'utf8');
  await fs.mkdir(path.join(repoDir, 'assets'), { recursive: true });
  await fs.writeFile(path.join(repoDir, 'assets/blob.bin'), Buffer.from([0x89, 0x50, 0x00, 0x47]));

  const dirty = await getGitDiffLines(repoDir);
  assert.equal(dirty.ok, true);
  assert.ok(dirty.changedFiles.includes('src/app.ts'));
  assert.ok(dirty.changedFiles.includes('src/newFile.ts'));
  assert.ok(dirty.changedFiles.includes('src/empty.txt'));
  assert.ok(dirty.changedFiles.includes('assets/blob.bin'));
  assert.equal(dirty.changedFiles.includes('src/untouched.ts'), false);

  assert.deepEqual(
    [...(dirty.changedLines.get('src/app.ts') ?? [])].sort((a, b) => a - b),
    [2, 5]
  );
  assert.deepEqual(
    [...(dirty.changedLines.get('src/newFile.ts') ?? [])].sort((a, b) => a - b),
    [1, 2, 3]
  );
  assert.equal(dirty.changedLines.has('src/empty.txt'), false);
  assert.equal(dirty.changedLines.has('assets/blob.bin'), false);

  // Invalid baseRef fails gracefully
  const badRef = await getGitDiffLines(repoDir, 'nonexistent-ref-does-not-exist');
  assert.equal(badRef.ok, false);
  assert.ok(badRef.error);
});

test('getGitDiffLines: returns ok: false on a non-git directory', async (t) => {
  const nonGitDir = await createTempDir(t, 'jscode-nongit-');
  const result = await getGitDiffLines(nonGitDir);
  assert.equal(result.ok, false);
  assert.deepEqual(result.changedFiles, []);
  assert.equal(result.changedLines.size, 0);
  assert.ok(result.error);
});

// ---------------------------------------------------------------------------
// 3. Linter parsers
// ---------------------------------------------------------------------------

test('parseEslintJson: parses diagnostics with accurate fields and handles malformed/empty input', () => {
  const repoRoot = '/workspace/project';
  const changedLines = new Map([['src/index.ts', new Set([10])]]);

  const raw = JSON.stringify([
    {
      filePath: '/workspace/project/src/index.ts',
      messages: [
        {
          ruleId: 'no-unused-vars',
          severity: 2,
          message: "'x' is assigned a value but never used.",
          line: 10,
          column: 7,
        },
        {
          ruleId: 'no-console',
          severity: 1,
          message: 'Unexpected console statement.',
          line: 25,
          column: 3,
        },
        {
          ruleId: 'disabled-rule',
          severity: 0,
          message: 'Ignored off rule',
          line: 1,
          column: 1,
        },
      ],
    },
    {
      filePath: 'src/other.ts',
      messages: [
        {
          ruleId: null,
          severity: 'error',
          message: 'Parsing error: Unexpected token',
          line: 4,
          column: 1,
        },
      ],
    },
  ]);

  const diags = parseEslintJson(raw, repoRoot, changedLines);
  assert.equal(diags.length, 3);

  assert.deepEqual(diags[0], {
    tool: 'eslint',
    filePath: path.resolve(repoRoot, 'src/index.ts'),
    relPath: 'src/index.ts',
    line: 10,
    column: 7,
    severity: 'error',
    rule: 'no-unused-vars',
    message: "'x' is assigned a value but never used.",
    inDiff: true,
  });

  assert.equal(diags[1].relPath, 'src/index.ts');
  assert.equal(diags[1].line, 25);
  assert.equal(diags[1].column, 3);
  assert.equal(diags[1].severity, 'warning');
  assert.equal(diags[1].rule, 'no-console');
  assert.equal(diags[1].inDiff, false);

  assert.equal(diags[2].relPath, 'src/other.ts');
  assert.equal(diags[2].severity, 'error');
  assert.equal(diags[2].rule, undefined);
  assert.equal(diags[2].inDiff, false);

  assert.deepEqual(parseEslintJson('', repoRoot, changedLines), []);
  assert.deepEqual(parseEslintJson('   ', repoRoot, changedLines), []);
  assert.deepEqual(parseEslintJson('{not valid json', repoRoot, changedLines), []);
  assert.deepEqual(parseEslintJson('{"notAnArray": true}', repoRoot, changedLines), []);
});

test('parseBiomeJson: parses span/sourceCode and line/column diagnostics, handles malformed/empty input', () => {
  const repoRoot = '/workspace/project';
  const changedLines = new Map([['src/app.ts', new Set([2])]]);
  const sourceCode = 'const a = 1;\nconst b = 2;\n';
  const line2Offset = Buffer.byteLength('const a = 1;\nconst ', 'utf8'); // line 2, col 7

  const raw = JSON.stringify({
    diagnostics: [
      {
        category: 'lint/correctness/noUnusedVariables',
        severity: 'error',
        description: 'This variable b is unused.',
        location: {
          path: { file: 'src/app.ts' },
          span: [line2Offset, line2Offset + 1],
          sourceCode,
        },
      },
      {
        category: 'lint/style/useConst',
        severity: 'warning',
        message: [{ content: 'Use ' }, { content: 'const instead.' }],
        location: {
          path: '/workspace/project/src/utils.ts',
          start: { line: 8, column: 4 },
        },
      },
    ],
  });

  const diags = parseBiomeJson(raw, repoRoot, changedLines);
  assert.equal(diags.length, 2);

  assert.deepEqual(diags[0], {
    tool: 'biome',
    filePath: path.resolve(repoRoot, 'src/app.ts'),
    relPath: 'src/app.ts',
    line: 2,
    column: 7,
    severity: 'error',
    rule: 'lint/correctness/noUnusedVariables',
    message: 'This variable b is unused.',
    inDiff: true,
  });

  assert.deepEqual(diags[1], {
    tool: 'biome',
    filePath: path.resolve(repoRoot, 'src/utils.ts'),
    relPath: 'src/utils.ts',
    line: 8,
    column: 4,
    severity: 'warning',
    rule: 'lint/style/useConst',
    message: 'Use const instead.',
    inDiff: false,
  });

  assert.deepEqual(parseBiomeJson('', repoRoot, changedLines), []);
  assert.deepEqual(parseBiomeJson('{{{broken', repoRoot, changedLines), []);
  assert.deepEqual(parseBiomeJson('null', repoRoot, changedLines), []);
});

test('parseTscOutput: parses paren and colon formats, marks inDiff, and handles empty/garbage input', () => {
  const repoRoot = '/workspace/project';
  const changedLines = new Map([['src/main.ts', new Set([14])]]);

  const raw = [
    "src/main.ts(14,5): error TS2322: Type 'string' is not assignable to type 'number'.",
    "/workspace/project/src/helper.ts:9:12 - warning TS6133: 'unused' is declared but its value is never read.",
    'Found 2 errors in 2 files.',
  ].join('\n');

  const diags = parseTscOutput(raw, repoRoot, changedLines);
  assert.equal(diags.length, 2);

  assert.deepEqual(diags[0], {
    tool: 'tsc',
    filePath: path.resolve(repoRoot, 'src/main.ts'),
    relPath: 'src/main.ts',
    line: 14,
    column: 5,
    severity: 'error',
    rule: 'TS2322',
    message: "Type 'string' is not assignable to type 'number'.",
    inDiff: true,
  });

  assert.deepEqual(diags[1], {
    tool: 'tsc',
    filePath: path.resolve(repoRoot, 'src/helper.ts'),
    relPath: 'src/helper.ts',
    line: 9,
    column: 12,
    severity: 'warning',
    rule: 'TS6133',
    message: "'unused' is declared but its value is never read.",
    inDiff: false,
  });

  assert.deepEqual(parseTscOutput('', repoRoot, changedLines), []);
  assert.deepEqual(parseTscOutput('random compiler noise\nno diagnostics here', repoRoot, changedLines), []);
});

test('parseRuffJson: parses diagnostics with accurate fields and handles malformed/empty input', () => {
  const repoRoot = '/workspace/pyproj';
  const changedLines = new Map([['pkg/service.py', new Set([5])]]);

  const raw = JSON.stringify([
    {
      code: 'F401',
      message: '`os` imported but unused',
      filename: '/workspace/pyproj/pkg/service.py',
      location: { row: 5, column: 8 },
    },
    {
      code: 'E501',
      message: 'Line too long (120 > 88)',
      filename: 'pkg/service.py',
      location: { row: 30, column: 89 },
      severity: 'warning',
    },
  ]);

  const diags = parseRuffJson(raw, repoRoot, changedLines);
  assert.equal(diags.length, 2);

  assert.deepEqual(diags[0], {
    tool: 'ruff',
    filePath: path.resolve(repoRoot, 'pkg/service.py'),
    relPath: 'pkg/service.py',
    line: 5,
    column: 8,
    severity: 'error',
    rule: 'F401',
    message: '`os` imported but unused',
    inDiff: true,
  });

  assert.equal(diags[1].relPath, 'pkg/service.py');
  assert.equal(diags[1].line, 30);
  assert.equal(diags[1].column, 89);
  assert.equal(diags[1].severity, 'warning');
  assert.equal(diags[1].rule, 'E501');
  assert.equal(diags[1].inDiff, false);

  assert.deepEqual(parseRuffJson('', repoRoot, changedLines), []);
  assert.deepEqual(parseRuffJson('[broken json', repoRoot, changedLines), []);
  assert.deepEqual(parseRuffJson('{"not": "array"}', repoRoot, changedLines), []);
});

// ---------------------------------------------------------------------------
// 4. Coverage parsers
// ---------------------------------------------------------------------------

test('parseLcov: parses valid records, sums duplicate DA entries, and handles empty/malformed input', () => {
  const repoRoot = '/workspace/project';
  const lcov = [
    'TN:',
    'SF:/workspace/project/src/a.ts',
    'DA:1,2',
    'DA:2,0',
    'DA:1,3',
    'DA:bad,line',
    'end_of_record',
    'SF:src/b.ts',
    'DA:10,1',
    'end_of_record',
  ].join('\n');

  const parsed = parseLcov(lcov, repoRoot);
  assert.equal(parsed.size, 2);
  assert.equal(parsed.get('src/a.ts')?.get(1), 5);
  assert.equal(parsed.get('src/a.ts')?.get(2), 0);
  assert.equal(parsed.get('src/b.ts')?.get(10), 1);

  assert.equal(parseLcov('', repoRoot).size, 0);
  assert.equal(parseLcov('DA:1,5\nnot valid lcov', repoRoot).size, 0);
});

test('parseIstanbulFinalJson: parses statementMap + s and l maps, handles empty/malformed input', () => {
  const repoRoot = '/workspace/project';
  const raw = JSON.stringify({
    '/workspace/project/src/calc.ts': {
      path: '/workspace/project/src/calc.ts',
      statementMap: {
        '0': { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        '1': { start: { line: 1, column: 12 }, end: { line: 1, column: 20 } },
        '2': { start: { line: 2, column: 0 }, end: { line: 2, column: 10 } },
      },
      s: { '0': 0, '1': 4, '2': 0 },
      l: { '3': 2 },
    },
  });

  const parsed = parseIstanbulFinalJson(raw, repoRoot);
  assert.equal(parsed.size, 1);
  const hits = parsed.get('src/calc.ts');
  assert.ok(hits);
  assert.equal(hits.get(1), 4);
  assert.equal(hits.get(2), 0);
  assert.equal(hits.get(3), 2);

  assert.equal(parseIstanbulFinalJson('', repoRoot).size, 0);
  assert.equal(parseIstanbulFinalJson('{bad json', repoRoot).size, 0);
  assert.equal(parseIstanbulFinalJson('[]', repoRoot).size, 0);
});

test('parseIstanbulSummaryJson: parses summary entries, skips total, and handles empty/malformed input', () => {
  const repoRoot = '/workspace/project';
  const raw = JSON.stringify({
    total: { lines: { total: 20, covered: 15, pct: 75 } },
    '/workspace/project/src/z.ts': { lines: { total: 10, covered: 10, pct: 100 } },
    'src/a.ts': { lines: { total: 10, covered: 5, pct: 50 } },
  });

  const files = parseIstanbulSummaryJson(raw, repoRoot);
  assert.equal(files.length, 2);
  assert.equal(files[0].relPath, 'src/a.ts');
  assert.equal(files[0].linesTotal, 10);
  assert.equal(files[0].linesCovered, 5);
  assert.equal(files[0].pct, 50);
  assert.equal(files[0].diffLinesTotal, 0);
  assert.equal(files[0].diffPct, null);
  assert.deepEqual(files[0].uncoveredRanges, []);

  assert.equal(files[1].relPath, 'src/z.ts');
  assert.equal(files[1].pct, 100);

  assert.deepEqual(parseIstanbulSummaryJson('', repoRoot), []);
  assert.deepEqual(parseIstanbulSummaryJson('{invalid', repoRoot), []);
  assert.deepEqual(parseIstanbulSummaryJson('[]', repoRoot), []);
});

test('parsePytestCovJson: parses executed and missing lines, handles empty/malformed input', () => {
  const repoRoot = '/workspace/pyproj';
  const raw = JSON.stringify({
    files: {
      'pkg/core.py': {
        executed_lines: [1, 2, 5],
        missing_lines: [3, 4],
      },
    },
  });

  const parsed = parsePytestCovJson(raw, repoRoot);
  assert.equal(parsed.size, 1);
  const hits = parsed.get('pkg/core.py');
  assert.ok(hits);
  assert.equal(hits.get(1), 1);
  assert.equal(hits.get(2), 1);
  assert.equal(hits.get(3), 0);
  assert.equal(hits.get(4), 0);
  assert.equal(hits.get(5), 1);

  assert.equal(parsePytestCovJson('', repoRoot).size, 0);
  assert.equal(parsePytestCovJson('not json', repoRoot).size, 0);
  assert.equal(parsePytestCovJson('{"no_files": {}}', repoRoot).size, 0);
});

// ---------------------------------------------------------------------------
// 5. mergeLineRanges
// ---------------------------------------------------------------------------

test('mergeLineRanges: merges unsorted duplicates, contiguous spans, isolated singles, and empty array', () => {
  assert.deepEqual(mergeLineRanges([]), []);
  assert.deepEqual(mergeLineRanges([7]), [[7, 7]]);

  const span42To58 = Array.from({ length: 17 }, (_, i) => 42 + i);
  assert.deepEqual(mergeLineRanges(span42To58), [[42, 58]]);

  assert.deepEqual(mergeLineRanges([10, 4, 5, 4, 6, 10, 7, 1, 1, 0, -3, Number.NaN]), [
    [1, 1],
    [4, 7],
    [10, 10],
  ]);
});

// ---------------------------------------------------------------------------
// 6. computeCoverageReport
// ---------------------------------------------------------------------------

test('computeCoverageReport: computes diff intersection, 0% changed file, uncovered ranges, and aggregates', () => {
  const repoRoot = '/workspace/project';

  // File A: lines 1..10. Uncovered: 1 (not in diff), 9, 10 (in diff).
  // Changed lines: 2, 3 (covered), 9, 10 (uncovered) => diff 2/4 = 50%, uncoveredRanges = [[9, 10]]
  const fileAHits = new Map([
    [1, 0],
    [2, 1],
    [3, 2],
    [4, 1],
    [5, 1],
    [6, 1],
    [7, 1],
    [8, 1],
    [9, 0],
    [10, 0],
  ]);

  // File B: 0%-covered changed file (lines 1..3 all 0, all in diff)
  const fileBHits = new Map([
    [1, 0],
    [2, 0],
    [3, 0],
  ]);

  // File C: unchanged file (no diff lines), line 2 uncovered => uncoveredRanges = [[2, 2]]
  const fileCHits = new Map([
    [1, 1],
    [2, 0],
  ]);

  const lineHits = new Map([
    ['src/a.ts', fileAHits],
    ['src/b.ts', fileBHits],
    ['src/c.ts', fileCHits],
  ]);

  const changedLines = new Map([
    ['src/a.ts', new Set([2, 3, 9, 10])],
    ['src/b.ts', new Set([1, 2, 3])],
  ]);

  const report = computeCoverageReport(lineHits, repoRoot, changedLines);
  assert.equal(report.files.length, 3);

  const fileA = report.files.find((f) => f.relPath === 'src/a.ts');
  assert.ok(fileA);
  assert.equal(fileA.linesTotal, 10);
  assert.equal(fileA.linesCovered, 7);
  assert.equal(fileA.pct, 70);
  assert.equal(fileA.diffLinesTotal, 4);
  assert.equal(fileA.diffLinesCovered, 2);
  assert.equal(fileA.diffPct, 50);
  // Uses diff uncovered lines [9, 10], NOT non-diff uncovered line 1
  assert.deepEqual(fileA.uncoveredRanges, [[9, 10]]);

  const fileB = report.files.find((f) => f.relPath === 'src/b.ts');
  assert.ok(fileB);
  assert.equal(fileB.pct, 0);
  assert.equal(fileB.diffLinesTotal, 3);
  assert.equal(fileB.diffLinesCovered, 0);
  assert.equal(fileB.diffPct, 0);
  assert.deepEqual(fileB.uncoveredRanges, [[1, 3]]);

  const fileC = report.files.find((f) => f.relPath === 'src/c.ts');
  assert.ok(fileC);
  assert.equal(fileC.diffLinesTotal, 0);
  assert.equal(fileC.diffPct, null);
  assert.deepEqual(fileC.uncoveredRanges, [[2, 2]]);

  // Overall: (7 + 0 + 1) / (10 + 3 + 2) = 8 / 15 = 53.3%
  assert.equal(report.overallCoveragePct, 53.3);
  // Aggregate diff: (2 + 0) / (4 + 3) = 2 / 7 = 28.6%
  assert.equal(report.diffCoveragePct, 28.6);
});

// ---------------------------------------------------------------------------
// 7. computeAuditStatus
// ---------------------------------------------------------------------------

test('computeAuditStatus: returns blocked, warnings, and ready according to errors, tests, warnings, and diffCoveragePct', () => {
  const cleanSummary = {
    errors: 0,
    warnings: 0,
    overallCoveragePct: 90,
    diffCoveragePct: 85,
  };

  // blocked: errors > 0
  assert.equal(
    computeAuditStatus({ ...cleanSummary, errors: 1 }, { ran: false }),
    'blocked'
  );
  // blocked: tests ran with failed > 0
  assert.equal(
    computeAuditStatus(cleanSummary, { ran: true, passed: 5, failed: 1, exitCode: 0 }),
    'blocked'
  );
  // blocked: tests ran with non-zero exitCode
  assert.equal(
    computeAuditStatus(cleanSummary, { ran: true, exitCode: 2 }),
    'blocked'
  );

  // warnings: warnings > 0
  assert.equal(
    computeAuditStatus({ ...cleanSummary, warnings: 2 }, { ran: true, passed: 5, failed: 0, exitCode: 0 }),
    'warnings'
  );
  // warnings: diffCoveragePct < 80
  assert.equal(
    computeAuditStatus({ ...cleanSummary, diffCoveragePct: 79.9 }, { ran: false }),
    'warnings'
  );
  assert.equal(
    computeAuditStatus({ ...cleanSummary, diffCoveragePct: 0 }, { ran: false }),
    'warnings'
  );

  // ready: clean and diffCoveragePct >= 80 or null
  assert.equal(
    computeAuditStatus({ ...cleanSummary, diffCoveragePct: 80 }, { ran: true, passed: 3, failed: 0, exitCode: 0 }),
    'ready'
  );
  assert.equal(
    computeAuditStatus({ ...cleanSummary, diffCoveragePct: null }, { ran: false }),
    'ready'
  );
});

// ---------------------------------------------------------------------------
// 8. AuditService
// ---------------------------------------------------------------------------

test('AuditService: detect and getCached on non-git directory', async (t) => {
  const nonGitDir = await createTempDir(t, 'jscode-audit-nongit-');
  const service = new AuditService();

  const detection = await service.detect(nonGitDir);
  assert.equal(detection.ok, false);
  assert.deepEqual(detection.linters, []);
  assert.deepEqual(detection.coverageTools, []);
  assert.deepEqual(detection.existingCoverageFiles, []);
  assert.ok(detection.error);

  const cached = await service.getCached(nonGitDir);
  assert.equal(cached, null);

  const failedRun = await service.run({ cwd: nonGitDir, runTests: false, runLinters: false });
  assert.equal(failedRun.ok, false);
  assert.equal(failedRun.status, 'blocked');
  assert.equal(await service.getCached(nonGitDir), null);
});

test('AuditService: run caches report on temp git repo, getCached restores it, and cancel is safe on idle and in-flight runs', async (t) => {
  const repoDir = await createTempGitRepo(t, {
    'src/index.ts': 'export const value = 1;\n',
  });
  await fs.writeFile(path.join(repoDir, 'src/index.ts'), 'export const value = 2;\n', 'utf8');

  const events = [];
  let cancelNextGitStage = false;
  let service;
  service = new AuditService((evt) => {
    events.push(evt);
    if (cancelNextGitStage && evt.stage === 'git') {
      service.cancel(evt.repoRoot);
    }
  });

  // Cancel on an idle/unknown path should not throw
  assert.doesNotThrow(() => service.cancel(repoDir));
  assert.doesNotThrow(() => service.cancel('/nonexistent/idle/path'));

  const report = await service.run({
    cwd: repoDir,
    runTests: false,
    runLinters: false,
  });

  assert.equal(report.ok, true);
  assert.equal(report.status, 'ready');
  assert.deepEqual(report.changedFiles, ['src/index.ts']);
  assert.equal(report.tests.ran, false);
  assert.ok(events.some((e) => e.stage === 'done'));

  // getCached restores the exact report for repoRoot and subdirectories
  const cachedDirect = await service.getCached(report.repoRoot);
  assert.deepEqual(cachedDirect, report);

  const cachedFromSubdir = await service.getCached(path.join(repoDir, 'src'));
  assert.deepEqual(cachedFromSubdir, report);

  // Cancel on idle repo does not corrupt cached report
  service.cancel(report.repoRoot);
  assert.deepEqual(await service.getCached(report.repoRoot), report);

  // Cancel an in-flight run: cancelled run returns ok: false, cached report stays intact
  cancelNextGitStage = true;
  const cancelledReport = await service.run({
    cwd: repoDir,
    runTests: false,
    runLinters: false,
  });

  assert.equal(cancelledReport.ok, false);
  assert.match(cancelledReport.error ?? '', /cancel/i);
  assert.deepEqual(await service.getCached(report.repoRoot), report);
});
