import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-agent-chats-'));
const config = path.join(temp, 'claude-config');
const savedEnv = Object.fromEntries(['HOME', 'CLAUDE_CONFIG_DIR'].map((k) => [k, process.env[k]]));
process.env.HOME = temp; // backups of cleaned chats go here
process.env.CLAUDE_CONFIG_DIR = config;
after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(temp, { recursive: true, force: true });
});
const { AgentChats } = createRequire(import.meta.url)('../dist-electron/agentChats.js');

const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';
const MESSAGES = '{"uuid":"a1","parentUuid":null,"type":"assistant","message":{"content":"hi"}}\n';
const ADD_DIR =
  '{"uuid":"c1","parentUuid":"a1","type":"user","message":{"content":"<command-name>/add-dir</command-name>"}}\n';

/** Save a chat where Claude keeps its own. */
function saveChat(t, id, text = MESSAGES) {
  const dir = path.join(config, 'projects', '-repo');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, text);
  t.after(() => fs.rmSync(file, { force: true }));
  return file;
}

function setup(t) {
  const states = [];
  const chats = new AgentChats((_id, state) => states.push(state));
  t.after(() => chats.forget('p'));
  const launch = (cli, cwd = '/repo', exited = async () => true) =>
    chats.launch('p', cli, cwd, `${cli} --new`, `${cli} --again`, exited);
  return {
    chats,
    launch,
    last: () => states.at(-1),
    hook: (hook_event_name, rest) => chats.onHook('p', { hook_event_name, ...rest }),
  };
}

/** The arguments of a launch command, as a real shell parses them. */
function argv(command) {
  const out = execFileSync('/bin/sh', ['-c', `claude() { printf '%s\\0' "$@"; }; agy() { claude "$@"; }; ${command}`], {
    encoding: 'utf8',
  });
  return out.split('\0').slice(0, -1);
}
const isResume = (command, id) => {
  const args = argv(command);
  return args[0] === '--again' && args.some((arg) => arg === id || arg === `--conversation=${id}`);
};
const isNew = (command) => argv(command)[0] === '--new' && !command.includes(ID_1) && !command.includes(ID_2);

test('claude resumes its last chat in the same folder only', async (t) => {
  const { launch, hook } = setup(t);
  const transcript_path = saveChat(t, ID_1);
  assert.ok(isNew(await launch('claude')));
  hook('SessionStart', { session_id: ID_1, transcript_path });
  assert.ok(isResume(await launch('claude'), ID_1));
  assert.ok(isNew(await launch('claude', '/other')));
});

test('claude starts a new chat when the last one was never saved', async (t) => {
  const { chats, launch, hook } = setup(t);
  await launch('claude');
  hook('SessionStart', { session_id: ID_1, transcript_path: path.join(temp, 'missing.jsonl') });
  assert.equal(await chats.resumeForChat('p', 'claude', '/repo'), null);
  assert.ok(isNew(await launch('claude')));
});

test('a chat is cleaned of /add-dir only after its CLI is gone', async (t) => {
  const { launch, hook } = setup(t);
  const transcript_path = saveChat(t, ID_1, MESSAGES + ADD_DIR);
  const saved = () => fs.readFileSync(transcript_path, 'utf8');
  await launch('claude');
  hook('SessionStart', { session_id: ID_1, transcript_path });

  assert.ok(isResume(await launch('claude', '/repo', async () => false), ID_1));
  assert.equal(saved(), MESSAGES + ADD_DIR, 'changed while the CLI may still write to it');

  let whileExiting;
  const exited = async () => {
    whileExiting = saved();
    return true;
  };
  assert.ok(isResume(await launch('claude', '/repo', exited), ID_1));
  assert.equal(whileExiting, MESSAGES + ADD_DIR);
  assert.equal(saved(), MESSAGES);
});

test('agy resumes the chat it last reported, also after signing in again', async (t) => {
  const { chats, launch, last } = setup(t);
  await launch('agy');
  chats.onAgyState('p', { agent_state: 'idle', conversation_id: ID_1 });
  chats.onAgyState('p', { agent_state: 'authenticating' });
  assert.equal(last().resumable, true);
  assert.ok(isResume(await launch('agy'), ID_1));
  chats.onAgyState('p', { agent_state: 'idle', conversation_id: `x'; rm -rf ~; '` });
  assert.ok(isNew(await launch('agy')), 'an ID that is not one reaches the shell');
});

test('the launch command carries settings the CLI can read', async (t) => {
  const { launch } = setup(t);
  const settings = async (cli) => {
    const args = argv(await launch(cli));
    return JSON.parse(args[args.indexOf('--settings') + 1]);
  };
  const { hooks } = await settings('claude');
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'SubagentStart', 'SubagentStop', 'Stop']) {
    assert.match(hooks[event][0].hooks[0].command, /\$JSCODE_OVERLORD_URL\/claude\/hook/);
  }
  assert.match((await settings('agy')).title.command, /\$JSCODE_OVERLORD_URL\/agy\/state/);
});

