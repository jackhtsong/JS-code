import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeOpenEditorPayload,
  clampEditorPosition,
} from '../src/modules/editor/editorJump.ts';
import {
  formatAuditPrompt,
  pickTargetAgentTerminal,
  registerAgentHandoff,
} from '../src/modules/audit/agentHandoff.ts';

// ---------------------------------------------------------------------------
// 1. normalizeOpenEditorPayload
// ---------------------------------------------------------------------------

test('normalizeOpenEditorPayload: handles string path and object payloads', () => {
  assert.deepEqual(normalizeOpenEditorPayload('/repo/src/app.ts'), {
    filePath: '/repo/src/app.ts',
  });

  assert.deepEqual(
    normalizeOpenEditorPayload({ filePath: '/repo/src/app.ts', line: 12, column: 5 }),
    { filePath: '/repo/src/app.ts', line: 12, column: 5 }
  );

  assert.deepEqual(normalizeOpenEditorPayload({ filePath: '/repo/src/app.ts', line: 7 }), {
    filePath: '/repo/src/app.ts',
    line: 7,
  });

  assert.deepEqual(
    normalizeOpenEditorPayload({
      filePath: '/repo/src/app.ts',
      line: Number.NaN,
      column: Number.POSITIVE_INFINITY,
    }),
    { filePath: '/repo/src/app.ts' }
  );
});

// ---------------------------------------------------------------------------
// 2. clampEditorPosition
// ---------------------------------------------------------------------------

test('clampEditorPosition: clamps line and column bounds accurately', () => {
  // In-bounds: 1-based column converts to 0-based columnOffset
  assert.deepEqual(clampEditorPosition(50, 80, 12, 5), {
    lineNumber: 12,
    columnOffset: 4,
  });

  // Line <= 0 clamped to 1
  assert.deepEqual(clampEditorPosition(50, 80, 0, 3), {
    lineNumber: 1,
    columnOffset: 2,
  });
  assert.deepEqual(clampEditorPosition(50, 80, -10, 1), {
    lineNumber: 1,
    columnOffset: 0,
  });

  // Line > docLines clamped to docLines
  assert.deepEqual(clampEditorPosition(20, 40, 99, 2), {
    lineNumber: 20,
    columnOffset: 1,
  });

  // Column <= 1 or omitted clamped to 0
  assert.deepEqual(clampEditorPosition(20, 40, 5), {
    lineNumber: 5,
    columnOffset: 0,
  });
  assert.deepEqual(clampEditorPosition(20, 40, 5, 1), {
    lineNumber: 5,
    columnOffset: 0,
  });
  assert.deepEqual(clampEditorPosition(20, 40, 5, 0), {
    lineNumber: 5,
    columnOffset: 0,
  });
  assert.deepEqual(clampEditorPosition(20, 40, 5, -4), {
    lineNumber: 5,
    columnOffset: 0,
  });

  // Column > lineLength + 1 clamped to lineLength
  assert.deepEqual(clampEditorPosition(20, 10, 5, 11), {
    lineNumber: 5,
    columnOffset: 10,
  });
  assert.deepEqual(clampEditorPosition(20, 10, 5, 99), {
    lineNumber: 5,
    columnOffset: 10,
  });

  // Empty line clamps any column to 0
  assert.deepEqual(clampEditorPosition(10, 0, 3, 5), {
    lineNumber: 3,
    columnOffset: 0,
  });
});

// ---------------------------------------------------------------------------
// 3. formatAuditPrompt
// ---------------------------------------------------------------------------

test('formatAuditPrompt: formats clean report with no issues', () => {
  const prompt = formatAuditPrompt({
    repoRoot: '/repo/app',
    branch: 'main',
    status: 'ready',
    tests: { ran: true, passed: 10, failed: 0, exitCode: 0 },
    summary: { errors: 0, warnings: 0, overallCoveragePct: 92, diffCoveragePct: 100 },
    diagnostics: [],
    coverage: [],
  });

  assert.match(prompt, /\/repo\/app \(branch: main\)/);
  assert.match(prompt, /Status: ready/);
  assert.match(prompt, /Diff coverage: 100%/);
  assert.match(prompt, /No failing tests, lint issues, or uncovered changed lines/i);
  assert.doesNotMatch(prompt, /Failing tests:/);
  assert.doesNotMatch(prompt, /Lint diagnostics:/);
  assert.doesNotMatch(prompt, /Uncovered changed lines:/);
});

