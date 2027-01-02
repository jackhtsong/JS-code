import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const require = createRequire(import.meta.url);

const DEFAULTS = {
  pinnedRoots: [],
  sidebarWidth: 282,
  sidebarCollapsed: false,
  showHiddenFiles: false,
  keybindings: {},
  cliViewMode: 'chat',
  optionAsMeta: false,
  uiBgColor: '#141416',
  uiFrost: 60,
  chatFrost: 40,
  overseerName: 'Overseer',
  overseerCli: 'claude',
  devServerCommands: {},
  agentRoles: Object.fromEntries(
    ['planner', 'implementer', 'reviewer', 'tester', 'security', 'docs'].map((r) => [r, { cli: 'claude', model: '' }])
  ),
  sidePanelWidth: 340,
  collapsedWorkspaces: [],
};

// The real handlers over a stubbed electron whose userData is an empty temp folder.
async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jscode-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const userData = path.join(root, 'userData');
  await fs.mkdir(userData);

  const handlers = new Map();
  const dialogResult = { canceled: true, filePaths: [] };
  const electron = {
    app: {
      getPath: (name) => {
        assert.equal(name, 'userData');
        return userData;
      },
    },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    dialog: { showOpenDialog: async () => dialogResult },
  };
  const id = require.resolve('../dist-electron/ipc/settings.js');
  delete require.cache[id];
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  try {
    require(id).registerSettingsIpc();
  } finally {
    Module._load = load;
  }

  const call = async (channel, ...args) => handlers.get(channel)({}, ...args);
  return {
    root,
    userData,
    settingsFile: path.join(userData, 'js-code-settings.json'),
    call,
    async pick(name, bytes) {
      const src = path.join(root, name);
      if (bytes !== undefined) await fs.writeFile(src, bytes);
      Object.assign(dialogResult, { canceled: false, filePaths: [src] });
      return call('settings:pickWallpaper');
    },
  };
}

// JSON drops undefined keys, as reading settings back from the renderer effectively does.
const plain = (value) => JSON.parse(JSON.stringify(value));

test('settings: a first run gets the defaults', async (t) => {
  const { call } = await setup(t);
  assert.deepEqual(plain(await call('settings:get')), DEFAULTS);
});

test('settings: saving one key keeps the others, on disk too', async (t) => {
  const { call } = await setup(t);
  await call('settings:save', { collapsedWorkspaces: ['ws-1', 'ws-2'], keybindings: { newTab: 'Meta+T' } });
  await call('settings:save', { cliViewMode: 'terminal' });
  const expected = {
    ...DEFAULTS,
    collapsedWorkspaces: ['ws-1', 'ws-2'],
    keybindings: { newTab: 'Meta+T' },
    cliViewMode: 'terminal',
  };
  assert.deepEqual(plain(await call('settings:save', { showHiddenFiles: false })), expected);
  assert.deepEqual(plain(await call('settings:get')), expected);
});

test('settings: out-of-range values are clamped and wrong types fall back', async (t) => {
  const { call, settingsFile } = await setup(t);
  const low = await call('settings:save', { sidebarWidth: 10, uiFrost: -20, chatFrost: 44 });
  assert.deepEqual([low.sidebarWidth, low.uiFrost, low.chatFrost], [282, 0, 40]);
  const high = await call('settings:save', { sidebarWidth: 9000, uiFrost: 400, chatFrost: 46 });
  assert.deepEqual([high.sidebarWidth, high.uiFrost, high.chatFrost], [520, 100, 50]);
  const inRange = await call('settings:save', { sidebarWidth: 400, uiBgColor: '#A0b1C2' });
  assert.deepEqual([inRange.sidebarWidth, inRange.uiBgColor], [400, '#A0b1C2']);

  await fs.writeFile(
    settingsFile,
    JSON.stringify({
      pinnedRoots: 'nope',
      sidebarWidth: '400',
      keybindings: 7,
      cliViewMode: 'hologram',
      uiBgColor: 'red; background: url(x)',
      uiFrost: null,
      chatFrost: '10',
    })
  );
  assert.deepEqual(plain(await call('settings:get')), DEFAULTS);
});

test('settings: the file from before the rename is read, then the new one wins', async (t) => {
  const { call, userData } = await setup(t);
  const legacy = path.join(userData, 'j-code-settings.json');
  await fs.writeFile(legacy, JSON.stringify({ overseerName: 'OldBot', sidebarWidth: 300 }));
  assert.equal((await call('settings:get')).overseerName, 'OldBot');

  const saved = await call('settings:save', { overseerName: 'NewBot' });
  assert.deepEqual([saved.overseerName, saved.sidebarWidth], ['NewBot', 300]);
  assert.equal((await call('settings:get')).overseerName, 'NewBot');
});