test('switching to chat mode keeps the conversation, closing the pane forgets it', async (t) => {
  const { chats, launch, hook } = setup(t);
  const transcript_path = saveChat(t, ID_1);
  await launch('claude');
  hook('SessionStart', { session_id: ID_1, transcript_path });
  chats.suspend('p');
  assert.equal(await chats.resumeForChat('p', 'claude', '/repo'), ID_1);
  assert.equal(await chats.resumeForChat('p', 'claude', '/other'), null);
  assert.equal(await chats.resumeForChat('p', 'agy', '/repo'), null);
  chats.forget('p');
  assert.equal(await chats.resumeForChat('p', 'claude', '/repo'), null);
  assert.ok(isNew(await launch('claude')));
});

test('a terminal waits for a chat mode turn and continues the conversation it reported', async (t) => {
  const { chats, launch } = setup(t);
  saveChat(t, ID_1);
  let exit;
  chats.trackChatProcess('p', new Promise((resolve) => (exit = resolve)));
  let launched = false;
  const launching = launch('claude').then((command) => {
    launched = true;
    return command;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(launched, false);
  chats.rememberSession('p', 'claude', '/repo', ID_1);
  exit();
  assert.ok(isResume(await launching, ID_1));
});

test('a launch that was replaced while waiting does not take over the pane', async (t) => {
  const { launch, hook } = setup(t);
  const transcript_path = saveChat(t, ID_1);
  await launch('claude');
  hook('SessionStart', { session_id: ID_1, transcript_path });

  let gone;
  const replaced = launch('claude', '/repo', () => new Promise((resolve) => (gone = resolve)));
  await launch('claude', '/other');
  gone(true);
  await replaced;
  hook('SessionStart', { session_id: ID_2, transcript_path: saveChat(t, ID_2) });
  assert.ok(isResume(await launch('claude', '/other'), ID_2));
});

const IDLE = '\x1b]0;✳ Claude\x07';
const WORKING = '\x1b]0;⠂ Claude\x07';
const LONG = 60_000;

/** A claude terminal that has started, with a clock the test moves. */
async function runningClaude(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const claude = setup(t);
  await claude.launch('claude');
  claude.hook('SessionStart', { session_id: ID_1 });
  return { ...claude, title: (data) => claude.chats.onData('p', data), type: (key) => claude.chats.onInput('p', key) };
}

test('claude is idle once its title has said so for a moment', async (t) => {
  const { title, last } = await runningClaude(t);
  title(`text${IDLE.slice(0, 6)}`);
  title(`${IDLE.slice(6)}more text`);
  assert.equal(last().idle, false, 'a question can still arrive');
  t.mock.timers.tick(LONG);
  assert.equal(last().idle, true);
  title(WORKING);
  assert.equal(last().idle, false);
});

test('claude is not idle while a question is open or background tasks run', async (t) => {
  const { title, hook, type, last } = await runningClaude(t);
  title(IDLE);
  hook('PermissionRequest', { tool_name: 'Bash' });
  t.mock.timers.tick(LONG);
  assert.equal(last().asking, true);
  assert.equal(last().idle, false);

  type('1');
  assert.equal(last().asking, false);
  hook('Stop', { background_tasks: [{ id: 'b' }] });
  t.mock.timers.tick(LONG);
  assert.equal(last().idle, false);

  hook('Stop', { background_tasks: [] });
  t.mock.timers.tick(LONG);
  assert.equal(last().idle, true);
});

test('only keys that answer a permission prompt close it', async (t) => {
  const { chats, hook, type, last } = await runningClaude(t);
  const ask = () => hook('PermissionRequest', { tool_name: 'Bash' });
  ask();
  type('\x1b[I'); // xterm reports focus by itself
  chats.onInput('p', '1', true); // answers the /add-dir question on top
  for (const key of ['h', '1', '\r']) type(key); // a message, sent with Enter
  assert.equal(last().asking, true);
  type('\r');
  assert.equal(last().asking, false);
  ask();
  assert.equal(last().asking, true);
  type('\x1b');
  assert.equal(last().asking, false);
});

test('a question with several steps stays open until claude works again', async (t) => {
  const { hook, title, type, last } = await runningClaude(t);
  title(IDLE);
  hook('PermissionRequest', { tool_name: 'AskUserQuestion' });
  type('\r');
  assert.equal(last().asking, true);
  title(WORKING);
  assert.equal(last().asking, false);
});

test('agy is idle only without a pending confirmation or running task', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { chats, launch, last } = setup(t);
  await launch('agy');
  const settle = (state) => {
    chats.onAgyState('p', { agent_state: 'idle', ...state });
    t.mock.timers.tick(LONG);
    return { idle: last().idle, asking: last().asking };
  };
  assert.deepEqual(settle({ tool_confirmation_pending: true }), { idle: false, asking: true });
  assert.deepEqual(settle({ task_count: 1 }), { idle: false, asking: false });
  assert.deepEqual(settle({}), { idle: true, asking: false });
});