test('formatAuditPrompt: formats lint-only and coverage-only reports', () => {
  const lintOnly = formatAuditPrompt({
    repoRoot: '/repo/app',
    diagnostics: [
      {
        relPath: 'src/a.ts',
        line: 5,
        column: 2,
        severity: 'warning',
        rule: 'no-console',
        message: 'Unexpected console',
        inDiff: true,
      },
    ],
  });

  assert.match(lintOnly, /Lint diagnostics:/);
  assert.match(lintOnly, /src\/a\.ts:5:2 warning \[no-console\] \(in diff\): Unexpected console/);
  assert.doesNotMatch(lintOnly, /Failing tests:/);
  assert.doesNotMatch(lintOnly, /Uncovered changed lines:/);

  const coverageOnly = formatAuditPrompt({
    repoRoot: '/repo/app',
    summary: { errors: 0, warnings: 0, diffCoveragePct: 50 },
    coverage: [
      {
        relPath: 'src/coveredDiff.ts',
        diffLinesTotal: 4,
        uncoveredRanges: [
          [7, 7],
          [42, 58],
        ],
      },
      {
        relPath: 'src/unchanged.ts',
        diffLinesTotal: 0,
        uncoveredRanges: [[1, 10]],
      },
    ],
  });

  assert.match(coverageOnly, /Uncovered changed lines:/);
  assert.match(coverageOnly, /src\/coveredDiff\.ts: L7, L42-58/);
  assert.doesNotMatch(coverageOnly, /src\/unchanged\.ts/);
  assert.doesNotMatch(coverageOnly, /Lint diagnostics:/);
});

test('formatAuditPrompt: combines failing tests, lint, and coverage, and prioritizes inDiff errors first', () => {
  const prompt = formatAuditPrompt({
    repoRoot: '/repo/app',
    branch: 'feat/audit',
    status: 'blocked',
    tests: {
      ran: true,
      passed: 8,
      failed: 2,
      exitCode: 1,
      error: 'AssertionError: expected 1 to equal 2',
    },
    summary: { errors: 2, warnings: 2, diffCoveragePct: 60 },
    diagnostics: [
      {
        relPath: 'src/warn-out.ts',
        line: 1,
        column: 1,
        severity: 'warning',
        message: 'non-diff warning',
        inDiff: false,
      },
      {
        relPath: 'src/err-out.ts',
        line: 2,
        column: 1,
        severity: 'error',
        message: 'non-diff error',
        inDiff: false,
      },
      {
        relPath: 'src/warn-in.ts',
        line: 3,
        column: 1,
        severity: 'warning',
        message: 'in-diff warning',
        inDiff: true,
      },
      {
        relPath: 'src/err-in.ts',
        line: 4,
        column: 1,
        severity: 'error',
        message: 'in-diff error',
        inDiff: true,
      },
    ],
    coverage: [
      {
        relPath: 'src/err-in.ts',
        diffLinesTotal: 5,
        uncoveredRanges: [[10, 12]],
      },
    ],
  });

  assert.match(prompt, /Failing tests:/);
  assert.match(prompt, /2 failed, 8 passed, exit code 1/);
  assert.match(prompt, /AssertionError: expected 1 to equal 2/);
  assert.match(prompt, /Lint diagnostics:/);
  assert.match(prompt, /Uncovered changed lines:/);

  const idxErrIn = prompt.indexOf('in-diff error');
  const idxErrOut = prompt.indexOf('non-diff error');
  const idxWarnIn = prompt.indexOf('in-diff warning');
  const idxWarnOut = prompt.indexOf('non-diff warning');

  assert.ok(idxErrIn !== -1 && idxErrOut !== -1 && idxWarnIn !== -1 && idxWarnOut !== -1);
  assert.ok(idxErrIn < idxErrOut, 'inDiff errors must appear before non-diff errors');
  assert.ok(idxErrOut < idxWarnIn, 'non-diff errors must appear before inDiff warnings');
  assert.ok(idxWarnIn < idxWarnOut, 'inDiff warnings must appear before non-diff warnings');
});

