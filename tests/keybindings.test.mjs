import test from 'node:test';
import assert from 'node:assert/strict';

// IS_MAC is decided when the module loads, so each platform needs its own module instance.
async function load(platform) {
  globalThis.window = { jscode: { platform } };
  try {
    return await import(`../src/keybindings.ts?${platform}`);
  } finally {
    delete globalThis.window;
  }
}

const mac = await load('darwin');
const win = await load('win32');
const PLATFORMS = [['macOS', mac], ['Windows', win]];

const press = (key, mods = '', code) => ({
  key,
  code,
  metaKey: mods.includes('meta'),
  ctrlKey: mods.includes('ctrl'),
  altKey: mods.includes('alt'),
  shiftKey: mods.includes('shift'),
});

const MOD_SETS = Array.from({ length: 16 }, (_, bits) =>
  ['meta', 'ctrl', 'alt', 'shift'].filter((_, i) => bits & (1 << i)).join(' ')
);

test('a shortcut fires only with exactly its modifiers', () => {
  const cases = [
    [mac, 'Mod+K', 'meta'],
    [win, 'Mod+K', 'ctrl'],
    [mac, 'Mod+Shift+K', 'meta shift'],
    [win, 'Mod+Shift+K', 'ctrl shift'],
    [mac, 'Ctrl+K', 'ctrl'],
    [mac, 'Alt+K', 'alt'],
    [win, 'Meta+K', 'meta'],
  ];
  for (const [kb, shortcut, wanted] of cases) {
    const fired = MOD_SETS.filter((mods) => kb.matchesShortcut(press('k', mods), shortcut));
    assert.deepEqual(fired, [wanted], `${kb.IS_MAC ? 'macOS' : 'Windows'} ${shortcut}`);
  }
});

test('a shortcut needs its own key, and an unset one never fires', () => {
  assert.equal(mac.matchesShortcut(press('j', 'meta'), 'Mod+K'), false);
  assert.equal(mac.matchesShortcut(press('k'), ''), false);
});

test('recording rejects ordinary typing and lone modifiers', () => {
  const rejected = [
    press('a'),
    press('A', 'shift'),
    press('?', 'shift'),
    press('+', 'shift'),
    press(' ', '', 'Space'),
    press(' ', 'shift', 'Space'),
    press('Enter'),
    press('Backspace'),
    press('ArrowUp'),
    press('Meta', 'meta'),
    press('Control', 'ctrl'),
    press('Alt', 'alt'),
    press('Shift', 'shift'),
    press('CapsLock', 'meta'),
    press('Dead', 'alt'),
    press('AltGraph', 'ctrl alt', 'AltRight'),
  ];
  for (const [name, kb] of PLATFORMS) {
    for (const event of rejected) {
      assert.equal(kb.eventToShortcut(event), null, `${name} ${JSON.stringify(event)}`);
    }
  }
});

test('a recorded shortcut matches the same key press again', () => {
  const events = [
    press('k', 'meta'),
    press('k', 'ctrl'),
    press('K', 'meta shift'),
    press('p', 'ctrl alt'),
    press('p', 'meta ctrl alt shift'),
    press(',', 'meta'),
    press('+', 'meta shift'),
    press('+', 'ctrl shift'),
    press(' ', 'ctrl', 'Space'),
    press('Backspace', 'shift', 'Backspace'),
    press('Delete', 'meta', 'Delete'),
    press('Enter', 'shift', 'Enter'),
    press('Tab', 'ctrl', 'Tab'),
    press('Escape', 'alt', 'Escape'),
    press('ArrowLeft', 'alt', 'ArrowLeft'),
    press('F5', 'ctrl', 'F5'),
    // macOS Option composes a different character.
    press('ß', 'alt', 'KeyS'),
  ];
  for (const [name, kb] of PLATFORMS) {
    for (const event of events) {
      const recorded = kb.eventToShortcut(event);
      const label = `${name} ${JSON.stringify(event)} recorded as ${recorded}`;
      assert.notEqual(recorded, null, label);
      assert.equal(kb.matchesShortcut(event, recorded), true, label);
    }
  }
});

