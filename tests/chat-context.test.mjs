import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { contextLabel } from '../src/modules/chat/contextLabel.ts';

const { codexContext, ContextWindows } = createRequire(import.meta.url)('../dist-electron/chat/context.js');

test('codex context is the last count in its session file', () => {
  const line = (total_tokens) =>
    JSON.stringify({
      payload: { type: 'token_count', info: { last_token_usage: { total_tokens }, model_context_window: 1000 } },
    });
  const noInfo = JSON.stringify({ payload: { type: 'token_count', info: null } });
  assert.deepEqual(codexContext([line(100), line(250), noInfo, '{"payload":{"type":"token_count"'].join('\n')), {
    used: 250,
    window: 1000,
  });
  assert.equal(codexContext('{"payload":{"type":"other"}}'), undefined);
});

test('a window is known by model, also under a name with a suffix', () => {
  const windows = new ContextWindows();
  assert.equal(windows.of('m'), undefined);
  windows.learn({ 'm[1m]': 1_000_000, other: 200_000 });
  assert.equal(windows.of('m'), 1_000_000);
  assert.equal(windows.of('other'), 200_000);
});

test('the bar names what is used, and a percentage only when the window is known', () => {
  assert.deepEqual(contextLabel({ used: 48_200, window: 200_000 }), { percent: 24, text: '48k of 200k · 24%' });
  assert.deepEqual(contextLabel({ used: 1_200_000, window: 1_000_000 }), { percent: 100, text: '1.2M of 1M · 100%' });
  assert.deepEqual(contextLabel({ used: 900 }), { percent: null, text: '900 tokens' });
  assert.equal(contextLabel(undefined).percent, null);
});
