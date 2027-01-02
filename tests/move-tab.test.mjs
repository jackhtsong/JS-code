import test from 'node:test';
import assert from 'node:assert/strict';
import { moveTab } from '../src/modules/workspace/moveTab.ts';

test('a tab moves in front of another, or to the end', () => {
  const tabs = ['a', 'b', 'c'].map((id) => ({ id, title: id }));
  const move = (...args) => moveTab(tabs, ...args).map((t) => t.id).join('');
  assert.equal(move('c', 'a'), 'cab');
  assert.equal(move('a', 'c'), 'bac');
  assert.equal(move('a', null), 'bca');
  assert.equal(move('b', 'b'), 'abc');
  assert.equal(move('b', 'c'), 'abc');
  assert.equal(move('gone', 'a'), 'abc');
  assert.equal(move('a', 'gone'), 'abc');
});
