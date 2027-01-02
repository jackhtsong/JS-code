import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import * as path from 'path';
import * as fsSync from 'fs';
import { parseAgentRoles, type AgentRole, type AgentRoleConfig } from '../mcp/agentRoles';

export type CliViewMode = 'terminal' | 'chat';
export type OverseerCli = 'claude' | 'agy' | 'codex';

export interface DevServerCommandConfig {
  command: string;
  label?: string;
}

export interface AppSettings {
  /** The attached folders of pinned workspaces. Derived, never stored. */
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
  overseerName: string;
  overseerIcon?: string;
  overseerCli: OverseerCli;
  devServerCommands: Record<string, DevServerCommandConfig>;
  agentRoles: Record<AgentRole, AgentRoleConfig>;
  sidePanelWidth: number;
  /** IDs of pinned workspaces currently collapsed in the sidebar. */
  collapsedWorkspaces: string[];
}

interface StoredSettings extends Omit<AppSettings, 'workspaceBgImage' | 'overseerIcon' | 'pinnedRoots'> {
  workspaceBgFile?: string;
  overseerIconFile?: string;
  /** Set once the view mode default became chat: files from before hold the old default. */
  chatIsDefault?: boolean;
}

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

let settingsUpdatedSink: ((settings: AppSettings) => void) | null = null;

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
  cliViewMode: 'chat',
  optionAsMeta: false,
  uiBgColor: '#141416',
  uiFrost: 60,
  chatFrost: 40,
  overseerName: 'Overseer',
  overseerCli: 'claude',
  devServerCommands: {},
  agentRoles: parseAgentRoles(null),
  sidePanelWidth: 340,
  collapsedWorkspaces: [],
};

const strings = (raw: unknown): string[] =>
  Array.isArray(raw) ? [...new Set(raw.filter((v): v is string => typeof v === 'string' && v !== ''))] : [];

/** Keys of the pinned-folder settings that workspaces replaced. They are dropped on the next save. */
const LEGACY_KEYS = ['pinnedRoots', 'inactiveRoots', 'attachedFolders'];

function parseDevServerCommands(raw: unknown): Record<string, DevServerCommandConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, DevServerCommandConfig> = {};
  for (const [root, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!root || !value || typeof value !== 'object') continue;
    const item = value as { command?: unknown; label?: unknown };
    if (typeof item.command !== 'string' || !item.command.trim()) continue;
    result[root] = {
      command: item.command.trim(),
      ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
    };
  }
  return result;
}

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

// Agents may start in the attached folders of pinned workspaces.
let workspaceRoots: (() => string[]) | undefined;
export function setWorkspaceRoots(getRoots: () => string[]) {
  workspaceRoots = getRoots;
}

export function loadSettings(): AppSettings {
  return { ...readPreferences(), pinnedRoots: workspaceRoots?.() ?? [] };
}

function readPreferences(): AppSettings {
  const raw = readSettingsFile();
  if (raw === null) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    return {
      pinnedRoots: [],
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
      cliViewMode: parsed.chatIsDefault && parsed.cliViewMode === 'terminal' ? 'terminal' : 'chat',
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
      overseerName:
        typeof parsed.overseerName === 'string' && parsed.overseerName.trim()
          ? parsed.overseerName.trim()
          : DEFAULT_SETTINGS.overseerName,
      overseerIcon: readWallpaperDataUrl(parsed.overseerIconFile),
      overseerCli:
        parsed.overseerCli === 'agy' || parsed.overseerCli === 'codex' || parsed.overseerCli === 'claude'
          ? parsed.overseerCli
          : DEFAULT_SETTINGS.overseerCli,
      devServerCommands: parseDevServerCommands(parsed.devServerCommands),
      agentRoles: parseAgentRoles(parsed.agentRoles),
      sidePanelWidth:
        typeof parsed.sidePanelWidth === 'number' && Number.isFinite(parsed.sidePanelWidth)
          ? Math.max(260, Math.min(720, Math.round(parsed.sidePanelWidth)))
          : DEFAULT_SETTINGS.sidePanelWidth,
      collapsedWorkspaces: strings(parsed.collapsedWorkspaces),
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
    const parsed = JSON.parse(raw ?? '{}') as Partial<StoredSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      ...(parsed.chatIsDefault ? {} : { cliViewMode: DEFAULT_SETTINGS.cliViewMode }),
      chatIsDefault: true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS, chatIsDefault: true };
  }
}

