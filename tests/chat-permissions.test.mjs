import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Stub CLIs that speak each CLI's real protocol. They ask for permission for every line of the
// prompt and then say what they were told, so a test sees what really reached the CLI.
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-chat-permissions-')));
const stubs = path.join(temp, 'stubs');
fs.mkdirSync(stubs);
const script = (file, body) => fs.writeFileSync(file, body, { mode: 0o755 });
script(path.join(temp, 'shell'), `#!/bin/sh\nPATH='${stubs}':"$PATH"\nfor command; do :; done\neval "exec $command"\n`);

const COMMON = `#!/usr/bin/env node
const fs = require('node:fs');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const log = (m) => fs.appendFileSync('log', JSON.stringify(m) + '\\n');
log({ argv: process.argv.slice(2) });
const waiting = new Map();
const input = require('node:readline').createInterface({ input: process.stdin });
input.on('line', (line) => { const m = JSON.parse(line); log(m); onMessage(m); });
input.on('close', () => process.exit(0));
`;
script(path.join(stubs, 'claude'), `${COMMON}
const say = (text) => send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
async function onMessage(m) {
  if (m.type === 'control_response') return waiting.get(m.response.request_id)(m.response.response);
  if (m.type !== 'user') return;
  send({ type: 'system', subtype: 'init', session_id: 's1' });
  const text = m.message.content;
  if (text === 'background') {
    send({ type: 'system', subtype: 'task_started', is_backgrounded: true, tool_use_id: 'bg' });
    send({ type: 'result' });
    await ask('late');
    send({ type: 'system', subtype: 'task_notification', tool_use_id: 'bg' });
    say('more');
    return send({ type: 'result' });
  }
  if (text === 'cancel') {
    ask('gone');
    send({ type: 'control_cancel_request', request_id: 'r-gone' });
    return send({ type: 'result' });
  }
  const answers = await Promise.all(text.split('\\n').map(ask));
  say(answers.join());
  send({ type: 'result' });
}
function ask(command, i = 0) {
  const request_id = 'r-' + (i || command);
  send({ type: 'control_request', request_id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command, description: 'd' + Math.random() } } });
  return new Promise((r) => waiting.set(request_id, (a) => r(a.behavior === 'allow' && a.updatedInput.command === command ? 'yes' : 'no')));
}
`);
const RPC = `${COMMON}
let n = 0;
const ask = (method, params) => { const id = n++; send({ id, method, params }); return new Promise((r) => waiting.set(id, r)); };
const reply = (m, result = {}) => send({ id: m.id, result });
`;
script(path.join(stubs, 'agy'), `${RPC}
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } });
async function onMessage(m) {
  if (!m.method) return waiting.get(m.id)(m.result);
  if (m.method === 'session/new') return reply(m, { sessionId: 's1' });
  if (m.method === 'session/set_model' && m.params.modelId === 'bad') return send({ id: m.id, error: { code: 1, message: 'Unknown model' } });
  if (m.method !== 'session/prompt') return m.id == null || reply(m);
  update({ sessionUpdate: 'usage_update', used: 10, size: 1000 });
  const answers = await Promise.all(m.params.prompt[0].text.split('\\n').map(async (CommandLine) => {
    const r = await ask('session/request_permission', {
      toolCall: { toolCallId: 'c', name: 'run_command', kind: 'execute', args: { CommandLine, toolSummary: 's' + Math.random() } },
      options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
    });
    return r.outcome.optionId === 'allow' ? 'yes' : 'no';
  }));
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answers.join() } });
  reply(m, { stopReason: 'end_turn' });
}
`);
script(path.join(stubs, 'codex'), `${RPC}
async function onMessage(m) {
  if (!m.method) return waiting.get(m.id)(m.result);
  if (m.method === 'thread/start' || m.method === 'thread/resume') return reply(m, { thread: { id: 's1' } });
  if (m.method !== 'turn/start') return m.id == null || reply(m);
  reply(m, { turn: { id: 'turn' } });
  const text = m.params.input[0].text;
  const item = (event, item, threadId = 's1') => send({ method: 'item/' + event, params: { threadId, item } });
  const done = (turn) => send({ method: 'turn/completed', params: { threadId: 's1', turn } });
  if (text === 'fail') return done({ status: 'failed', error: { message: 'No usage left' } });
  if (text === 'edit') {
    const change = { type: 'fileChange', id: 'f', changes: [{ path: '/a.ts', diff: '+new', kind: { type: 'add' } }] };
    item('started', { ...change, status: 'inProgress' });
    const { decision } = await ask('item/fileChange/requestApproval', { threadId: 's1', itemId: 'f' });
    item('completed', { ...change, status: decision === 'accept' ? 'completed' : 'declined' });
    return done({ status: 'completed' });
  }
  if (text === 'access') {
    const given = await ask('item/permissions/requestApproval', { threadId: 's1', permissions: { network: { enabled: true }, fileSystem: null } });
    item('completed', { type: 'agentMessage', id: 'm', text: JSON.stringify(given) });
    return done({ status: 'completed' });
  }
  send({ method: 'turn/completed', params: { threadId: 'subagent', turn: { status: 'completed' } } });
  const answers = await Promise.all(text.split('\\n').map(async (command) =>
    (await ask('item/commandExecution/requestApproval', { threadId: 's1', itemId: 'c', command, cwd: '/x' })).decision === 'accept' ? 'yes' : 'no'));
  item('completed', { type: 'agentMessage', id: 'm', text: answers.join() });
  done({ status: 'completed' });
}
`);

