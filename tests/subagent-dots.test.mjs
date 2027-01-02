import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_COLORS, nextAgentColor } from '../src/modules/agents/agentColors.ts';
import { ownStep, runningSubagents } from '../src/modules/chat/subagents.ts';
import { collapsedActivity, dotsOnRow, subagentDots } from '../src/modules/sidebar/subagentDots.ts';

const tool = (toolId, name, patch) => ({ toolId, name, inputSummary: toolId, done: false, ...patch });

test('running subagents have their latest step and place, apart from the step of their agent', () => {
  const tools = [
    tool('a', 'Agent'),
    tool('b', 'Agent', { done: true }),
    tool('c', 'Agent', { done: true, background: true }),
    tool('d', 'Agent', { done: true, background: false }),
    tool('e', 'Bash'),
    tool('f', 'Read', { parentToolId: 'a', path: 'src/x.ts', done: true }),
    tool('g', 'Bash', { parentToolId: 'a' }),
  ];
  assert.deepEqual(runningSubagents(tools), [
    { id: 'a', name: 'a', step: { tool: 'Bash', detail: 'g' }, path: 'src/x.ts' },
    { id: 'c', name: 'c', step: null },
  ]);
  assert.equal(ownStep(tools).toolId, 'e');
});

const session = (patch) => ({ id: 's', status: 'running', viewMode: 'chat', cwd: '/r/app', color: 'red', ...patch });
const placeOf = (path) =>
  subagentDots([session({ chatTurn: { subagents: [{ id: '1', name: 'n', step: null, path }] } })], ['/r'])[0].path;

test('a subagent is where it last was, or with its agent', () => {
  assert.equal(placeOf('/r/lib/x.ts'), '/r/lib/x.ts');
  assert.equal(placeOf('../lib/./x.ts'), '/r/lib/x.ts');
  assert.equal(placeOf('/elsewhere/x.ts'), '/r/app');
  assert.equal(placeOf('/rest/x.ts'), '/r/app');
  assert.equal(placeOf(undefined), '/r/app');
});

test('idle and exited agents have no dots', () => {
  const subagents = [{ id: '1', name: 'n', step: null }];
  const terminal = (idle) => session({ viewMode: 'terminal', chatState: { idle, subagents } });
  assert.equal(subagentDots([terminal(false)], ['/r']).length, 1);
  assert.equal(subagentDots([terminal(true)], ['/r']).length, 0);
  assert.equal(subagentDots([session({ status: 'exited', chatTurn: { subagents } })], ['/r']).length, 0);
});

test('a visible file takes its dots off the parent folder', () => {
  const dots = [{ path: '/r/src/ui/x.ts' }];
  assert.equal(dotsOnRow(dots, '/r/src/ui', ['/r/src/ui/x.ts']).length, 0);
  assert.equal(dotsOnRow(dots, '/r', null).length, 1);
  assert.equal(dotsOnRow(dots, '/r', ['/r/src']).length, 0);
  assert.equal(dotsOnRow(dots, '/r', ['/r/s']).length, 1);
  assert.equal(dotsOnRow(dots, '/r/src', null).length, 1);
});

test('agents get different colors until all are taken', () => {
  const [first, second, third] = AGENT_COLORS;
  assert.equal(nextAgentColor(undefined, []), first);
  assert.equal(nextAgentColor(first, []), second);
  assert.equal(nextAgentColor(first, [second]), third);
  assert.equal(nextAgentColor(AGENT_COLORS.at(-1), AGENT_COLORS), first);
});

test('collapsed repository puts both dots on the active file under src', () => {
  const workers = ['a', 'b'].map(id => ({ id, path: '/repo/src/main.ts' }));
  const files = new Set(['/repo/src/main.ts']);
  const rows = collapsedActivity('/repo', workers, files);
  assert.deepEqual(rows.map(r => [r.path, r.depth, r.isDirectory, r.dots.length]), [
    ['/repo', 0, true, 0],
    ['/repo/src', 1, true, 0],
    ['/repo/src/main.ts', 2, false, 2],
  ]);
  assert.equal(collapsedActivity('/repo', [], files).length, 1);
  assert.deepEqual(collapsedActivity('/repo/src', workers, files)[1].dots, workers);
});

test('activity branches share ancestors, ignore other roots and keep unknown locations on the folder', () => {
  const files = new Set(['/r/src/ui/view', '/r/src/lib/util.ts', '/r2/index.ts']);
  const dots = [...files, '/r/app'].map(path => ({ path }));
  const rows = collapsedActivity('/r', dots, files);
  assert.deepEqual(rows.map(r => r.path), ['/r', '/r/src', '/r/src/lib', '/r/src/lib/util.ts', '/r/src/ui', '/r/src/ui/view']);
  assert.deepEqual(rows[0].dots, [{ path: '/r/app' }]);
  assert.equal(rows[1].dots.length, 0);
  assert.equal(rows[3].dots.length, 1);
  assert.equal(rows[5].dots.length, 1);
});
