export type KeyAction =
  | 'newFolderLaunch'
  | 'newTab'
  | 'toggleSidebar'
  | 'toggleAudit'
  | 'toggleGitHub'
  | 'togglePlugins'
  | 'toggleSettings'
  | 'deleteWord'
  | 'deleteLine'
  | 'clearTerminal'
  | 'saveFile';

export type KeybindingsMap = Record<KeyAction, string>;

// 'Mod' is Cmd on macOS and Ctrl everywhere else.
export const IS_MAC = window.jscode?.platform === 'darwin';

const MAC_KEYBINDINGS: KeybindingsMap = {
  newFolderLaunch: 'Mod+Shift+N',
  newTab: 'Mod+T',
  toggleSidebar: 'Mod+B',
  toggleAudit: 'Mod+Shift+A',
  toggleGitHub: 'Mod+G',
  togglePlugins: 'Mod+Shift+S',
  toggleSettings: 'Mod+,',
  deleteWord: 'Shift+Backspace',
  deleteLine: 'Mod+Backspace',
  clearTerminal: 'Mod+K',
  saveFile: 'Mod+S',
};

// Off macOS, Mod is Ctrl, and Ctrl+letter belongs to the shell (Ctrl+T, Ctrl+G, Ctrl+K all
// mean something in readline/PSReadLine), so app shortcuts add Shift, as in VS Code and
// Windows Terminal. Ctrl+S, Ctrl+, and Ctrl+Backspace are safe as-is.
const OTHER_KEYBINDINGS: KeybindingsMap = {
  ...MAC_KEYBINDINGS,
  newTab: 'Mod+Shift+T',
  toggleSidebar: 'Mod+Shift+B',
  toggleGitHub: 'Mod+Shift+G',
  clearTerminal: 'Mod+Shift+K',
};

export const DEFAULT_KEYBINDINGS: KeybindingsMap = IS_MAC ? MAC_KEYBINDINGS : OTHER_KEYBINDINGS;

// Saved settings hold the whole map, so bindings saved before the Ctrl+Shift defaults existed
// would keep the old Ctrl+letter ones. Treat an unchanged old default as "use the default".
export function resolveKeybindings(saved?: Partial<KeybindingsMap>): KeybindingsMap {
  const result = { ...DEFAULT_KEYBINDINGS };
  if (!saved) return result;
  // The Skills panel became the Plugins panel; carry over a customized shortcut.
  const legacy = (saved as Record<string, string | undefined>).toggleSkills;
  if (!saved.togglePlugins && legacy) {
    saved = { ...saved, togglePlugins: legacy };
  }
  for (const action of Object.keys(result) as KeyAction[]) {
    const value = saved[action];
    if (!value) continue;
    if (!IS_MAC && value === MAC_KEYBINDINGS[action]) continue;
    result[action] = value;
  }
  return result;
}

// Actions handled at the window level; terminals must not also send these keys to the shell.
export const APP_ACTIONS: KeyAction[] = [
  'newFolderLaunch',
  'newTab',
  'toggleSidebar',
  'toggleAudit',
  'toggleGitHub',
  'togglePlugins',
  'toggleSettings',
];

export interface KeyActionMeta {
  action: KeyAction;
  label: string;
  group: 'Workspace' | 'Terminal & Editor';
}

export const KEY_ACTIONS: KeyActionMeta[] = [
  { action: 'newFolderLaunch', label: 'Launch', group: 'Workspace' },
  { action: 'newTab', label: 'New tab', group: 'Workspace' },
  { action: 'toggleSidebar', label: 'Toggle sidebar', group: 'Workspace' },
  { action: 'toggleAudit', label: 'Toggle Audit panel', group: 'Workspace' },
  { action: 'toggleGitHub', label: 'Toggle GitHub panel', group: 'Workspace' },
  { action: 'togglePlugins', label: 'Toggle Plugins panel', group: 'Workspace' },
  { action: 'toggleSettings', label: 'Toggle Settings', group: 'Workspace' },
  { action: 'deleteWord', label: 'Delete entire word', group: 'Terminal & Editor' },
  { action: 'deleteLine', label: 'Delete entire line', group: 'Terminal & Editor' },
  { action: 'clearTerminal', label: 'Clear terminal', group: 'Terminal & Editor' },
  { action: 'saveFile', label: 'Save file', group: 'Terminal & Editor' },
];

