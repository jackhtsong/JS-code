import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const {
  parseClaudeTranscript,
  parseAgyTranscript,
  parseCodexTranscript,
  loadChatHistory,
} = createRequire(import.meta.url)('../dist-electron/chat/history.js');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jscode-chat-history-'));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

test('parseClaudeTranscript converts user, thinking, tool_use, tool_result, and assistant text', () => {
  const jsonl = [
    JSON.stringify({ type: 'user', isMeta: true, message: { content: '<local-command-caveat>x</local-command-caveat>' } }),
    JSON.stringify({ type: 'user', message: { content: '<command-name>/add-dir</command-name>' } }),
    JSON.stringify({ type: 'user', message: { content: 'Fix login bug' } }),
    JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'Check auth.ts' },
          { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/repo/auth.ts' } },
        ],
      },
    }),
    JSON.stringify({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'export function login() {}' }],
      },
    }),
    JSON.stringify({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Fixed the bug.' }] },
    }),
  ].join('\n');

  const msgs = parseClaudeTranscript(jsonl);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[0].text, 'Fix login bug');
  assert.equal(msgs[1].role, 'assistant');
  assert.equal(msgs[1].thinking, 'Check auth.ts');
  assert.equal(msgs[1].text, 'Fixed the bug.');
  assert.deepEqual(msgs[1].tools, [
    {
      toolId: 't1',
      name: 'Read',
      inputSummary: '/repo/auth.ts',
      done: true,
      ok: true,
      outputSummary: 'export function login() {}',
    },
  ]);
});

test('parseAgyTranscript converts USER_INPUT and PLANNER_RESPONSE entries', () => {
  const jsonl = [
    JSON.stringify({ step_index: 1, type: 'USER_INPUT', source: 'USER', content: 'Explain app.ts' }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      thinking: 'Reading file',
      content: '',
      tool_calls: [{ name: 'read_file', args: { Path: '/repo/app.ts' } }],
    }),
    JSON.stringify({
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      source: 'MODEL',
      content: 'It starts the app.',
    }),
  ].join('\n');

  const msgs = parseAgyTranscript(jsonl);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, 'Explain app.ts');
  assert.equal(msgs[1].thinking, 'Reading file');
  assert.equal(msgs[1].text, 'It starts the app.');
  assert.equal(msgs[1].tools.length, 1);
  assert.equal(msgs[1].tools[0].name, 'read_file');
  assert.equal(msgs[1].tools[0].inputSummary, '/repo/app.ts');
});

test('parseCodexTranscript converts rollout messages, reasoning, and function calls', () => {
  const jsonl = [
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Run tests' }] },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'reasoning', summary: [{ text: 'Need npm test' }] },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: '{"command":"npm test"}' },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'c1', output: 'All tests passed' },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Tests are green.' }] },
    }),
  ].join('\n');

  const msgs = parseCodexTranscript(jsonl);
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, 'Run tests');
  assert.equal(msgs[1].thinking, 'Need npm test');
  assert.equal(msgs[1].text, 'Tests are green.');
  assert.deepEqual(msgs[1].tools, [
    {
      toolId: 'c1',
      name: 'shell',
      inputSummary: 'npm test',
      done: true,
      ok: true,
      outputSummary: 'All tests passed',
    },
  ]);
});

test('loadChatHistory reads a transcript from disk and returns empty array when missing', async () => {
  const file = path.join(temp, 'session.jsonl');
  fs.writeFileSync(
    file,
    [
      JSON.stringify({ type: 'user', message: { content: 'hi' } }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hello' }] } }),
    ].join('\n')
  );
  const loaded = await loadChatHistory('claude', null, file);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[1].text, 'hello');
  assert.deepEqual(await loadChatHistory('claude', null, path.join(temp, 'missing.jsonl')), []);
});
