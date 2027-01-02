import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);

test('Overseer IPC hands a fresh task to a CLI and routes its saved result back', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'jscode-worker-')));
  const handlers = new Map();
  const register = (channel, listener) => handlers.set(channel, listener);
  const electron = require.resolve('electron');
  const previous = require.cache[electron];
  require.cache[electron] = { exports: {
    app: { getPath: () => dir },
    ipcMain: { handle: register, on: register },
  }};
  const shell = process.env.SHELL;
  t.after(() => {
    if (previous) require.cache[electron] = previous;
    else delete require.cache[electron];
    if (shell) process.env.SHELL = shell;
    else delete process.env.SHELL;
    rmSync(dir, { recursive: true, force: true });
  });
  const { setWorkspaceRoots } = require('../dist-electron/ipc/settings.js');
  setWorkspaceRoots(() => [dir]);
  process.env.SHELL = join(dir, 'stub');
  writeFileSync(process.env.SHELL, `#!/bin/sh
case "$3" in *"Check widget"*) ;; *) exit 9 ;; esac
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Widget OK"}}'
echo '{"type":"turn.completed"}'
`, { mode: 0o755 });
  const { registerOverseerIpc } = require('../dist-electron/ipc/overseer.js');
  const { registerChatIpc } = require('../dist-electron/ipc/chat.js');
  const { AgentChats } = require('../dist-electron/agentChats.js');
  const sent = [];
  const ctx = { getMainWindow: () => ({
    isDestroyed: () => false,
    webContents: { isDestroyed: () => false, send: (channel, payload) => sent.push({ channel, payload }) },
  }) };
  const ptys = { waitForExit: async () => true };
  const { dispatcher, overseerTools, team } = registerOverseerIpc(ctx, ptys, {}, () => '', id => chat.abort(id));
  let delegated = false;
  const chat = registerChatIpc(ctx, new AgentChats(() => {}), ptys, undefined, {
    service: team, queue: dispatcher.queue, getMcp: async () => { delegated = true; },
  });
  t.after(() => { chat.dispose(); dispatcher.pause(); dispatcher.queue.close(); });
  handlers.get('overseer:syncAgents')(null, []);
  const task = JSON.parse((await overseerTools.call('spawn_agent', {
    cwd: dir, prompt: 'Check widget', fresh: true, cli: 'codex',
  })).text);
  await t.waitFor(() => assert.equal(sent[0]?.channel, 'overseer:spawn'));
  const { agentId, cli, cwd, prompt } = sent[0].payload;
  const result = await handlers.get('chat:send')(null, { id: agentId, cliKind: cli, cwd, prompt, turn: 1 });
  assert.equal(result.ok, true);
  await t.waitFor(() => assert.ok(sent.some(e => e.channel === 'overseer:prompt')));
  const reports = sent.filter(e => e.channel === 'overseer:prompt');
  assert.equal(reports.length, 1);
  assert.equal(reports[0].payload.agentId, 'overseer');
  assert.match(reports[0].payload.text, /Widget OK/);
  assert.equal(delegated, false);
  assert.equal(dispatcher.queue.get(task.taskId).result, 'Widget OK');
});
