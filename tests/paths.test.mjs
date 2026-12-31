import test from 'node:test';
import assert from 'node:assert/strict';

import { basename, dirname, formatShortPath, trimTrailingSep } from '../src/paths.ts';

test('trailing separators are removed', () => {
  const cases = [
    ['/a/b/', '/a/b'],
    ['/a/b//', '/a/b'],
    ['/a/b', '/a/b'],
    ['C:\\a\\', 'C:\\a'],
  ];
  for (const [input, expected] of cases) assert.equal(trimTrailingSep(input), expected, input);
});

test('basename is the last segment, and a root names itself', () => {
  const cases = [
    ['/Users/me/project', 'project'],
    ['/Users/me/project/', 'project'],
    ['C:\\Users\\me\\project', 'project'],
    ['C:\\Users\\me\\project\\', 'project'],
    ['C:\\Users/me\\src/app.ts', 'app.ts'],
    ['file.txt', 'file.txt'],
    ['/', '/'],
  ];
  for (const [input, expected] of cases) assert.equal(basename(input), expected, input);
});

test('dirname is the parent, and stops at a root', () => {
  const cases = [
    ['/a/b/c', '/a/b'],
    ['/a/b/', '/a'],
    ['/a', '/'],
    ['/', '/'],
    ['C:\\a\\b', 'C:\\a'],
    ['C:\\a', 'C:\\'],
    ['C:\\', 'C:\\'],
    ['C:/a', 'C:/'],
    ['file.txt', 'file.txt'],
  ];
  for (const [input, expected] of cases) assert.equal(dirname(input), expected, input);
});

test('only the home folder and paths inside it are shortened', () => {
  const cases = [
    ['/Users/me', '/Users/me', '~'],
    ['/Users/me/code', '/Users/me', '~/code'],
    ['/Users/me/code', '/Users/me/', '~/code'],
    ['/Users/meg/code', '/Users/me', '/Users/meg/code'],
    ['/Users/me-old', '/Users/me', '/Users/me-old'],
    ['/srv/Users/me/code', '/Users/me', '/srv/Users/me/code'],
    ['C:\\Users\\me', 'C:\\Users\\me', '~'],
    ['C:\\Users\\me\\code', 'C:\\Users\\me\\', '~\\code'],
    ['C:\\Users\\meg', 'C:\\Users\\me', 'C:\\Users\\meg'],
    ['/a/b', '', '/a/b'],
  ];
  for (const [path, home, expected] of cases) {
    assert.equal(formatShortPath(path, home), expected, `${path} with home ${home}`);
  }
});