const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };
process.env.HOME = temp;
process.env.SHELL = path.join(temp, 'shell');
after(() => {
  Object.assign(process.env, saved);
  fs.rmSync(temp, { recursive: true, force: true });
});

const require = createRequire(import.meta.url);
const { AgentChats } = require('../dist-electron/agentChats.js');
const { ChatManager } = require('../dist-electron/chat/chatManager.js');

async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const MODE = { claude: 'acceptEdits', agy: 'accept-edits', codex: 'workspace-write' };

function setup(t, cliKind) {
  const cwd = fs.mkdtempSync(path.join(temp, 'run-'));
  const events = [];
  const agentChats = new AgentChats(() => {});
  const manager = new ChatManager((e) => events.push(e), agentChats, async () => true);
  const asks = () => events.filter((e) => e.type === 'permission_request');
  t.after(async () => {
    manager.killAll();
    assert.equal(await agentChats.waitForChatExit('p', 5000), true, 'a CLI process was left running');
  });
  return {
    cwd, events, manager, agentChats, asks,
    send: (turn, prompt, opts = {}) => manager.send({ id: 'p', cliKind, cwd, prompt, turn, mode: MODE[cliKind], ...opts }),
    asked: (count) => until(() => asks().length >= count, `${count} requests`),
    answer: (index, answer) => manager.answerPermission('p', asks()[index].requestId, answer),
    exited: (turn) => until(() => events.some((e) => e.type === 'exit' && e.turn === turn), `turn ${turn} to exit`),
    said: (turn) => events.filter((e) => e.turn === turn && e.type === 'assistant_delta').map((e) => e.text).join(''),
    log: () => fs.readFileSync(path.join(cwd, 'log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)),
  };
}

for (const cli of ['claude', 'agy', 'codex']) {
  test(`${cli} waits for the user and is told each answer`, async (t) => {
    const { send, asked, asks, answer, exited, said, events } = setup(t, cli);
    await send(1, 'one\ntwo');
    await asked(2);
    assert.deepEqual(asks().map((a) => [a.title, a.detail, a.canRemember]), [
      ['Run this command?', 'one', true],
      ['Run this command?', 'two', true],
    ]);
    assert.equal(asks()[0].rememberKey, undefined, 'the key stays in the main process');
    assert.equal(events.some((e) => e.type === 'turn_done'), false);
    answer(1, 'deny');
    answer(0, 'allow');
    await exited(1);
    assert.equal(said(1), 'yes,no');
    assert.equal(events.filter((e) => e.type === 'permission_resolved').length, 2);
    assert.equal(events.filter((e) => e.type === 'turn_done').length, 1);
    assert.equal(events.some((e) => e.type === 'error'), false);
  });

  test(`${cli}: "Allow in this chat" covers the same action only, until the chat is closed`, async (t) => {
    const { send, asked, asks, answer, exited, said, manager } = setup(t, cli);
    await send(1, 'same\nsame');
    await asked(2);
    answer(0, 'chat');
    await exited(1);
    assert.equal(said(1), 'yes,yes', 'an identical question that is already open is answered too');
    await send(2, 'same\nsame; rm x');
    await asked(3);
    assert.equal(asks()[2].detail, 'same; rm x');
    answer(2, 'deny');
    await exited(2);
    assert.equal(said(2), 'yes,no');
    manager.kill('p');
    await send(3, 'same');
    await asked(4);
  });

  test(`${cli} is never allowed anything by stopping, and a late click answers nothing`, async (t) => {
    const { send, asked, asks, answer, exited, manager, log } = setup(t, cli);
    await send(1, 'one');
    await asked(1);
    manager.abort('p');
    await exited(1);
    assert.doesNotMatch(JSON.stringify(log()), /"behavior":"allow"|"optionId":"allow"|"accept"/);
    await send(2, 'two');
    await asked(2);
    assert.notEqual(asks()[0].requestId, asks()[1].requestId);
    answer(0, 'allow');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(log().some((m) => /"behavior":"allow"|"optionId":"allow"|"accept"/.test(JSON.stringify(m))), false);
  });
}

test('the overseer and the modes that do not ask run as before', async (t) => {
  for (const cli of ['claude', 'agy', 'codex']) {
    const { send, log, exited } = setup(t, cli);
    await send(1, 'x', { mode: cli === 'codex' ? 'read-only' : 'plan' });
    await exited(1);
    await send(2, 'x', { isOverseer: true });
    await exited(2);
    for (const { argv } of log().filter((m) => m.argv)) {
      assert.ok(!argv.includes('acp') && !argv.includes('app-server') && !argv.includes('stdio'), argv.join(' '));
    }
  }
});

test('claude can ask after its reply, while a background subagent runs', async (t) => {
  const { send, asked, answer, exited, said, events } = setup(t, 'claude');
  await send(1, 'background');
  await asked(1);
  assert.ok(events.some((e) => e.type === 'turn_done'));
  answer(0, 'allow');
  await exited(1);
  assert.equal(said(1), 'more');
});

test('a question claude takes back is closed', async (t) => {
  const { send, exited, asks, events } = setup(t, 'claude');
  await send(1, 'cancel');
  await exited(1);
  assert.deepEqual(
    events.filter((e) => e.type === 'permission_resolved').map((e) => e.requestId),
    asks().map((a) => a.requestId)
  );
});

test('agy gets its mode, model, effort and folders, and reports its window', async (t) => {
  const { send, asked, answer, exited, log, events } = setup(t, 'agy');
  await send(1, 'one', { mode: 'ask', model: 'm', effort: 'high', extraDirs: ['/extra'] });
  await asked(1);
  answer(0, 'allow');
  await exited(1);
  const call = (method) => log().find((m) => m.method === method)?.params;
  assert.deepEqual(call('session/new').additionalDirectories, ['/extra']);
  assert.equal(call('session/set_mode').modeId, 'default');
  assert.equal(call('session/set_model').modelId, 'm');
  assert.equal(call('session/set_config_option').value, 'high');
  assert.deepEqual(events.find((e) => e.type === 'context'), { id: 'p', type: 'context', used: 10, window: 1000, turn: 1 });
  await send(2, 'two');
  await asked(2);
  assert.equal(call('session/resume').sessionId, 's1');
});

test('an agy setting that is refused ends the turn with its error', async (t) => {
  const { send, exited, events } = setup(t, 'agy');
  await send(1, 'one', { model: 'bad' });
  await exited(1);
  assert.deepEqual(events.map((e) => e.type), ['error', 'turn_done', 'exit']);
  assert.equal(events[0].message, 'Unknown model');
});

test('codex may edit on its own only in a Git folder, and never skips asking', async (t) => {
  const { send, asked, answer, exited, log, cwd } = setup(t, 'codex');
  const mcp = { url: 'http://127.0.0.1:1/mcp/x', claudeConfigPath: '{}' };
  const sandboxes = [];
  for (const [turn, mode] of [[1, 'workspace-write'], [2, 'workspace-write'], [3, 'ask']]) {
    if (turn === 2) fs.mkdirSync(path.join(cwd, '.git'));
    await send(turn, `c${turn}`, { mode, mcp, extraDirs: ['/extra'] });
    await asked(turn);
    answer(turn - 1, 'allow');
    await exited(turn);
    const params = log().filter((m) => m.method?.startsWith('thread/')).at(-1).params;
    sandboxes.push(params.sandbox);
    assert.equal(params.approvalPolicy, 'on-request');
    assert.deepEqual(params.config['sandbox_workspace_write.writable_roots'], ['/extra']);
    assert.equal(params.config['mcp_servers.jscode.url'], mcp.url);
  }
  assert.deepEqual(sandboxes, ['read-only', 'workspace-write', 'read-only']);
});

test('codex shows an edit before it is made, and a denied one as failed', async (t) => {
  const { send, asked, asks, answer, exited, events } = setup(t, 'codex');
  await send(1, 'edit');
  await asked(1);
  assert.deepEqual([asks()[0].title, asks()[0].detail], ['Edit this file?', '/a.ts\n\n+new']);
  answer(0, 'deny');
  await exited(1);
  assert.equal(events.find((e) => e.type === 'tool_result').ok, false);
});

test('codex gets exactly the access it asked for, for one turn', async (t) => {
  const { send, asked, asks, answer, exited, said } = setup(t, 'codex');
  for (const [turn, reply, given] of [[1, 'allow', { network: { enabled: true } }], [2, 'deny', {}]]) {
    await send(turn, 'access');
    await asked(turn);
    assert.equal(asks()[turn - 1].detail, 'Use the network');
    assert.equal(asks()[turn - 1].canRemember, false);
    answer(turn - 1, reply);
    await exited(turn);
    assert.deepEqual(JSON.parse(said(turn)), { permissions: given, scope: 'turn' });
  }
});

test('a codex turn that fails is reported once', async (t) => {
  const { send, exited, events } = setup(t, 'codex');
  await send(1, 'fail');
  await exited(1);
  assert.deepEqual(events.map((e) => e.type), ['error', 'turn_done', 'exit']);
});
