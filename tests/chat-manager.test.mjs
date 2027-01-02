import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// The fake shell runs the command with stub CLIs first on PATH. A stub records its arguments and
// then runs the prompt it got as a shell script, so each test scripts its CLI through the prompt.
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-chat-manager-')));
const stubs = path.join(temp, 'stubs');
fs.mkdirSync(stubs);
const script = (file, body) => fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const shell = path.join(temp, 'shell');
script(shell, `PATH='${stubs}':"$PATH"\nfor command; do :; done\neval "exec $command"`);
for (const cli of ['claude', 'agy', 'codex']) {
  script(
    path.join(stubs, cli),
    `for last; do :; done
printf '%s\\0' "$@" > '${temp}/argv'
case ${cli} in agy) prompt=$2 ;; *) prompt=$last ;; esac
eval "$prompt"`
  );
}

const savedEnv = Object.fromEntries(['HOME', 'SHELL', 'CLAUDE_CONFIG_DIR'].map((k) => [k, process.env[k]]));
process.env.HOME = temp;
process.env.SHELL = shell;
delete process.env.CLAUDE_CONFIG_DIR;
after(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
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

function setup(t, waitForPtyExit = async () => true) {
  const dir = fs.mkdtempSync(path.join(temp, 'run-'));
  const events = [];
  const agentChats = new AgentChats(() => {});
  const manager = new ChatManager((event) => events.push(event), agentChats, waitForPtyExit);
  const file = (name) => path.join(dir, name);
  const log = () => (fs.existsSync(file('log')) ? fs.readFileSync(file('log'), 'utf8').split('\n').filter(Boolean) : []);
  const exited = (turn) => until(() => events.some((e) => e.type === 'exit' && e.turn === turn), `turn ${turn} to exit`);
  t.after(async () => {
    manager.killAll();
    assert.equal(await agentChats.waitForChatExit('p', 5000), true, 'a CLI process was left running');
  });
  return {
    dir,
    events,
    agentChats,
    manager,
    file,
    log,
    exited,
    release: () => fs.writeFileSync(file('release'), ''),
    send: (turn, prompt, opts = {}) => manager.send({ id: 'p', cliKind: 'codex', cwd: dir, prompt, turn, ...opts }),
    turnEvents: (turn) => events.filter((e) => e.turn === turn),
  };
}

const say = (...messages) => messages.map((m) => `printf '%s\\n' '${JSON.stringify(m)}'`).join('\n');
const thread = (thread_id) => ({ type: 'thread.started', thread_id });
const message = (text) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
const done = (input_tokens, output_tokens) => ({ type: 'turn.completed', usage: { input_tokens, output_tokens } });
const DONE = done(3, 5);
// Gives up after a while, so that a failing test leaves no process behind.
const loopWhile = (condition) => `n=0; while ${condition} && [ $n -lt 400 ]; do n=$((n+1)); sleep 0.02; done`;
const UNTIL_RELEASED = loopWhile('[ ! -e release ]');
const ID_1 = '11111111-1111-4111-8111-111111111111';
const ID_2 = '22222222-2222-4222-8222-222222222222';

test('every event carries the turn that caused it, and a turn is done once', async (t) => {
  const { send, exited, events } = setup(t);
  for (const turn of [7, 8]) {
    // Codex reports the whole thread.
    await send(turn, say(thread(ID_1), message(`answer ${turn}`), turn === 7 ? DONE : done(6, 10)));
    await exited(turn);
  }
  assert.deepEqual(
    events,
    [7, 8].flatMap((turn) => [
      { id: 'p', type: 'assistant_delta', text: `answer ${turn}`, turn },
      { id: 'p', type: 'turn_done', usage: { inputTokens: 3, outputTokens: 5 }, turn },
      { id: 'p', type: 'exit', exitCode: 0, turn },
    ])
  );
});

test('a line split between chunks, even inside a character, is parsed once', async (t) => {
  const { send, exited, events, release } = setup(t);
  // One write holds a whole line and half of the next, cut between the two bytes of "é".
  await send(
    1,
    `printf '${JSON.stringify(message('first'))}\\n{"type":"item.completed","item":{"type":"agent_message","text":"caf\\303'
${UNTIL_RELEASED}
printf '\\251"}}\\n${JSON.stringify(message('no newline at the end'))}'`
  );
  await until(() => events.length > 0, 'the first line');
  release();
  await exited(1);
  assert.deepEqual(
    events.filter((e) => e.type === 'assistant_delta').map((e) => e.text),
    ['first', 'café', 'no newline at the end']
  );
});

test('stderr is the error of a turn that fails, and only then', async (t) => {
  const { send, exited, turnEvents } = setup(t);
  await send(1, `echo 'not signed in' >&2; exit 3`);
  await exited(1);
  assert.deepEqual(turnEvents(1), [
    { id: 'p', type: 'error', message: 'not signed in', turn: 1 },
    { id: 'p', type: 'turn_done', turn: 1 },
    { id: 'p', type: 'exit', exitCode: 3, turn: 1 },
  ]);

  await send(2, `echo 'just a warning' >&2\n${say(DONE)}`);
  await exited(2);
  assert.deepEqual(turnEvents(2).map((e) => e.type), ['turn_done', 'exit']);

  await send(3, 'exit 4');
  await exited(3);
  assert.deepEqual(turnEvents(3).map((e) => e.type), ['error', 'turn_done', 'exit']);
  assert.match(turnEvents(3)[0].message, /4/, 'a silent failure still names its exit code');
});

test('a CLI that cannot be started is reported as an error, not thrown', async (t) => {
  const { send, exited, events, file } = setup(t);
  await send(1, 'true', { cwd: file('missing-folder') });
  await exited(1);
  assert.equal(events.filter((e) => e.type === 'error').length, 1);
  assert.notEqual(events.at(-1).exitCode, 0);
});

test('stopping a turn interrupts its CLI once and is not an error', async (t) => {
  const { send, exited, manager, log, release, events } = setup(t);
  await send(1, `trap 'echo INT >> log' INT; echo ready >> log; ${UNTIL_RELEASED}; echo cancelled >&2; exit 130`);
  await until(() => log().includes('ready'), 'the CLI to start');
  manager.abort('p');
  await until(() => log().includes('INT'), 'the interrupt');
  manager.abort('p');
  release();
  await exited(1);
  assert.deepEqual(log(), ['ready', 'INT']);
  assert.deepEqual(events.map((e) => e.type), ['turn_done', 'exit']);
});

test('a second message waits until the first CLI has saved its chat and exited', async (t) => {
  const { send, exited, log, turnEvents } = setup(t);
  // Saving takes a moment, so a second CLI that did not wait would start in the middle of it.
  await send(1, `trap 'stop=1' INT; echo 'first started' >> log
${loopWhile('[ -z "$stop" ]')}
sleep 0.4; echo 'first saved' >> log`);
  await until(() => log().includes('first started'), 'the first CLI');
  await send(2, `echo 'second started' >> log; ${say(DONE)}`);
  await exited(2);
  assert.deepEqual(log(), ['first started', 'first saved', 'second started']);
  assert.deepEqual(turnEvents(1).map((e) => e.type), ['turn_done', 'exit']);
});

/** A terminal that is still closing until `close()` is called. */
function closingTerminal() {
  const waitingFor = [];
  let close;
  const closed = new Promise((resolve) => (close = () => resolve(true)));
  const waitForPtyExit = (id) => {
    waitingFor.push(id);
    return closed;
  };
  return { waitForPtyExit, waitingFor, close };
}

test('a message waits for the terminal of the same pane to close', async (t) => {
  const terminal = closingTerminal();
  const { send, exited, log } = setup(t, terminal.waitForPtyExit);
  let started = false;
  const sending = send(1, 'echo started >> log').then(() => (started = true));
  await until(() => terminal.waitingFor.length > 0, 'the wait for the terminal');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(terminal.waitingFor, ['p']);
  assert.equal(started, false);
  terminal.close();
  await sending;
  await exited(1);
  assert.deepEqual(log(), ['started']);
});

for (const [what, cancel] of [
  ['replaced by a newer one', () => {}],
  ['stopped', (manager) => manager.abort('p')],
  ['closed with its pane', (manager) => manager.kill('p')],
]) {
  test(`a waiting message that is ${what} never starts`, async (t) => {
    const terminal = closingTerminal();
    const { send, exited, log, manager, events } = setup(t, terminal.waitForPtyExit);
    const first = send(1, 'echo first >> log');
    await until(() => terminal.waitingFor.length === 1, 'the first message to wait');
    cancel(manager);
    const second = what.startsWith('replaced') ? send(2, 'echo second >> log') : null;
    terminal.close();
    await first;
    await (second ?? send(2, 'echo second >> log'));
    await exited(2);
    assert.deepEqual(log(), ['second']);
    assert.deepEqual(events.filter((e) => e.turn === 1), []);
  });
}

const REPORT_SESSION = {
  codex: (id) => say(thread(id), DONE),
  claude: (id) => say({ type: 'result', session_id: id }),
  agy: (id) => say({ event: 'result', result: { conversation_id: id, status: 'SUCCESS' } }),
};
for (const [cliKind, report] of Object.entries(REPORT_SESSION)) {
  test(`${cliKind} continues its conversation only in the same folder, until the pane is closed`, async (t) => {
    const { send, exited, manager, dir, file } = setup(t);
    const other = file('other');
    fs.mkdirSync(other);
    let turn = 0;
    /** Runs one turn that reports `id`, and returns the known conversation it was told to continue. */
    const run = async (id, cwd) => {
      await send(++turn, report(id), { cliKind, cwd });
      await exited(turn);
      const argv = fs.readFileSync(path.join(temp, 'argv'), 'utf8').split('\0');
      return [ID_1, ID_2].filter((known) => argv.some((arg) => arg === known || arg.endsWith(`=${known}`)));
    };
    assert.deepEqual(await run(ID_1, dir), []);
    assert.deepEqual(await run(ID_1, dir), [ID_1]);
    assert.deepEqual(await run(ID_2, other), []);
    assert.deepEqual(await run(ID_2, other), [ID_2]);
    manager.kill('p');
    assert.deepEqual(await run(ID_1, other), []);
  });
}

test('closing a pane ends a CLI that ignores interrupts, and silences it', async (t) => {
  const { send, manager, agentChats, log, events } = setup(t);
  await send(1, `trap '' INT; echo ready >> log; ${UNTIL_RELEASED}`);
  await until(() => log().includes('ready'), 'the CLI to start');
  manager.kill('p');
  assert.equal(await agentChats.waitForChatExit('p', 5000), true);
  assert.deepEqual(events, []);
});

test('codex deduplicates identical error and turn.failed messages in a turn, omits stderr fallback, and keeps distinct errors', async (t) => {
  const { send, exited, turnEvents } = setup(t);
  await send(
    1,
    `echo 'codex startup banner' >&2
${say(
  { type: 'error', message: 'Rate limited' },
  { type: 'turn.failed', error: { message: 'Rate limited' } }
)}
exit 1`
  );
  await exited(1);
  assert.deepEqual(turnEvents(1), [
    { id: 'p', type: 'error', message: 'Rate limited', turn: 1 },
    { id: 'p', type: 'turn_done', turn: 1 },
    { id: 'p', type: 'exit', exitCode: 1, turn: 1 },
  ]);

  await send(
    2,
    say(
      { type: 'error', message: 'Rate limited' },
      { type: 'turn.failed', error: { message: 'Rate limited' } },
      { type: 'error', message: 'Connection closed' }
    )
  );
  await exited(2);
  assert.deepEqual(
    turnEvents(2).filter((e) => e.type === 'error'),
    [
      { id: 'p', type: 'error', message: 'Rate limited', turn: 2 },
      { id: 'p', type: 'error', message: 'Connection closed', turn: 2 },
    ]
  );
});

const usageOf = (events) => events.find((e) => e.type === 'turn_done')?.usage;

test('tokens of a stopped codex turn make the next count an estimate, and only that one', async (t) => {
  const { send, exited, turnEvents, manager, agentChats, log } = setup(t);
  await send(1, say(thread(ID_1), done(10, 2)));
  await exited(1);
  assert.deepEqual(usageOf(turnEvents(1)), { inputTokens: 10, outputTokens: 2 });
  await send(2, `${say(thread(ID_1))}\necho up >> log\n${UNTIL_RELEASED}`);
  await until(() => log().length > 0, 'the second turn');
  manager.abort('p');
  await agentChats.waitForChatExit('p', 5000);
  await send(3, say(thread(ID_1), done(40, 8)));
  await exited(3);
  assert.deepEqual(usageOf(turnEvents(3)), { inputTokens: 30, outputTokens: 6, estimated: true });
  await send(4, say(thread(ID_1), done(45, 9)));
  await exited(4);
  assert.deepEqual(usageOf(turnEvents(4)), { inputTokens: 5, outputTokens: 1 });
});

test('agy turns count the steps of the turn, not the conversation total', async (t) => {
  const { send, exited, turnEvents } = setup(t);
  const step = (i, input_tokens, output_tokens, cache_read_tokens = 0) => ({
    event: 'step_update',
    step_update: {
      step_index: i,
      step_type: 'agent_response',
      state: 'DONE',
      usage: { input_tokens, output_tokens, cache_read_tokens },
    },
  });
  await send(
    1,
    say(step(1, 100, 10), step(2, 20, 5, 80), {
      event: 'result',
      result: { conversation_id: ID_1, status: 'SUCCESS', usage: { input_tokens: 999, output_tokens: 999 } },
    }),
    { cliKind: 'agy' }
  );
  await exited(1);
  assert.deepEqual(usageOf(turnEvents(1)), { inputTokens: 200, cachedInputTokens: 80, outputTokens: 15 });
  assert.ok(!turnEvents(1).some((e) => e.type === 'usage'));
});

test('the transcript holds both sides of a chat until it is closed', async (t) => {
  const { send, exited, manager } = setup(t);
  await send(1, say(message('the answer'), DONE));
  await exited(1);
  assert.match(manager.transcript('p'), /the answer/);
  manager.kill('p');
  assert.equal(manager.transcript('p'), undefined);
});
