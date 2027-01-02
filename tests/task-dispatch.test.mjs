import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setImmediate as settle } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { TaskQueue } = require('../dist-electron/tasks/taskQueue.js');
const { TaskDispatcher } = require('../dist-electron/tasks/taskDispatcher.js');
const { OverseerTools } = require('../dist-electron/mcp/overseerTools.js');

function setup(t) {
  const queue = new TaskQueue(':memory:');
  const launches = [];
  const reports = [];
  const roots = [process.cwd()];
  const dispatcher = new TaskDispatcher(queue, cwd => tools.permitted(cwd),
    request => tools.launchQueued(request), text => reports.push(text));
  const tools = new OverseerTools({
    dispatcher, getPinnedRoots: () => roots, getRunningAgents: () => [],
    sink: { spawn: req => { launches.push(req); return true; } },
  });
  t.after(() => { dispatcher.pause(); queue.close(); });
  const spawn = async requestId => JSON.parse((await tools.call('spawn_agent', {
    cwd: process.cwd(), prompt: 'Review the code', role: 'reviewer', requestId,
  })).text);
  return { queue, dispatcher, tools, launches, reports, spawn, roots };
}

test('fresh MCP handoff survives retries, waits for renderer and reports once after exit', async t => {
  const { queue, dispatcher, tools, launches, reports, spawn } = setup(t);
  const task = await spawn('one');
  assert.equal((await spawn('one')).taskId, task.taskId);
  assert.equal(launches.length, 0);
  dispatcher.resume();
  await t.waitFor(() => assert.equal(launches.length, 1));
  const [request] = launches;
  assert.equal(request.agentId, task.agentId);
  assert.match(request.prompt, /<role>/);
  assert.equal(queue.accept(task.agentId, 1, request.prompt), true);
  const event = { id: task.agentId, turn: 1 };
  queue.onEvent({ ...event, type: 'assistant_delta', text: 'Reviewed' });
  queue.onEvent({ ...event, type: 'turn_done' });
  assert.equal(reports.length, 0);
  queue.onEvent({ ...event, type: 'exit', exitCode: 0 });
  queue.onEvent({ ...event, type: 'exit', exitCode: 0 });
  assert.equal(reports.length, 1);
  assert.match(reports[0], /Reviewed/);
  assert.equal(JSON.parse((await tools.call('get_task', task)).text).result, 'Reviewed');
  assert.equal(launches.length, 1);
});

test('revoked folder prevents pending work from launching', async t => {
  const { queue, dispatcher, launches, spawn, roots } = setup(t);
  const task = await spawn('one');
  roots.pop();
  dispatcher.resume();
  await t.waitFor(() => assert.equal(queue.get(task.taskId).status, 'failed'));
  assert.equal(launches.length, 0);
});

test('cancellation releases capacity and rejects a late initial prompt', async t => {
  const { queue, dispatcher, tools, launches, spawn } = setup(t);
  const first = await spawn('one');
  for (let i = 0; i < 4; i++) await spawn(String(i));
  dispatcher.resume();
  await t.waitFor(() => assert.equal(launches.length, 4));
  await settle();
  assert.equal(launches.length, 4);
  await tools.call('cancel_task', first);
  assert.equal(queue.accept(first.agentId, 1, launches[0].prompt), false);
  await t.waitFor(() => assert.equal(launches.length, 5));
});
