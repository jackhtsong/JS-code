import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { AccessDetector } = createRequire(import.meta.url)('../dist-electron/accessDetector.js');

const QUESTION = 'Adding a new directory\r\nDo you trust this folder?\r\n';
const DECLINED = 'Did not add a working directory\r\n';
const added = (dir) => `Added ${dir} as a working directory for this session\r\n`;

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-access-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = (name) => {
    const full = path.join(base, name);
    fs.mkdirSync(full, { recursive: true });
    return full;
  };
  const cwd = dir('project');
  const events = [];
  const detector = new AccessDetector((event) => events.push(event));
  detector.onCreate('p', cwd);
  return {
    dir,
    cwd,
    events,
    detector,
    type: (text) => detector.onInput('p', text),
    print: (text) => detector.onData('p', text),
    settle: () => t.mock.timers.tick(5000),
  };
}

const granted = (dir) => ({ id: 'p', status: 'granted', path: dir });
const declined = { id: 'p', status: 'declined' };

test('claude: a folder is granted once its question is answered', (t) => {
  const { dir, events, detector, type, print, settle } = setup(t);
  const other = dir('other');
  type('/add-dir ../other\r');
  assert.equal(detector.isAsking('p'), false);
  print(QUESTION);
  assert.equal(detector.isAsking('p'), true);
  settle();
  assert.deepEqual(events, []);
  print(added(other));
  settle();
  assert.deepEqual(events, [granted(other)]);
  assert.equal(detector.isAsking('p'), false);
  print(added(other));
  settle();
  assert.equal(events.length, 1, 'the same line redrawn later is not a new grant');
});

test('claude: an old result redrawn before the new one does not count', (t) => {
  const { dir, events, type, print, settle } = setup(t);
  const old = dir('old');
  type('/add-dir ../new\r');
  print(added(old));
  settle();
  assert.deepEqual(events, [], 'nothing was asked yet');
  print(QUESTION);
  print(added(old));
  print(DECLINED);
  settle();
  assert.deepEqual(events, [declined]);
});

test('claude: a resumed chat that prints an old result grants nothing', (t) => {
  const { dir, events, print, settle } = setup(t);
  print(added(dir('old')) + DECLINED);
  settle();
  assert.deepEqual(events, []);
});

test('agy: a folder is granted without a question', (t) => {
  const { dir, events, type, print, settle } = setup(t);
  const other = dir('other');
  print(`Added ${other} to workspace\r\n`);
  settle();
  assert.deepEqual(events, [], 'no /add-dir was sent');
  type('/add-dir ../other\r');
  print(`Added ${other} to workspace\r\n`);
  settle();
  assert.deepEqual(events, [granted(other)]);
});

test('the path is found through colors, cursor moves, line wraps and split output', (t) => {
  const { dir, events, type, print, settle } = setup(t);
  const spaced = dir('two words');
  const long = dir('a-long-folder-name');
  for (const [target, output] of [
    [spaced, `\x1b[32mAdded\x1b[0m\x1b[1C\x1b[1m${spaced}\x1b[22m\x1b[1Cas\x1b[1Ca\x1b[1Cworking\x1b[1Cdirectory`],
    [long, `Added ${long.slice(0, -6)}\r\n  ${long.slice(-6)} as a working\r\n  directory`],
    [spaced, `Added ${spaced.replace(' words', '\r\n  words')} as a working directory`],
  ]) {
    events.length = 0;
    type('/add-dir x\r');
    print(QUESTION);
    const middle = output.indexOf('dded') + 2;
    print(output.slice(0, middle));
    print(output.slice(middle));
    settle();
    assert.deepEqual(events, [granted(target)], JSON.stringify(output));
  }
});

test('only an existing folder outside the project is a grant', (t) => {
  const { dir, cwd, events, type, print, settle } = setup(t);
  const inside = dir('project/src');
  const lookalike = dir('project-two');
  for (const target of [inside, cwd, path.join(cwd, '../missing')]) {
    type('/add-dir x\r');
    print(QUESTION + added(target));
    settle();
  }
  assert.deepEqual(events.filter((e) => e.status === 'granted'), []);
  type('/add-dir x\r');
  print(QUESTION + added(lookalike));
  settle();
  assert.deepEqual(events.at(-1), granted(lookalike));
});

test('an /add-dir the CLI never reacted to is declined when it goes idle', (t) => {
  const { events, detector, type, print } = setup(t);
  detector.onIdle('p');
  assert.deepEqual(events, [], 'nothing was sent');
  type('/add-dir ../x\r');
  detector.onIdle('p');
  assert.deepEqual(events, [declined]);
  type('/add-dir ../x\r');
  print(QUESTION);
  detector.onIdle('p');
  assert.deepEqual(events, [declined], 'an open question is still to be answered');
});

test('only a submitted /add-dir counts', (t) => {
  const { events, detector, type } = setup(t);
  for (const line of ['/add-dir x\x15\r', '/add-dir x\x1b\r', '/ax\x7f\x7f\r', 'see /add-dir\r', '/add-dir x']) {
    // Control keys arrive as their own input, like from a real keyboard.
    for (const part of line.split(/([\x15\x1b\x7f\r])/)) if (part) type(part);
    detector.onIdle('p');
    assert.deepEqual(events, [], JSON.stringify(line));
  }
  type('\r');
  detector.onIdle('p');
  assert.deepEqual(events, [declined]);
});

test('a second /add-dir does not swallow the result of the first', (t) => {
  const { dir, events, type, print, settle } = setup(t);
  const one = dir('one');
  const two = dir('two');
  for (const target of [one, two]) {
    type('/add-dir x\r');
    print(QUESTION + added(target));
  }
  settle();
  assert.deepEqual(events, [granted(one), granted(two)]);
});

test('a terminal that ends or restarts reports nothing about its old question', (t) => {
  const { dir, cwd, events, detector, type, print, settle } = setup(t);
  const other = dir('other');
  type('/add-dir x\r');
  print(QUESTION + added(other));
  detector.onCreate('p', cwd);
  assert.equal(detector.isAsking('p'), false);
  settle();
  type('/add-dir x\r');
  print(QUESTION + added(other));
  detector.onEnd('p');
  settle();
  assert.deepEqual(events, []);
});
