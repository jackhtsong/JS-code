import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { OverlordSpawnRequest } from './mcp/tools';
import type { PtyAccessEvent } from './accessDetector';
import type { AgentImage, ChatCli, ChatState } from './agentChats';
import type { ImageResult } from './images';
import type { ChatCliKind, ChatHistoryMessage, ChatSendOptions, ChatTurnEvent, CliModelCatalog, SlashCommand } from './chat/types';
import type { DevServerInfo, DevServerStartOptions, DevServerStartResult } from './devServers';
import type { AgentRole, AgentRoleConfig } from './mcp/agentRoles';
import type { OverseerSpawnRequest, RunningAgentSummary } from './mcp/overseerTools';
import type { DevServerCommandConfig, OverseerCli } from './ipc/settings';
import type {
  AuditProgressEvent,
  AuditReport,
  AuditRunOptions,
  AuditToolDetection,
} from './audit/types';
import type {
  CachedGraph,
  GraphBuildOptions,
  GraphBuildResult,
  GraphProgressEvent,
} from './graph/types';

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface AppSettings {
  pinnedRoots: string[];
  sidebarWidth: number;
  sidebarCollapsed?: boolean;
  showHiddenFiles: boolean;
  cliViewMode?: 'terminal' | 'chat';
  optionAsMeta?: boolean;
  uiBgColor?: string;
  uiFrost?: number;
  chatFrost?: number;
  workspaceBgImage?: string;
  overseerName?: string;
  overseerIcon?: string;
  overseerCli?: OverseerCli;
  devServerCommands?: Record<string, DevServerCommandConfig>;
  inactiveRoots?: string[];
  attachedFolders?: Record<string, string[]>;
  agentRoles?: Record<AgentRole, AgentRoleConfig>;
  sidePanelWidth?: number;
}

const backdropArg = process.argv.find((arg) => arg.startsWith('--jscode-backdrop='));