test('the + key is recorded by name, so it is not read as the separator', () => {
  const recorded = mac.eventToShortcut(press('+', 'meta shift'));
  assert.equal(recorded, 'Mod+Shift+Plus');
  assert.equal(mac.matchesShortcut(press('+', 'meta shift'), recorded), true);
  assert.equal(mac.matchesShortcut(press('s', 'meta shift'), recorded), false);
  assert.equal(mac.formatShortcut(recorded), '⌘ ⇧ +');
  assert.equal(win.formatShortcut(recorded), 'Ctrl+Shift++');
});

test('shortcuts are shown in each platform convention', () => {
  const cases = [
    ['', 'Unset', 'Unset'],
    ['Mod+Shift+N', '⌘ ⇧ N', 'Ctrl+Shift+N'],
    ['Mod+Alt+Backspace', '⌘ ⌥ ⌫', 'Ctrl+Alt+Backspace'],
    ['Ctrl+Delete', '⌃ ⌦', 'Ctrl+Delete'],
    ['Meta+Enter', '⌘ ↵', 'Win+Enter'],
    ['Alt+ArrowLeft', '⌥ ←', 'Alt+←'],
    ['Alt+ArrowRight', '⌥ →', 'Alt+→'],
    ['Alt+ArrowUp', '⌥ ↑', 'Alt+↑'],
    ['Alt+ArrowDown', '⌥ ↓', 'Alt+↓'],
  ];
  for (const [shortcut, onMac, onWindows] of cases) {
    assert.equal(mac.formatShortcut(shortcut), onMac, `macOS ${shortcut}`);
    assert.equal(win.formatShortcut(shortcut), onWindows, `Windows ${shortcut}`);
  }
});

// The key press a user would make for a default shortcut.
function pressFor(shortcut, isMac) {
  const parts = shortcut.split('+');
  const key = parts.pop();
  const mods = parts.map((m) => (m === 'Mod' ? (isMac ? 'meta' : 'ctrl') : m.toLowerCase()));
  return press(key.length === 1 ? key.toLowerCase() : key, mods.join(' '));
}

test('every default shortcut triggers exactly one action', () => {
  for (const [name, kb] of PLATFORMS) {
    const entries = Object.entries(kb.DEFAULT_KEYBINDINGS);
    for (const [action, shortcut] of entries) {
      const event = pressFor(shortcut, kb.IS_MAC);
      const hits = entries.filter(([, s]) => kb.matchesShortcut(event, s)).map(([a]) => a);
      assert.deepEqual(hits, [action], `${name} ${shortcut}`);
    }
  }
});

test('off macOS, no default takes a Ctrl+letter from the shell except save', () => {
  const taken = Object.values(win.DEFAULT_KEYBINDINGS).filter((s) => /^Mod\+[A-Z]$/.test(s));
  assert.deepEqual(taken, ['Mod+S']);
});

test('saved bindings override defaults, and missing ones fall back', () => {
  for (const [name, kb] of PLATFORMS) {
    assert.deepEqual(kb.resolveKeybindings(), kb.DEFAULT_KEYBINDINGS, name);
    assert.deepEqual(
      kb.resolveKeybindings({ newTab: 'Alt+T', saveFile: '' }),
      { ...kb.DEFAULT_KEYBINDINGS, newTab: 'Alt+T' },
      name
    );
  }
});

test('off macOS, a saved old Ctrl+letter default moves to the new default', () => {
  const saved = { newTab: 'Mod+T', clearTerminal: 'Mod+K' };
  const onWindows = win.resolveKeybindings(saved);
  assert.equal(onWindows.newTab, 'Mod+Shift+T');
  assert.equal(onWindows.clearTerminal, 'Mod+Shift+K');
  assert.equal(mac.resolveKeybindings(saved).newTab, 'Mod+T');
});

test('a shortcut customized for the Skills panel carries over to Plugins', () => {
  assert.equal(mac.resolveKeybindings({ toggleSkills: 'Mod+J' }).togglePlugins, 'Mod+J');
  assert.equal(
    mac.resolveKeybindings({ toggleSkills: 'Mod+J', togglePlugins: 'Mod+P' }).togglePlugins,
    'Mod+P'
  );
});
