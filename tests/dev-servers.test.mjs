import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { DevServerManager } = createRequire(import.meta.url)('../dist-electron/devServers.js');

function waitFor(predicate, timeoutMs = 5000, intervalMs = 25) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      try {
        const value = predicate();
        if (value) {
          resolve(value);
          return;
        }
      } catch (err) {
        reject(err);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function setup(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-dev-servers-')));
  const pinned = path.join(base, 'pinned-app');
  const sub = path.join(pinned, 'packages', 'web');
  const outside = path.join(base, 'pinned-app-outside');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(pinned, 'file.txt'), 'hello');
  fs.symlinkSync(outside, path.join(pinned, 'escape-link'));

  const openedUrls = [];
  const updates = [];
  const logChunks = [];

  const manager = new DevServerManager({
    getPinnedRoots: () => [pinned],
    openExternalUrl: (url) => {
      openedUrls.push(url);
    },
    onUpdate: (servers) => {
      updates.push(servers);
    },
    onLog: (id, chunk) => {
      logChunks.push({ id, chunk });
    },
  });

  t.after(() => {
    manager.stopAll();
    fs.rmSync(base, { recursive: true, force: true });
  });

  return { base, pinned, sub, outside, openedUrls, updates, logChunks, manager };
}

test('rejects projectRoot outside pinnedRoots, symlinks escaping pinnedRoots, and invalid inputs', async (t) => {
  const { base, pinned, outside, manager } = setup(t);

  const badRoots = [
    '',
    '   ',
    outside,
    base,
    path.join(pinned, 'escape-link'),
    path.join(pinned, 'missing-dir'),
    path.join(pinned, 'file.txt'),
  ];

  for (const projectRoot of badRoots) {
    const res = await manager.start({ projectRoot, command: 'sleep 1' });
    assert.equal(res.ok, false, `expected rejection for projectRoot=${JSON.stringify(projectRoot)}`);
    assert.ok(res.error);
  }

  const emptyCmd = await manager.start({ projectRoot: pinned, command: '   ' });
  assert.equal(emptyCmd.ok, false);
  assert.deepEqual(manager.list(), []);
});

test('starts a server, normalizes ANSI-colored 0.0.0.0 URL to localhost, opens once, and strips ANSI from logs', async (t) => {
  const { pinned, openedUrls, manager } = setup(t);

  const started = await manager.start({
    projectRoot: pinned,
    command: `printf '\\033[1;32mServer ready at \\033[4mhttp://0.0.0.0:4567/app\\033[0m\\nline two\\n'; sleep 30`,
    label: 'My App',
  });

  assert.equal(started.ok, true, started.error);
  assert.ok(started.server);
  const { id } = started.server;

  const running = await waitFor(() => {
    const found = manager.list().find((s) => s.id === id);
    return found && found.status === 'running' && found.url ? found : null;
  });

  assert.equal(running.status, 'running');
  assert.equal(running.url, 'http://localhost:4567/app');
  assert.equal(running.label, 'My App');
  assert.deepEqual(openedUrls, ['http://localhost:4567/app']);

  await waitFor(() => manager.getLogs(id).includes('line two'));
  const logs = manager.getLogs(id);
  assert.ok(!logs.includes('\x1b['), `expected ANSI codes stripped, got: ${JSON.stringify(logs)}`);
  assert.match(logs, /Server ready at http:\/\/0\.0\.0\.0:4567\/app/);
  assert.equal(manager.getLogs(id, 1), 'line two');
});

