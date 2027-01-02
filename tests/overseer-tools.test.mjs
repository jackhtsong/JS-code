import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { OverseerTools } = createRequire(import.meta.url)('../dist-electron/mcp/overseerTools.js');
const { DevServerManager } = createRequire(import.meta.url)('../dist-electron/devServers.js');

function setup({ pinnedRoots = ['/workspace/alpha', '/workspace/beta'], runningAgents = [] } = {}) {
  const ptyOutputs = new Map();
  const ptyStatuses = new Map();
  const savedCommands = [];
  const startedCalls = [];
  const stoppedIds = [];
  const openedUrls = [];
  const servers = new Map();
  const serverLogs = new Map();

  const realUrlValidator = new DevServerManager({
    getPinnedRoots: () => pinnedRoots,
    openExternalUrl: (url) => {
      openedUrls.push(url);
    },
    onUpdate: () => {},
    onLog: () => {},
  });

  const devServers = {
    async start(opts) {
      startedCalls.push(opts);
      if (opts.projectRoot.includes('forbidden')) {
        return { ok: false, error: `Project root "${opts.projectRoot}" is outside pinned folders.` };
      }
      const server = {
        id: `srv_${startedCalls.length}`,
        projectRoot: opts.projectRoot,
        label: opts.label || 'alpha',
        command: opts.command,
        status: 'running',
        url: 'http://localhost:5173',
        exitCode: null,
        startedAt: 1000,
      };
      servers.set(server.id, server);
      return { ok: true, server };
    },
    stop(id) {
      stoppedIds.push(id);
      if (!servers.has(id)) return false;
      servers.get(id).status = 'exited';
      return true;
    },
    list() {
      return [...servers.values()];
    },
    getLogs(id, lines) {
      const raw = serverLogs.get(id);
      if (!raw) return '';
      if (typeof lines !== 'number') return raw;
      return raw.trimEnd().split('\n').slice(-lines).join('\n');
    },
    openUrl(url) {
      return realUrlValidator.openUrl(url);
    },
  };

  const ptys = {
    output: (id) => ptyOutputs.get(id),
    status: (id) => ({ status: ptyStatuses.get(id) ?? 'exited' }),
  };

  const tools = new OverseerTools({
    ptys,
    devServers,
    getPinnedRoots: () => pinnedRoots,
    getRunningAgents: () => runningAgents,
    saveDevServerCommand: (projectRoot, entry) => {
      savedCommands.push({ projectRoot, entry });
    },
  });

  return {
    tools,
    ptyOutputs,
    ptyStatuses,
    savedCommands,
    startedCalls,
    stoppedIds,
    openedUrls,
    servers,
    serverLogs,
  };
}

