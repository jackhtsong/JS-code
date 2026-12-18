import { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, nativeTheme } from 'electron';
import * as path from 'path';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as os from 'os';
import { pathToFileURL } from 'url';
import { PtyManager } from './ptyManager';
import { fetchGitHubData } from './githubService';
import { getGitChanges, getGitFileDiff } from './gitService';
import { getAllCliUsage } from './usageService';
import {
  listSkills,
  createSkill,
  syncAllSkills,
  toggleSkillTarget,
  deleteSkill,
  ensureJCodeSkillsDir,
  SkillTarget,
} from './skillsService';

interface AppSettings {
  pinnedRoots: string[];
  sidebarWidth: number;
  showHiddenFiles: boolean;
  keybindings: Record<string, string>;
}

const DEFAULT_SETTINGS: AppSettings = {
  pinnedRoots: [],
  sidebarWidth: 282,
  showHiddenFiles: false,
  keybindings: {},
};

let mainWindow: BrowserWindow | null = null;
let ptyManager: PtyManager | null = null;

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'j-code-settings.json');
}

function loadSettings(): AppSettings {
  let raw: string;
  try {
    raw = fsSync.readFileSync(getSettingsPath(), 'utf-8');
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      pinnedRoots: Array.isArray(parsed.pinnedRoots) ? parsed.pinnedRoots : [],
      sidebarWidth:
        typeof parsed.sidebarWidth === 'number'
          ? Math.max(282, Math.min(520, parsed.sidebarWidth))
          : DEFAULT_SETTINGS.sidebarWidth,
      showHiddenFiles: Boolean(parsed.showHiddenFiles),
      keybindings:
        parsed.keybindings && typeof parsed.keybindings === 'object'
          ? (parsed.keybindings as Record<string, string>)
          : {},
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

function saveSettings(patch: Partial<AppSettings>): AppSettings {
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

// Acrylic (backgroundMaterial) needs Windows 11 22H2, build 22621 or later.
function windowsSupportsAcrylic(): boolean {
  if (process.platform !== 'win32') return false;
  const build = Number(os.release().split('.')[2]);
  return Number.isFinite(build) && build >= 22621;
}

// 'vibrancy' (macOS), 'acrylic' (Windows 11) or 'solid' (anything else). The renderer
// uses it to choose translucent or opaque backgrounds.
function windowBackdrop(): 'vibrancy' | 'acrylic' | 'solid' {
  if (process.platform === 'darwin') return 'vibrancy';
  if (windowsSupportsAcrylic()) return 'acrylic';
  return 'solid';
}

// Height of the renderer's title bar row (.sidebar-titlebar, .workspace-topbar).
const TITLEBAR_HEIGHT = 38;

function platformWindowOptions(): Electron.BrowserWindowConstructorOptions {
  if (process.platform === 'darwin') {
    return {
      backgroundColor: '#00000000',
      vibrancy: 'under-window',
      visualEffectState: 'active',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 12 },
    };
  }
  const acrylic = windowsSupportsAcrylic();
  return {
    // Acrylic only shows through where the window background is transparent.
    backgroundColor: acrylic ? '#00000000' : '#141414',
    ...(acrylic ? { backgroundMaterial: 'acrylic' as const } : {}),
    // Frameless, with native min/max/close buttons drawn over the top-right of the page.
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#d4d4d4',
      height: TITLEBAR_HEIGHT,
    },
  };
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    ...platformWindowOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [`--jcode-backdrop=${windowBackdrop()}`],
    },
  });

  const isDev = !app.isPackaged && Boolean(process.env.VITE_DEV_SERVER_URL || process.argv.includes('--dev'));
  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

  const indexHtml = path.join(__dirname, '../dist/index.html');
  const hasBuild = fsSync.existsSync(indexHtml);
  if (isDev || (!app.isPackaged && !hasBuild)) {
    mainWindow.loadURL(devUrl);
  } else if (hasBuild) {
    mainWindow.loadFile(indexHtml);
  } else {
    // Never fall back to a localhost URL in a packaged build: that page would get the full preload API.
    dialog.showErrorBox('J-Code', 'The app bundle is missing dist/index.html and cannot start.');
    app.quit();
    return;
  }

  const stripHash = (url: string) => {
    const idx = url.indexOf('#');
    return idx === -1 ? url : url.slice(0, idx);
  };
  const appFileUrl = pathToFileURL(indexHtml).href;
  // Only the app's own page may be loaded in this window: any other page would get the full preload API.
  const isAllowedAppUrl = (url: string) => {
    if (stripHash(url) === appFileUrl) return true;
    if (app.isPackaged) return false;
    return url === devUrl || url.startsWith(`${devUrl}/`) || url.startsWith(`${devUrl}#`);
  };
  const openIfWeb = (url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url);
    }
  };

  // Never let the renderer open child windows (they would inherit the preload) or navigate away.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openIfWeb(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url)) {
      event.preventDefault();
      openIfWeb(url);
    }
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedAppUrl(url)) event.preventDefault();
  });

  // The renderer cancels unload (beforeunload) while editors are dirty or CLIs are running.
  // Ask the user, and let the close/quit proceed only if they confirm.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const win = mainWindow;
    const choice = win
      ? dialog.showMessageBoxSync(win, {
          type: 'warning',
          buttons: ['Quit Anyway', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Quit J-Code?',
          message: 'You have unsaved editor changes or running terminals.',
          detail: 'Unsaved changes will be lost and running CLI sessions will be stopped.',
        })
      : 0;
    if (choice === 0) {
      event.preventDefault(); // ignore the beforeunload veto and unload
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function resolveUserDir(dirPath: string): string {
  const trimmed = (dirPath || '').trim();
  let expanded = trimmed;
  if (trimmed === '~') expanded = os.homedir();
  else if (trimmed.startsWith('~/')) expanded = path.join(os.homedir(), trimmed.slice(2));
  if (!path.isAbsolute(expanded)) {
    throw new Error('Parent directory must be an absolute path (e.g. /Users/you/projects or ~/projects).');
  }
  return path.resolve(expanded);
}

function registerIpc(): void {
  ptyManager = new PtyManager(
    (id, data) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pty:data', { id, data });
      }
    },
    (id, exitCode, signal) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('pty:exit', { id, exitCode, signal });
      }
    }
  );

  // Settings
  ipcMain.handle('settings:get', () => loadSettings());
  ipcMain.handle('settings:save', (_event, patch: Partial<AppSettings>) => saveSettings(patch));

  // Filesystem
  ipcMain.handle('fs:getHomeDir', () => os.homedir());

  ipcMain.handle('fs:pickDirectory', async () => {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory', 'createDirectory'],
      title: 'Pin Folder to Sidebar',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('fs:readDir', async (_event, dirPath: string, showHidden = false) => {
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const filtered = entries
        .filter((entry) => {
          if (entry.name === '.DS_Store') return false;
          if (!showHidden && entry.name.startsWith('.')) return false;
          return true;
        })
        .map((entry) => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
          isDirectory: entry.isDirectory(),
        }));

      // Folders first, then files, alphabetical case-insensitive
      filtered.sort((a, b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      });

      return filtered;
    } catch (err) {
      console.error('readDir failed:', dirPath, err);
      return [];
    }
  });

  ipcMain.handle('fs:createDir', async (_event, parentPath: string, folderName: string) => {
    const cleanName = folderName.trim();
    if (!cleanName) {
      throw new Error('Folder name cannot be empty');
    }
    if (cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid folder name');
    }
    const fullPath = path.join(resolveUserDir(parentPath), cleanName);
    await fs.mkdir(fullPath, { recursive: true });
    return { path: fullPath, name: cleanName };
  });

  ipcMain.handle('fs:createFile', async (_event, parentPath: string, fileName: string) => {
    const cleanName = fileName.trim();
    if (!cleanName) {
      throw new Error('File name cannot be empty');
    }
    if (cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid file name');
    }
    const fullPath = path.join(resolveUserDir(parentPath), cleanName);
    try {
      await fs.access(fullPath);
    } catch {
      await fs.writeFile(fullPath, '', 'utf-8');
    }
    return { path: fullPath, name: cleanName };
  });

  ipcMain.handle('fs:rename', async (_event, oldPath: string, newName: string) => {
    const cleanName = newName.trim();
    if (!cleanName || cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
      throw new Error('Invalid name');
    }
    const newPath = path.join(path.dirname(oldPath), cleanName);
    if (newPath !== oldPath) {
      // fs.rename silently replaces an existing target; refuse instead (a case-only rename is fine).
      const caseOnly = newPath.toLowerCase() === oldPath.toLowerCase();
      if (!caseOnly) {
        let exists = false;
        try {
          await fs.lstat(newPath);
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) {
          throw new Error(`"${cleanName}" already exists in this folder.`);
        }
      }
      await fs.rename(oldPath, newPath);
    }
    return { path: newPath, name: cleanName };
  });

  ipcMain.handle('fs:trash', async (_event, targetPath: string) => {
    await shell.trashItem(targetPath);
  });

  ipcMain.handle('fs:openExternal', async (_event, filePath: string) => {
    return shell.openPath(filePath);
  });

  ipcMain.handle('fs:readFile', async (_event, filePath: string) => {
    try {
      const stat = await fs.stat(filePath);
      if (stat.size > 2 * 1024 * 1024) {
        return { ok: false, error: 'File is larger than 2 MB. Right-click to open externally.' };
      }
      const buf = await fs.readFile(filePath);
      // Simple binary check (null byte in first 8KB)
      const checkLen = Math.min(buf.length, 8192);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          return { ok: false, error: 'Binary file cannot be edited as text. Right-click to open externally.' };
        }
      }
      // Refuse text that is not valid UTF-8: decoding it lossily and saving would corrupt the file.
      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
      } catch {
        return {
          ok: false,
          error: 'File is not valid UTF-8 text and cannot be edited safely. Right-click to open externally.',
        };
      }
      return { ok: true, content };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to read file' };
    }
  });

  ipcMain.handle('fs:writeFile', async (_event, filePath: string, content: string) => {
    try {
      await fs.writeFile(filePath, content, 'utf-8');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to save file' };
    }
  });

  ipcMain.handle('url:openExternal', async (_event, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('gh:fetch', async (_event, cwd: string) => {
    return fetchGitHubData(cwd);
  });

  // Git Changes & Diffs
  ipcMain.handle('git:changes', async (_event, cwd: string) => getGitChanges(cwd));
  ipcMain.handle(
    'git:fileDiff',
    async (_event, { repoRoot, relPath, status }: { repoRoot: string; relPath: string; status: string }) =>
      getGitFileDiff(repoRoot, relPath, status)
  );

  // Passive CLI Usage Stats
  ipcMain.handle('usage:get', async (_event, force?: boolean) => getAllCliUsage(Boolean(force)));

  // Universal Skills (~/.j-code/skills)
  ensureJCodeSkillsDir().catch((err) => console.error('Failed to init skills dir:', err));

  ipcMain.handle('skills:list', async () => listSkills());
  ipcMain.handle('skills:create', async (_event, opts: { name: string; description: string }) =>
    createSkill(opts)
  );
  ipcMain.handle('skills:syncAll', async () => syncAllSkills());
  ipcMain.handle(
    'skills:toggleTarget',
    async (_event, { slug, target }: { slug: string; target: SkillTarget }) =>
      toggleSkillTarget(slug, target)
  );
  ipcMain.handle('skills:delete', async (_event, slug: string) => deleteSkill(slug));

  ipcMain.handle('fs:revealInFinder', async (_event, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });

  ipcMain.handle('clipboard:write', async (_event, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('clipboard:read', async () => {
    return clipboard.readText();
  });

  // Save a clipboard image (e.g. a screenshot) to a temp PNG so agent CLIs can attach it by path.
  ipcMain.handle('clipboard:saveImage', async (): Promise<string | null> => {
    const image = clipboard.readImage();
    if (image.isEmpty()) return null;
    const dir = path.join(os.tmpdir(), 'j-code-images');
    await fs.mkdir(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(dir, `paste-${stamp}.png`);
    await fs.writeFile(filePath, image.toPNG());
    return filePath;
  });

  // PTY
  ipcMain.handle(
    'pty:create',
    async (
      _event,
      opts: { id: string; cwd: string; command?: string; cols?: number; rows?: number }
    ) => {
      try {
        ptyManager?.create(opts);
        return { ok: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message };
      }
    }
  );

  ipcMain.on('pty:write', (_event, { id, data }: { id: string; data: string }) => {
    ptyManager?.write(id, data);
  });

  ipcMain.on('pty:resize', (_event, { id, cols, rows }: { id: string; cols: number; rows: number }) => {
    ptyManager?.resize(id, cols, rows);
  });

  ipcMain.handle('pty:kill', async (_event, id: string) => {
    ptyManager?.kill(id);
  });
}

app.whenReady().then(() => {
  // The UI is dark-only; this also keeps Windows acrylic and the caption buttons dark.
  nativeTheme.themeSource = 'dark';
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'selectAll' },
          ],
        },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ])
    );
  }
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Kill ptys only once the quit is really happening (after windows closed, i.e. after the
// renderer's unsaved-changes confirmation); 'before-quit' fires before that prompt.
app.on('will-quit', () => {
  ptyManager?.killAll();
});

app.on('window-all-closed', () => {
  ptyManager?.killAll();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
