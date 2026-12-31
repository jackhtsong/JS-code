import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-transcript-'));
const savedHome = process.env.HOME;
process.env.HOME = home; // the backup folder is resolved when the module loads
after(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});
const { withoutAddDir, cleanTranscript } = createRequire(import.meta.url)('../dist-electron/claudeTranscript.js');

const entry = (uuid, parentUuid, type, content, extra) =>
  JSON.stringify({ uuid, parentUuid, type, message: { role: type, content }, ...extra });
/** What Claude saves for one /add-dir: a note, the command and its result. */
const addDir = (name, parent) => [
  entry(`${name}-note`, parent, 'user', '<local-command-caveat>Caveat: ...</local-command-caveat>', { isMeta: true }),
  entry(`${name}-cmd`, `${name}-note`, 'user', '<command-name>/add-dir</command-name>\n<command-args>/x</command-args>'),
  entry(`${name}-out`, `${name}-cmd`, 'user', '<local-command-stdout>Added /x</local-command-stdout>'),
];
const jsonl = (...lines) => `${lines.flat().join('\n')}\n`;

test('/add-dir commands are cut out and the messages around them linked together', () => {
  // Unusual spacing shows that untouched lines are copied, not rewritten.
  const answer = '{"uuid":"a1", "parentUuid":"u1",  "type":"assistant", "message":{"content":"one"}}';
  const second = entry('u2', 'y-out', 'user', 'second', { cwd: '/repo' });
  const later = entry('a2', 'u2', 'assistant', 'two');
  const cleaned = withoutAddDir(
    jsonl(
      addDir('w', null),
      entry('u1', 'w-out', 'user', 'first'),
      answer,
      addDir('x', 'a1'),
      addDir('y', 'x-out'),
      JSON.stringify({ type: 'file-history-snapshot', messageId: 'x-cmd' }),
      second,
      later,
      JSON.stringify({ type: 'summary', leafUuid: 'y-out' })
    )
  );
  assert.equal(cleaned.hasMessages, true);
  const lines = cleaned.text.split('\n');
  assert.equal(lines.pop(), '');
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    JSON.parse(entry('u1', null, 'user', 'first')),
    JSON.parse(answer),
    { ...JSON.parse(second), parentUuid: 'a1' },
    JSON.parse(later),
    { type: 'summary', leafUuid: 'a1' },
  ]);
  assert.equal(lines[1], answer);
});

test('a chat that only mentions /add-dir is not changed', () => {
  const mention = 'why does <command-name>/add-dir</command-name> show up?';
  assert.equal(withoutAddDir(jsonl(entry('u1', null, 'user', mention), entry('a1', 'u1', 'assistant', 'ok'))), null);
});

function save(name, text) {
  const dir = path.join(home, 'projects');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, text, { mode: 0o600 });
  return file;
}

test('cleaning a saved chat keeps its original as a private backup', async () => {
  const original = jsonl(entry('u1', null, 'user', 'hi'), entry('a1', 'u1', 'assistant', 'yo'), addDir('x', 'a1'));
  const file = save('chat.jsonl', original);
  assert.equal(await cleanTranscript(file), true);
  assert.equal(fs.readFileSync(file, 'utf8'), jsonl(entry('u1', null, 'user', 'hi'), entry('a1', 'u1', 'assistant', 'yo')));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const backups = path.join(home, '.js-code', 'chat-backups');
  assert.equal(fs.readFileSync(path.join(backups, 'chat.jsonl'), 'utf8'), original);
  assert.equal(fs.statSync(backups).mode & 0o077, 0, 'other users can open the backups');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['chat.jsonl'], 'a temporary file was left behind');
});

test('a chat with nothing but /add-dir is not worth resuming, and is left alone', async () => {
  const original = jsonl(addDir('x', null));
  const file = save('empty.jsonl', original);
  assert.equal(await cleanTranscript(file), false);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('a chat that cannot be read as JSON is left alone and can still be resumed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const original = `${jsonl(entry('a1', null, 'assistant', 'yo'), addDir('x', 'a1'))}{"uuid":"cut o`;
  const file = save('broken.jsonl', original);
  assert.equal(await cleanTranscript(file), true);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});
