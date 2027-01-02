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
  permittedPaths: [{ path: '/repo', isDirectory: true }],
  ...patch,
});
const tabs = [{ id: 't1', title: 'Tab 1' }, { id: 't2', title: 'mine' }];
const projects = [
  { path: '/repo', root: '/repo' },
  { path: '/repo/nested', root: '/repo/nested' },
  { path: '/shared', root: '/repo' },
];
const plan = (panes, patch = {}, active = 't1') =>
  planAgentLaunch(panes, tabs, active, projects, { scope: '/repo', cliKind: 'claude', ...patch });
const at = (path, tabId = 't1') => pane({ tabId, permittedPaths: [{ path, isDirectory: true }] });
const tab = (tabId, rename = false) => ({ kind: 'tab', tabId, rename });

test('the same CLI on the same folder opens again, in this tab', () => {
  assert.deepEqual(plan([pane()]), tab('t1'));
  assert.deepEqual(plan([pane(), pane(), pane({ cliKind: 'codex' })]), tab('t1'));
  assert.deepEqual(plan([pane(), pane({ tabId: 't2' })]), tab('t1'), 'not the tab of the newest agent');
});

test('a tab the user made is used, even if the project is open in another', () => {
  assert.deepEqual(plan([pane()], {}, 't2'), tab('t2'), 'a name the user gave stays');
  assert.deepEqual(plan([pane({ tabId: 't2' })]), tab('t1', true));
});

test('another project gets its own tab, and later agents join it', () => {
  assert.deepEqual(plan([at('/other')]), { kind: 'new_tab' });
  assert.deepEqual(plan([at('/repo')], { scope: '/repo/nested/src' }), { kind: 'new_tab' });
  assert.deepEqual(plan([at('/repo')], { scope: '/repo-two' }), { kind: 'new_tab' });
  assert.deepEqual(plan([at('/other'), at('/repo/src', 't2')]), tab('t2'));
});

test('subfolders and attached folders stay in the tab of their pinned root', () => {
  for (const scope of ['/repo/src', '/repo/lib/a.ts', '/shared', '/shared/x']) {
    assert.deepEqual(plan([at('/repo')], { scope }), tab('t1'), scope);
    assert.deepEqual(plan([at(scope)]), tab('t1'), scope);
  }
  assert.equal(projectOf('/repo/src/a', projects), '/repo');
  assert.equal(projectOf('/shared/a', projects), '/repo');
  assert.equal(projectOf('/repository', projects), '/repository');
});

test('shells, exited agents and files of the project do not cause a new tab', () => {
  const editor = (filePath) => ({ kind: 'editor', id: 'e', tabId: 't1', filePath });
  for (const open of [
    pane({ status: 'exited' }),
    pane({ cliKind: 'shell' }),
    editor('/repo/a.ts'),
    editor('/tmp/notes.txt'),
  ]) {
    assert.deepEqual(plan([open]), tab('t1'));
  }
  assert.deepEqual(plan([editor('/repo/nested/a.ts')]), { kind: 'new_tab' }, 'a file of another project');
});

test('workspaceId separates agents launched on the same folder from different workspaces', () => {
  const wsA = pane({ tabId: 't1', workspaceId: 'ws-a', permittedPaths: [{ path: '/repo', isDirectory: true }] });
  const wsB = pane({ tabId: 't2', workspaceId: 'ws-b', permittedPaths: [{ path: '/repo', isDirectory: true }] });
  assert.deepEqual(plan([wsA], { scope: '/repo', workspaceId: 'ws-a' }), tab('t1'));
  assert.deepEqual(plan([wsA], { scope: '/repo', workspaceId: 'ws-b' }), { kind: 'new_tab' });
  assert.deepEqual(plan([wsA, wsB], { scope: '/repo', workspaceId: 'ws-b' }), tab('t2'));
});
