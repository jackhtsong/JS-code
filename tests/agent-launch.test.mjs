import test from 'node:test';
import assert from 'node:assert/strict';
import { planAgentLaunch, projectOf } from '../src/modules/terminal/launchPlan.ts';

let n = 0;
const pane = (patch) => ({
  kind: 'terminal',
  id: `p${++n}`,
  tabId: 't1',
  cliKind: 'claude',
  status: 'running',
  createdAt: n,
  lineage: { kind: 'solo' },
  permittedPaths: [{ path: '/repo', isDirectory: true }],
  ...patch,
});
const tabs = [{ id: 't1', title: 'Tab 1' }, { id: 't2', title: 'mine' }];
const plan = (panes, patch = {}, active = 't1') =>
  planAgentLaunch(panes, tabs, active, ['/repo', '/repo/nested', '/shared'], { scope: '/repo', cliKind: 'claude', ...patch });

test('an open session on the same folder and CLI is reused, the one in this tab first', () => {
  const here = pane();
  const there = pane({ tabId: 't2' });
  assert.deepEqual(plan([here, there]), { kind: 'focus', paneId: here.id });
  assert.deepEqual(plan([here, there], {}, 't2'), { kind: 'focus', paneId: there.id });
});

test('a fresh session or another CLI joins the tab of its folder', () => {
  const open = pane({ tabId: 't2' });
  assert.deepEqual(plan([open], { fresh: true }), { kind: 'tab', tabId: 't2', rename: false });
  assert.deepEqual(plan([open], { cliKind: 'codex' }), { kind: 'tab', tabId: 't2', rename: false });
});

test('a new folder gets its own tab, or an empty one', () => {
  const other = pane({ permittedPaths: [{ path: '/other', isDirectory: true }] });
  assert.deepEqual(plan([other]), { kind: 'new_tab' });
  assert.deepEqual(plan([]), { kind: 'tab', tabId: 't1', rename: true });
  assert.deepEqual(plan([], {}, 't2'), { kind: 'tab', tabId: 't2', rename: false }, 'a name the user gave stays');
});

test('a subfolder joins the tab of its project', () => {
  const at = (path, tabId = 't2') => pane({ tabId, permittedPaths: [{ path, isDirectory: true }] });
  const joins = { kind: 'tab', tabId: 't2', rename: false };
  const busy = at('/elsewhere', 't1');
  assert.deepEqual(plan([busy, at('/repo')], { scope: '/repo/src' }), joins);
  assert.deepEqual(plan([busy, at('/repo/src')]), joins, 'the root after a subfolder');
  assert.deepEqual(plan([busy, at('/repo/src')], { scope: '/repo/lib/a.ts' }), joins, 'two subfolders');
  for (const scope of ['/repo-two', '/shared', '/repo/nested/src']) {
    assert.deepEqual(plan([busy, at('/repo')], { scope }), { kind: 'new_tab' }, scope);
  }
  assert.equal(projectOf('/repo/src/a', ['/repo']), '/repo');
  assert.equal(projectOf('/repository', ['/repo']), '/repository');
});

test('exited sessions, shells and agents with another boss are not reused', () => {
  for (const patch of [
    { status: 'exited' },
    { cliKind: 'shell' },
    { lineage: { kind: 'spawned', overlordId: 'x' } },
  ]) {
    assert.deepEqual(plan([pane(patch)]), { kind: 'new_tab' });
  }
  assert.deepEqual(plan([pane({ lineage: { kind: 'overseer' } })]), { kind: 'tab', tabId: 't1', rename: false });
});