function writeStoredSettings(next: StoredSettings): void {
  const target = getSettingsPath();
  fsSync.mkdirSync(path.dirname(target), { recursive: true });
  // Write atomically: a crash mid-write must never leave a truncated settings file.
  const tmp = `${target}.${process.pid}.tmp`;
  const stored: Record<string, unknown> = { ...next };
  for (const key of LEGACY_KEYS) delete stored[key];
  fsSync.writeFileSync(tmp, JSON.stringify(stored, null, 2), 'utf-8');
  fsSync.renameSync(tmp, target);
}

function removeUserDataFile(filename?: string): void {
  if (!filename) return;
  try {
    fsSync.unlinkSync(path.join(app.getPath('userData'), path.basename(filename)));
  } catch {
    // Ignore missing file
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = readStoredSettings();
  const { workspaceBgImage: _ignoredBg, overseerIcon, pinnedRoots: _derived, ...cleanPatch } = patch;
  const next: StoredSettings = { ...current, ...cleanPatch };
  if (overseerIcon === '') {
    removeUserDataFile(current.overseerIconFile);
    delete next.overseerIconFile;
  }
  try {
    writeStoredSettings(next);
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
  return loadSettings();
}

export function saveDevServerCommand(
  projectRoot: string,
  entry: DevServerCommandConfig | null
): AppSettings {
  const current = readStoredSettings();
  const nextCommands: Record<string, DevServerCommandConfig> = {
    ...parseDevServerCommands(current.devServerCommands),
  };
  if (entry && entry.command.trim()) {
    nextCommands[projectRoot] = {
      command: entry.command.trim(),
      ...(entry.label?.trim() ? { label: entry.label.trim() } : {}),
    };
  } else {
    delete nextCommands[projectRoot];
  }
  const next: StoredSettings = { ...current, devServerCommands: nextCommands };
  try {
    writeStoredSettings(next);
  } catch (err) {
    console.error('Failed to save dev server command:', err);
  }
  const updated = loadSettings();
  settingsUpdatedSink?.(updated);
  return updated;
}

export interface SettingsIpcContext {
  getMainWindow: () => BrowserWindow | null;
}

export function registerSettingsIpc(ctx?: SettingsIpcContext): void {
  settingsUpdatedSink = ctx
    ? (settings) => {
        const win = ctx.getMainWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('settings:updated', settings);
        }
      }
    : null;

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
      removeUserDataFile(current.workspaceBgFile);
    }
    return readWallpaperDataUrl(filename) ?? null;
  });
  ipcMain.handle('settings:clearWallpaper', () => {
    const current = readStoredSettings();
    removeUserDataFile(current.workspaceBgFile);
    const { workspaceBgFile: _removed, ...rest } = current;
    writeStoredSettings(rest);
  });
  ipcMain.handle('settings:pickOverseerIcon', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const src = result.filePaths[0];
    const ext = path.extname(src).toLowerCase() || '.png';
    const filename = `overseer-icon${ext}`;
    const dest = path.join(app.getPath('userData'), filename);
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
    writeStoredSettings({ ...current, overseerIconFile: filename });
    if (current.overseerIconFile && current.overseerIconFile !== filename) {
      removeUserDataFile(current.overseerIconFile);
    }
    return loadSettings();
  });
  ipcMain.handle('settings:clearOverseerIcon', () => {
    const current = readStoredSettings();
    removeUserDataFile(current.overseerIconFile);
    const { overseerIconFile: _removed, ...rest } = current;
    writeStoredSettings(rest);
    return loadSettings();
  });
}
