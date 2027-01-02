import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { OverseerTools } = require('../dist-electron/mcp/overseerTools.js');
const { parseAgentRoles } = require('../dist-electron/mcp/agentRoles.js');

function setup(t) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-overseer-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const dir = (name) => {
    fs.mkdirSync(path.join(temp, name), { recursive: true });
    return path.join(temp, name);
  };
  const project = dir('project');
  const attached = dir('shared');
  const outside = dir('project-other');
  fs.symlinkSync(outside, path.join(project, 'link'));
  const agents = [];
  const calls = [];
  const tools = new OverseerTools({
    ptys: { output: () => undefined, status: () => ({ status: 'exited' }) },
    devServers: {},
    getPinnedRoots: () => [project],
    getAttachedFolders: () => ({ [project]: [attached] }),
    getRunningAgents: () => agents,
    getAgentRoles: () => parseAgentRoles({ reviewer: { cli: 'codex', model: 'big' } }),
    getChatTranscript: (id) => (id === agents[0]?.id ? 'said hello' : undefined),
    saveDevServerCommand: () => {},
    sink: {
      spawn: (req) => (calls.push(['spawn', req]), true),
      prompt: (req) => (calls.push(['prompt', req]), true),
      close: (id) => (calls.push(['close', id]), true),
    },
  });
  const spawn = async (args) => {
    const res = await tools.call('spawn_agent', { cwd: project, prompt: 'do it', ...args });
    return res.isError ? res : JSON.parse(res.text);
  };
  /** The window reports the spawned agent, some time later. */
  const report = (agentId, patch = {}) => {
    agents.push({ id: agentId, label: '', cliKind: 'claude', cwd: project, status: 'running', viewMode: 'chat', state: 'idle', ...patch });
    t.mock.timers.tick(5000);
  };
  return { tools, project, attached, outside, agents, calls, spawn, report };
}

test('a role picks the CLI, model, permissions and instructions', async (t) => {
  const { spawn, calls } = setup(t);
  const reviewer = await spawn({ role: 'reviewer' });
  assert.equal(reviewer.cli, 'codex');
  const [, req] = calls[0];
  assert.deepEqual([req.cli, req.model, req.mode, req.label], ['codex', 'big', 'read-only', 'Code reviewer']);
  assert.match(req.prompt, /^<role>[\s\S]*<\/role>\n\ndo it$/);

  // A model belongs to its CLI, so another CLI does not get it.
  await spawn({ role: 'reviewer', cli: 'agy' });
  assert.deepEqual([calls[1][1].model, calls[1][1].mode], [undefined, 'plan']);

  await spawn({ role: 'implementer' });
  assert.equal(calls[2][1].mode, undefined);
  await spawn({});
  assert.deepEqual([calls[3][1].cli, calls[3][1].prompt, calls[3][1].label], ['claude', 'do it', 'project']);
});

test('agents only start in pinned projects and their attached folders', async (t) => {
  const { spawn, project, attached, outside, calls } = setup(t);
  for (const cwd of [outside, path.join(project, 'link'), path.join(project, 'missing'), path.join(project, '..'), 'project']) {
    assert.equal((await spawn({ cwd })).isError, true, cwd);
  }
  assert.equal(calls.length, 0);
  assert.ok((await spawn({ cwd: attached })).agentId);
});

test('bad arguments start nothing', async (t) => {
  const { spawn, calls } = setup(t);
  for (const args of [{ prompt: ' ' }, { role: 'boss' }, { cli: 'shell' }]) {
    assert.equal((await spawn(args)).isError, true);
  }
  assert.equal(calls.length, 0);
});

test('an idle agent takes the next task of its kind, unless a fresh one is asked for', async (t) => {
  const { spawn, calls, report, agents } = setup(t);
  const first = await spawn({});
  report(first.agentId);
  const second = await spawn({ prompt: 'more' });
  assert.deepEqual([second.agentId, second.reused], [first.agentId, true]);
  assert.deepEqual(calls[1], ['prompt', { agentId: first.agentId, text: 'more' }]);

  // It was just given a task that the window hasn't reported on yet.
  assert.equal((await spawn({})).reused, false);
  agents[0].state = 'working';
  t.mock.timers.tick(5000);
  assert.equal((await spawn({})).reused, false);
  agents[0].state = 'idle';
  assert.equal((await spawn({ fresh: true })).reused, false);
  assert.equal((await spawn({ role: 'implementer' })).reused, false);
  assert.equal((await spawn({ cli: 'codex' })).reused, false);
  assert.equal((await spawn({})).reused, true);
});

test('only agents the overseer started can be prompted or closed', async (t) => {
  const { tools, spawn, calls, report, agents } = setup(t);
  report('the-users');
  const { agentId } = await spawn({});
  report(agentId);
  for (const name of ['send_to_agent', 'close_agent']) {
    assert.equal((await tools.call(name, { agentId: 'the-users', text: 'hi' })).isError, true);
  }
  assert.equal((await tools.call('send_to_agent', { agentId, text: 'hi' })).isError, undefined);
  agents.at(-1).viewMode = 'terminal';
  assert.equal((await tools.call('send_to_agent', { agentId, text: 'hi' })).isError, true);
  assert.equal((await tools.call('close_agent', { agentId })).isError, undefined);
  assert.deepEqual(calls.map(([c]) => c), ['spawn', 'prompt', 'close']);
  assert.equal((await tools.call('read_agent_output', { agentId: 'the-users' })).text.includes('said hello'), true);
});
