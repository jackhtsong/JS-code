import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { McpHttpServer } = require('../dist-electron/mcp/server.js');
const { AgentMcpService } = require('../dist-electron/mcp/agentMcp.js');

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

async function hookServer(t) {
  const events = [];
  const service = new AgentMcpService({
    claudeHook: (id, payload) => events.push(['hook', id, payload]),
    agyState: (id, payload) => events.push(['agy', id, payload]),
    agyHook: (id, payload) => events.push(['agyHook', id, payload]),
    codexHook: (id, payload) => events.push(['codexHook', id, payload]),
  });
  t.after(() => service.dispose());
  const origin = `http://127.0.0.1:${await service.listen()}`;
  return { events, origin, auth: { 'X-JSCode-Secret': service.secret } };
}

test('the report routes refuse a missing or wrong secret', async (t) => {
  const { events, origin } = await hookServer(t);
  for (const headers of [{}, { 'X-JSCode-Secret': 'wrong' }]) {
    assert.equal((await post(`${origin}/claude/hook`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/agy/state`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/agy/hook`, {}, headers)).status, 403);
    assert.equal((await post(`${origin}/codex/hook`, {}, headers)).status, 403);
  }
  assert.deepEqual(events, []);
});

test('agent hook events reach the terminal that sent them', async (t) => {
  const { events, origin, auth } = await hookServer(t);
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

test('agent output preserves cursor spacing and the last redraw', () => {
  const { stripAnsi } = require('../dist-electron/mcp/tools.js');
  assert.equal(stripAnsi('old\rnew\x1b[2Ctext\r\r\n\x1b[32mok\x1b[0m'), 'new text\nok');
});
