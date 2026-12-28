import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);

// A home with heavy Claude logs, no keychain entry and no agy, and a service with no earlier state.
async function setup(t, { signedIn }) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-usage-'));
  const write = async (rel, content, mode) => {
    const file = path.join(home, rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content, { mode });
  };
  await write('bin/security', '#!/bin/sh\nexit 44\n', 0o755);
  await write('.local/bin/agy', '#!/bin/sh\nexit 1\n', 0o755);
  await write(
    '.claude/projects/p/s.jsonl',
    JSON.stringify({
      timestamp: new Date().toISOString(),
      requestId: 'r1',
      message: { id: 'm1', usage: { input_tokens: 50_000_000, output_tokens: 1_000_000 } },
    }) + '\n'
  );
  if (signedIn) {
    await write('.claude/.credentials.json', JSON.stringify({ claudeAiOauth: { accessToken: 'fake' } }));
  }

  const saved = { HOME: process.env.HOME, PATH: process.env.PATH, fetch: globalThis.fetch };
  process.env.HOME = home;
  process.env.PATH = `${path.join(home, 'bin')}:/usr/bin:/bin`;
  t.after(async () => {
    process.env.HOME = saved.HOME;
    process.env.PATH = saved.PATH;
    globalThis.fetch = saved.fetch;
    await fs.rm(home, { recursive: true, force: true });
  });

  const id = require.resolve('../dist-electron/usageService.js');
  delete require.cache[id];
  const { getAllCliUsage } = require(id);
  return async () => (await getAllCliUsage(true)).items.find((item) => item.kind === 'claude');
}

const respond = (status, body) => async () => new Response(JSON.stringify(body), { status });

function assertUnavailable(claude, reason) {
  assert.equal(claude.pct5h, null);
  assert.equal(claude.pctWk, null);
  assert.equal(claude.active, false);
  assert.match(claude.detailTooltip, /unavailable/);
  assert.match(claude.detailTooltip, reason);
}

test('claude usage: signed out reports no percentage, however heavy the local logs', async (t) => {
  const claude = await setup(t, { signedIn: false });
  globalThis.fetch = () => assert.fail('must not call the API without a token');
  assertUnavailable(await claude(), /not signed in/);
});

for (const [name, fetchStub, reason] of [
  ['an expired login', respond(401, {}), /HTTP 401/],
  ['a rate limit', respond(429, {}), /rate limited/],
  ['a network error', async () => { throw new TypeError('fetch failed'); }, /network error/],
]) {
  test(`claude usage: ${name} reports no percentage`, async (t) => {
    const claude = await setup(t, { signedIn: true });
    globalThis.fetch = fetchStub;
    assertUnavailable(await claude(), reason);
  });
}

test('claude usage: a live answer is shown, and survives a later failure', async (t) => {
  const claude = await setup(t, { signedIn: true });
  globalThis.fetch = respond(200, { five_hour: { utilization: 21 }, seven_day: { utilization: 32 } });
  const live = await claude();
  assert.deepEqual([live.pct5h, live.pctWk, live.active], [21, 32, true]);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 60_000 });
  globalThis.fetch = respond(401, {});
  const later = await claude();
  assert.deepEqual([later.pct5h, later.pctWk], [21, 32]);
  assert.match(later.detailTooltip, /HTTP 401/);
});