test('calling start() again for the same pinned folder while running returns alreadyRunning without spawning a duplicate', async (t) => {
  const { pinned, openedUrls, manager } = setup(t);

  const first = await manager.start({
    projectRoot: pinned,
    command: `printf 'http://0.0.0.0:4568/dashboard\\n'; sleep 30`,
  });
  assert.equal(first.ok, true, first.error);
  const id = first.server.id;

  await waitFor(() => {
    const found = manager.list().find((s) => s.id === id);
    return found && found.status === 'running' && found.url ? found : null;
  });
  assert.deepEqual(openedUrls, ['http://localhost:4568/dashboard']);

  const second = await manager.start({
    projectRoot: pinned,
    command: `printf 'should not run\\n'; sleep 30`,
  });
  assert.equal(second.ok, true);
  assert.equal(second.alreadyRunning, true);
  assert.equal(second.server.id, id);
  assert.equal(manager.list().length, 1);
  assert.deepEqual(openedUrls, [
    'http://localhost:4568/dashboard',
    'http://localhost:4568/dashboard',
  ]);

  const third = await manager.start({
    projectRoot: pinned,
    command: `printf 'still should not run\\n'; sleep 30`,
    autoOpen: false,
  });
  assert.equal(third.ok, true);
  assert.equal(third.alreadyRunning, true);
  assert.equal(openedUrls.length, 2);
});

test('openUrl() allows localhost and 127.0.0.1 with ports and rejects external, file, portless, and malformed URLs', (t) => {
  const { openedUrls, manager } = setup(t);

  assert.deepEqual(manager.openUrl('http://localhost:3000'), { ok: true });
  assert.deepEqual(manager.openUrl('https://127.0.0.1:8080/foo'), { ok: true });
  assert.deepEqual(openedUrls, ['http://localhost:3000/', 'https://127.0.0.1:8080/foo']);

  for (const bad of [
    'https://example.com',
    'https://example.com:443/path',
    'file:///etc/passwd',
    'http://localhost',
    'http://127.0.0.1/no-port',
    'javascript:alert(1)',
    'not a valid url',
  ]) {
    const res = manager.openUrl(bad);
    assert.equal(res.ok, false, `expected openUrl(${JSON.stringify(bad)}) to fail`);
    assert.ok(res.error);
  }
  assert.equal(openedUrls.length, 2);
});

test('stop() and stopAll() cleanly terminate running server processes', async (t) => {
  const { pinned, sub, manager } = setup(t);

  const first = await manager.start({
    projectRoot: pinned,
    command: `printf 'http://localhost:4569\\n'; sleep 30`,
    autoOpen: false,
  });
  assert.equal(first.ok, true, first.error);
  const firstId = first.server.id;

  await waitFor(() => manager.list().find((s) => s.id === firstId && s.status === 'running'));

  assert.equal(manager.stop(firstId), true);
  const exited = await waitFor(() => {
    const found = manager.list().find((s) => s.id === firstId);
    return found && found.status === 'exited' ? found : null;
  });
  assert.equal(exited.status, 'exited');
  assert.equal(manager.stop(firstId), false);
  assert.equal(manager.stop('nonexistent'), false);

  const second = await manager.start({
    projectRoot: sub,
    command: `printf 'http://localhost:4570\\n'; sleep 30`,
    autoOpen: false,
  });
  assert.equal(second.ok, true, second.error);
  const secondId = second.server.id;
  await waitFor(() => manager.list().find((s) => s.id === secondId && s.status === 'running'));

  manager.stopAll();
  assert.deepEqual(manager.list(), []);
});

test('remove() ends the server with everything it started, and takes it off the list', async (t) => {
  const { pinned, manager, updates } = setup(t);
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // The inner process ignores SIGTERM and holds none of the server's output.
  const started = await manager.start({
    projectRoot: pinned,
    command: `/bin/sh -c 'trap "" TERM; while :; do sleep 0.2; done' >/dev/null 2>&1 & echo "child $!"; sleep 30`,
  });
  const { id } = started.server;
  const child = Number((await waitFor(() => /child (\d+)/.exec(manager.getLogs(id))))[1]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(alive(child));

  assert.equal(await manager.remove(id), true);
  assert.deepEqual(manager.list(), []);
  assert.deepEqual(updates.at(-1), []);
  await waitFor(() => !alive(child));

  assert.equal(await manager.remove(id), false, 'already removed');

  const exited = await manager.start({ projectRoot: pinned, command: 'true' });
  await waitFor(() => manager.list()[0]?.status === 'exited');
  assert.equal(await manager.remove(exited.server.id), true);
  assert.deepEqual(manager.list(), []);
});
