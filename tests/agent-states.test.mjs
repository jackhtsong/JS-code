import test from 'node:test';
import assert from 'node:assert/strict';

import {
  describeAgent,
  describeStep,
  formatWait,
  isRunningAgent,
  steadyDelay,
} from '../src/modules/agents/agentStates.ts';

const agent = (patch) => ({
  kind: 'terminal',
  cliKind: 'claude',
  viewMode: 'terminal',
  status: 'running',
  ...patch,
});
const work = { task: 'fix the login bug', step: { tool: 'Edit', detail: '/repo/src/login.ts' } };
const subagents = [{ id: 's1', name: 'Find callers', step: { tool: 'Grep', detail: 'login(' } }];
const report = (idle, asking, patch) => ({
  idle,
  askingSince: asking ? 1000 : null,
  resumable: true,
  subagents: [],
  ...work,
  ...patch,
});
const chat = (chatTurn) => ({ viewMode: 'chat', chatTurn });

const CASES = [
  ['before its first report', {}, null, '', null],
  ['at work', { chatState: report(false, false) }, 'working', 'Implementing', 'Editing login.ts'],
  ['with an open question', { chatState: report(false, true) }, 'feedback', 'Feedback', 'Editing login.ts'],
  ['done, with no current step', { chatState: report(true, false) }, 'idle', 'Idle', null],
  ['between steps', { chatState: report(false, false, { step: null }) }, 'working', 'Thinking', null],
  ['of agy at work', { cliKind: 'agy', chatState: report(false, false, { step: null }) }, 'working', 'Thinking', null],
  ['of codex at work', { cliKind: 'codex', chatState: report(false, false, { step: { tool: 'apply_patch', detail: '/repo/src/login.ts' } }) }, 'working', 'Implementing', 'Editing login.ts'],
  ['waiting for subagents', { chatState: report(false, false, { step: null, subagents }) }, 'working', 'Delegating', null],
  ['in chat mode before any message', chat(undefined), 'idle', 'Idle', null],
  ['in chat mode during a reply', chat({ replying: true, ...work }), 'working', 'Implementing', 'Editing login.ts'],
  ['in chat mode that waits for permission', chat({ replying: true, asking: true, ...work }), 'feedback', 'Feedback', 'Editing login.ts'],
  ['with a plan to approve', { ...chat({ replying: false, ...work }), teamPlan: {} }, 'feedback', 'Feedback', 'Editing login.ts'],
  ['in chat mode after a reply', chat({ replying: false, ...work }), 'idle', 'Idle', null],
];

for (const [name, patch, state, label, step] of CASES) {
  test(`an agent ${name}`, () => {
    const actual = describeAgent(agent(patch));
    assert.deepEqual([actual.state, actual.label, actual.step], [state, label, step]);
  });
}

test('subagents are listed with their own work, and never under an idle agent', () => {
  const listed = (idle) => describeAgent(agent({ chatState: report(idle, false, { subagents }) })).subagents;
  assert.deepEqual(listed(false), [
    { id: 's1', name: 'Find callers', label: 'Investigating', step: 'Searching for login(' },
  ]);
  assert.deepEqual(listed(true), []);
});

test('each step is labelled with its kind of work', () => {
  const steps = [
    ['Bash', 'cd /repo && npm test', 'Testing'],
    ['Bash', 'npm run typecheck', 'Testing'],
    ['Bash', 'cat tests/login.test.ts', 'Investigating'],
    ['Bash', 'git diff', 'Investigating'],
    ['Bash', 'cat > a.ts <<EOF', 'Implementing'],
    ['Bash', 'npm run build', 'Building'],
    ['Bash', 'git add . && git commit -m x', 'Committing'],
    ['Bash', 'npm install react', 'Running'],
    ['Read', '/a.ts', 'Investigating'],
    ['Write', '/a.ts', 'Implementing'],
    ['apply_patch', '/a.ts', 'Implementing'],
    ['TodoWrite', '{}', 'Planning'],
    ['update_steps', '{}', 'Planning'],
    ['Agent', '{}', 'Delegating'],
    ['invoke_subagent', '{}', 'Delegating'],
    ['mcp__linear__search', '{}', 'Working'],
  ];
  for (const [tool, detail, expected] of steps) {
    const { label } = describeAgent(agent({ chatState: report(false, false, { step: { tool, detail } }) }));
    assert.equal(label, expected, `${tool} ${detail}`);
  }
});

test('only running claude, agy and codex terminals are listed', () => {
  assert.ok(isRunningAgent(agent({ cliKind: 'codex' })));
  assert.ok(!isRunningAgent(agent({ status: 'exited' })));
  assert.ok(!isRunningAgent(agent({ cliKind: 'shell' })));
  assert.ok(!isRunningAgent({ kind: 'editor' }));
});

test('steps read as plain activities', () => {
  const steps = [
    ['Read', '/a/b/App.tsx', 'Reading App.tsx'],
    ['Bash', 'npm test\necho done', 'Running npm test'],
    ['Shell', 'ls', 'Running ls'],
    ['Grep', 'useState', 'Searching for useState'],
    ['WebFetch', 'https://example.com/a', 'Reading https://example.com/a'],
    ['mcp__linear__search_issues', '{"q":"x"}', 'Using linear search_issues'],
    ['TodoWrite', '{"todos":[]}', 'Using TodoWrite'],
    ['Agent', '{"description":"x"}', 'Starting a subagent'],
    ['invoke_subagent', '{"Role":"Researcher"}', 'Starting a subagent'],
    ['apply_patch', '/a/b/App.tsx', 'Editing App.tsx'],
  ];
  for (const [tool, detail, expected] of steps) assert.equal(describeStep({ tool, detail }), expected);
});

test('a step stays long enough to read, and through the short gap to the next one', () => {
  assert.equal(steadyDelay(100, null), 500, 'the next step waits for this one');
  assert.equal(steadyDelay(5000, null), 0);
  assert.equal(steadyDelay(5000, 0), 1200, 'a gap shows only once it lasts');
  assert.equal(steadyDelay(5000, 1200), 0);
  assert.equal(steadyDelay(0, 1000), 600);
});

test('waiting time reads as seconds, then minutes, then hours and minutes', () => {
  assert.equal(formatWait(59_999), '59s');
  assert.equal(formatWait(60_000), '1m');
  assert.equal(formatWait(3_599_999), '59m');
  assert.equal(formatWait(3_900_000), '1h 5m');
  assert.equal(formatWait(-5), '0s');
});
