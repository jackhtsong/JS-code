import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import Module, { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const AGENT_DIRS = { agy: '.agents/skills', claude: '.claude/skills', codex: '.codex/skills' };

/**
 * The service with a temp folder as its home. It reads HOME once, when loaded, and creates and deletes links there,
 * so nothing below runs until the home is known to be the temp one.
 * https://github.com/acme/<name> is served from <root>/remotes/<name>, and Git may use no other transport.
 */
async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-plugins-')));
  const home = path.join(root, 'home');
  const remotes = path.join(root, 'remotes');
  const trash = path.join(root, 'trash');
  for (const dir of [home, remotes, trash]) await fs.mkdir(dir);
  await fs.writeFile(
    path.join(root, 'gitconfig'),
    `[user]\n\tname = Test\n\temail = test@example.com\n[url "file://${remotes}/"]\n\tinsteadOf = https://github.com/acme/\n`
  );

  const env = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    await fs.rm(root, { recursive: true, force: true });
  });
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) delete process.env[key];
  Object.assign(process.env, {
    HOME: home,
    GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  });
  assert.equal(os.homedir(), home);

  const trashed = [];
  const electron = {
    shell: {
      trashItem: async (target) => {
        assert.ok(target.startsWith(home + path.sep), `trashed something outside the temp home: ${target}`);
        await fs.rename(target, path.join(trash, String(trashed.length)));
        trashed.push(path.relative(home, target));
      },
    },
  };
  const id = require.resolve('../dist-electron/pluginsService.js');
  delete require.cache[id];
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  let service;
  try {
    service = require(id);
  } finally {
    Module._load = load;
  }
  assert.equal((await service.listPlugins()).rootDir, path.join(home, '.js-code'));

  const inHome = (...parts) => path.join(home, ...parts);
  const write = async (file, content) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };
  const remote = (name) => {
    const dir = path.join(remotes, name);
    const git = (...args) => run('git', args, { cwd: dir });
    return {
      url: `https://github.com/acme/${name}`,
      async commit(files) {
        await fs.mkdir(dir, { recursive: true });
        await git('init', '-q', '-b', 'main');
        for (const [file, content] of Object.entries(files)) {
          if (content === null) await fs.rm(path.join(dir, file), { recursive: true });
          else await write(path.join(dir, file), content);
        }
        await git('add', '-A');
        await git('commit', '-qm', 'change');
      },
    };
  };
  return {
    service,
    trashed,
    inHome,
    write,
    remote,
    agentPath: (agent, slug) => inHome(AGENT_DIRS[agent], slug),
    // What the agent finds in its skills folder: { slug: first line of the skill's body }.
    async seenBy(agent) {
      const dir = inHome(AGENT_DIRS[agent]);
      const seen = {};
      for (const slug of (await fs.readdir(dir).catch(() => [])).sort()) {
        const text = await fs.readFile(path.join(dir, slug, 'SKILL.md'), 'utf8').catch(() => 'BROKEN LINK');
        seen[slug] = text.trim().split('\n').pop();
      }
      return seen;
    },
  };
}

const skill = (name, body) => `---\nname: ${name}\ndescription: About ${name}\n---\n${body}\n`;
const find = (payload, id) => payload.plugins.find((plugin) => plugin.id === id);
const exists = (file) => fs.lstat(file).then(() => true, () => false);

test('parseSource: understands the documented forms and rejects the rest', async (t) => {
  const { service } = await setup(t);
  const repoUrl = 'https://github.com/owner/repo';
  const accepted = {
    'owner/repo': { repoUrl },
    ' https://github.com/owner/repo/ ': { repoUrl },
    'github.com/owner/repo.git': { repoUrl },
    'http://www.github.com/owner/repo': { repoUrl },
    'https://github.com/owner/repo/tree/v1.2': { repoUrl, ref: 'v1.2' },
    'https://github.com/owner/repo/tree/main/a/b%20c': { repoUrl, ref: 'main', subpath: 'a/b c' },
    'https://gitlab.com/x/y.git': { repoUrl: 'https://gitlab.com/x/y.git' },
    'git@github.com:owner/repo.git': { repoUrl: 'git@github.com:owner/repo.git' },
  };
  for (const [input, expected] of Object.entries(accepted)) {
    assert.deepEqual(service.parseSource(input), expected, input);
  }
  for (const input of [
    '',
    '  ',
    'repo',
    '--upload-pack=evil',
    'file:///etc',
    '/local/path',
    'ext::sh -c evil',
    'ssh://host/x',
    'https://github.com/owner/repo/tree/--evil',
    'https://github.com/owner/repo/tree/main/../../etc',
    'https://github.com/owner/repo/tree/main/a/%2e%2e/b',
    'https://github.com/owner/repo/tree/main/-x',
  ]) {
    assert.throws(() => service.parseSource(input), undefined, JSON.stringify(input));
  }
});

