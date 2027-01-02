import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { withoutRole } from '../src/modules/chat/rolePrompt.ts';

const { TeamService } = createRequire(import.meta.url)('../dist-electron/mcp/team.js');

const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-team-')));
after(() => fs.rmSync(repo, { recursive: true, force: true }));
for (const dir of ['web/ui', 'api']) fs.mkdirSync(path.join(repo, dir), { recursive: true });
const inRepo = (dir) => path.join(repo, dir);

/** A window with one agent at the repo root, which opens what it is asked to. */
function setup() {
  const agents = [];
  const prompts = [];
  let plans = [];
  let turn = 0;
  const open = (id, cwd, patch) =>
    agents.push({ id, label: id, cliKind: 'claude', cwd, status: 'running', viewMode: 'chat', state: 'idle', ...patch });
  const team = new TeamService({
    getRunningAgents: () => agents,
    spawn: ({ agentId, cwd, cli, prompt }) => {
      open(agentId, cwd, { cliKind: cli });
      prompts.push({ agentId, text: prompt });
      return true;
    },
    prompt: (req) => {
      prompts.push(req);
      return true;
    },
    showPlans: (next) => (plans = next),
  });
  open('root', repo);
  return {
    team,
    agents,
    prompts,
    plans: () => plans,
    at: (dir) => agents.find((a) => a.cwd === inRepo(dir))?.id,
    call: (id, name, args = {}) => team.endpoint(team.tokenFor(id)).call(name, args),
    delegate(id, ...folders) {
      return this.call(id, 'delegate', { assignments: folders.map((folder) => ({ folder, task: `do ${folder}` })) });
    },
    /** One whole reply of an agent to the last message it got. */
    reply(id, text, during = () => {}) {
      const event = { id, turn: ++turn };
      team.onSend(id, turn, prompts.filter((p) => p.agentId === id).at(-1)?.text ?? 'hi');
      during();
      team.onEvent({ ...event, type: 'assistant_delta', text });
      team.onEvent({ ...event, type: 'turn_done' });
      team.onEvent({ ...event, type: 'exit' });
    },
  };
}

test('nothing starts before the user approves the plan', async () => {
  const s = setup();
  await s.delegate('root', 'web', 'api');
  assert.equal(s.prompts.length, 0);
  assert.deepEqual(s.plans()[0].assignments.map((a) => [a.name, a.cli, a.isNew]), [['web', 'claude', true], ['api', 'claude', true]]);

  await s.team.answer('root', false);
  assert.deepEqual(s.plans(), []);
  assert.equal(s.prompts.length, 0);

  await s.delegate('root', 'web', 'api');
  await s.team.answer('root', true);
  assert.deepEqual(s.agents.map((a) => a.cwd), [repo, inRepo('web'), inRepo('api')]);
  assert.equal(withoutRole(s.prompts[0].text), 'do web');
});

test('reports go back together, once the last agent is done', async () => {
  const s = setup();
  await s.delegate('root', 'web', 'api');
  await s.team.answer('root', true);
  s.reply(s.at('web'), 'web done');
  assert.equal(s.prompts.length, 2);
  s.reply(s.at('api'), 'api done');
  const { agentId, text } = s.prompts.at(-1);
  assert.equal(agentId, 'root');
  assert.equal(withoutRole(text), 'web:\nweb done\n\napi:\napi done');
  assert.equal(s.prompts.length, 3);
});

test('an approved agent gets later work without a new plan', async () => {
  const s = setup();
  await s.delegate('root', 'web');
  await s.team.answer('root', true);
  s.reply(s.at('web'), 'done');
  await s.delegate('root', 'web');
  assert.deepEqual(s.plans(), []);
  assert.equal(s.prompts.at(-1).agentId, s.at('web'));
  assert.equal(s.agents.length, 2);
});

test('an agent in the middle reports only after the agents below it', async () => {
  const s = setup();
  await s.delegate('root', 'web');
  await s.team.answer('root', true);
  const web = s.at('web');
  await s.delegate(web, 'ui');
  s.reply(web, 'I propose ui');
  assert.ok(!s.prompts.some((p) => p.agentId === 'root'));
  await s.team.answer(web, true);
  s.reply(s.at('web/ui'), 'ui done');
  assert.equal(s.prompts.at(-1).agentId, web);
  s.reply(web, 'all done');
  assert.equal(s.prompts.at(-1).agentId, 'root');
  assert.match(s.prompts.at(-1).text, /all done$/);
});

test('a stopped agent keeps its task, and a closed one ends it', async () => {
  const s = setup();
  await s.delegate('root', 'web');
  await s.team.answer('root', true);
  const web = s.at('web');
  s.reply(web, 'half', () => s.team.onStop(web));
  assert.ok(!s.prompts.some((p) => p.agentId === 'root'));
  s.team.onClosed(web);
  assert.match(s.prompts.at(-1).text, /closed this agent/);
});

test('work goes only to real folders below the agent', async () => {
  const s = setup();
  s.agents.push({ id: 'web', label: 'web', cliKind: 'claude', cwd: inRepo('web'), status: 'running', viewMode: 'chat', state: 'idle' });
  for (const folder of ['.', '../api', '/', 'missing', '']) {
    assert.ok((await s.delegate('web', folder)).isError, folder);
  }
  assert.ok((await s.delegate('root', 'api', 'api')).isError);
  assert.deepEqual(s.plans(), []);
  assert.deepEqual(JSON.parse((await s.call('root', 'list_team')).text).map((a) => a.folder), ['web']);
  assert.equal(s.team.endpoint('nope'), undefined);
});
