import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const realExecFile = childProcess.execFile;
const run = promisify(realExecFile);

// Answers `gh <command> ...` from <command>.out, or fails with <command>.err on stderr.
const GH_SCRIPT = `#!/bin/sh
here=$(dirname "$0")
if [ -f "$here/$1.err" ]; then cat "$here/$1.err" >&2; exit 1; fi
cat "$here/$1.out"
`;

const REPO = {
  nameWithOwner: 'acme/widgets',
  url: 'https://github.com/acme/widgets',
  defaultBranchRef: { name: 'trunk' },
};

/**
 * A temp Git repo on branch `work`, and the service with every `gh` call sent to a script by absolute path.
 * The service puts Homebrew's folder first on PATH, so a stub on PATH could lose to the real gh.
 */
async function setup(t, { gh = true, repo = true } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-gh-')));
  const cwd = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  await fs.mkdir(cwd);
  await fs.mkdir(bin);
  if (gh) await fs.writeFile(path.join(bin, 'gh'), GH_SCRIPT, { mode: 0o755 });

  const env = { ...process.env };
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  Object.assign(process.env, { HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });

  const route = (cmd) => {
    if (cmd === 'git') return cmd;
    assert.equal(cmd, 'gh', `unexpected program: ${cmd}`);
    return path.join(bin, 'gh');
  };
  const stub = (cmd, ...rest) => realExecFile(route(cmd), ...rest);
  stub[promisify.custom] = async (cmd, ...rest) => run(route(cmd), ...rest);
  childProcess.execFile = stub;
  const id = require.resolve('../dist-electron/githubService.js');
  let fetchGitHubData;
  try {
    delete require.cache[id];
    delete require.cache[require.resolve('../dist-electron/gitService.js')];
    ({ fetchGitHubData } = require(id));
  } finally {
    childProcess.execFile = realExecFile;
  }

  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await fs.rm(root, { recursive: true, force: true });
  });

  if (repo) await run('git', ['init', '-q', '-b', 'work'], { cwd });
  const answer = (command, value) =>
    fs.writeFile(path.join(bin, `${command}.out`), typeof value === 'string' ? value : JSON.stringify(value));
  const fail = (command, stderr) => fs.writeFile(path.join(bin, `${command}.err`), stderr);
  await answer('repo', REPO);
  for (const command of ['pr', 'issue', 'run']) await answer(command, []);
  return { cwd, answer, fail, fetchGitHubData };
}

const check = (status, conclusion = '') => ({ __typename: 'CheckRun', status, conclusion });
const context = (state) => ({ __typename: 'StatusContext', state });

test('github: reports the repo, its branch, and each section', async (t) => {
  const { cwd, answer, fetchGitHubData } = await setup(t);
  await answer('pr', [{ number: 7, title: 'Add x', state: 'OPEN', isDraft: true, headRefName: 'x', author: { login: 'kim' } }]);
  await answer('issue', [{ number: 3, title: 'Broken', labels: [{ name: 'bug', color: 'f00' }] }]);
  await answer('run', [{ databaseId: 9, name: 'CI', status: 'completed', conclusion: 'success' }]);

  const data = await fetchGitHubData(cwd);
  assert.equal(data.ok, true);
  assert.deepEqual(data.repo, {
    nameWithOwner: 'acme/widgets',
    url: 'https://github.com/acme/widgets',
    defaultBranch: 'trunk',
    currentBranch: 'work',
  });
  const [pr] = data.prs;
  assert.deepEqual([pr.number, pr.title, pr.isDraft, pr.author.login, pr.checkStatus], [7, 'Add x', true, 'kim', 'none']);
  assert.equal(data.issues[0].labels[0].name, 'bug');
  assert.equal(data.runs[0].databaseId, 9);
  assert.deepEqual([data.prsError, data.issuesError, data.runsError], [undefined, undefined, undefined]);
});

test('github: a pull request is green only when every check has finished and none failed', async (t) => {
  const { cwd, answer, fetchGitHubData } = await setup(t);
  const cases = [
    ['none', []],
    ['none', null],
    ['success', [check('COMPLETED', 'SUCCESS'), check('COMPLETED', 'SKIPPED'), check('COMPLETED', 'NEUTRAL'), context('SUCCESS')]],
    ['pending', [check('COMPLETED', 'SUCCESS'), check('IN_PROGRESS')]],
    ['pending', [check('QUEUED'), check('COMPLETED', 'SUCCESS')]],
    ['pending', [context('SUCCESS'), context('PENDING')]],
    ['pending', [context('EXPECTED')]],
    // A failure counts at once, even while other checks still run.
    ['failure', [check('IN_PROGRESS'), check('COMPLETED', 'FAILURE')]],
    ['failure', [check('COMPLETED', 'SUCCESS'), check('COMPLETED', 'TIMED_OUT')]],
    ['failure', [check('COMPLETED', 'CANCELLED')]],
    ['failure', [context('PENDING'), context('ERROR')]],
    ['failure', [check('COMPLETED', 'SUCCESS'), context('FAILURE')]],
  ];
  await answer('pr', cases.map(([, statusCheckRollup], number) => ({ number, statusCheckRollup })));
  const { prs } = await fetchGitHubData(cwd);
  assert.deepEqual(
    prs.map((pr) => [pr.checkStatus, cases[pr.number][1]]),
    cases
  );
});

test('github: one failing section reports its error and leaves the others alone', async (t) => {
  const { cwd, answer, fail, fetchGitHubData } = await setup(t);
  await fail('issue', "the 'acme/widgets' repository has disabled issues\n");
  await answer('run', 'not json');
  await answer('pr', [{ number: 1 }]);

  const data = await fetchGitHubData(cwd);
  assert.equal(data.ok, true);
  assert.equal(data.prs.length, 1);
  assert.equal(data.prsError, undefined);
  assert.deepEqual(data.issues, []);
  assert.equal(data.issuesError, "the 'acme/widgets' repository has disabled issues");
  assert.deepEqual(data.runs, []);
  assert.ok(data.runsError);
});

test('github: a folder that is not a repo says so', async (t) => {
  const { cwd, fetchGitHubData } = await setup(t, { repo: false });
  const data = await fetchGitHubData(cwd);
  assert.equal(data.ok, false);
  assert.match(data.error, /not a git repository/i);
});

test('github: a missing gh, a signed-out gh and a repo without GitHub each get their own advice', async (t) => {
  await t.test('gh is not installed', async (t) => {
    const { cwd, fetchGitHubData } = await setup(t, { gh: false });
    const data = await fetchGitHubData(cwd);
    assert.equal(data.ok, false);
    assert.match(data.error, /brew install gh/);
  });
  await t.test('gh is signed out', async (t) => {
    const { cwd, fail, fetchGitHubData } = await setup(t);
    await fail('repo', 'To get started with GitHub CLI, please run:  gh auth login\n');
    const data = await fetchGitHubData(cwd);
    assert.equal(data.ok, false);
    assert.match(data.error, /not authenticated/i);
  });
  await t.test('no remote is on GitHub', async (t) => {
    const { cwd, fail, fetchGitHubData } = await setup(t);
    // gh's own message suggests signing in, which would not help here.
    await fail(
      'repo',
      'none of the git remotes configured for this repository point to a known GitHub host. ' +
        'To tell gh about a new GitHub host, please use `gh auth login`\n'
    );
    const data = await fetchGitHubData(cwd);
    assert.equal(data.ok, false);
    assert.match(data.error, /no github remote/i);
  });
});
