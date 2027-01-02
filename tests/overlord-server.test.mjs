import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// overlord.js reads the home folder when it loads, so it must be a temp one by then.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-overlord-')));
const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };
process.env.HOME = home;
process.env.SHELL = '/bin/sh';
test.after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

const require = createRequire(import.meta.url);
const { McpHttpServer } = require('../dist-electron/mcp/server.js');
const { OverlordService, OVERLORD_BIN_DIR } = require('../dist-electron/mcp/overlord.js');
const { PtyManager } = require('../dist-electron/ptyManager.js');
assert.ok(OVERLORD_BIN_DIR.startsWith(home + path.sep), 'the overlord script must go to the temp home');

const post = (url, body, headers = {}) =>
  fetch(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });

async function mcpServer(t) {
  const server = new McpHttpServer({
    endpoint: (token) =>
      token === 'abc123'
        ? {
            tools: [{ name: 'echo', description: 'd', inputSchema: { type: 'object' } }],
            call: async (name, args) => {
              if (name === 'boom') throw new Error('it broke');
              return { text: `${name}:${args.say}` };
            },
          }
        : undefined,
    text: {},
  });
  t.after(() => server.dispose());
  return `http://127.0.0.1:${await server.listen()}/mcp/abc123`;
}

test('only a POST to a live token is served', async (t) => {
  const url = await mcpServer(t);
  const ping = rpc(1, 'ping');
  assert.equal((await post(url, ping)).status, 200);
  assert.equal((await post(url.replace('abc123', 'abc124'), ping)).status, 404);
  assert.equal((await post(`${url}/more`, ping)).status, 404);
  assert.equal((await post(new URL('/toString', url), ping)).status, 404);
  assert.equal((await fetch(url)).status, 405);
});

test('a client can connect, list the tools and call one', async (t) => {
  const url = await mcpServer(t);
  const ask = async (msg) => (await post(url, msg)).json();
  const init = await ask(rpc(0, 'initialize', { protocolVersion: '2025-03-26' }));
  assert.equal(init.id, 0);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.ok(init.result.capabilities.tools);
  // A notification has no id and gets no answer.
  const note = await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(note.status, 202);
  assert.equal(await note.text(), '');
  assert.deepEqual((await ask(rpc('a', 'tools/list'))).result.tools.map((tool) => tool.name), ['echo']);
  assert.deepEqual(await ask(rpc(2, 'tools/call', { name: 'echo', arguments: { say: 'hi' } })), {
    jsonrpc: '2.0',
    id: 2,
    result: { content: [{ type: 'text', text: 'echo:hi' }], isError: false },
  });
});

test('a batch answers every request in it and no notification', async (t) => {
  const url = await mcpServer(t);
  const replies = await (
    await post(url, [rpc(1, 'ping'), { jsonrpc: '2.0', method: 'notifications/x' }, rpc(2, 'nope')])
  ).json();
  assert.deepEqual(replies.map((r) => [r.id, r.error?.code]), [[1, undefined], [2, -32601]]);
});

test('bad JSON and a throwing tool are reported, and the server keeps serving', async (t) => {
  const url = await mcpServer(t);
  const bad = await post(url, '{"jsonrpc":');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
  for (const body of ['null', '7', '[null]']) {
    const reply = await (await post(url, body)).json();
    assert.equal([reply].flat()[0].error.code, -32600, body);
  }
  const { result } = await (await post(url, rpc(5, 'tools/call', { name: 'boom' }))).json();
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'it broke');
  assert.equal((await post(url, rpc(6, 'ping'))).status, 200);
});

