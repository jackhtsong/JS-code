import { app, dialog, ipcMain } from 'electron';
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
  /** Option sends Meta shortcuts to the terminal instead of typing characters such as € and é. */
  optionAsMeta: boolean;
  uiBgColor: string;
  uiFrost: number;
  chatFrost: number;
  workspaceBgImage?: string;
}

interface StoredSettings extends Omit<AppSettings, 'workspaceBgImage'> {
  workspaceBgFile?: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function readWallpaperDataUrl(filename?: string): string | undefined {
  if (!filename) return undefined;
  const fullPath = path.join(app.getPath('userData'), path.basename(filename));
  try {
    const ext = path.extname(fullPath).toLowerCase();
    const mime = MIME_BY_EXT[ext] || 'image/png';
    const buf = fsSync.readFileSync(fullPath);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return undefined;
  }
}

const DEFAULT_SETTINGS: AppSettings = {
  pinnedRoots: [],
  sidebarWidth: 282,
  sidebarCollapsed: false,
  showHiddenFiles: false,
  keybindings: {},
  cliViewMode: 'terminal',
  optionAsMeta: false,
  uiBgColor: '#141416',
  uiFrost: 60,
  chatFrost: 40,
};

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'js-code-settings.json');
}

function getLegacySettingsPath(): string {
  return path.join(app.getPath('userData'), 'j-code-settings.json');
}

/** The settings file, or the one from before the app was renamed. Null if there is neither. */
function readSettingsFile(): string | null {
  for (const file of [getSettingsPath(), getLegacySettingsPath()]) {
    try {
      return fsSync.readFileSync(file, 'utf-8');
    } catch {
      // Try the next one
    }
  }
  return null;
}

export function loadSettings(): AppSettings {
  const raw = readSettingsFile();
  if (raw === null) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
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
      optionAsMeta: parsed.optionAsMeta === true,
      uiBgColor:
        typeof parsed.uiBgColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(parsed.uiBgColor)
          ? parsed.uiBgColor
          : DEFAULT_SETTINGS.uiBgColor,
      uiFrost:
        typeof parsed.uiFrost === 'number' && Number.isFinite(parsed.uiFrost)
          ? Math.max(0, Math.min(100, Math.round(parsed.uiFrost / 10) * 10))
          : DEFAULT_SETTINGS.uiFrost,
      chatFrost:
        typeof parsed.chatFrost === 'number' && Number.isFinite(parsed.chatFrost)
          ? Math.max(0, Math.min(100, Math.round(parsed.chatFrost / 10) * 10))
          : DEFAULT_SETTINGS.chatFrost,
      workspaceBgImage: readWallpaperDataUrl(parsed.workspaceBgFile),
    };
  } catch (err) {
    // Keep a copy of the unreadable file so the user's pinned roots etc. can be recovered,
    // instead of being silently replaced by defaults on the next save.
    console.error('Settings file is unreadable; using defaults:', err);
    try {
      fsSync.writeFileSync(`${getSettingsPath()}.corrupt-${Date.now()}`, raw, 'utf-8');
    } catch {
      // Ignore backup failures
    }
    return { ...DEFAULT_SETTINGS };
  }
}

function readStoredSettings(): StoredSettings {
  try {
    const raw = readSettingsFile();
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw ?? '{}') as Partial<StoredSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeStoredSettings(next: StoredSettings): void {
  const target = getSettingsPath();
  fsSync.mkdirSync(path.dirname(target), { recursive: true });
  // Write atomically: a crash mid-write must never leave a truncated settings file.
  const tmp = `${target}.${process.pid}.tmp`;
  fsSync.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
  fsSync.renameSync(tmp, target);
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = readStoredSettings();
  const { workspaceBgImage: _ignored, ...cleanPatch } = patch;
  const next: StoredSettings = { ...current, ...cleanPatch };
  try {
    writeStoredSettings(next);
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
  return loadSettings();
}

export function registerSettingsIpc(): void {
  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:save', (_event, patch: Partial<AppSettings>) => saveSettings(patch));
  ipcMain.handle('settings:pickWallpaper', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const src = result.filePaths[0];
    const ext = path.extname(src).toLowerCase() || '.png';
    const filename = `workspace-bg${ext}`;
    const dest = path.join(app.getPath('userData'), filename);
    // Put the new file in place before removing the old one: the copy can fail.
    const tmp = `${dest}.tmp`;
    fsSync.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fsSync.copyFileSync(src, tmp);
      fsSync.renameSync(tmp, dest);
    } catch (err) {
      fsSync.rmSync(tmp, { force: true });
      throw err;
    }
    const current = readStoredSettings();
    writeStoredSettings({ ...current, workspaceBgFile: filename });
    if (current.workspaceBgFile && current.workspaceBgFile !== filename) {
      try {
        fsSync.unlinkSync(path.join(app.getPath('userData'), path.basename(current.workspaceBgFile)));
      } catch {
        // Ignore missing previous wallpaper
      }
    }
    return readWallpaperDataUrl(filename) ?? null;
  });
  ipcMain.handle('settings:clearWallpaper', () => {
    const current = readStoredSettings();
    if (current.workspaceBgFile) {
      try {
        fsSync.unlinkSync(path.join(app.getPath('userData'), path.basename(current.workspaceBgFile)));
      } catch {
        // Ignore missing file
      }
    }
    const { workspaceBgFile: _removed, ...rest } = current;
    writeStoredSettings(rest);
  });
}
