import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { usageLabel } from '../src/modules/chat/usageLabel.ts';

const { claudeUsage, agyUsage, codexUsage, UsageTotals } = createRequire(import.meta.url)(
  '../dist-electron/chat/usage.js'
);

test('input counts what came from the cache, which each CLI reports its own way', () => {
  // Numbers from real runs.
  assert.deepEqual(
    claudeUsage({ input_tokens: 2, cache_creation_input_tokens: 15169, cache_read_input_tokens: 9624, output_tokens: 4 }),
    { inputTokens: 24795, cachedInputTokens: 9624, outputTokens: 4 }
  );
  assert.deepEqual(agyUsage({ input_tokens: 2453, cache_read_tokens: 13612, output_tokens: 110 }), {
    inputTokens: 16065,
    cachedInputTokens: 13612,
    outputTokens: 110,
  });
  assert.deepEqual(codexUsage({ input_tokens: 14447, cached_input_tokens: 9000, output_tokens: 5 }), {
    inputTokens: 14447,
    cachedInputTokens: 9000,
    outputTokens: 5,
  });
});

test('usage that was not reported stays unknown', () => {
  for (const read of [claudeUsage, agyUsage, codexUsage]) {
    assert.equal(read(undefined), undefined);
    assert.equal(read({}), undefined);
  }
  assert.equal(agyUsage({ input_tokens: 0, output_tokens: 0 }), undefined);
});

test('a turn is the growth of the total', () => {
  const totals = new UsageTotals();
  assert.deepEqual(totals.turn('a', { inputTokens: 14447, outputTokens: 5 }, false), { inputTokens: 14447, outputTokens: 5 });
  assert.deepEqual(totals.turn('a', { inputTokens: 28910, outputTokens: 10 }, true), { inputTokens: 14463, outputTokens: 5 });
  assert.equal(totals.turn('a', { inputTokens: 3, outputTokens: 1 }, true).estimated, true, 'the total shrank');
  assert.equal(totals.turn('b', { inputTokens: 9, outputTokens: 1 }, true).estimated, true, 'earlier turns unknown');
});

test('the label tells exact, estimated and missing counts apart', () => {
  assert.equal(usageLabel({ inputTokens: 24795, outputTokens: 4 }).text, '24.8k in · 4 out');
  assert.equal(usageLabel({ inputTokens: 1000, outputTokens: 4, estimated: true }).text, '~1.0k in · ~4 out');
  assert.equal(usageLabel({ outputTokens: 4 }).text, '? in · 4 out');
  assert.equal(usageLabel({}).text, 'Tokens unavailable');
  assert.match(usageLabel({ inputTokens: 24795, cachedInputTokens: 9624, outputTokens: 4 }).title, /24,795 input \(9,624 from cache\)/);
});
