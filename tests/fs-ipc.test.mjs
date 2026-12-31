import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);

// The real handlers over a stubbed electron, and an empty temp folder.
async function setup(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-fs-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const handlers = new Map();
  const opened = [];
  const electron = {
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    shell: { openExternal: async (url) => void opened.push(url) },
    dialog: {},
  };
  const id = require.resolve('../dist-electron/ipc/fs.js');
  delete require.cache[id];
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  try {
    require(id).registerFsIpc({ getMainWindow: () => null });
  } finally {
    Module._load = load;
  }

  return {
    dir,
    opened,
    file: (name) => path.join(dir, name),
    call: async (channel, ...args) => handlers.get(channel)({}, ...args),
  };
}

const BAD_NAMES = ['', '   ', '.', '..', 'a/b', '../up', 'a\\b'];

test('rename: moves a file, but refuses to replace another one', async (t) => {
  const { dir, file, call } = await setup(t);
  await fs.writeFile(file('a.txt'), 'A');
  await fs.writeFile(file('b.txt'), 'B');
  await fs.symlink(file('gone'), file('dangling'));

  await assert.rejects(call('fs:rename', file('a.txt'), 'b.txt'));
  await assert.rejects(call('fs:rename', file('a.txt'), 'dangling'));
  assert.equal(await fs.readFile(file('a.txt'), 'utf8'), 'A');
  assert.equal(await fs.readFile(file('b.txt'), 'utf8'), 'B');

  assert.deepEqual(await call('fs:rename', file('a.txt'), ' c.txt '), { path: file('c.txt'), name: 'c.txt' });
  assert.deepEqual((await fs.readdir(dir)).sort(), ['b.txt', 'c.txt', 'dangling']);
  assert.equal(await fs.readFile(file('c.txt'), 'utf8'), 'A');
});

test('rename: changing only the case of a name works', async (t) => {
  const { dir, file, call } = await setup(t);
  await fs.writeFile(file('readme.md'), 'text');
  await call('fs:rename', file('readme.md'), 'README.md');
  assert.deepEqual(await fs.readdir(dir), ['README.md']);
  assert.equal(await fs.readFile(file('README.md'), 'utf8'), 'text');
});

test('create: makes files and folders, and never empties an existing file', async (t) => {
  const { dir, file, call } = await setup(t);
  await fs.writeFile(file('notes.md'), 'keep me');
  await call('fs:createFile', dir, 'notes.md');
  assert.equal(await fs.readFile(file('notes.md'), 'utf8'), 'keep me');

  assert.deepEqual(await call('fs:createFile', dir, ' new.md '), { path: file('new.md'), name: 'new.md' });
  assert.equal(await fs.readFile(file('new.md'), 'utf8'), '');
  await call('fs:createDir', dir, 'sub');
  assert.ok((await fs.stat(file('sub'))).isDirectory());
});

test('create and rename: reject names that are empty or leave the folder, and relative parents', async (t) => {
  const { dir, file, call } = await setup(t);
  const inner = file('inner');
  await fs.mkdir(inner);
  await fs.writeFile(path.join(inner, 'x.txt'), 'x');
  for (const name of BAD_NAMES) {
    await assert.rejects(call('fs:createFile', inner, name), `createFile ${JSON.stringify(name)}`);
    await assert.rejects(call('fs:createDir', inner, name), `createDir ${JSON.stringify(name)}`);
    await assert.rejects(call('fs:rename', path.join(inner, 'x.txt'), name), `rename ${JSON.stringify(name)}`);
  }
  // Run from the temp folder, so a regression cannot write into the repo.
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(inner);
  for (const parent of ['', '.', '../inner']) {
    await assert.rejects(call('fs:createFile', parent, 'f'), `createFile in ${JSON.stringify(parent)}`);
    await assert.rejects(call('fs:createDir', parent, 'd'), `createDir in ${JSON.stringify(parent)}`);
  }
  assert.deepEqual(await fs.readdir(dir), ['inner']);
  assert.deepEqual(await fs.readdir(inner), ['x.txt']);
});

test('readFile: returns exact text, and refuses what saving would corrupt', async (t) => {
  const { file, call } = await setup(t);
  const read = async (name, bytes) => {
    await fs.writeFile(file(name), bytes);
    return call('fs:readFile', file(name));
  };
  const limit = 2 * 1024 * 1024;

  // The byte order mark must survive, or saving the file would drop it.
  assert.deepEqual(await read('bom.txt', '\uFEFFhé\r\n✓'), { ok: true, content: '\uFEFFhé\r\n✓' });
  assert.equal((await read('limit.txt', Buffer.alloc(limit, 'a'))).ok, true);

  const refused = {
    big: await read('big.txt', Buffer.alloc(limit + 1, 'a')),
    binary: await read('bin', Buffer.from([0x50, 0x00, 0x51])),
    latin1: await read('latin1.txt', Buffer.from('caf\xe9', 'latin1')),
    missing: await call('fs:readFile', file('missing')),
  };
  for (const [name, result] of Object.entries(refused)) {
    assert.equal(result.ok, false, name);
    assert.ok(result.error, name);
    assert.equal(result.content, undefined, name);
  }
});

test('writeFile: overlapping saves land in order', async (t) => {
  const { file, call } = await setup(t);
  // The first save is far slower than the last, so without a queue it finishes last and wins.
  const saves = await Promise.all([
    call('fs:writeFile', file('f.txt'), 'x'.repeat(32 * 1024 * 1024)),
    call('fs:writeFile', file('f.txt'), 'second'),
    call('fs:writeFile', file('f.txt'), 'last'),
  ]);
  assert.deepEqual(saves, [{ ok: true }, { ok: true }, { ok: true }]);
  assert.equal(await fs.readFile(file('f.txt'), 'utf8'), 'last');
});

test('writeFile: a failed save is reported and does not block the one queued behind it', async (t) => {
  const { file, call } = await setup(t);
  const [bad, good] = await Promise.all([
    call('fs:writeFile', file('f.txt'), undefined),
    call('fs:writeFile', file('f.txt'), 'good'),
  ]);
  assert.equal(bad.ok, false);
  assert.ok(bad.error);
  assert.deepEqual(good, { ok: true });
  assert.equal(await fs.readFile(file('f.txt'), 'utf8'), 'good');
});

test('readDir: folders first, then names ignoring case, with dotfiles only on request', async (t) => {
  const { dir, file, call } = await setup(t);
  for (const name of ['Zeta', 'alpha', '.git']) await fs.mkdir(file(name));
  for (const name of ['b.txt', 'A.txt', 'C.txt', '.env', '.DS_Store']) await fs.writeFile(file(name), '');

  const names = async (...args) => (await call('fs:readDir', dir, ...args)).map((entry) => entry.name);
  assert.deepEqual(await names(), ['alpha', 'Zeta', 'A.txt', 'b.txt', 'C.txt']);
  assert.deepEqual(await names(true), ['.git', 'alpha', 'Zeta', '.env', 'A.txt', 'b.txt', 'C.txt']);
  assert.deepEqual((await call('fs:readDir', dir))[0], { name: 'alpha', path: file('alpha'), isDirectory: true });
});

test('url:openExternal: opens web links and nothing else', async (t) => {
  const { opened, call } = await setup(t);
  for (const url of [
    'https://example.com/a',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'vscode://file/x',
    'httpsx://example.com',
    '/Applications/Calculator.app',
    'http://localhost:3000',
  ]) {
    await call('url:openExternal', url);
  }
  assert.deepEqual(opened, ['https://example.com/a', 'http://localhost:3000']);
});
