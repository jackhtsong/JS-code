import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import Module, { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const run = promisify(execFile);

// The real handlers over a stubbed electron. https://github.com/acme/<name> is served from <root>/remotes/<name>.
async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-clone-')));
  const env = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await fs.rm(root, { recursive: true, force: true });
  });
  const remotes = path.join(root, 'remotes');
  const parentDir = path.join(root, 'projects');
  await fs.mkdir(path.join(remotes, 'app'), { recursive: true });
  await fs.mkdir(parentDir);
  await fs.writeFile(
    path.join(root, 'gitconfig'),
    `[user]\n\tname = Test\n\temail = test@example.com\n[url "file://${remotes}/"]\n\tinsteadOf = https://github.com/acme/\n`
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' });

  const git = (...args) => run('git', args, { cwd: path.join(remotes, 'app') });
  await git('init', '-q', '-b', 'main');
  await fs.writeFile(path.join(remotes, 'app', 'a.txt'), 'main');
  await git('add', '-A');
  await git('commit', '-qm', 'first');
  await git('checkout', '-qb', 'dev');
  await fs.writeFile(path.join(remotes, 'app', 'a.txt'), 'dev');
  await git('commit', '-qam', 'second');
  await git('checkout', '-q', 'main');

  const handlers = new Map();
  const electron = { ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) }, shell: {}, dialog: {} };
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  let dispose;
  try {
    const id = require.resolve('../dist-electron/ipc/git.js');
    delete require.cache[id];
    dispose = require(id).registerGitIpc({ getMainWindow: () => null });
  } finally {
    Module._load = load;
  }
  t.after(() => dispose());
  return {
    root,
    parentDir,
    dispose,
    clone: (url, folderName = '') => handlers.get('git:clone')({}, { url, parentDir, folderName }),
    cancel: () => handlers.get('git:cancelClone')({}),
    read: (...parts) => fs.readFile(path.join(parentDir, ...parts), 'utf-8'),
  };
}

test('clone: names the folder after the repo, or as asked, and follows a branch URL', async (t) => {
  const { parentDir, clone, read } = await setup(t);
  assert.deepEqual(await clone('acme/app'), { ok: true, path: path.join(parentDir, 'app'), name: 'app' });
  assert.equal(await read('app', 'a.txt'), 'main');

  const url = 'https://github.com/acme/app/tree/dev';
  assert.deepEqual(await clone(url, ' mine '), { ok: true, path: path.join(parentDir, 'mine'), name: 'mine' });
  assert.equal(await read('mine', 'a.txt'), 'dev');
});

test('clone: reports failures, and leaves existing files alone', async (t) => {
  const { parentDir, clone, read } = await setup(t);
  await fs.mkdir(path.join(parentDir, 'app'));
  await fs.writeFile(path.join(parentDir, 'app', 'mine.txt'), 'keep');

  const taken = await clone('acme/app');
  assert.equal(taken.ok, false);
  assert.match(taken.error, /already exists/);
  assert.equal(await read('app', 'mine.txt'), 'keep');

  assert.match((await clone('acme/missing')).error, /remotes\/missing/);

  for (const [url, name] of [['acme/missing'], ['not a url'], ['--upload-pack=evil'], ['acme/app', '../up']]) {
    const result = await clone(url, name);
    assert.equal(result.ok, false, url);
    assert.ok(result.error, url);
  }
  assert.deepEqual(await fs.readdir(parentDir), ['app']);
});

for (const how of ['cancel', 'dispose']) {
  test(`clone: ${how} stops it and removes the partial folder`, async (t) => {
    const ctx = await setup(t);
    // Git starts this instead of ssh, and it never answers.
    const started = path.join(ctx.root, 'started');
    const ssh = path.join(ctx.root, 'ssh');
    await fs.writeFile(ssh, `#!/bin/sh\ntouch '${started}'\nexec sleep 60\n`, { mode: 0o755 });
    process.env.GIT_SSH = ssh;

    const pending = ctx.clone('ssh://git@example.invalid:22/acme/app.git');
    for (let i = 0; i < 500 && !(await fs.stat(started).catch(() => null)); i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(await fs.readdir(ctx.parentDir), ['app']);
    ctx[how]();
    assert.equal((await pending).ok, false);
    assert.deepEqual(await fs.readdir(ctx.parentDir), []);
  });
}
