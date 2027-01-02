import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const { installAgyHooks, installCodexHooks, AGY_HOOK_COMMAND, CODEX_HOOK_COMMAND } =
  createRequire(import.meta.url)('../dist-electron/agentHooks.js');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-agent-hooks-'));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test('installAgyHooks creates hooks.json, preserves other hooks, and is idempotent', async () => {
  const file = path.join(temp, 'agy', 'hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ custom: { Stop: [{ type: 'command', command: 'echo hi' }] } }));

  assert.equal(await installAgyHooks(file), true);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(parsed.custom, { Stop: [{ type: 'command', command: 'echo hi' }] });
  assert.equal(parsed.jscode.enabled, true);
  assert.equal(parsed.jscode.PreToolUse[0].matcher, '*');
  assert.equal(parsed.jscode.PreToolUse[0].hooks[0].command, AGY_HOOK_COMMAND);
  assert.equal(parsed.jscode.PostToolUse[0].hooks[0].command, AGY_HOOK_COMMAND);
  assert.equal(parsed.jscode.Stop[0].command, AGY_HOOK_COMMAND);

  // Second run does not rewrite the file.
  assert.equal(await installAgyHooks(file), false);
});

test('installCodexHooks merges into hooks.json without clobbering user hooks or churning trusted entries', async () => {
  const file = path.join(temp, 'codex', 'hooks.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const existing = {
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-check' }] }],
    },
  };
  fs.writeFileSync(file, JSON.stringify(existing));

  assert.equal(await installCodexHooks(file), true);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(parsed.hooks.PreToolUse.length, 2);
  assert.equal(parsed.hooks.PreToolUse[0].hooks[0].command, 'echo user-check');
  assert.equal(parsed.hooks.PreToolUse[1].hooks[0].command, CODEX_HOOK_COMMAND);
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'Interrupt', 'Stop']) {
    assert.ok(parsed.hooks[ev].some((g) => g.hooks[0].command === CODEX_HOOK_COMMAND), ev);
  }

  // Second run leaves the file untouched so Codex hook trust hashes stay valid.
  assert.equal(await installCodexHooks(file), false);
});

test('installers leave invalid JSON files untouched', async () => {
  const agyFile = path.join(temp, 'bad-agy.json');
  const codexFile = path.join(temp, 'bad-codex.json');
  fs.writeFileSync(agyFile, '{not valid');
  fs.writeFileSync(codexFile, '[]');

  assert.equal(await installAgyHooks(agyFile), false);
  assert.equal(await installCodexHooks(codexFile), false);
  assert.equal(fs.readFileSync(agyFile, 'utf8'), '{not valid');
  assert.equal(fs.readFileSync(codexFile, 'utf8'), '[]');
});
