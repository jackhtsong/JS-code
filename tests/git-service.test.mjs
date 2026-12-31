import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const { getCurrentBranch, getGitChanges, getGitFileDiff, getGitWatchDirs } = require('../dist-electron/gitService.js');
const { GitWatcher } = require('../dist-electron/gitWatcher.js');

// This process never sees the user's Git config, nor the variables Git sets when it runs a hook.
for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

async function tempDir(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-git-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function makeRepo(t, files) {
  const root = path.join(await tempDir(t), 'repo');
  await fs.mkdir(root);
  const git = async (...args) => (await run('git', args, { cwd: root })).stdout;
  const write = async (name, content) => {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  };
  await git('init', '-q', '-b', 'main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.com');
  if (files) {
    for (const [name, content] of Object.entries(files)) await write(name, content);
    await git('add', '-A');
    await git('commit', '-qm', 'first');
  }
  return { root, git, write };
}

async function until(condition, what, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const lines = (n, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i}\n`).join('');

test('changes: every kind of change has its status, staging, counts and path', async (t) => {
  const { root, git, write } = await makeRepo(t, {
    'edited.txt': 'one\ntwo\n',
    'both.txt': 'a\n',
    'gone.txt': 'x\ny\n',
    'old name.txt': lines(20),
    'same.txt': 'same\n',
  });
  await write('edited.txt', 'one\nTWO\nthree\n');
  await write('both.txt', 'a\nb\n');
  await git('add', 'both.txt');
  await write('both.txt', 'a\nb\nc\n');
  await fs.rm(path.join(root, 'gone.txt'));
  await git('mv', 'old name.txt', 'new name.txt');
  await write('new name.txt', lines(20) + 'more\n');
  await git('add', 'new name.txt');
  await write('added é "q".txt', 'n\n');
  await git('add', '-A', '--', 'added é "q".txt');
  await write('dir/untracked.txt', 'u\n');

  const changes = await getGitChanges(root);
  assert.equal(changes.ok, true);
  assert.equal(changes.repoRoot, root);
  assert.equal(changes.branch, 'main');
  const byPath = Object.fromEntries(
    changes.files.map(({ relPath, absPath, ...rest }) => {
      assert.equal(absPath, path.join(root, relPath));
      return [relPath.normalize('NFC'), rest];
    })
  );
  assert.deepEqual(byPath, {
    'edited.txt': { status: 'M', staged: false, added: 2, deleted: 1 },
    'both.txt': { status: 'M', staged: true, added: 2, deleted: 0 },
    'gone.txt': { status: 'D', staged: false, added: 0, deleted: 2 },
    'new name.txt': { status: 'R', staged: true, added: 1, deleted: 0 },
    'added é "q".txt': { status: 'A', staged: true, added: 1, deleted: 0 },
    'dir/untracked.txt': { status: '?', staged: false, added: 0, deleted: 0 },
  });
});

test('changes: from a symlinked subfolder, paths stay in the tree the user opened', async (t) => {
  const { root, write } = await makeRepo(t, { 'sub/a.txt': 'a\n' });
  const link = path.join(path.dirname(root), 'link');
  await fs.symlink(root, link);
  await write('sub/a.txt', 'b\n');
  const changes = await getGitChanges(path.join(link, 'sub'));
  assert.equal(changes.repoRoot, link);
  assert.deepEqual(changes.files.map((file) => file.absPath), [path.join(link, 'sub/a.txt')]);
});

test('changes: a clean repo is ok and empty, a plain folder is an error', async (t) => {
  const { root } = await makeRepo(t, { 'a.txt': 'a\n' });
  assert.deepEqual(await getGitChanges(root), { ok: true, repoRoot: root, branch: 'main', files: [] });
  for (const cwd of [await tempDir(t), '']) {
    const changes = await getGitChanges(cwd);
    assert.equal(changes.ok, false);
    assert.ok(changes.error);
  }
});

test('a repo with no commits still shows its branch, changes and diffs', async (t) => {
  const { root, git, write } = await makeRepo(t);
  await write('first.txt', 'hello\n');
  await git('add', '.');
  const changes = await getGitChanges(root);
  assert.equal(changes.branch, 'main');
  assert.deepEqual(changes.files.map((f) => [f.relPath, f.status, f.added]), [['first.txt', 'A', 1]]);
  assert.match((await getGitFileDiff(root, 'first.txt', 'A')).diff, /^\+hello$/m);
});

test('branch: follows a checkout, and is not a branch name when detached', async (t) => {
  const { root, git } = await makeRepo(t, { 'a.txt': 'a\n' });
  await git('checkout', '-qb', 'feature/x');
  assert.equal(await getCurrentBranch(root), 'feature/x');
  await git('checkout', '-q', '--detach');
  assert.equal(await getCurrentBranch(root), 'HEAD');
  assert.equal(await getCurrentBranch(await tempDir(t)), '');
});

test('diff: a tracked file shows staged and unstaged edits together, and only its own', async (t) => {
  const { root, git, write } = await makeRepo(t, { 'a.txt': lines(3), 'other.txt': 'o\n', 'gone.txt': 'bye\n' });
  await write('a.txt', lines(3) + 'staged\n');
  await git('add', 'a.txt');
  await write('a.txt', lines(3) + 'staged\nunstaged\n');
  await write('other.txt', 'changed\n');
  await fs.rm(path.join(root, 'gone.txt'));

  const { ok, diff } = await getGitFileDiff(root, 'a.txt', 'M');
  assert.equal(ok, true);
  assert.match(diff, /^\+staged$/m);
  assert.match(diff, /^\+unstaged$/m);
  assert.doesNotMatch(diff, /other\.txt/);
  assert.match((await getGitFileDiff(root, 'gone.txt', 'D')).diff, /^-bye$/m);
});

test('diff: an untracked text file is all additions; binary and huge files are not dumped', async (t) => {
  const { root, write } = await makeRepo(t, { 'a.txt': 'a\n' });
  await write('new.txt', 'one\n\nthree\n');
  assert.deepEqual(await getGitFileDiff(root, 'new.txt', '?'), {
    ok: true,
    diff: '--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,3 @@\n+one\n+\n+three',
  });
  await write('bin', Buffer.from([1, 0, 2]));
  await write('huge.txt', Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
  for (const [name, reason] of [['bin', /binary/i], ['huge.txt', /too large/i]]) {
    const { ok, diff } = await getGitFileDiff(root, name, '?');
    assert.equal(ok, true);
    assert.match(diff, reason);
    assert.ok(diff.length < 200);
  }
  assert.equal((await getGitFileDiff(root, 'missing.txt', '?')).ok, false);
});

test('watch dirs: a worktree needs its own Git folder and the shared one', async (t) => {
  const { root, git } = await makeRepo(t, { 'sub/a.txt': 'a\n' });
  const tree = path.join(path.dirname(root), 'tree');
  await git('worktree', 'add', '-q', tree);
  assert.deepEqual(await getGitWatchDirs(root), [path.join(root, '.git')]);
  assert.deepEqual(await getGitWatchDirs(path.join(root, 'sub')), [path.join(root, '.git')]);
  assert.deepEqual((await getGitWatchDirs(tree)).sort(), [
    path.join(root, '.git'),
    path.join(root, '.git/worktrees/tree'),
  ]);
  assert.deepEqual(await getGitWatchDirs(await tempDir(t)), []);
});

test('watcher: a commit in a watched repo is noticed', async (t) => {
  const { root, git } = await makeRepo(t, { 'a.txt': 'a\n' });
  let calls = 0;
  const watcher = new GitWatcher(() => calls++);
  t.after(() => watcher.dispose());
  await watcher.setRoots([root]);
  await git('commit', '-q', '--allow-empty', '-m', 'second');
  await until(() => calls > 0, 'the commit to be noticed');
});

// Replaces the OS file watcher, so a test decides exactly which events arrive.
function fakeWatch(t) {
  const open = new Map();
  t.mock.method(nodeFs, 'watch', (dir, options, listener) => {
    const watcher = new EventEmitter();
    watcher.close = () => open.delete(dir);
    open.set(dir, listener ?? options);
    return watcher;
  });
  return { dirs: () => [...open.keys()].sort(), emit: (dir, name) => open.get(dir)('change', name) };
}

test('watcher: a burst is one notification, and locks and raw objects are none', async (t) => {
  const { root } = await makeRepo(t, { 'a.txt': 'a\n' });
  const gitDir = path.join(root, '.git');
  const { emit } = fakeWatch(t);
  let calls = 0;
  const watcher = new GitWatcher(() => calls++);
  t.after(() => watcher.dispose());
  await watcher.setRoots([root]);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const name of ['index.lock', 'objects', 'objects/ab/cdef', 'refs/heads/main.lock']) emit(gitDir, name);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 0);

  for (const name of ['HEAD', 'index', 'refs/heads/main', null]) emit(gitDir, name);
  t.mock.timers.tick(60_000);
  assert.equal(calls, 1);
  emit(gitDir, 'refs/heads/objects');
  t.mock.timers.tick(60_000);
  assert.equal(calls, 2);

  // Nothing may fire into a window that has gone away.
  emit(gitDir, 'HEAD');
  watcher.dispose();
  t.mock.timers.tick(60_000);
  assert.equal(calls, 2);
});

test('watcher: follows the latest folders and closes the rest', async (t) => {
  const a = await makeRepo(t, { 'a.txt': 'a\n' });
  const b = await makeRepo(t, { 'b.txt': 'b\n' });
  const dirOf = (repo) => path.join(repo.root, '.git');
  const { dirs } = fakeWatch(t);
  const watcher = new GitWatcher(() => {});
  t.after(() => watcher.dispose());

  await watcher.setRoots([a.root, b.root, await tempDir(t), '']);
  assert.deepEqual(dirs(), [dirOf(a), dirOf(b)].sort());
  await watcher.setRoots([b.root]);
  assert.deepEqual(dirs(), [dirOf(b)]);
  // Two changes in a row: the later one decides, whichever finishes first.
  await Promise.all([watcher.setRoots([a.root, b.root]), watcher.setRoots([a.root])]);
  assert.deepEqual(dirs(), [dirOf(a)]);
  // Disposed while folders are still being looked up: nothing may open afterwards.
  const late = watcher.setRoots([b.root]);
  watcher.dispose();
  await late;
  assert.deepEqual(dirs(), []);
});

test('diff: a file name is never read as a Git pattern', async (t) => {
  const { root, git, write } = await makeRepo(t, { '[id].tsx': 'a\n', 'i.tsx': 'a\n' });
  await write('[id].tsx', 'mine\n');
  await write('i.tsx', 'not mine\n');
  await write(':x.txt', 'colon\n');
  await git('--literal-pathspecs', 'add', ':x.txt');
  const { diff } = await getGitFileDiff(root, '[id].tsx', 'M');
  assert.match(diff, /^\+mine$/m);
  assert.doesNotMatch(diff, /not mine/);
  assert.match((await getGitFileDiff(root, ':x.txt', 'A')).diff, /^\+colon$/m);
});