/** The real service over real terminals, each running /bin/sh. */
async function overlords(t) {
  const events = [];
  const ptys = new PtyManager(() => {}, () => {});
  const service = new OverlordService(ptys, {
    spawn: (req) => events.push(['spawn', req.overlordId]) > 0,
    close: () => {},
    started: (id) => events.push(['started', id]),
    ended: (id) => events.push(['ended', id]),
    claudeHook: (id, payload) => events.push(['hook', id, payload]),
    agyState: (id, payload) => events.push(['agy', id, payload]),
    agyHook: (id, payload) => events.push(['agyHook', id, payload]),
    codexHook: (id, payload) => events.push(['codexHook', id, payload]),
  });
  t.after(async () => {
    ptys.killAll();
    service.dispose();
    assert.equal(await ptys.waitForExit('p1', 5000), true);
  });
  const origin = `http://127.0.0.1:${await service.listen()}`;
  // Waits for the prompt: a shell that is still starting can miss the hangup that closes its terminal.
  const openTerminal = async () => {
    await ptys.create({ id: 'p1', cwd: home });
    const deadline = Date.now() + 10_000;
    while (!ptys.output('p1')?.includes('$')) {
      assert.ok(Date.now() < deadline, 'the shell did not start');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await openTerminal();
  const auth = { 'X-JSCode-Secret': service.secret };
  const start = (body = { ptyId: 'p1', cwd: home }, headers = auth) => post(`${origin}/overlord/start`, body, headers);
  const stop = (headers = auth) => post(`${origin}/overlord/stop`, { ptyId: 'p1' }, headers);
  const startUrl = async () => {
    const res = await start();
    assert.equal(res.status, 200);
    return JSON.parse((await res.text()).split('\n')[0]).mcpServers.jscode.url;
  };
  return { events, ptys, service, origin, openTerminal, auth, start, stop, startUrl };
}

const list = rpc(1, 'tools/call', { name: 'list_agents' });

test('the control and report routes refuse a missing or wrong secret', async (t) => {
  const { events, origin, start, stop } = await overlords(t);
  for (const headers of [{}, { 'X-JSCode-Secret': 'wrong' }]) {
    assert.equal((await start(undefined, headers)).status, 403);
    assert.equal((await stop(headers)).status, 403);
    assert.equal((await post(`${origin}/claude/hook`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/agy/state`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/agy/hook`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/codex/hook`, {}, headers)).status, 403);
  }
  assert.deepEqual(events, []);
});

test('start refuses bad JSON, an unknown terminal and a missing folder', async (t) => {
  const { events, start } = await overlords(t);
  assert.equal((await start('{')).status, 400);
  assert.equal((await start('null')).status, 400);
  assert.equal((await start({ ptyId: 'ghost', cwd: home })).status, 404);
  assert.equal((await start({ ptyId: 'p1', cwd: path.join(home, 'missing') })).status, 400);
  assert.deepEqual(events, []);
  // A failed start does not block the next one.
  assert.equal((await start()).status, 200);
});

test('a terminal is an overlord from start to stop, and its token works only then', async (t) => {
  const { events, start, stop, startUrl } = await overlords(t);
  const url = await startUrl();
  assert.deepEqual(events, [['started', 'p1']]);
  assert.equal((await post(url, list)).status, 200);
  assert.equal((await start()).status, 409);

  assert.equal((await stop()).status, 200);
  assert.deepEqual(events, [['started', 'p1'], ['ended', 'p1']]);
  assert.equal((await post(url, list)).status, 404);

  const again = await startUrl();
  assert.notEqual(again, url);
  assert.equal((await post(again, list)).status, 200);
  assert.equal((await post(url, list)).status, 404);
});

test('two starts at once make one overlord', async (t) => {
  const { events, start } = await overlords(t);
  const statuses = (await Promise.all([start(), start()])).map((res) => res.status);
  assert.deepEqual(statuses.sort(), [200, 409]);
  assert.deepEqual(events, [['started', 'p1']]);
});

for (const [how, end] of [
  ['is closed', async ({ ptys }) => ptys.kill('p1')],
  ['restarts', async ({ openTerminal }) => openTerminal()],
  ['exits', async ({ ptys }) => {
    ptys.write('p1', 'exit\r');
    assert.equal(await ptys.waitForExit('p1', 5000), true);
  }],
]) {
  test(`the overlord and its token end when its terminal ${how}`, async (t) => {
    const ctx = await overlords(t);
    const url = await ctx.startUrl();
    await end(ctx);
    assert.deepEqual(ctx.events, [['started', 'p1'], ['ended', 'p1']]);
    assert.equal((await post(url, list)).status, 404);
  });
}

test('a terminal that closes while its overlord is starting does not become one', async (t) => {
  const { events, ptys, start } = await overlords(t);
  const { realpath } = fs.promises;
  t.mock.method(fs.promises, 'realpath', async (...args) => {
    ptys.kill('p1');
    return realpath(...args);
  });
  assert.equal((await start()).status, 409);
  assert.deepEqual(events, []);
});

test('a claude hook and an agy state reach the terminal that sent them', async (t) => {
  const { events, origin, auth } = await overlords(t);
  const headers = { ...auth, 'X-JSCode-Pty': 'p1' };
  assert.equal((await post(`${origin}/claude/hook`, { a: 1 }, headers)).status, 200);
  assert.equal((await post(`${origin}/agy/state`, { b: 2 }, headers)).status, 200);
  assert.equal((await post(`${origin}/agy/hook`, { c: 3 }, headers)).status, 200);
  assert.equal((await post(`${origin}/codex/hook`, { d: 4 }, headers)).status, 200);
  assert.equal((await post(`${origin}/claude/hook`, '{', headers)).status, 400);
  assert.deepEqual(events, [
    ['hook', 'p1', { a: 1 }],
    ['agy', 'p1', { b: 2 }],
    ['agyHook', 'p1', { c: 3 }],
    ['codexHook', 'p1', { d: 4 }],
  ]);
});

test('the installed overlord script runs claude as an overlord of its folder, then ends it', async (t) => {
  const { events, service, origin } = await overlords(t);
  await service.installScript();
  const root = path.join(home, 'my "odd\\ app');
  const bin = path.join(home, 'fake-bin');
  fs.mkdirSync(root);
  fs.mkdirSync(bin);
  // Stands in for claude: keeps its arguments, uses its MCP server once, and fails with 7.
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
for a in "$@"; do printf '%s\\n' "$a"; done > "$HOME/args"
url=$(printf '%s' "$4" | sed 's/.*"url":"\\([^"]*\\)".*/\\1/')
curl -sS -X POST --data-binary '${JSON.stringify(list)}' "$url" > "$HOME/reply"
exit 7
`,
    { mode: 0o755 }
  );
  const run = async (extraEnv) => {
    const child = spawn(path.join(OVERLORD_BIN_DIR, 'overlord'), ['--resume', 'two words'], {
      cwd: root,
      // The only claude on this PATH is the fake one.
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...extraEnv },
      stdio: 'ignore',
      timeout: 10_000,
    });
    return (await once(child, 'exit'))[0];
  };

  assert.equal(await run({}), 1, 'outside a JS Code terminal it refuses');
  assert.equal(fs.existsSync(path.join(home, 'args')), false);

  const env = { JSCODE_PTY_ID: 'p1', JSCODE_OVERLORD_URL: origin, JSCODE_OVERLORD_SECRET: service.secret };
  assert.equal(await run(env), 7);
  const args = fs.readFileSync(path.join(home, 'args'), 'utf8').trimEnd().split('\n');
  assert.deepEqual([args[0], args[1], args[2], args[4]], [
    '--permission-mode', 'acceptEdits', '--mcp-config', '--append-system-prompt',
  ]);
  assert.ok(args[5].includes(root), 'the instructions name the folder it was started in');
  assert.deepEqual(args.slice(6), ['--resume', 'two words']);
  const reply = JSON.parse(fs.readFileSync(path.join(home, 'reply'), 'utf8'));
  assert.equal(reply.result.content[0].text, '[]');
  assert.deepEqual(events, [['started', 'p1'], ['ended', 'p1']]);
});