test('exposes workspace, agent and dev-server tools', () => {
  const { tools } = setup();
  const names = tools.tools.map((t) => t.name);

  for (const expected of [
    'list_pinned_projects',
    'list_running_agents',
    'read_agent_output',
    'start_dev_server',
    'stop_dev_server',
    'list_dev_servers',
    'read_server_output',
    'open_server_url',
    'spawn_agent',
    'send_to_agent',
    'close_agent',
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
});

test('list_pinned_projects and list_running_agents return workspace metadata', async () => {
  const runningAgents = [
    { id: 'pane-1', label: 'Claude', cliKind: 'claude', cwd: '/workspace/alpha', status: 'running' },
    { id: 'pane-2', label: 'Codex', cliKind: 'codex', cwd: '/workspace/beta', status: 'running' },
  ];
  const { tools } = setup({ runningAgents });

  const pinnedRes = await tools.call('list_pinned_projects', {});
  assert.equal(pinnedRes.isError, undefined);
  assert.deepEqual(JSON.parse(pinnedRes.text), [
    { path: '/workspace/alpha', name: 'alpha' },
    { path: '/workspace/beta', name: 'beta' },
  ]);

  const agentsRes = await tools.call('list_running_agents', {});
  assert.equal(agentsRes.isError, undefined);
  assert.deepEqual(JSON.parse(agentsRes.text), runningAgents);
});

test('read_agent_output strips ANSI codes, caps lines, and handles missing output', async () => {
  const { tools, ptyOutputs, ptyStatuses } = setup();

  assert.equal((await tools.call('read_agent_output', {})).isError, true);

  ptyStatuses.set('gone', 'exited');
  const missing = await tools.call('read_agent_output', { agentId: 'gone' });
  assert.equal(missing.isError, undefined);
  assert.match(missing.text, /exited/);

  const lines = Array.from({ length: 450 }, (_, i) => `\x1b[32mline ${i + 1}\x1b[0m`);
  ptyOutputs.set('pane-1', lines.join('\r\n') + '\r\n');

  const defaultOut = (await tools.call('read_agent_output', { agentId: 'pane-1' })).text.split('\n');
  assert.equal(defaultOut.length, 80);
  assert.equal(defaultOut[0], 'line 371');
  assert.equal(defaultOut.at(-1), 'line 450');

  const maxOut = (await tools.call('read_agent_output', { agentId: 'pane-1', lines: 9999 })).text.split('\n');
  assert.equal(maxOut.length, 400);
  assert.equal(maxOut[0], 'line 51');

  const minOut = (await tools.call('read_agent_output', { agentId: 'pane-1', lines: 0 })).text.split('\n');
  assert.equal(minOut.length, 1);
  assert.equal(minOut[0], 'line 450');
});

test('start_dev_server caches command by default and skips caching when cacheCommand is false', async () => {
  const { tools, savedCommands } = setup();

  assert.equal((await tools.call('start_dev_server', { command: 'npm run dev' })).isError, true);
  assert.equal((await tools.call('start_dev_server', { projectRoot: '/workspace/alpha' })).isError, true);

  const res1 = await tools.call('start_dev_server', {
    projectRoot: '/workspace/alpha',
    command: 'npm run dev',
    label: 'Alpha Web',
  });
  assert.equal(res1.isError, undefined);
  const parsed1 = JSON.parse(res1.text);
  assert.equal(parsed1.ok, true);
  assert.equal(parsed1.server.id, 'srv_1');
  assert.deepEqual(savedCommands, [
    { projectRoot: '/workspace/alpha', entry: { command: 'npm run dev', label: 'Alpha Web' } },
  ]);

  const res2 = await tools.call('start_dev_server', {
    projectRoot: '/workspace/beta',
    command: 'pnpm dev',
    cacheCommand: false,
  });
  assert.equal(res2.isError, undefined);
  assert.equal(savedCommands.length, 1);

  const failed = await tools.call('start_dev_server', {
    projectRoot: '/forbidden/app',
    command: 'npm run dev',
  });
  assert.equal(failed.isError, true);
  assert.equal(savedCommands.length, 1);
});

test('stop_dev_server, list_dev_servers, read_server_output, and open_server_url work and validate inputs', async () => {
  const { tools, serverLogs, openedUrls } = setup();

  await tools.call('start_dev_server', {
    projectRoot: '/workspace/alpha',
    command: 'npm run dev',
  });

  const listed = JSON.parse((await tools.call('list_dev_servers', {})).text);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'srv_1');

  const emptyLogs = await tools.call('read_server_output', { serverId: 'srv_1' });
  assert.equal(emptyLogs.text, '(No output yet.)');

  serverLogs.set('srv_1', 'first\nsecond\nthird\n');
  const tailLogs = await tools.call('read_server_output', { serverId: 'srv_1', lines: 2 });
  assert.equal(tailLogs.text, 'second\nthird');
  assert.equal((await tools.call('read_server_output', {})).isError, true);

  const openOk = await tools.call('open_server_url', { url: 'http://localhost:5173/app' });
  assert.equal(openOk.isError, undefined);
  assert.deepEqual(openedUrls, ['http://localhost:5173/app']);

  for (const badUrl of ['https://example.com', 'file:///etc/passwd', 'http://localhost']) {
    const res = await tools.call('open_server_url', { url: badUrl });
    assert.equal(res.isError, true, `expected ${badUrl} to be rejected`);
  }
  assert.equal((await tools.call('open_server_url', {})).isError, true);

  const stopOk = await tools.call('stop_dev_server', { serverId: 'srv_1' });
  assert.equal(stopOk.isError, undefined);
  assert.match(stopOk.text, /Stopped dev server "srv_1"/);

  assert.equal((await tools.call('stop_dev_server', { serverId: 'unknown' })).isError, true);
  assert.equal((await tools.call('stop_dev_server', {})).isError, true);
  assert.equal((await tools.call('no_such_tool', {})).isError, true);
});