test("install and remove: every agent gets the skills, and the user's own are never touched", async (t) => {
  const { service, remote, write, agentPath, seenBy, inHome, trashed } = await setup(t);
  const pack = remote('pack');
  await pack.commit({
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'My Pack', version: '1.0' }),
    'skills/review/SKILL.md': skill('review', 'pack review'),
    'skills/ship/SKILL.md': skill('ship', 'pack ship'),
    'skills/notes/readme.md': 'not a skill',
  });
  // The user already has a real `review` folder for claude, and their own link named `ship` for codex.
  await write(path.join(agentPath('claude', 'review'), 'SKILL.md'), 'my review');
  await write(inHome('mine/SKILL.md'), 'my ship');
  await fs.mkdir(inHome('.codex/skills'), { recursive: true });
  await fs.symlink(inHome('mine'), agentPath('codex', 'ship'));

  const plugin = find(await service.installPlugin(pack.url), 'my-pack');
  assert.deepEqual([plugin.name, plugin.version, plugin.source], ['My Pack', '1.0', pack.url]);
  assert.deepEqual(
    plugin.skills.map((s) => [s.slug, s.description, s.targets]),
    [
      ['review', 'About review', { agy: 'linked', claude: 'conflict', codex: 'linked' }],
      ['ship', 'About ship', { agy: 'linked', claude: 'linked', codex: 'conflict' }],
    ]
  );
  assert.deepEqual(await seenBy('agy'), { review: 'pack review', ship: 'pack ship' });
  assert.deepEqual(await seenBy('claude'), { review: 'my review', ship: 'pack ship' });
  assert.deepEqual(await seenBy('codex'), { review: 'pack review', ship: 'my ship' });
  await assert.rejects(service.installPlugin(`${pack.url}/`), /already installed/);

  // Neither a toggle nor turning the plugin off may remove what the user put there.
  await service.toggleSkillTarget('my-pack', 'review', 'claude');
  await service.setPluginTarget('my-pack', 'claude', false);
  assert.deepEqual(await seenBy('claude'), { review: 'my review' });
  await service.toggleSkillTarget('my-pack', 'ship', 'claude');
  assert.deepEqual(await seenBy('claude'), { review: 'my review', ship: 'pack ship' });

  const after = await service.removePlugin('my-pack');
  assert.equal(find(after, 'my-pack'), undefined);
  assert.deepEqual(trashed, ['.js-code/plugins/my-pack']);
  assert.deepEqual(await seenBy('agy'), {});
  assert.deepEqual(await seenBy('claude'), { review: 'my review' });
  assert.deepEqual(await seenBy('codex'), { ship: 'my ship' });
});

test('install: a folder URL installs only that folder', async (t) => {
  const { service, remote, seenBy } = await setup(t);
  const mono = remote('mono');
  await mono.commit({
    'plugins/one/skills/first/SKILL.md': skill('first', 'one'),
    'plugins/two/skills/second/SKILL.md': skill('second', 'two'),
  });
  const payload = await service.installPlugin(`${mono.url}/tree/main/plugins/two`);
  assert.deepEqual(find(payload, 'two').skills.map((s) => s.slug), ['second']);
  assert.deepEqual(await seenBy('claude'), { second: 'two' });
});

test('install: a failure leaves nothing behind', async (t) => {
  const { service, remote, inHome } = await setup(t);
  const empty = remote('empty');
  await empty.commit({ 'README.md': 'no skills here' });
  await assert.rejects(service.installPlugin(empty.url), /no skills found/i);
  await assert.rejects(service.installPlugin('https://github.com/acme/does-not-exist'));
  assert.deepEqual(await fs.readdir(inHome('.js-code/plugins')), []);
  assert.deepEqual((await service.listPlugins()).plugins.map((p) => p.id), ['local']);
});

test('install: a manifest cannot pull in skills from outside the plugin', async (t) => {
  const { service, remote, write, inHome, seenBy } = await setup(t);
  await write(inHome('private/secret/SKILL.md'), skill('secret', 'secret'));
  const sneaky = remote('sneaky');
  await sneaky.commit({
    'plugin.json': JSON.stringify({ skills: ['../../../private', inHome('private'), './extra'] }),
    'extra/fine/SKILL.md': skill('fine', 'fine'),
  });
  const payload = await service.installPlugin(sneaky.url);
  assert.deepEqual(find(payload, 'sneaky').skills.map((s) => s.slug), ['fine']);
  assert.deepEqual(await seenBy('claude'), { fine: 'fine' });
});

