import test from 'node:test';
import assert from 'node:assert/strict';

import { createScreenshotStore } from '../src/modules/screenshots/screenshotStore.ts';

const claude = { label: 'claude 1', cliKind: 'claude' };
const other = { label: 'claude 2', cliKind: 'claude' };
const paths = (store) => store.list().map((s) => s.path);

test('the newest image is first', () => {
  const store = createScreenshotStore();
  store.add('/a.png', claude, 1);
  store.add('/b.png', claude, 2);
  assert.deepEqual(paths(store), ['/b.png', '/a.png']);
});

test('opening a path again moves it to the top as a new version', () => {
  const store = createScreenshotStore();
  store.add('/a.png', claude, 1);
  store.add('/b.png', claude, 2);
  const before = store.list().find((s) => s.path === '/a.png');
  store.add('/a.png', other, 3);
  assert.deepEqual(paths(store), ['/a.png', '/b.png']);
  const [after] = store.list();
  assert.equal(after.openedAt, 3);
  assert.deepEqual(after.agent, other);
  assert.notEqual(after.version, before.version);
});

test('only the last 100 are kept', () => {
  const store = createScreenshotStore();
  for (let i = 0; i < 105; i += 1) store.add(`/${i}.png`, claude, i);
  assert.equal(store.list().length, 100);
  assert.equal(paths(store)[0], '/104.png');
  assert.equal(paths(store).at(-1), '/5.png');
});

test('images are unseen only when they arrive while the panel is closed', () => {
  const store = createScreenshotStore();
  assert.equal(store.hasUnseen(), false);
  store.add('/a.png', claude, 1);
  assert.equal(store.hasUnseen(), true);
  store.setPanelOpen(true);
  assert.equal(store.hasUnseen(), false);
  store.add('/b.png', claude, 2);
  store.setPanelOpen(false);
  assert.equal(store.hasUnseen(), false);
  store.add('/a.png', claude, 3);
  assert.equal(store.hasUnseen(), true);
});

test('subscribers hear about changes, and the list is stable between them', () => {
  const store = createScreenshotStore();
  let calls = 0;
  const unsubscribe = store.subscribe(() => (calls += 1));
  store.add('/a.png', claude, 1);
  assert.equal(calls, 1);
  assert.equal(store.list(), store.list());
  unsubscribe();
  store.add('/b.png', claude, 2);
  assert.equal(calls, 1);
});