const api = {
  // Platform
  platform: process.platform as string,
  backdrop: (backdropArg?.split('=')[1] ?? 'solid') as 'vibrancy' | 'acrylic' | 'solid',
  onWindowFullscreen: (callback: (isFullscreen: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, isFullscreen: boolean) => {
      callback(isFullscreen);
    };
    ipcRenderer.on('window:fullscreen', listener);
    return () => ipcRenderer.removeListener('window:fullscreen', listener);
  },

  // Settings
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('settings:save', patch),
  pickWallpaper: (): Promise<string | null> => ipcRenderer.invoke('settings:pickWallpaper'),
  clearWallpaper: (): Promise<void> => ipcRenderer.invoke('settings:clearWallpaper'),
  pickOverseerIcon: (): Promise<AppSettings | null> => ipcRenderer.invoke('settings:pickOverseerIcon'),
  clearOverseerIcon: (): Promise<AppSettings> => ipcRenderer.invoke('settings:clearOverseerIcon'),
  onSettingsUpdated: (callback: (settings: AppSettings) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, settings: AppSettings) => {
      callback(settings);
    };
    ipcRenderer.on('settings:updated', listener);
    return () => ipcRenderer.removeListener('settings:updated', listener);
  },

  // Filesystem
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('fs:pickDirectory'),
  readDir: (dirPath: string, showHidden?: boolean): Promise<DirEntry[]> =>
    ipcRenderer.invoke('fs:readDir', dirPath, showHidden),
  createDir: (parentPath: string, folderName: string): Promise<{ path: string; name: string }> =>
    ipcRenderer.invoke('fs:createDir', parentPath, folderName),
  createFile: (parentPath: string, fileName: string): Promise<{ path: string; name: string }> =>
    ipcRenderer.invoke('fs:createFile', parentPath, fileName),
  renamePath: (oldPath: string, newName: string): Promise<{ path: string; name: string }> =>
    ipcRenderer.invoke('fs:rename', oldPath, newName),
  trashPath: (targetPath: string): Promise<void> =>
    ipcRenderer.invoke('fs:trash', targetPath),
  openFileExternal: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('fs:openExternal', filePath),
  readFile: (filePath: string): Promise<{ ok: boolean; content?: string; error?: string }> =>
    ipcRenderer.invoke('fs:readFile', filePath),
  readImage: (filePath: string): Promise<ImageResult> => ipcRenderer.invoke('image:read', filePath),
  onAgentImage: (callback: (image: AgentImage) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, image: AgentImage) => callback(image);
    ipcRenderer.on('pty:image', listener);
    return () => ipcRenderer.removeListener('pty:image', listener);
  },
  writeFile: (filePath: string, content: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:writeFile', filePath, content),
  openUrlExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke('url:openExternal', url),
  fetchGitHub: (cwd: string): Promise<unknown> =>
    ipcRenderer.invoke('gh:fetch', cwd),
  cloneRepo: (opts: { url: string; parentDir: string; folderName: string }): Promise<unknown> =>
    ipcRenderer.invoke('git:clone', opts),
  cancelClone: (): Promise<void> => ipcRenderer.invoke('git:cancelClone'),
  getGitChanges: (cwd: string): Promise<unknown> =>
    ipcRenderer.invoke('git:changes', cwd),
  getGitFileDiff: (opts: { repoRoot: string; relPath: string; status: string }): Promise<unknown> =>
    ipcRenderer.invoke('git:fileDiff', opts),
  watchGitRoots: (roots: string[]): Promise<void> =>
    ipcRenderer.invoke('git:watchRoots', roots),
  onGitChanged: (callback: () => void): (() => void) => {
    const listener = () => {
      callback();
    };
    ipcRenderer.on('git:changed', listener);
    return () => ipcRenderer.removeListener('git:changed', listener);
  },
  getCliUsage: (force?: boolean): Promise<unknown> => ipcRenderer.invoke('usage:get', force),
  listPlugins: (): Promise<unknown> => ipcRenderer.invoke('plugins:list'),
  installPlugin: (url: string): Promise<unknown> => ipcRenderer.invoke('plugins:install', url),
  updatePlugin: (id: string): Promise<unknown> => ipcRenderer.invoke('plugins:update', id),
  removePlugin: (id: string): Promise<unknown> => ipcRenderer.invoke('plugins:remove', id),
  syncAllPlugins: (): Promise<unknown> => ipcRenderer.invoke('plugins:syncAll'),
  setPluginTarget: (id: string, target: 'agy' | 'claude' | 'codex', enabled: boolean): Promise<unknown> =>
    ipcRenderer.invoke('plugins:setTarget', { id, target, enabled }),
  togglePluginSkill: (id: string, slug: string, target: 'agy' | 'claude' | 'codex'): Promise<unknown> =>
    ipcRenderer.invoke('plugins:toggleSkill', { id, slug, target }),
  createLocalSkill: (opts: { name: string; description: string }): Promise<unknown> =>
    ipcRenderer.invoke('plugins:createSkill', opts),
  deleteLocalSkill: (slug: string): Promise<unknown> => ipcRenderer.invoke('plugins:deleteSkill', slug),
  revealInFinder: (targetPath: string): Promise<void> =>
    ipcRenderer.invoke('fs:revealInFinder', targetPath),
  copyToClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke('clipboard:write', text),
  readFromClipboard: (): Promise<string> =>
    ipcRenderer.invoke('clipboard:read'),
  readClipboardFiles: (): Promise<string[]> => ipcRenderer.invoke('clipboard:readFiles'),
  saveClipboardImage: (): Promise<string | null> =>
    ipcRenderer.invoke('clipboard:saveImage'),
  saveDroppedImage: (name: string, data: Uint8Array): Promise<string> =>
    ipcRenderer.invoke('clipboard:saveDroppedImage', name, data),
  // File.path was removed in Electron 32; webUtils resolves dropped files to disk paths.
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  getHomeDir: (): Promise<string> => ipcRenderer.invoke('fs:getHomeDir'),

  // PTY
  createPty: (opts: {
    id: string;
    cwd: string;
    command?: string;
    chat?: { cli: ChatCli; resumeCommand: string };
    run?: number;
    cols?: number;
    rows?: number;
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('pty:create', opts),
  writePty: (id: string, data: string): void => ipcRenderer.send('pty:write', { id, data }),
  resizePty: (id: string, cols: number, rows: number): void =>
    ipcRenderer.send('pty:resize', { id, cols, rows }),
  killPty: (id: string, keepChat?: boolean): Promise<void> =>
    ipcRenderer.invoke('pty:kill', id, keepChat),

  onPtyData: (callback: (payload: { id: string; data: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; data: string }) => {
      callback(payload);
    };
    ipcRenderer.on('pty:data', listener);
    return () => ipcRenderer.removeListener('pty:data', listener);
  },

  onPtyExit: (
    callback: (payload: { id: string; exitCode: number; signal?: number; run?: number }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { id: string; exitCode: number; signal?: number; run?: number }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('pty:exit', listener);
    return () => ipcRenderer.removeListener('pty:exit', listener);
  },

  onPtyChatState: (callback: (payload: { id: string; run?: number } & ChatState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { id: string; run?: number } & ChatState) => {
      callback(payload);
    };
    ipcRenderer.on('pty:chatState', listener);
    return () => ipcRenderer.removeListener('pty:chatState', listener);
  },

  onPtyAccess: (callback: (payload: PtyAccessEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: PtyAccessEvent) => {
      callback(payload);
    };
    ipcRenderer.on('pty:access', listener);
    return () => ipcRenderer.removeListener('pty:access', listener);
  },

  // Chat GUI
  sendChat: (opts: ChatSendOptions): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('chat:send', opts),
  abortChat: (id: string): Promise<void> => ipcRenderer.invoke('chat:abort', id),
  killChat: (id: string): Promise<void> => ipcRenderer.invoke('chat:kill', id),
  getChatModels: (cliKind: ChatCliKind): Promise<CliModelCatalog> =>
    ipcRenderer.invoke('chat:getModels', cliKind),
  getChatCommands: (cliKind: ChatCliKind, cwd: string): Promise<SlashCommand[]> =>
    ipcRenderer.invoke('chat:getCommands', cliKind, cwd),
  getChatHistory: (opts: { id: string; cliKind: ChatCliKind; cwd: string }): Promise<ChatHistoryMessage[]> =>
    ipcRenderer.invoke('chat:getHistory', opts),
  onChatEvent: (callback: (event: ChatTurnEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ChatTurnEvent) => {
      callback(payload);
    };
    ipcRenderer.on('chat:event', listener);
    return () => ipcRenderer.removeListener('chat:event', listener);
  },

  // Overlord
  onOverlordSpawn: (callback: (payload: OverlordSpawnRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: OverlordSpawnRequest) => {
      callback(payload);
    };
    ipcRenderer.on('overlord:spawn', listener);
    return () => ipcRenderer.removeListener('overlord:spawn', listener);
  },
  onOverlordClose: (callback: (payload: { agentId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { agentId: string }) => {
      callback(payload);
    };
    ipcRenderer.on('overlord:close', listener);
    return () => ipcRenderer.removeListener('overlord:close', listener);
  },
  onOverlordStarted: (callback: (payload: { paneId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { paneId: string }) => {
      callback(payload);
    };
    ipcRenderer.on('overlord:started', listener);
    return () => ipcRenderer.removeListener('overlord:started', listener);
  },
  onOverlordEnded: (callback: (payload: { paneId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { paneId: string }) => {
      callback(payload);
    };
    ipcRenderer.on('overlord:ended', listener);
    return () => ipcRenderer.removeListener('overlord:ended', listener);
  },

  // Audit
  detectAudit: (cwd: string): Promise<AuditToolDetection> =>
    ipcRenderer.invoke('audit:detect', cwd),
  runAudit: (opts: AuditRunOptions): Promise<AuditReport> =>
    ipcRenderer.invoke('audit:run', opts),
  cancelAudit: (repoRoot: string): Promise<void> =>
    ipcRenderer.invoke('audit:cancel', repoRoot),
  getCachedAudit: (cwd: string): Promise<AuditReport | null> =>
    ipcRenderer.invoke('audit:getCached', cwd),
  onAuditProgress: (callback: (payload: AuditProgressEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AuditProgressEvent) => {
      callback(payload);
    };
    ipcRenderer.on('audit:progress', listener);
    return () => ipcRenderer.removeListener('audit:progress', listener);
  },

  // Repo graph
  buildGraph: (opts: GraphBuildOptions): Promise<GraphBuildResult> =>
    ipcRenderer.invoke('graph:build', opts),
  cancelGraph: (rootDir: string): Promise<void> => ipcRenderer.invoke('graph:cancel', rootDir),
  getCachedGraph: (rootDir: string): Promise<CachedGraph | null> =>
    ipcRenderer.invoke('graph:getCached', rootDir),
  onGraphProgress: (callback: (payload: GraphProgressEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: GraphProgressEvent) => {
      callback(payload);
    };
    ipcRenderer.on('graph:progress', listener);
    return () => ipcRenderer.removeListener('graph:progress', listener);
  },

  // Dev servers
  listDevServers: (): Promise<DevServerInfo[]> => ipcRenderer.invoke('devServers:list'),
  startDevServer: (opts: DevServerStartOptions): Promise<DevServerStartResult> =>
    ipcRenderer.invoke('devServers:start', opts),
  stopDevServer: (id: string): Promise<boolean> => ipcRenderer.invoke('devServers:stop', id),
  removeDevServer: (id: string): Promise<boolean> => ipcRenderer.invoke('devServers:remove', id),
  restartDevServer: (
    id: string
  ): Promise<{ ok: boolean; server?: DevServerInfo; error?: string }> =>
    ipcRenderer.invoke('devServers:restart', id),
  getDevServerLogs: (id: string, lines?: number): Promise<string> =>
    ipcRenderer.invoke('devServers:getLogs', id, lines),
  openDevServerUrl: (url: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('devServers:openUrl', url),
  onDevServersUpdate: (callback: (servers: DevServerInfo[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, servers: DevServerInfo[]) => {
      callback(servers);
    };
    ipcRenderer.on('devServers:update', listener);
    return () => ipcRenderer.removeListener('devServers:update', listener);
  },
  onDevServerLog: (callback: (payload: { id: string; chunk: string }) => void): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { id: string; chunk: string }
    ) => {
      callback(payload);
    };
    ipcRenderer.on('devServers:log', listener);
    return () => ipcRenderer.removeListener('devServers:log', listener);
  },

  // Overseer
  syncOverseerAgents: (agents: RunningAgentSummary[]): void => {
    ipcRenderer.send('overseer:syncAgents', agents);
  },
  onOverseerSpawn: (callback: (payload: OverseerSpawnRequest) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: OverseerSpawnRequest) => callback(payload);
    ipcRenderer.on('overseer:spawn', listener);
    return () => ipcRenderer.removeListener('overseer:spawn', listener);
  },
  onOverseerPrompt: (callback: (payload: { agentId: string; text: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { agentId: string; text: string }) =>
      callback(payload);
    ipcRenderer.on('overseer:prompt', listener);
    return () => ipcRenderer.removeListener('overseer:prompt', listener);
  },
  onOverseerClose: (callback: (payload: { agentId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { agentId: string }) => callback(payload);
    ipcRenderer.on('overseer:close', listener);
    return () => ipcRenderer.removeListener('overseer:close', listener);
  },
};

contextBridge.exposeInMainWorld('jscode', api);