test('update: new skills go to agents that had the plugin on, and dropped ones are unlinked', async (t) => {
  const { service, remote, seenBy } = await setup(t);
  const pack = remote('pack');
  await pack.commit({
    'skills/keep/SKILL.md': skill('keep', 'v1'),
    'skills/drop/SKILL.md': skill('drop', 'v1'),
  });
  await service.installPlugin(pack.url);
  await service.setPluginTarget('pack', 'codex', false);
  await pack.commit({
    'skills/keep/SKILL.md': skill('keep', 'v2'),
    'skills/drop': null,
    'skills/fresh/SKILL.md': skill('fresh', 'v2'),
  });
  await service.updatePlugin('pack');
  assert.deepEqual(await seenBy('agy'), { fresh: 'v2', keep: 'v2' });
  assert.deepEqual(await seenBy('claude'), { fresh: 'v2', keep: 'v2' });
  assert.deepEqual(await seenBy('codex'), {});
});

test('remove: two removals at once both stick, and the local plugin cannot be removed', async (t) => {
  const { service, remote } = await setup(t);
  for (const name of ['one', 'two', 'three']) {
    const pack = remote(name);
    await pack.commit({ [`skills/${name}/SKILL.md`]: skill(name, name) });
    await service.installPlugin(pack.url);
  }
  await Promise.all([service.removePlugin('one'), service.removePlugin('two')]);
  assert.deepEqual((await service.listPlugins()).plugins.map((p) => p.id), ['local', 'three']);
  await assert.rejects(service.removePlugin('local'));
});

test('local skills: create, keep edits, and delete to the Trash', async (t) => {
  const { service, write, agentPath, seenBy, inHome, trashed } = await setup(t);
  await write(path.join(agentPath('codex', 'code-review'), 'SKILL.md'), 'my own');
  const description = 'Says "hi": # not a comment\nsecond line';
  const { payload, skillMdPath } = await service.createLocalSkill({ name: ' Code Review! ', description });
  assert.equal(skillMdPath, inHome('.js-code/skills/code-review/SKILL.md'));
  const [created] = find(payload, 'local').skills;
  assert.deepEqual([created.slug, created.description], ['code-review', description]);
  assert.deepEqual(created.targets, { agy: 'linked', claude: 'linked', codex: 'conflict' });

  // Creating it again must not replace what the user wrote.
  await fs.writeFile(skillMdPath, 'edited');
  await service.createLocalSkill({ name: 'code review', description: '' });
  assert.deepEqual(await seenBy('claude'), { 'code-review': 'edited' });

  const after = await service.deleteLocalSkill('code-review');
  assert.deepEqual(find(after, 'local').skills, []);
  assert.deepEqual(trashed, ['.js-code/skills/code-review']);
  for (const agent of ['agy', 'claude']) assert.equal(await exists(agentPath(agent, 'code-review')), false);
  assert.deepEqual(await seenBy('codex'), { 'code-review': 'my own' });
});

test('local skills: names cannot reach outside the skills folder', async (t) => {
  const { service, write, inHome, trashed } = await setup(t);
  await write(inHome('.js-code/plugins/victim/file'), 'x');
  for (const slug of ['../plugins/victim', '..', '.', '', '.hidden', 'a/b', 'a\\b', inHome('.js-code'), undefined]) {
    await assert.rejects(service.deleteLocalSkill(slug), `delete ${slug}`);
  }
  assert.deepEqual(trashed, []);

  const { skillMdPath } = await service.createLocalSkill({ name: '../../escape', description: '' });
  assert.equal(skillMdPath, inHome('.js-code/skills/escape/SKILL.md'));
  await assert.rejects(service.createLocalSkill({ name: '../..', description: '' }));
  assert.deepEqual(await fs.readdir(inHome('.js-code/skills')), ['escape']);
});

test('linking: an unknown agent, plugin or skill is an error', async (t) => {
  const { service } = await setup(t);
  await service.createLocalSkill({ name: 'mine', description: '' });
  await assert.rejects(service.setPluginTarget('local', 'cursor', true));
  await assert.rejects(service.toggleSkillTarget('local', 'mine', '__proto__'));
  await assert.rejects(service.toggleSkillTarget('local', 'nope', 'claude'));
  await assert.rejects(service.setPluginTarget('nope', 'claude', true));
});
