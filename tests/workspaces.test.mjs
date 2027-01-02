import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const { WorkspaceStore } = createRequire(import.meta.url)('../dist-electron/workspaces.js');

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'js-code-workspaces-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const base = path.join(tmp, 'workspaces');
  const archive = path.join(tmp, 'archived-workspaces');
  const repo = path.join(tmp, 'repo');
  const sub = path.join(repo, 'src');
  const folder = path.join(tmp, 'assets');
  const file = path.join(tmp, 'notes.md');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(folder);
  fs.writeFileSync(file, 'original');
  const open = () => new WorkspaceStore(base, archive);
  return { open, base, archive, repo, sub, folder, file };
}

test('create scaffolds workspace directory, instructions, memory, and clones', t => {
  const { open, base } = setup(t);
  const store = open();
  const { workspaces } = store.update({ type: 'create', name: 'JS Code' });
  assert.equal(workspaces.length, 1);
  const ws = workspaces[0];
  assert.equal(ws.dir, path.join(base, ws.id));
  for (const rel of [
    'workspace.json',
    'instructions.md',
    'memory/INDEX.md',
    'memory/architecture.md',
    'memory/conventions.md',
    'memory/decisions',
    'memory/known-issues',
    'memory/topics',
    'memory/contributions',
    'overseer',
    'handoffs',
    'attachments',
    'clones',
  ]) {
    assert.ok(fs.existsSync(path.join(ws.dir, rel)), `expected ${rel}`);
  }
  assert.deepEqual(ws.robots, []);
  assert.deepEqual(ws.resources, []);
});

test('workspaces have stable IDs, archive on delete, and leave resources untouched', t => {
  const { open, archive, repo, folder, file } = setup(t);
  const store = open();
  const ws1 = store.update({ type: 'create', name: 'One' }).workspaces[0];
  const ws2 = store.update({ type: 'create', name: 'Two' }).workspaces[0];
  store.update({ type: 'attach', id: ws1.id, paths: [repo, folder, file] });
  store.update({ type: 'attach', id: ws2.id, paths: [repo, file] });
  assert.deepEqual(
    open().list().find(w => w.id === ws1.id).resources,
    [
      { path: repo, kind: 'folder' },
      { path: folder, kind: 'folder' },
      { path: file, kind: 'file' },
    ]
  );

  store.update({ type: 'rename', id: ws1.id, name: 'Renamed' });
  assert.equal(open().list().find(w => w.id === ws1.id).name, 'Renamed');

  store.update({ type: 'unpin', id: ws1.id });
  assert.deepEqual(open().roots(), [repo]);
  store.update({ type: 'pin', id: ws1.id });
  assert.equal(open().list()[0].id, ws1.id);

  store.update({ type: 'detach', id: ws1.id, path: folder });
  assert.deepEqual(open().roots(), [repo]);

  store.update({ type: 'delete', id: ws1.id });
  assert.equal(open().list().length, 1);
  assert.ok(fs.existsSync(path.join(archive, ws1.id, 'workspace.json')));
  assert.equal(fs.readFileSync(file, 'utf8'), 'original');
  assert.ok(fs.existsSync(repo) && fs.existsSync(folder));
  assert.deepEqual(open().list()[0].resources.map(r => r.path), [repo, file]);
  assert.throws(() => store.update({ type: 'delete', id: '../repo' }));
  assert.throws(() => store.update({ type: 'create', name: '   ' }));
});

test('top-most folder rule skips children and reports conflicts when attaching a parent', t => {
  const { open, repo, sub } = setup(t);
  const store = open();
  const ws = store.update({ type: 'create', name: 'App' }).workspaces[0];

  // Attach child first
  store.update({ type: 'attach', id: ws.id, paths: [sub] });
  assert.deepEqual(store.list()[0].resources, [{ path: sub, kind: 'folder' }]);

  // Attaching parent without replace returns conflict and leaves child intact
  const conflictRes = store.update({ type: 'attach', id: ws.id, paths: [repo] });
  assert.deepEqual(conflictRes.conflicts, [{ path: repo, replaces: [sub] }]);
  assert.deepEqual(conflictRes.workspaces[0].resources, [{ path: sub, kind: 'folder' }]);

  // Declining replace leaves child intact
  const declineRes = store.update({ type: 'attach', id: ws.id, paths: [repo], replace: false });
  assert.equal(declineRes.conflicts, undefined);
  assert.deepEqual(declineRes.workspaces[0].resources, [{ path: sub, kind: 'folder' }]);

  // Accepting replace swaps child for parent
  const replaceRes = store.update({ type: 'attach', id: ws.id, paths: [repo], replace: true });
  assert.equal(replaceRes.conflicts, undefined);
  assert.deepEqual(replaceRes.workspaces[0].resources, [{ path: repo, kind: 'folder' }]);

  // Attaching child when parent is already attached is skipped with a notice
  const childRes = store.update({ type: 'attach', id: ws.id, paths: [sub] });
  assert.ok(childRes.notice);
  assert.deepEqual(childRes.workspaces[0].resources, [{ path: repo, kind: 'folder' }]);

  // Attaching workspace's own clones/ folder is allowed, while workspace root is skipped
  const clonesDir = path.join(ws.dir, 'clones');
  const clonesRes = store.update({ type: 'attach', id: ws.id, paths: [clonesDir] });
  assert.ok(clonesRes.workspaces[0].resources.some(r => r.path === clonesDir));
  const ownRes = store.update({ type: 'attach', id: ws.id, paths: [ws.dir] });
  assert.ok(ownRes.notice);
});

test('robots use lowest free number, can be renamed and removed', t => {
  const { open } = setup(t);
  const store = open();
  const ws = store.update({ type: 'create', name: 'Work' }).workspaces[0];

  const r1 = store.update({ type: 'addRobot', id: ws.id }).robot;
  const r2 = store.update({ type: 'addRobot', id: ws.id }).robot;
  assert.equal(r1.name, 'Robot 1');
  assert.equal(r2.name, 'Robot 2');

  store.update({ type: 'removeRobot', id: ws.id, robotId: r1.id });
  const r3 = store.update({ type: 'addRobot', id: ws.id }).robot;
  assert.equal(r3.name, 'Robot 1');

  store.update({ type: 'renameRobot', id: ws.id, robotId: r3.id, name: 'Backend Lead' });
  assert.deepEqual(
    open().list()[0].robots.map(r => r.name),
    ['Robot 2', 'Backend Lead']
  );

  const r4 = store.update({ type: 'addRobot', id: ws.id }).robot;
  assert.equal(r4.name, 'Robot 1');
});

test('rename and trash events update nested references including unpinned workspaces', t => {
  const { open, folder } = setup(t);
  const store = open();
  const ws1 = store.update({ type: 'create', name: 'A' }).workspaces[0];
  const ws2 = store.update({ type: 'create', name: 'B' }).workspaces[0];
  store.update({ type: 'unpin', id: ws2.id });
  const file = path.join(folder, 'readme');
  fs.writeFileSync(file, 'test');
  store.update({ type: 'attach', id: ws1.id, paths: [folder] });
  store.update({ type: 'attach', id: ws2.id, paths: [file] });

  store.pathChanged(folder, folder + '-new');
  assert.equal(open().list().find(w => w.id === ws2.id).resources[0].path, folder + '-new/readme');

  store.pathChanged(folder + '-new');
  assert.deepEqual(open().list().map(w => w.resources.length), [0, 0]);
});
