import test from 'node:test';
import assert from 'node:assert/strict';

import { buildCliHandoffPrompt } from '../src/modules/overseer/handoff.ts';

test('empty history returns nextUserPrompt verbatim', () => {
  assert.equal(buildCliHandoffPrompt([], 'Check the dev server', 'claude', 'codex'), 'Check the dev server');
  assert.equal(
    buildCliHandoffPrompt(
      [
        { role: 'user', text: '   ' },
        { role: 'assistant', text: '', tools: ['  '] },
      ],
      'Check the dev server',
      'claude',
      'agy'
    ),
    'Check the dev server'
  );
});

test('non-empty history formats turns, deduplicated tool summaries, CLI names, and ends with nextUserPrompt', () => {
  const prompt = buildCliHandoffPrompt(
    [
      { role: 'user', text: 'Which projects are pinned?' },
      {
        role: 'assistant',
        text: 'Alpha and Beta are pinned.',
        tools: ['list_pinned_projects', 'list_pinned_projects', 'list_dev_servers'],
      },
    ],
    'Start the dev server for Alpha',
    'claude',
    'codex'
  );

  assert.match(prompt, /^\[Conversation handoff from claude to codex\./);
  assert.match(prompt, /User: Which projects are pinned\?/);
  assert.match(prompt, /Assistant: \[Tools: list_pinned_projects, list_dev_servers\]\nAlpha and Beta are pinned\./);
  assert.ok(prompt.endsWith('[Latest user message]\nStart the dev server for Alpha'));
});

test('caps tool list per message at 8 unique tools with overflow count', () => {
  const tools = Array.from({ length: 10 }, (_, i) => `tool_${i + 1}`);
  const prompt = buildCliHandoffPrompt(
    [{ role: 'assistant', text: 'Done', tools }],
    'Next?',
    'agy',
    'claude'
  );

  assert.match(
    prompt,
    /\[Tools: tool_1, tool_2, tool_3, tool_4, tool_5, tool_6, tool_7, tool_8 \(\+2 more\)\]/
  );
});

test('caps history above 16 messages with an omission note while preserving recent turns and nextUserPrompt', () => {
  const messages = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Message number ${i + 1}`,
  }));

  const prompt = buildCliHandoffPrompt(messages, 'Final question', 'claude', 'agy');

  assert.match(prompt, /\[\.\.\. 4 earlier messages omitted\]/);
  assert.ok(!prompt.includes('Message number 1\n'));
  assert.ok(!prompt.includes('Message number 4\n'));
  assert.ok(prompt.includes('Message number 5'));
  assert.ok(prompt.includes('Message number 20'));
  assert.ok(prompt.endsWith('[Latest user message]\nFinal question'));

  const seventeen = messages.slice(0, 17);
  const promptOneOmitted = buildCliHandoffPrompt(seventeen, 'Next', 'claude', 'codex');
  assert.match(promptOneOmitted, /\[\.\.\. 1 earlier message omitted\]/);
});

test('caps history exceeding 12,000 chars with an omission note while preserving recent turns and nextUserPrompt', () => {
  const messages = Array.from({ length: 6 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${i + 1}: ` + 'x'.repeat(3000),
  }));

  const prompt = buildCliHandoffPrompt(messages, 'Continue from here', 'codex', 'claude');

  assert.match(prompt, /\[\.\.\. \d+ earlier messages? omitted\]/);
  assert.ok(!prompt.includes('Turn 1:'));
  assert.ok(prompt.includes('Turn 6:'));
  assert.ok(prompt.endsWith('[Latest user message]\nContinue from here'));
});

test('truncates a single oversized message over 4,000 chars', () => {
  const prompt = buildCliHandoffPrompt(
    [{ role: 'assistant', text: 'a'.repeat(5000) }],
    'Summarize',
    'claude',
    'codex'
  );

  assert.match(prompt, /… \[truncated\]/);
  assert.ok(prompt.endsWith('[Latest user message]\nSummarize'));
});
