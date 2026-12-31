import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { AgentTools } = createRequire(import.meta.url)('../dist-electron/mcp/tools.js');

/** Tools over in-memory terminals. `root` sits next to `root-secret`, which no agent may start in. */
function setup(t, { windowOpen = true } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-tools-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'root');
  const sibling = path.join(base, 'root-secret');
  fs.mkdirSync(path.join(root, 'app'), { recursive: true });
  fs.mkdirSync(sibling);

  const terminals = new Map();
  const spawned = [];
  const closed = [];
  const tools = new AgentTools(
    {
      status: (id) => ({ status: terminals.get(id)?.status ?? 'pending' }),
      output: (id) => terminals.get(id)?.output,
      write: (id, data) => terminals.get(id)?.typed.push(data),
    },
    {
      spawn: (req) => {
        if (!windowOpen) return false;
        spawned.push(req);
        terminals.set(req.agentId, { status: 'running', output: '', typed: [] });
        return true;
      },
      close: (id) => closed.push(id),
    }
  );
  const caller = (overlordId) => ({ overlordId, root, ended: false });
  const spawn = (who, args = {}) =>
    tools.call(who, 'spawn_agent', { cli: 'claude', placement: 'overlord_tab', ...args });
  const spawnId = async (who) => JSON.parse((await spawn(who)).text).agentId;
  return { base, root, sibling, tools, terminals, spawned, closed, caller, spawn, spawnId };
}

test('an agent starts in the root or a folder below it, at its real path', async (t) => {
  const { root, spawned, caller, spawn } = setup(t);
  fs.symlinkSync(path.join(root, 'app'), path.join(root, 'link-inside'));
  const boss = caller('boss');
  for (const cwd of [undefined, 'app', path.join(root, 'app'), 'link-inside', 'app/..']) {
    assert.ok(!(await spawn(boss, { cwd })).isError, `cwd ${cwd}`);
  }
  const app = path.join(root, 'app');
  assert.deepEqual(spawned.map((s) => s.cwd), [root, app, app, app, root]);
});

test('an agent never starts outside the root', async (t) => {
  const { base, root, sibling, spawned, caller, spawn } = setup(t);
  fs.symlinkSync(sibling, path.join(root, 'escape'));
  fs.mkdirSync(path.join(sibling, 'deep'));
  fs.writeFileSync(path.join(root, 'file.txt'), '');
  const outside = ['..', 'app/../..', base, '/', '../root-secret', sibling, 'escape', 'escape/deep'];
  for (const cwd of [...outside, 'missing', 'file.txt']) {
    assert.equal((await spawn(caller('boss'), { cwd })).isError, true, `cwd ${cwd}`);
  }
  assert.deepEqual(spawned, []);
});

test('only agent CLIs can be spawned, never a shell', async (t) => {
  const { spawned, caller, spawn } = setup(t);
  for (const args of [{ cli: 'zsh' }, { cli: undefined }, { placement: 'elsewhere' }]) {
    assert.equal((await spawn(caller('boss'), args)).isError, true);
  }
  assert.deepEqual(spawned, []);
});

test('an overlord cannot see, read, type into or close the agent of another', async (t) => {
  const { tools, terminals, closed, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const rival = caller('rival');
  const agentId = await spawnId(boss);
  terminals.get(agentId).output = 'private output';

  assert.deepEqual(JSON.parse((await tools.call(rival, 'list_agents', {})).text), []);
  for (const name of ['read_agent_output', 'send_to_agent', 'close_agent']) {
    const result = await tools.call(rival, name, { agentId, text: 'rm' });
    assert.equal(result.isError, true, name);
    assert.doesNotMatch(result.text, /private output/);
  }
  assert.deepEqual(terminals.get(agentId).typed, []);
  assert.deepEqual(closed, []);

  // The one that spawned it can do all of this.
  const [listed] = JSON.parse((await tools.call(boss, 'list_agents', {})).text);
  assert.equal(listed.agentId, agentId);
  assert.equal(listed.status, 'running');
  assert.equal((await tools.call(boss, 'read_agent_output', { agentId })).text, 'private output');
  await tools.call(boss, 'close_agent', { agentId });
  assert.deepEqual(closed, [agentId]);
  assert.equal((await tools.call(boss, 'read_agent_output', { agentId })).isError, true);
});

test('nothing works once the overlord has ended, even a spawn already under way', async (t) => {
  const { tools, terminals, spawned, closed, caller, spawn, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  const inFlight = spawn(boss);
  boss.ended = true;
  assert.equal((await inFlight).isError, true);
  for (const name of ['spawn_agent', 'list_agents', 'read_agent_output', 'send_to_agent', 'close_agent']) {
    const args = { agentId, text: 'x', cli: 'claude', placement: 'new_tab' };
    assert.equal((await tools.call(boss, name, args)).isError, true, name);
  }
  assert.equal(spawned.length, 1);
  assert.deepEqual(terminals.get(agentId).typed, []);
  assert.deepEqual(closed, []);
});

test('a later overlord in the same terminal does not inherit the old agents', async (t) => {
  const { tools, caller, spawnId } = setup(t);
  const agentId = await spawnId(caller('boss'));
  const other = await spawnId(caller('rival'));
  tools.forget('boss');
  assert.equal((await tools.call(caller('boss'), 'read_agent_output', { agentId })).isError, true);
  assert.ok(!(await tools.call(caller('rival'), 'read_agent_output', { agentId: other })).isError);
});

test('messages sent in parallel are each entered before the next is typed', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  await Promise.all(['one', 'two', 'three'].map((text) => tools.call(boss, 'send_to_agent', { agentId, text })));
  assert.deepEqual(terminals.get(agentId).typed, ['one', '\r', 'two', '\r', 'three', '\r']);
});

test('submit false types the text without Enter', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  await tools.call(boss, 'send_to_agent', { agentId, text: 'draft', submit: false });
  await tools.call(boss, 'send_to_agent', { agentId, text: ' done' });
  assert.deepEqual(terminals.get(agentId).typed, ['draft', ' done', '\r']);
});