function normalizeKeyName(key: string, code?: string): string {
  if (key === 'Backspace' || code === 'Backspace') return 'Backspace';
  if (key === 'Delete' || code === 'Delete') return 'Delete';
  if (key === 'Enter' || code === 'Enter') return 'Enter';
  if (key === 'Escape' || code === 'Escape') return 'Escape';
  if (key === 'Tab' || code === 'Tab') return 'Tab';
  if (key === ' ' || code === 'Space') return 'Space';
  if (key.startsWith('Arrow')) return key;
  // '+' is the shortcut separator, so it gets a name.
  if (key === '+') return 'Plus';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

export function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  if (!shortcut) return false;
  const parts = shortcut.split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return false;

  const keyPart = parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1).map((m) => m.toLowerCase()));

  const wantMod = mods.has('mod');
  const wantMeta = mods.has('meta') || mods.has('cmd');
  const wantCtrl = mods.has('ctrl') || mods.has('control');
  const wantAlt = mods.has('alt') || mods.has('option');
  const wantShift = mods.has('shift');

  const wantMetaKey = wantMeta || (IS_MAC && wantMod);
  const wantCtrlKey = wantCtrl || (!IS_MAC && wantMod);

  if (e.metaKey !== wantMetaKey) return false;
  if (e.ctrlKey !== wantCtrlKey) return false;
  if (e.altKey !== wantAlt) return false;
  if (e.shiftKey !== wantShift) return false;

  const pressed = normalizeKeyName(e.key, e.code);
  return pressed.toLowerCase() === keyPart.toLowerCase();
}

export function eventToShortcut(e: KeyboardEvent): string | null {
  const ignore = new Set(['Meta', 'Control', 'Alt', 'Shift', 'AltGraph', 'CapsLock', 'Dead']);
  if (ignore.has(e.key)) return null;

  const keyName = normalizeKeyName(e.key, e.code);
  // Reject shortcuts that would swallow ordinary typing everywhere: a key needs Cmd/Ctrl/Alt,
  // or Shift combined with a non-character key (e.g. Shift+Backspace).
  const hasCommandMod = e.metaKey || e.ctrlKey || e.altKey;
  const isCharacterKey = e.key.length === 1;
  if (!hasCommandMod && (!e.shiftKey || isCharacterKey)) return null;

  const parts: string[] = [];
  if (IS_MAC) {
    if (e.metaKey) parts.push('Mod');
    if (e.ctrlKey) parts.push('Ctrl');
  } else {
    if (e.ctrlKey) parts.push('Mod');
    if (e.metaKey) parts.push('Meta');
  }
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  parts.push(keyName);
  return parts.join('+');
}

const OTHER_KEY_LABELS: Record<string, string> = {
  Mod: 'Ctrl',
  Meta: 'Win',
  Plus: '+',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
};

export function formatShortcut(shortcut: string): string {
  if (!shortcut) return 'Unset';
  if (!IS_MAC) {
    // Windows/Linux convention: words joined with '+', e.g. Ctrl+Shift+T.
    return shortcut
      .split('+')
      .map((part) => OTHER_KEY_LABELS[part] ?? part)
      .join('+');
  }
  return shortcut
    .split('+')
    .map((part) => {
      switch (part) {
        case 'Mod':
        case 'Meta':
          return '⌘';
        case 'Ctrl':
          return '⌃';
        case 'Alt':
          return '⌥';
        case 'Shift':
          return '⇧';
        case 'Backspace':
          return '⌫';
        case 'Delete':
          return '⌦';
        case 'Plus':
          return '+';
        case 'Enter':
          return '↵';
        case 'ArrowLeft':
          return '←';
        case 'ArrowRight':
          return '→';
        case 'ArrowUp':
          return '↑';
        case 'ArrowDown':
          return '↓';
        default:
          return part;
      }
    })
    .join(' ');
}
