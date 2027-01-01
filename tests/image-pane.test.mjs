import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampList,
  findReusablePane,
  renameInList,
  stepList,
  trashFromList,
} from '../src/modules/images/imageList.ts';

const image = (id, patch) => ({ kind: 'image', id, tabId: 't1', minimized: false, ...patch });
const list = (index, ...paths) => ({ paths, index });

const REUSE_CASES = [
  ['nothing open', [], null, undefined],
  ['only another kind of pane', [{ ...image('e'), kind: 'editor' }], 'e', undefined],
  ['only an image in another tab', [image('a', { tabId: 't2' })], 'a', undefined],
  ['the focused image before the first', [image('a'), image('b')], 'b', 'b'],
  ['one on screen before a minimized one', [image('a', { minimized: true }), image('b')], null, 'b'],
  ['a minimized image when it is the only one', [image('a', { minimized: true })], null, 'a'],
];

for (const [name, panes, focusedId, expected] of REUSE_CASES) {
  test(`reuses: ${name}`, () => {
    assert.equal(findReusablePane(panes, 't1', focusedId)?.id, expected);
  });
}

test('opening clamps the index, and opens nothing for an empty list', () => {
  assert.deepEqual(clampList(list(9, '/a.png', '/b.png')), list(1, '/a.png', '/b.png'));
  assert.deepEqual(clampList(list(-1, '/a.png')), list(0, '/a.png'));
  assert.equal(clampList(list(0)), null);
});

test('stepping stops at both ends', () => {
  const first = list(0, '/a.png', '/b.png');
  const last = list(1, '/a.png', '/b.png');
  assert.deepEqual(stepList(first, 1), last);
  assert.deepEqual(stepList(last, -1), first);
  assert.equal(stepList(first, -1), first);
  assert.equal(stepList(last, 1), last);
});

test('renaming a file or its folder moves every path under it', () => {
  const before = list(1, '/shots/a.png', '/shots/b.png', '/shots-old/c.png');
  assert.deepEqual(
    renameInList(before, '/shots', '/pics'),
    list(1, '/pics/a.png', '/pics/b.png', '/shots-old/c.png')
  );
  assert.deepEqual(
    renameInList(before, '/shots/a.png', '/shots/z.png'),
    list(1, '/shots/z.png', '/shots/b.png', '/shots-old/c.png')
  );
  assert.equal(renameInList(before, '/other', '/x'), before);
});

const TRASH_CASES = [
  ['an earlier image keeps the current one', list(2, '/a', '/b', '/c'), '/a', list(1, '/b', '/c')],
  ['a later image keeps the current one', list(0, '/a', '/b', '/c'), '/c', list(0, '/a', '/b')],
  ['the current image shows the next one', list(1, '/a', '/b', '/c'), '/b', list(1, '/a', '/c')],
  ['the current image at the end shows the one before', list(1, '/a', '/b'), '/b', list(0, '/a')],
  ['a folder drops everything in it', list(1, '/d/a', '/d/b', '/dd/c'), '/d', list(0, '/dd/c')],
  ['the last image leaves nothing', list(0, '/a'), '/a', null],
];

for (const [name, before, trashed, expected] of TRASH_CASES) {
  test(`trashing ${name}`, () => {
    assert.deepEqual(trashFromList(before, trashed), expected);
  });
}

test('trashing something else changes nothing', () => {
  const before = list(0, '/a');
  assert.equal(trashFromList(before, '/b'), before);
});