for (const name of ['js-code-settings.json', 'j-code-settings.json']) test(`settings: an unreadable ${name} is kept as a backup before defaults replace it`, async (t) => {
  const { call, userData } = await setup(t);
  const broken = '{"pinnedRoots": ["/precious"';
  await fs.writeFile(path.join(userData, name), broken);
  assert.deepEqual(plain(await call('settings:get')), DEFAULTS);
  await call('settings:save', { sidebarWidth: 300 });
  assert.equal((await call('settings:get')).sidebarWidth, 300);

  const others = (await fs.readdir(userData)).filter((file) => file.includes('.corrupt-'));
  const contents = await Promise.all(others.map((name) => fs.readFile(path.join(userData, name), 'utf8')));
  assert.ok(contents.includes(broken), `no backup among ${others}`);
});

test('wallpaper: picking, replacing and clearing leave one file and keep other settings', async (t) => {
  const { call, pick, userData } = await setup(t);
  const images = async () => (await fs.readdir(userData)).filter((name) => !name.endsWith('.json'));
  await call('settings:save', { overseerName: 'Guide' });

  assert.equal(await call('settings:pickWallpaper'), null);
  assert.equal(await pick('one.JPG', 'one'), `data:image/jpeg;base64,${btoa('one')}`);
  const second = `data:image/png;base64,${btoa('two')}`;
  assert.equal(await pick('two.png', 'two'), second);
  assert.equal((await images()).length, 1);

  // The renderer sends back whole settings; the image itself must not end up in the file.
  const saved = await call('settings:save', { workspaceBgImage: 'data:image/png;base64,AAAA', sidebarWidth: 300 });
  assert.equal(saved.workspaceBgImage, second);

  // A picked file that cannot be copied keeps the current wallpaper.
  await assert.rejects(pick('missing.png'));
  assert.equal((await call('settings:get')).workspaceBgImage, second);
  assert.equal((await images()).length, 1);

  await call('settings:clearWallpaper');
  const cleared = await call('settings:get');
  assert.equal(cleared.workspaceBgImage, undefined);
  assert.deepEqual([cleared.overseerName, cleared.sidebarWidth], ['Guide', 300]);
  assert.deepEqual(await images(), []);
});

test('wallpaper: a stored path cannot read or delete a file outside userData', async (t) => {
  const { call, root, settingsFile } = await setup(t);
  const outside = path.join(root, 'secret.png');
  await fs.writeFile(outside, 'secret');
  for (const workspaceBgFile of ['../secret.png', outside]) {
    await fs.writeFile(settingsFile, JSON.stringify({ workspaceBgFile }));
    assert.equal((await call('settings:get')).workspaceBgImage, undefined);
    await call('settings:clearWallpaper');
    assert.equal(await fs.readFile(outside, 'utf8'), 'secret');
  }
});

test('settings: the old terminal default becomes chat once, and a later choice of terminal stays', async (t) => {
  const { call, settingsFile } = await setup(t);
  await fs.writeFile(settingsFile, JSON.stringify({ cliViewMode: 'terminal', overseerName: 'Guide' }));
  assert.equal((await call('settings:get')).cliViewMode, 'chat');
  await call('settings:save', { sidebarWidth: 300 });
  assert.equal((await call('settings:get')).cliViewMode, 'chat');
  await call('settings:save', { cliViewMode: 'terminal' });
  const saved = await call('settings:get');
  assert.equal(saved.cliViewMode, 'terminal');
  assert.equal(saved.overseerName, 'Guide');
});

test('settings: collapsedWorkspaces, roles and the panel width are read defensively and legacy pins are stripped', async (t) => {
  const { call, settingsFile } = await setup(t);
  await fs.writeFile(
    settingsFile,
    JSON.stringify({
      pinnedRoots: ['/legacy'],
      inactiveRoots: ['/a', 7, '/a'],
      attachedFolders: { '/a': ['/x'] },
      collapsedWorkspaces: ['ws-1', 7, 'ws-1'],
      agentRoles: { reviewer: { cli: 'codex', model: ' m ' }, tester: { cli: 'vim', model: 'x' } },
      sidePanelWidth: 9999,
    })
  );
  const s = await call('settings:get');
  assert.deepEqual(s.pinnedRoots, []);
  assert.deepEqual(s.collapsedWorkspaces, ['ws-1']);
  assert.deepEqual(s.agentRoles.reviewer, { cli: 'codex', model: 'm' });
  assert.deepEqual(s.agentRoles.tester, { cli: 'claude', model: '' });
  assert.equal(s.sidePanelWidth, 720);
  await call('settings:save', { sidebarWidth: 300 });
  const raw = JSON.parse(await fs.readFile(settingsFile, 'utf8'));
  assert.equal('pinnedRoots' in raw, false);
  assert.equal('inactiveRoots' in raw, false);
  assert.equal('attachedFolders' in raw, false);
});
