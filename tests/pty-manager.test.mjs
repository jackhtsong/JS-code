import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const { PtyManager } = createRequire(import.meta.url)('../dist-electron/ptyManager.js');

// Real terminals running /bin/sh, with an empty home so no profile of the user's is loaded.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-pty-')));
const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };
process.env.HOME = home;
process.env.SHELL = '/bin/sh';
test.after(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function setup(t) {
  const exits = [];
  const ended = [];
  let seen = '';
  const ptys = new PtyManager(
    (_id, data) => (seen += data),
    (id, exitCode, _signal, run) => exits.push({ id, exitCode, run })
  );
  ptys.onEnd((id) => ended.push(id));
  t.after(async () => {
    ptys.killAll();
    assert.equal(await ptys.waitForExit('p', 5000), true);
  });
  const run = (command, extra = {}) => ptys.create({ id: 'p', cwd: home, command, ...extra });
  // A shell that is still starting can miss the hangup that closes its terminal.
  const runUntilReady = async (id) => {
    await ptys.create({ id, cwd: home, command: 'echo ready; read x' });
    await until(() => ptys.output(id).includes('ready'), `${id} to be ready`);
  };
  return { ptys, exits, ended, run, runUntilReady, seen: () => seen };
}

test('an exit is reported once with its code and run, and stays readable', async (t) => {
  const { ptys, exits, ended, run } = setup(t);
  assert.deepEqual(ptys.status('p'), { status: 'pending' });
  await run('echo last words; read x; exit 3', { run: 2 });
  assert.deepEqual(ptys.status('p'), { status: 'running' });
  await until(() => ptys.output('p').includes('last words'), 'output');
  ptys.write('p', 'go\r');
  await until(() => exits.length, 'the exit');
  assert.deepEqual(exits, [{ id: 'p', exitCode: 3, run: 2 }]);
  assert.deepEqual(ended, ['p']);
  assert.deepEqual(ptys.status('p'), { status: 'exited', exitCode: 3 });
  assert.match(ptys.output('p'), /last words/);
});

test('a killed terminal ends without reporting an exit', async (t) => {
  const { ptys, exits, ended, runUntilReady } = setup(t);
  await runUntilReady('p');
  ptys.kill('p');
  assert.deepEqual(ptys.status('p'), { status: 'closed' });
  assert.equal(ptys.output('p'), undefined);
  assert.equal(await ptys.waitForExit('p', 5000), true);
  assert.deepEqual(ended, ['p']);
  assert.deepEqual(exits, []);
});

test('waitForExit is false while a killed process is still there', async (t) => {
  const { ptys, run } = setup(t);
  assert.equal(await ptys.waitForExit('p', 0), true, 'no process was ever started');
  await run("trap '' HUP; echo pid=$$.; while :; do read x; done");
  await until(() => /pid=\d+\./.test(ptys.output('p')), 'the pid');
  const pid = Number(/pid=(\d+)\./.exec(ptys.output('p'))[1]);
  try {
    ptys.kill('p');
    assert.equal(await ptys.waitForExit('p', 100), false);
  } finally {
    process.kill(pid, 'SIGKILL');
  }
  assert.equal(await ptys.waitForExit('p', 5000), true);
});

test('after a restart the old process adds no output and reports no exit', async (t) => {
  const { ptys, exits, ended, run, seen } = setup(t);
  // On hangup the old process still prints, then leaves a file to show that it did.
  await run("trap 'echo STALE; echo done > stale; exit 9' HUP; echo old-ready; while :; do read x; done", { run: 1 });
  await until(() => ptys.output('p').includes('old-ready'), 'the first process');
  await run('echo new-ready; read x; exit 4', { run: 2 });
  await until(() => fs.existsSync(path.join(home, 'stale')), 'the old process to print');
  await until(() => ptys.output('p').includes('new-ready'), 'the second process');
  assert.deepEqual(ended, ['p']);
  assert.deepEqual(ptys.status('p'), { status: 'running' });
  ptys.write('p', 'go\r');
  await until(() => exits.length, 'the exit');
  assert.deepEqual(exits, [{ id: 'p', exitCode: 4, run: 2 }]);
  assert.doesNotMatch(ptys.output('p'), /old-ready|STALE/);
  assert.doesNotMatch(seen(), /STALE/);
});

test('kept output is capped at its newest 200,000 characters', async (t) => {
  const { ptys, exits, run, seen } = setup(t);
  await run('echo FIRST; head -c 250000 /dev/zero | tr "\\\\0" x; echo LAST; read x');
  await until(() => ptys.output('p').includes('LAST'), 'the end of the output');
  assert.ok(seen().length > 250_000, 'the terminal itself gets everything');
  assert.equal(ptys.output('p').length, 200_000);
  assert.equal(ptys.output('p'), seen().slice(-200_000));
  assert.deepEqual(exits, []);
});

test('a terminal knows its own id and gets the extra environment', async (t) => {
  const { ptys, exits, run } = setup(t);
  process.env.JSCODE_PTY_ID = 'outer';
  process.env.ELECTRON_RUN_AS_NODE = '1';
  t.after(() => {
    delete process.env.JSCODE_PTY_ID;
    delete process.env.ELECTRON_RUN_AS_NODE;
  });
  ptys.extraEnv = Promise.resolve({ JSCODE_OVERLORD_URL: 'http://x', JSCODE_PTY_ID: 'spoofed' });
  await run('echo "[$JSCODE_PTY_ID|$JSCODE_OVERLORD_URL|$ELECTRON_RUN_AS_NODE|$PWD]"; read x');
  await until(() => ptys.output('p').includes(']'), 'the environment');
  assert.ok(ptys.output('p').includes(`[p|http://x||${home}]`), ptys.output('p'));
  assert.deepEqual(exits, []);
});

test('killAll ends every terminal', async (t) => {
  const { ptys, ended, runUntilReady } = setup(t);
  await runUntilReady('p');
  await runUntilReady('q');
  ptys.killAll();
  assert.deepEqual(ended.sort(), ['p', 'q']);
  assert.equal(await ptys.waitForExit('q', 5000), true);
  assert.equal(await ptys.waitForExit('p', 5000), true);
});