test('formatAuditPrompt: respects maxChars truncation and reports omitted and total counts', () => {
  const diagnostics = Array.from({ length: 30 }, (_, i) => ({
    relPath: `src/file-${i}.ts`,
    line: i + 1,
    column: 3,
    severity: i < 10 ? 'error' : 'warning',
    rule: `rule-${i}`,
    message: `Diagnostic message number ${i} with extra details for truncation testing.`,
    inDiff: i % 2 === 0,
  }));

  const maxChars = 420;
  const prompt = formatAuditPrompt(
    {
      repoRoot: '/repo/app',
      branch: 'main',
      summary: { errors: 10, warnings: 20, diffCoveragePct: 40 },
      diagnostics,
      coverage: [
        { relPath: 'src/file-0.ts', diffLinesTotal: 5, uncoveredRanges: [[1, 3]] },
      ],
    },
    maxChars
  );

  assert.ok(prompt.length <= maxChars, `Expected length <= ${maxChars}, got ${prompt.length}`);
  assert.match(prompt, /\d+ more items? omitted/);
  assert.match(prompt, /total:.*10 errors.*20 warnings.*1 uncovered file/);

  assert.equal(formatAuditPrompt({ repoRoot: '/repo/app', diagnostics }, 0), '');
});

// ---------------------------------------------------------------------------
// 4. pickTargetAgentTerminal
// ---------------------------------------------------------------------------

test('pickTargetAgentTerminal: prefers focused running agent in active tab and falls back to visible running agent', () => {
  const panes = [
    {
      kind: 'terminal',
      id: 'term-codex',
      tabId: 'tab-1',
      label: 'Codex',
      status: 'running',
      cliKind: 'codex',
      viewMode: 'terminal',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'term-claude',
      tabId: 'tab-1',
      label: 'Claude',
      status: 'running',
      cliKind: 'claude',
      viewMode: 'terminal',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'term-agy',
      tabId: 'tab-2',
      label: 'Agy (other tab)',
      status: 'running',
      cliKind: 'agy',
      viewMode: 'terminal',
      minimized: false,
    },
  ];

  // Prefers focused running agent in active tab even when another agent is earlier
  const focusedPick = pickTargetAgentTerminal(panes, 'tab-1', 'term-claude');
  assert.equal(focusedPick?.id, 'term-claude');

  // Supports agy when active tab matches
  const agyPick = pickTargetAgentTerminal(panes, 'tab-2', 'term-agy');
  assert.equal(agyPick?.id, 'term-agy');

  // Falls back to first visible running agent in active tab when focusedId is null or in another tab
  assert.equal(pickTargetAgentTerminal(panes, 'tab-1', null)?.id, 'term-codex');
  assert.equal(pickTargetAgentTerminal(panes, 'tab-1', 'term-agy')?.id, 'term-codex');
});

test('pickTargetAgentTerminal: ignores shell, custom, exited, minimized, chat-mode, non-terminal, and other-tab panes', () => {
  const ineligiblePanes = [
    {
      kind: 'terminal',
      id: 'p-shell',
      tabId: 'tab-1',
      label: 'zsh',
      status: 'running',
      cliKind: 'shell',
      viewMode: 'terminal',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'p-custom',
      tabId: 'tab-1',
      label: 'Custom',
      status: 'running',
      cliKind: 'custom',
      viewMode: 'terminal',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'p-exited',
      tabId: 'tab-1',
      label: 'Claude exited',
      status: 'exited',
      cliKind: 'claude',
      viewMode: 'terminal',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'p-minimized',
      tabId: 'tab-1',
      label: 'Claude minimized',
      status: 'running',
      cliKind: 'claude',
      viewMode: 'terminal',
      minimized: true,
    },
    {
      kind: 'terminal',
      id: 'p-chat',
      tabId: 'tab-1',
      label: 'Claude chat',
      status: 'running',
      cliKind: 'claude',
      viewMode: 'chat',
      minimized: false,
    },
    {
      kind: 'editor',
      id: 'p-editor',
      tabId: 'tab-1',
      label: 'app.ts',
      minimized: false,
    },
    {
      kind: 'terminal',
      id: 'p-other-tab',
      tabId: 'tab-2',
      label: 'Codex other tab',
      status: 'running',
      cliKind: 'codex',
      viewMode: 'terminal',
      minimized: false,
    },
  ];

  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', null), null);
  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', 'p-shell'), null);
  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', 'p-custom'), null);
  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', 'p-exited'), null);
  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', 'p-chat'), null);
  assert.equal(pickTargetAgentTerminal(ineligiblePanes, 'tab-1', 'p-other-tab'), null);
});

// ---------------------------------------------------------------------------
// 5. registerAgentHandoff
// ---------------------------------------------------------------------------