test('a message to an agent that is not running is an error', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  terminals.get(agentId).status = 'exited';
  assert.equal((await tools.call(boss, 'send_to_agent', { agentId, text: 'hi' })).isError, true);
  assert.deepEqual(terminals.get(agentId).typed, []);
});

test('output is the last 80 lines by default, and between 1 and 400 on request', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  terminals.get(agentId).output = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\r\n') + '\r\n';
  const read = async (lines) =>
    (await tools.call(boss, 'read_agent_output', { agentId, lines })).text.split('\n');
  for (const [asked, count] of [[undefined, 80], [3, 3], [9999, 400], [0, 1], [-5, 1]]) {
    const got = await read(asked);
    assert.equal(got.length, count, `lines ${asked}`);
    assert.equal(got[0], `line ${501 - count}`);
    assert.equal(got.at(-1), 'line 500');
  }
});

test('output has no terminal codes, and a redrawn line shows only its last state', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  terminals.get(agentId).output =
    '\x1b]0;title\x07\x1b[1;32mok\x1b[0m \x1b[?25lplain\x1b[?25h\r\n' +
    '\x1b]8;;https://x.test\x1b\\link\x1b]8;;\x1b\\\x07\r\n' +
    ' 10%\r 50%\r100%\r\ncol\tumn é\r\n';
  const { text } = await tools.call(boss, 'read_agent_output', { agentId });
  assert.equal(text, 'ok plain\nlink\n100%\ncol\tumn é');
});

test('a spawn with no window fails and leaves no agent behind', async (t) => {
  const { tools, caller, spawn } = setup(t, { windowOpen: false });
  const boss = caller('boss');
  assert.equal((await spawn(boss)).isError, true);
  assert.deepEqual(JSON.parse((await tools.call(boss, 'list_agents', {})).text), []);
});

test('a message still queued when the overlord ends is not typed', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  const sends = ['one', 'two'].map((text) => tools.call(boss, 'send_to_agent', { agentId, text }));
  await new Promise((resolve) => setImmediate(resolve));
  boss.ended = true;
  assert.equal((await sends[0]).isError, undefined);
  assert.equal((await sends[1]).isError, true);
  assert.deepEqual(terminals.get(agentId).typed, ['one', '\r']);
});

test('an overlord of / can start agents in the folders below it', async (t) => {
  const { root, spawned, tools } = setup(t);
  const result = await tools.call({ overlordId: 'boss', root: '/', ended: false }, 'spawn_agent', {
    cli: 'claude', placement: 'overlord_tab', cwd: root,
  });
  assert.ok(!result.isError, result.text);
  assert.deepEqual(spawned.map((s) => s.cwd), [root]);
});

test('output keeps lines that end in extra carriage returns, and spaces drawn by moving the cursor', async (t) => {
  const { tools, terminals, caller, spawnId } = setup(t);
  const boss = caller('boss');
  const agentId = await spawnId(boss);
  terminals.get(agentId).output = 'hello\r\r\ntwo\x1b[1Cwords\r\nlast\r';
  assert.equal((await tools.call(boss, 'read_agent_output', { agentId })).text, 'hello\ntwo words\nlast');
});
