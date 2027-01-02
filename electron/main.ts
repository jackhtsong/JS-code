import { app, BrowserWindow, dialog, shell, Menu, nativeTheme, systemPreferences } from 'electron';
import * as path from 'path';
import * as fsSync from 'fs';
import * as os from 'os';
import { pathToFileURL } from 'url';
import { registerAllIpc, type IpcHandle } from './ipc';
import { cleanupTempImages } from './ipc/clipboard';

let mainWindow: BrowserWindow | null = null;
let ipc: IpcHandle | null = null;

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
      additionalArguments: [`--jscode-backdrop=${windowBackdrop()}`],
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
    dialog.showErrorBox('JS Code', 'The app bundle is missing dist/index.html and cannot start.');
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
          title: 'Quit JS Code?',
          message: 'You have unsaved editor changes or running terminals.',
          detail: 'Unsaved changes will be lost and running CLI sessions will be stopped.',
        })
      : 0;
    if (choice === 0) {
      event.preventDefault(); // ignore the beforeunload veto and unload
    }
  });

  // A reload drops every pane, so end the terminals the previous page owned.
  mainWindow.webContents.on('did-navigate', () => ipc?.endSessions());

  const sendFullscreen = (isFullscreen: boolean) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fullscreen', isFullscreen);
    }
  };
  mainWindow.on('enter-full-screen', () => sendFullscreen(true));
  mainWindow.on('leave-full-screen', () => sendFullscreen(false));
  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      sendFullscreen(mainWindow.isFullScreen());
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// The persistent handoff queue has one owner per user data directory.
if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  app.on('second-instance', () => {
    if (!mainWindow) createWindow();
    else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  // The UI is dark-only; this also keeps Windows acrylic and the caption buttons dark.
  nativeTheme.themeSource = 'dark';
  if (process.platform === 'darwin') {
    // Holding a letter repeats it instead of opening the accent menu. A default the user set still wins.
    systemPreferences.registerDefaults({ ApplePressAndHoldEnabled: false });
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
  void cleanupTempImages();
  ipc = registerAllIpc({
    getMainWindow: () => mainWindow,
  });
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
  ipc?.dispose();
});

// On macOS the app outlives its window, so the agent MCP server must stay up for the next one.
app.on('window-all-closed', () => {
  ipc?.endSessions();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
