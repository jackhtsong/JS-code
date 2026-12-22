import { app, ipcMain } from 'electron';
import * as path from 'path';
import * as fsSync from 'fs';

export type CliViewMode = 'terminal' | 'chat';

export interface AppSettings {
  pinnedRoots: string[];
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  showHiddenFiles: boolean;
  keybindings: Record<string, string>;
  cliViewMode: CliViewMode;
}

const DEFAULT_SETTINGS: AppSettings = {
  pinnedRoots: [],
  sidebarWidth: 282,
  sidebarCollapsed: false,
  showHiddenFiles: false,
  keybindings: {},
  cliViewMode: 'terminal',
};

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'js-code-settings.json');
}

function getLegacySettingsPath(): string {
  return path.join(app.getPath('userData'), 'j-code-settings.json');
}

export function loadSettings(): AppSettings {
  let raw: string;
  try {
    raw = fsSync.readFileSync(getSettingsPath(), 'utf-8');
  } catch {
    try {
      raw = fsSync.readFileSync(getLegacySettingsPath(), 'utf-8');
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      pinnedRoots: Array.isArray(parsed.pinnedRoots) ? parsed.pinnedRoots : [],
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? Math.max(282, Math.min(520, parsed.sidebarWidth))
          : DEFAULT_SETTINGS.sidebarWidth,
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      showHiddenFiles: Boolean(parsed.showHiddenFiles),
      keybindings:
        parsed.keybindings && typeof parsed.keybindings === 'object'
          ? (parsed.keybindings as Record<string, string>)
          : {},
      cliViewMode: parsed.cliViewMode === 'chat' ? 'chat' : 'terminal',
    };
  } catch (err) {
    // Keep a copy of the unreadable file so the user's pinned roots etc. can be recovered,
    // instead of being silently replaced by defaults on the next save.
    console.error('Settings file is unreadable; using defaults:', err);
    try {
      const backup = `${getSettingsPath()}.corrupt-${Date.now()}`;
      fsSync.copyFileSync(getSettingsPath(), backup);
    } catch {
      // Ignore backup failures
    }
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings();
  const next: AppSettings = { ...current, ...patch };
  try {
    const target = getSettingsPath();
    fsSync.mkdirSync(path.dirname(target), { recursive: true });
    // Write atomically: a crash mid-write must never leave a truncated settings file.
    const tmp = `${target}.${process.pid}.tmp`;
    fsSync.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
    fsSync.renameSync(tmp, target);
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
  return next;
}

export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:save', (_event, patch: Partial<AppSettings>) => saveSettings(patch));
}
