import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { composePrompt, insertCommand, matchCommands, slashQuery } from '../src/modules/chat/slashMenu.ts';
import { withoutRole } from '../src/modules/chat/rolePrompt.ts';
import { imagePathsIn, splitAttachedImages, toolImages } from '../src/modules/chat/imagePaths.ts';

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-commands-')));
const saved = Object.fromEntries(['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'].map((k) => [k, process.env[k]]));
process.env.HOME = path.join(temp, 'home');
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.CODEX_HOME;
after(() => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  fs.rmSync(temp, { recursive: true, force: true });
});
const { knownCommands, rememberClaudeCommands } = createRequire(import.meta.url)('../dist-electron/chat/slashCommands.js');

const write = (file, text) => {
  const full = path.join(temp, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};
const skill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\nbody`;
write('repo/.git/HEAD', '');
write('repo/sub/file', '');
write('repo/.claude/commands/ship.md', '---\ndescription: "Ship it"\n---\n');
write('repo/.claude/commands/db/reset.md', 'no frontmatter');
write('home/.claude/skills/tidy/SKILL.md', skill('tidy', '>\n  Clean\n  up'));
write('home/.agents/skills/plot/SKILL.md', skill('plot', 'Draw charts'));
write('home/.codex/skills/only-codex/SKILL.md', skill('only-codex', 'x'));
const cwd = path.join(temp, 'repo/sub');

test('each CLI lists its own commands, in the form it takes them', async () => {
  const claude = await knownCommands('claude', cwd);
  const byName = Object.fromEntries(claude.map((c) => [c.name, c]));
  assert.deepEqual(byName.ship, { name: 'ship', description: 'Ship it', insert: '/ship' });
  assert.equal(byName['db:reset'].insert, '/db:reset');
  assert.equal(byName.tidy.description, 'Clean up');
  assert.ok(byName.compact);
  assert.ok(!byName.plot);
  assert.deepEqual((await knownCommands('codex', cwd)).map((c) => c.insert), ['/compact', '$only-codex', '$plot']);
  assert.deepEqual((await knownCommands('agy', cwd)).map((c) => c.insert), ['/plan', '/plot']);
});

test("claude's own list replaces the guess, without commands that need a terminal", async () => {
  rememberClaudeCommands(cwd, ['ship', 'clear', 'plugin:thing']);
  assert.deepEqual((await knownCommands('claude', cwd)).map((c) => [c.name, c.description]), [
    ['plugin:thing', ''],
    ['ship', 'Ship it'],
  ]);
});

test('the picker opens on the start of a command, and best matches come first', () => {
  assert.equal(slashQuery('/re'), 're');
  assert.equal(slashQuery('$'), '');
  for (const text of ['/review the code', 'see /re', '', '/a\n']) assert.equal(slashQuery(text), null, text);
  const commands = ['init', 'security-review', 'review'].map((name) => ({ name, description: '', insert: `/${name}` }));
  assert.deepEqual(matchCommands(commands, 're').map((c) => c.name), ['review', 'security-review']);
  assert.equal(insertCommand('/re', commands[2]), '/review ');
  assert.equal(insertCommand('the auth code', commands[2]), '/review the auth code');
});

test('attached files never push a command off the start of the message', () => {
  assert.equal(composePrompt('/review', ['/a.ts']), '/review\n\n/a.ts');
  assert.equal(composePrompt('look', ['/a.ts', '/b.png']), '/a.ts\n/b.png\n\nlook');
  assert.equal(composePrompt('', ['/a.ts']), '/a.ts');
  assert.equal(composePrompt('hi', []), 'hi');
});

test('role instructions are hidden from the chat', () => {
  const { rolePrompt } = createRequire(import.meta.url)('../dist-electron/mcp/agentRoles.js');
  assert.equal(withoutRole(rolePrompt('reviewer', 'check <role> it')), 'check <role> it');
  assert.equal(withoutRole('plain'), 'plain');
});

test('images are found in messages and tools', () => {
  assert.deepEqual(
    imagePathsIn('See ![shot](out/a.png), `./b.jpg` and /tmp/c.webp. Not https://x.com/d.png, e.png or [f](g.ts)', '/repo'),
    ['/repo/out/a.png', '/repo/b.jpg', '/tmp/c.webp']
  );
  assert.deepEqual(
    toolImages(
      ['/repo/my shot.png', 'rel.gif', 'open x.png', '/bin/x | tee y.png', 'a.ts'].map((inputSummary) => ({ inputSummary })),
      '/repo'
    ),
    ['/repo/my shot.png', '/repo/rel.gif']
  );
  assert.deepEqual(splitAttachedImages('/a/b.png\n/c.ts\n\nfix this'), { images: ['/a/b.png'], text: '/c.ts\n\nfix this' });
  assert.deepEqual(splitAttachedImages('  keep\n'), { images: [], text: '  keep\n' });
});