function createHandoffHarness(initialPanes, activeTabId = 'tab-1', focusedId = null) {
  const commandMap = new Map();
  const clipboardWrites = [];
  const ptyWrites = [];
  const focusedCalls = [];

  const api = {
    commands: {
      register(id, handler) {
        commandMap.set(id, handler);
        return () => {
          if (commandMap.get(id) === handler) {
            commandMap.delete(id);
          }
        };
      },
    },
    host: {
      clipboard: {
        async write(text) {
          clipboardWrites.push(text);
        },
      },
      pty: {
        write(id, data) {
          ptyWrites.push({ id, data });
        },
      },
    },
  };

  const ws = {
    panesRef: { current: initialPanes },
    activeTabIdRef: { current: activeTabId },
    focusedIdRef: { current: focusedId },
    focusExistingPane(paneId) {
      focusedCalls.push(paneId);
    },
  };

  return { api, ws, commandMap, clipboardWrites, ptyWrites, focusedCalls };
}

test('registerAgentHandoff: formats, copies, sends to running agent terminal, falls back to clipboard, and cleans up', async () => {
  const sampleReport = {
    repoRoot: '/repo/demo',
    branch: 'main',
    diagnostics: [
      {
        relPath: 'src/index.ts',
        line: 3,
        column: 1,
        severity: 'error',
        rule: 'TS2322',
        message: 'Type mismatch',
        inDiff: true,
      },
    ],
  };

  const agentPane = {
    kind: 'terminal',
    id: 'term-1',
    tabId: 'tab-1',
    label: 'Claude #1',
    status: 'running',
    cliKind: 'claude',
    viewMode: 'terminal',
    minimized: false,
  };

  const harness = createHandoffHarness([agentPane], 'tab-1', 'term-1');
  const dispose = registerAgentHandoff(harness.api, harness.ws);

  assert.ok(harness.commandMap.has('audit:formatPrompt'));
  assert.ok(harness.commandMap.has('audit:copyPrompt'));
  assert.ok(harness.commandMap.has('audit:sendToAgent'));

  // audit:formatPrompt
  const formatted = harness.commandMap.get('audit:formatPrompt')(sampleReport);
  assert.equal(formatted, formatAuditPrompt(sampleReport));

  // audit:copyPrompt
  const copyRes = await harness.commandMap.get('audit:copyPrompt')(sampleReport);
  assert.equal(copyRes, true);
  assert.deepEqual(harness.clipboardWrites, [formatted]);

  // audit:sendToAgent -> delivers to running agent PTY and focuses it
  harness.clipboardWrites.length = 0;
  const sendToTerm = await harness.commandMap.get('audit:sendToAgent')(sampleReport);
  assert.deepEqual(sendToTerm, { delivered: 'terminal', targetLabel: 'Claude #1' });
  assert.deepEqual(harness.ptyWrites, [{ id: 'term-1', data: formatted }]);
  assert.deepEqual(harness.focusedCalls, ['term-1']);
  assert.deepEqual(harness.clipboardWrites, []);

  // audit:sendToAgent -> falls back to clipboard when only plain shell exists
  harness.ptyWrites.length = 0;
  harness.focusedCalls.length = 0;
  harness.ws.panesRef.current = [
    {
      kind: 'terminal',
      id: 'shell-1',
      tabId: 'tab-1',
      label: 'zsh',
      status: 'running',
      cliKind: 'shell',
      viewMode: 'terminal',
      minimized: false,
    },
  ];
  harness.ws.focusedIdRef.current = 'shell-1';

  const sendShellFallback = await harness.commandMap.get('audit:sendToAgent')(sampleReport);
  assert.deepEqual(sendShellFallback, { delivered: 'clipboard' });
  assert.deepEqual(harness.ptyWrites, []);
  assert.deepEqual(harness.focusedCalls, []);
  assert.deepEqual(harness.clipboardWrites, [formatted]);

  // audit:sendToAgent -> falls back to clipboard when no terminals exist
  harness.clipboardWrites.length = 0;
  harness.ws.panesRef.current = [];
  harness.ws.focusedIdRef.current = null;

  const sendEmptyFallback = await harness.commandMap.get('audit:sendToAgent')(sampleReport);
  assert.deepEqual(sendEmptyFallback, { delivered: 'clipboard' });
  assert.deepEqual(harness.clipboardWrites, [formatted]);

  // Cleanup unregisters all commands
  dispose();
  assert.equal(harness.commandMap.size, 0);
});
