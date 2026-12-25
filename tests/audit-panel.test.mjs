import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatUncoveredRanges,
  buildOverviewRows,
  filterDiagnostics,
  groupDiagnosticsByFile,
  buildCoverageRows,
} from '../src/modules/audit/auditViewModel.ts';
import { createHostClient } from '../src/core/hostClient.ts';

function makeEmptyReport(overrides = {}) {
  return {
    ok: true,
    repoRoot: '/repo',
    branch: 'main',
    ranAt: 1_700_000_000_000,
    durationMs: 120,
    status: 'ready',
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
    ...overrides,
  };
}

function makeDiag(overrides = {}) {
  const relPath = overrides.relPath ?? 'src/a.ts';
  return {
    tool: 'eslint',
    filePath: `/repo/${relPath}`,
    relPath,
    line: 10,
    column: 2,
    severity: 'error',
    rule: 'no-unused-vars',
    message: 'unused var',
    inDiff: true,
    ...overrides,
  };
}

function makeCoverage(overrides = {}) {
  const relPath = overrides.relPath ?? 'src/a.ts';
  return {
    filePath: `/repo/${relPath}`,
    relPath,
    linesTotal: 100,
    linesCovered: 50,
    pct: 50,
    diffLinesTotal: 10,
    diffLinesCovered: 5,
    diffPct: 50,
    uncoveredRanges: [[12, 16]],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. src/modules/audit/auditViewModel.ts
// ---------------------------------------------------------------------------

test('formatUncoveredRanges: formats contiguous ranges, single lines, mixed lists, and empty lists', () => {
  assert.equal(formatUncoveredRanges([[42, 58]]), 'L42-58');
  assert.equal(formatUncoveredRanges([[12, 12]]), 'L12');
  assert.equal(
    formatUncoveredRanges([
      [5, 5],
      [12, 18],
      [42, 42],
      [100, 120],
    ]),
    'L5, L12-18, L42, L100-120'
  );
  assert.equal(formatUncoveredRanges([]), '');
});

test('buildOverviewRows: merges changedFiles, diagnostics, and coverage for the same relPath', () => {
  const report = makeEmptyReport({
    repoRoot: '/repo',
    changedFiles: ['src/app.ts'],
    diagnostics: [
      makeDiag({ relPath: 'src/app.ts', severity: 'warning', line: 20, message: 'warn 1' }),
      makeDiag({ relPath: './src/app.ts', severity: 'error', line: 5, message: 'err 1' }),
    ],
    coverage: [
      makeCoverage({
        relPath: 'src/app.ts',
        linesTotal: 40,
        linesCovered: 30,
        pct: 75,
        diffLinesTotal: 8,
        diffLinesCovered: 6,
        diffPct: 75,
      }),
    ],
  });

  const rows = buildOverviewRows(report, 'changed');
  assert.equal(rows.length, 1);

  const [row] = rows;
  assert.equal(row.relPath, 'src/app.ts');
  assert.equal(row.filePath, '/repo/src/app.ts');
  assert.equal(row.changed, true);
  assert.equal(row.errorCount, 1);
  assert.equal(row.warningCount, 1);
  assert.equal(row.diagnostics.length, 2);
  assert.equal(row.diagnostics[0].severity, 'error');
  assert.equal(row.diagnostics[1].severity, 'warning');
  assert.ok(row.coverage);
  assert.equal(row.coverage.diffPct, 75);
  assert.equal(row.isZeroCoveredChanged, false);
});

test('buildOverviewRows: scope "changed" excludes unchanged files and keeps changed / inDiff / diffLinesTotal > 0', () => {
  const report = makeEmptyReport({
    changedFiles: ['src/in-changed-list.ts'],
    diagnostics: [
      // Unchanged file with only non-diff diagnostic
      makeDiag({ relPath: 'src/unchanged.ts', inDiff: false, severity: 'warning' }),
      // Not in changedFiles, but has an inDiff diagnostic
      makeDiag({ relPath: 'src/in-diff-diag.ts', inDiff: true, severity: 'error' }),
    ],
    coverage: [
      // Unchanged file with 0 diff lines
      makeCoverage({
        relPath: 'src/unchanged.ts',
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      // Unchanged file with only coverage and 0 diff lines
      makeCoverage({
        relPath: 'src/unchanged-cov-only.ts',
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      // Not in changedFiles, but has diffLinesTotal > 0
      makeCoverage({
        relPath: 'src/diff-cov-only.ts',
        diffLinesTotal: 4,
        diffLinesCovered: 2,
        diffPct: 50,
      }),
    ],
  });

  const changedRows = buildOverviewRows(report, 'changed');
  const changedRelPaths = changedRows.map((r) => r.relPath).sort();
  assert.deepEqual(changedRelPaths, [
    'src/diff-cov-only.ts',
    'src/in-changed-list.ts',
    'src/in-diff-diag.ts',
  ]);
  for (const row of changedRows) {
    assert.equal(row.changed, true);
  }

  const allRows = buildOverviewRows(report, 'all');
  const allRelPaths = allRows.map((r) => r.relPath).sort();
  assert.deepEqual(allRelPaths, [
    'src/diff-cov-only.ts',
    'src/in-changed-list.ts',
    'src/in-diff-diag.ts',
    'src/unchanged-cov-only.ts',
    'src/unchanged.ts',
  ]);
  const unchangedRow = allRows.find((r) => r.relPath === 'src/unchanged.ts');
  assert.ok(unchangedRow);
  assert.equal(unchangedRow.changed, false);
});

test('buildOverviewRows: sorts by errorCount desc, diffPct asc (0% < 50% < null), warningCount desc, relPath asc', () => {
  const report = makeEmptyReport({
    changedFiles: [
      'src/two-errors.ts',
      'src/one-error-cov50.ts',
      'src/one-error-cov0.ts',
      'src/zero-err-cov0.ts',
      'src/zero-err-cov50.ts',
      'src/zero-err-null-2warn.ts',
      'src/zero-err-null-1warn-b.ts',
      'src/zero-err-null-1warn-a.ts',
    ],
    diagnostics: [
      makeDiag({ relPath: 'src/two-errors.ts', severity: 'error', line: 1 }),
      makeDiag({ relPath: 'src/two-errors.ts', severity: 'error', line: 2 }),
      makeDiag({ relPath: 'src/one-error-cov50.ts', severity: 'error', line: 1 }),
      makeDiag({ relPath: 'src/one-error-cov0.ts', severity: 'error', line: 1 }),
      makeDiag({ relPath: 'src/zero-err-null-2warn.ts', severity: 'warning', line: 1 }),
      makeDiag({ relPath: 'src/zero-err-null-2warn.ts', severity: 'warning', line: 2 }),
      makeDiag({ relPath: 'src/zero-err-null-1warn-b.ts', severity: 'warning', line: 1 }),
      makeDiag({ relPath: 'src/zero-err-null-1warn-a.ts', severity: 'warning', line: 1 }),
    ],
    coverage: [
      makeCoverage({
        relPath: 'src/two-errors.ts',
        diffLinesTotal: 10,
        diffLinesCovered: 10,
        diffPct: 100,
      }),
      makeCoverage({
        relPath: 'src/one-error-cov50.ts',
        diffLinesTotal: 10,
        diffLinesCovered: 5,
        diffPct: 50,
      }),
      makeCoverage({
        relPath: 'src/one-error-cov0.ts',
        diffLinesTotal: 10,
        diffLinesCovered: 0,
        diffPct: 0,
      }),
      makeCoverage({
        relPath: 'src/zero-err-cov0.ts',
        diffLinesTotal: 5,
        diffLinesCovered: 0,
        diffPct: 0,
      }),
      makeCoverage({
        relPath: 'src/zero-err-cov50.ts',
        diffLinesTotal: 10,
        diffLinesCovered: 5,
        diffPct: 50,
      }),
      makeCoverage({
        relPath: 'src/zero-err-null-2warn.ts',
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      makeCoverage({
        relPath: 'src/zero-err-null-1warn-b.ts',
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      // src/zero-err-null-1warn-a.ts has coverage === null
    ],
  });

  const rows = buildOverviewRows(report, 'changed');
  assert.deepEqual(
    rows.map((r) => r.relPath),
    [
      'src/two-errors.ts',
      'src/one-error-cov0.ts',
      'src/one-error-cov50.ts',
      'src/zero-err-cov0.ts',
      'src/zero-err-cov50.ts',
      'src/zero-err-null-2warn.ts',
      'src/zero-err-null-1warn-a.ts',
      'src/zero-err-null-1warn-b.ts',
    ]
  );
});

test('buildOverviewRows: flags isZeroCoveredChanged accurately', () => {
  const report = makeEmptyReport({
    changedFiles: [
      'src/changed-zero-file.ts',
      'src/changed-zero-diff.ts',
      'src/changed-partial.ts',
      'src/changed-no-cov.ts',
      'src/changed-empty-lines.ts',
    ],
    coverage: [
      // Changed file with 0% total coverage
      makeCoverage({
        relPath: 'src/changed-zero-file.ts',
        linesTotal: 20,
        linesCovered: 0,
        pct: 0,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      // Changed file with partial file coverage, but 0% diff coverage
      makeCoverage({
        relPath: 'src/changed-zero-diff.ts',
        linesTotal: 20,
        linesCovered: 15,
        pct: 75,
        diffLinesTotal: 5,
        diffLinesCovered: 0,
        diffPct: 0,
      }),
      // Changed file with partial coverage on both file and diff
      makeCoverage({
        relPath: 'src/changed-partial.ts',
        linesTotal: 20,
        linesCovered: 10,
        pct: 50,
        diffLinesTotal: 4,
        diffLinesCovered: 2,
        diffPct: 50,
      }),
      // Changed file with 0 measurable lines
      makeCoverage({
        relPath: 'src/changed-empty-lines.ts',
        linesTotal: 0,
        linesCovered: 0,
        pct: 0,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      // Unchanged file with 0% file coverage
      makeCoverage({
        relPath: 'src/unchanged-zero.ts',
        linesTotal: 30,
        linesCovered: 0,
        pct: 0,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
    ],
  });

  const rows = buildOverviewRows(report, 'all');
  const byRel = new Map(rows.map((r) => [r.relPath, r]));

  assert.equal(byRel.get('src/changed-zero-file.ts')?.isZeroCoveredChanged, true);
  assert.equal(byRel.get('src/changed-zero-diff.ts')?.isZeroCoveredChanged, true);
  assert.equal(byRel.get('src/changed-partial.ts')?.isZeroCoveredChanged, false);
  assert.equal(byRel.get('src/changed-no-cov.ts')?.isZeroCoveredChanged, false);
  assert.equal(byRel.get('src/changed-empty-lines.ts')?.isZeroCoveredChanged, false);
  assert.equal(byRel.get('src/unchanged-zero.ts')?.isZeroCoveredChanged, false);
});

test('filterDiagnostics: filters by scope, severity, and tool', () => {
  const diagnostics = [
    makeDiag({ relPath: 'src/a.ts', tool: 'eslint', severity: 'error', inDiff: true, message: 'e1' }),
    makeDiag({ relPath: 'src/b.ts', tool: 'eslint', severity: 'warning', inDiff: true, message: 'w1' }),
    makeDiag({ relPath: 'src/c.ts', tool: 'tsc', severity: 'error', inDiff: true, message: 'e2' }),
    makeDiag({ relPath: 'src/d.ts', tool: 'tsc', severity: 'error', inDiff: false, message: 'e3' }),
    makeDiag({ relPath: 'src/e.ts', tool: 'ruff', severity: 'warning', inDiff: false, message: 'w2' }),
  ];

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'all', severity: 'all', tool: 'all' }).map((d) => d.message),
    ['e1', 'w1', 'e2', 'e3', 'w2']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'changed', severity: 'all', tool: 'all' }).map((d) => d.message),
    ['e1', 'w1', 'e2']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'all', severity: 'error', tool: 'all' }).map((d) => d.message),
    ['e1', 'e2', 'e3']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'all', severity: 'warning', tool: 'all' }).map((d) => d.message),
    ['w1', 'w2']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'all', severity: 'all', tool: 'tsc' }).map((d) => d.message),
    ['e2', 'e3']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'changed', severity: 'error', tool: 'tsc' }).map((d) => d.message),
    ['e2']
  );

  assert.deepEqual(
    filterDiagnostics(diagnostics, { scope: 'changed', severity: 'warning', tool: 'ruff' }),
    []
  );
});

test('groupDiagnosticsByFile: groups by relPath and sorts groups by error count desc then relPath asc', () => {
  const diagnostics = [
    makeDiag({ relPath: 'src/z.ts', severity: 'warning', line: 20, message: 'z-warn' }),
    makeDiag({ relPath: 'src/b.ts', severity: 'error', line: 10, message: 'b-err-1' }),
    makeDiag({ relPath: 'src/a.ts', severity: 'warning', line: 5, message: 'a-warn' }),
    makeDiag({ relPath: 'src/c.ts', severity: 'error', line: 30, message: 'c-err-2' }),
    makeDiag({ relPath: 'src/c.ts', severity: 'error', line: 2, message: 'c-err-1' }),
    makeDiag({ relPath: 'src/b.ts', severity: 'warning', line: 1, message: 'b-warn' }),
    makeDiag({ relPath: 'src/a.ts', severity: 'error', line: 12, message: 'a-err-1' }),
  ];

  const groups = groupDiagnosticsByFile(diagnostics);
  assert.deepEqual(
    groups.map((g) => g.relPath),
    ['src/c.ts', 'src/a.ts', 'src/b.ts', 'src/z.ts']
  );

  // Within each group, errors precede warnings and items are ordered by line
  assert.deepEqual(
    groups[0].items.map((d) => d.message),
    ['c-err-1', 'c-err-2']
  );
  assert.deepEqual(
    groups[1].items.map((d) => d.message),
    ['a-err-1', 'a-warn']
  );
  assert.deepEqual(
    groups[2].items.map((d) => d.message),
    ['b-err-1', 'b-warn']
  );
  assert.equal(groups[0].filePath, '/repo/src/c.ts');
});

test('buildCoverageRows: filters by scope and sorts lowest diffPct/pct first with 0%-covered changed files at top', () => {
  const report = makeEmptyReport({
    changedFiles: ['src/changed-0.ts', 'src/changed-40.ts', 'src/changed-no-diff-lines.ts'],
    coverage: [
      makeCoverage({
        relPath: 'src/changed-40.ts',
        pct: 80,
        diffLinesTotal: 10,
        diffLinesCovered: 4,
        diffPct: 40,
      }),
      makeCoverage({
        relPath: 'src/unchanged-0.ts',
        pct: 0,
        linesCovered: 0,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      makeCoverage({
        relPath: 'src/changed-0.ts',
        pct: 50,
        diffLinesTotal: 6,
        diffLinesCovered: 0,
        diffPct: 0,
      }),
      makeCoverage({
        relPath: 'src/changed-no-diff-lines.ts',
        pct: 25,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
      makeCoverage({
        relPath: 'src/unchanged-90.ts',
        pct: 90,
        diffLinesTotal: 0,
        diffLinesCovered: 0,
        diffPct: null,
      }),
    ],
  });

  const changedRows = buildCoverageRows(report, 'changed');
  assert.deepEqual(
    changedRows.map((r) => r.relPath),
    ['src/changed-0.ts', 'src/changed-no-diff-lines.ts', 'src/changed-40.ts']
  );

  const allRows = buildCoverageRows(report, 'all');
  assert.deepEqual(
    allRows.map((r) => r.relPath),
    [
      'src/changed-0.ts',
      'src/unchanged-0.ts',
      'src/changed-no-diff-lines.ts',
      'src/changed-40.ts',
      'src/unchanged-90.ts',
    ]
  );
});

test('view model helpers handle empty report without throwing', () => {
  const empty = makeEmptyReport();

  assert.deepEqual(buildOverviewRows(empty, 'changed'), []);
  assert.deepEqual(buildOverviewRows(empty, 'all'), []);
  assert.deepEqual(buildCoverageRows(empty, 'changed'), []);
  assert.deepEqual(buildCoverageRows(empty, 'all'), []);
  assert.deepEqual(
    filterDiagnostics(empty.diagnostics, { scope: 'changed', severity: 'all', tool: 'all' }),
    []
  );
  assert.deepEqual(groupDiagnosticsByFile(empty.diagnostics), []);
});

// ---------------------------------------------------------------------------
// 2. src/keybindings.ts
// ---------------------------------------------------------------------------

async function loadKeybindingsForPlatform(platform) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const prevWindow = globalThis.window;
  globalThis.window = { jscode: { platform } };
  try {
    return await import(`../src/keybindings.ts?platform=${encodeURIComponent(platform)}`);
  } finally {
    if (hadWindow) {
      globalThis.window = prevWindow;
    } else {
      delete globalThis.window;
    }
  }
}

test('keybindings: toggleAudit defaults, registration, and customization on macOS and non-macOS', async () => {
  for (const platform of ['darwin', 'win32']) {
    const kb = await loadKeybindingsForPlatform(platform);

    assert.equal(kb.IS_MAC, platform === 'darwin');
    assert.equal(kb.DEFAULT_KEYBINDINGS.toggleAudit, 'Mod+Shift+A');
    assert.ok(kb.APP_ACTIONS.includes('toggleAudit'));

    const meta = kb.KEY_ACTIONS.find((item) => item.action === 'toggleAudit');
    assert.ok(meta, `KEY_ACTIONS should contain toggleAudit on ${platform}`);
    assert.equal(meta.group, 'Workspace');

    const defaultResolved = kb.resolveKeybindings();
    assert.equal(defaultResolved.toggleAudit, 'Mod+Shift+A');

    const customResolved = kb.resolveKeybindings({ toggleAudit: 'Mod+Alt+A' });
    assert.equal(customResolved.toggleAudit, 'Mod+Alt+A');
  }
});

// ---------------------------------------------------------------------------
// 3. src/core/hostClient.ts
// ---------------------------------------------------------------------------

test('createHostClient: audit methods degrade gracefully when preload bridge omits them', async () => {
  const minimalBridge = {
    platform: 'darwin',
    backdrop: 'vibrancy',
  };
  const host = createHostClient(minimalBridge);

  const detected = await host.audit.detect('/repo');
  assert.equal(detected.ok, false);
  assert.deepEqual(detected.linters, []);
  assert.deepEqual(detected.coverageTools, []);
  assert.deepEqual(detected.existingCoverageFiles, []);
  assert.equal(typeof detected.error, 'string');
  assert.ok(detected.error.length > 0);

  const report = await host.audit.run({ cwd: '/repo', runTests: true });
  assert.equal(report.ok, false);
  assert.equal(report.repoRoot, '/repo');
  assert.equal(typeof report.error, 'string');
  assert.ok(report.error.length > 0);
  assert.deepEqual(report.diagnostics, []);
  assert.deepEqual(report.coverage, []);
  assert.deepEqual(report.changedFiles, []);

  const cancelResult = await host.audit.cancel('/repo');
  assert.equal(cancelResult, undefined);

  const cached = await host.audit.getCached('/repo');
  assert.equal(cached, null);

  const unsub = host.audit.onProgress(() => {});
  assert.equal(typeof unsub, 'function');
  assert.doesNotThrow(() => unsub());
});

test('createHostClient: audit methods pass through when preload bridge implements them', async () => {
  const calls = {
    detect: [],
    run: [],
    cancel: [],
    getCached: [],
    unsubscribed: 0,
  };
  const listeners = new Set();

  const expectedDetect = {
    ok: true,
    repoRoot: '/repo',
    branch: 'feat/audit',
    linters: ['eslint', 'tsc'],
    coverageTools: ['vitest'],
    existingCoverageFiles: ['coverage/lcov.info'],
  };
  const expectedReport = makeEmptyReport({
    repoRoot: '/repo',
    branch: 'feat/audit',
    status: 'ready',
  });

  const bridge = {
    platform: 'darwin',
    backdrop: 'vibrancy',
    detectAudit: async (cwd) => {
      calls.detect.push(cwd);
      return expectedDetect;
    },
    runAudit: async (opts) => {
      calls.run.push(opts);
      return expectedReport;
    },
    cancelAudit: async (repoRoot) => {
      calls.cancel.push(repoRoot);
    },
    getCachedAudit: async (cwd) => {
      calls.getCached.push(cwd);
      return expectedReport;
    },
    onAuditProgress: (cb) => {
      listeners.add(cb);
      return () => {
        calls.unsubscribed += 1;
        listeners.delete(cb);
      };
    },
  };

  const host = createHostClient(bridge);

  const detected = await host.audit.detect('/repo');
  assert.deepEqual(detected, expectedDetect);
  assert.deepEqual(calls.detect, ['/repo']);

  const runOpts = { cwd: '/repo', baseRef: 'main', runTests: true, runLinters: true };
  const ran = await host.audit.run(runOpts);
  assert.deepEqual(ran, expectedReport);
  assert.deepEqual(calls.run, [runOpts]);

  await host.audit.cancel('/repo');
  assert.deepEqual(calls.cancel, ['/repo']);

  const cached = await host.audit.getCached('/repo');
  assert.deepEqual(cached, expectedReport);
  assert.deepEqual(calls.getCached, ['/repo']);

  const received = [];
  const unsub = host.audit.onProgress((ev) => received.push(ev));
  const event = { repoRoot: '/repo', stage: 'linters', message: 'Running eslint...' };
  for (const cb of listeners) cb(event);
  assert.deepEqual(received, [event]);

  unsub();
  assert.equal(calls.unsubscribed, 1);
  assert.equal(listeners.size, 0);
});
