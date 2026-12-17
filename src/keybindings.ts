export type KeyAction =
  | 'newFolderLaunch'
  | 'newTab'
  | 'toggleGitHub'
  | 'toggleSkills'
  | 'toggleSettings'
  | 'deleteWord'
  | 'deleteLine'
  | 'clearTerminal'
  | 'saveFile';

export type KeybindingsMap = Record<KeyAction, string>;

export const DEFAULT_KEYBINDINGS: KeybindingsMap = {
  newFolderLaunch: 'Mod+Shift+N',
  newTab: 'Mod+T',
  toggleGitHub: 'Mod+G',
  toggleSkills: 'Mod+Shift+S',
  toggleSettings: 'Mod+,',
  deleteWord: 'Mod+Backspace',
  deleteLine: 'Shift+Backspace',
  clearTerminal: 'Mod+K',
  saveFile: 'Mod+S',
};

export interface KeyActionMeta {
  action: KeyAction;
  label: string;
  group: 'Workspace' | 'Terminal & Editor';
}

export const KEY_ACTIONS: KeyActionMeta[] = [
  { action: 'newFolderLaunch', label: 'New folder + launch', group: 'Workspace' },
  { action: 'newTab', label: 'New tab', group: 'Workspace' },
  { action: 'toggleGitHub', label: 'Toggle GitHub panel', group: 'Workspace' },
  { action: 'toggleSkills', label: 'Toggle Skills panel', group: 'Workspace' },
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

  const wantMod = mods.has('mod') || mods.has('meta') || mods.has('cmd');
  const wantCtrl = mods.has('ctrl') || mods.has('control');
  const wantAlt = mods.has('alt') || mods.has('option');
  const wantShift = mods.has('shift');

  if (e.metaKey !== wantMod) return false;
  if (e.ctrlKey !== wantCtrl) return false;
  if (e.altKey !== wantAlt) return false;
  if (e.shiftKey !== wantShift) return false;

  const pressed = normalizeKeyName(e.key, e.code);
  return pressed.toLowerCase() === keyPart.toLowerCase();
}

export function eventToShortcut(e: KeyboardEvent): string | null {
  const ignore = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Dead']);
  if (ignore.has(e.key)) return null;

  const keyName = normalizeKeyName(e.key, e.code);
  // Reject shortcuts that would swallow ordinary typing everywhere: a key needs Cmd/Ctrl/Alt,
  // or Shift combined with a non-character key (e.g. Shift+Backspace).
  const hasCommandMod = e.metaKey || e.ctrlKey || e.altKey;
  const isCharacterKey = e.key.length === 1;
  if (!hasCommandMod && (!e.shiftKey || isCharacterKey)) return null;

  const parts: string[] = [];
  if (e.metaKey) parts.push('Mod');
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  parts.push(keyName);
  return parts.join('+');
}

export function formatShortcut(shortcut: string): string {
  if (!shortcut) return 'Unset';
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
