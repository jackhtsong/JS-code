import type {
  AuditProgressEvent,
  AuditReport,
  AuditRunOptions,
  AuditToolDetection,
  CachedGraph,
  GraphBuildOptions,
  GraphBuildResult,
  GraphProgressEvent,
  JsCodeApi,
} from '../types';

export interface HostClient {
  readonly platform: string;
  readonly backdrop: 'vibrancy' | 'acrylic' | 'solid';
  readonly window: {
    onFullscreen: JsCodeApi['onWindowFullscreen'];
  };
  readonly updateWorkspaces: JsCodeApi['updateWorkspaces'];
  readonly settings: {
    get: JsCodeApi['getSettings'];
    save: JsCodeApi['saveSettings'];
    pickWallpaper: JsCodeApi['pickWallpaper'];
    clearWallpaper: JsCodeApi['clearWallpaper'];
    pickOverseerIcon: JsCodeApi['pickOverseerIcon'];
    clearOverseerIcon: JsCodeApi['clearOverseerIcon'];
    onUpdated: JsCodeApi['onSettingsUpdated'];
  };
  readonly fs: {
    getHomeDir: JsCodeApi['getHomeDir'];
    pickDirectory: JsCodeApi['pickDirectory'];
    readDir: JsCodeApi['readDir'];
    createDir: JsCodeApi['createDir'];
    createFile: JsCodeApi['createFile'];
    renamePath: JsCodeApi['renamePath'];
    trashPath: JsCodeApi['trashPath'];
    readFile: JsCodeApi['readFile'];
    writeFile: JsCodeApi['writeFile'];
    openExternal: JsCodeApi['openFileExternal'];
    revealInFinder: JsCodeApi['revealInFinder'];
    getPathForFile: JsCodeApi['getPathForFile'];
  };
  readonly images: {
    read: JsCodeApi['readImage'];
    onAgentImage: JsCodeApi['onAgentImage'];
  };
  readonly url: {
    openExternal: JsCodeApi['openUrlExternal'];
  };
  readonly pty: {
    create: JsCodeApi['createPty'];
    write: JsCodeApi['writePty'];
    onChatState: JsCodeApi['onPtyChatState'];
    resize: JsCodeApi['resizePty'];
    kill: JsCodeApi['killPty'];
    onData: JsCodeApi['onPtyData'];
    onExit: JsCodeApi['onPtyExit'];
    onAccess: JsCodeApi['onPtyAccess'];
  };
  readonly chat: {
    send: JsCodeApi['sendChat'];
    abort: JsCodeApi['abortChat'];
    answerPermission: JsCodeApi['answerChatPermission'];
    kill: JsCodeApi['killChat'];
    getModels: JsCodeApi['getChatModels'];
    getHistory: JsCodeApi['getChatHistory'];
    getCommands: JsCodeApi['getChatCommands'];
    onEvent: JsCodeApi['onChatEvent'];
  };
  readonly git: {
    clone: JsCodeApi['cloneRepo'];
    cancelClone: JsCodeApi['cancelClone'];
    getChanges: JsCodeApi['getGitChanges'];
    getFileDiff: JsCodeApi['getGitFileDiff'];
    watchRoots: JsCodeApi['watchGitRoots'];
    onChanged: JsCodeApi['onGitChanged'];
  };
  readonly github: {
    fetch: JsCodeApi['fetchGitHub'];
  };
  readonly plugins: {
    list: JsCodeApi['listPlugins'];
    install: JsCodeApi['installPlugin'];
    update: JsCodeApi['updatePlugin'];
    remove: JsCodeApi['removePlugin'];
    syncAll: JsCodeApi['syncAllPlugins'];
    setTarget: JsCodeApi['setPluginTarget'];
    toggleSkill: JsCodeApi['togglePluginSkill'];
    createSkill: JsCodeApi['createLocalSkill'];
    deleteSkill: JsCodeApi['deleteLocalSkill'];
  };
  readonly usage: {
    get: JsCodeApi['getCliUsage'];
  };
  readonly clipboard: {
    write: JsCodeApi['copyToClipboard'];
    read: JsCodeApi['readFromClipboard'];
    readFiles: JsCodeApi['readClipboardFiles'];
    saveImage: JsCodeApi['saveClipboardImage'];
    saveDroppedImage: JsCodeApi['saveDroppedImage'];
  };
  readonly audit: {
    detect: (cwd: string) => Promise<AuditToolDetection>;
    run: (opts: AuditRunOptions) => Promise<AuditReport>;
    cancel: (repoRoot: string) => Promise<void>;
    getCached: (cwd: string) => Promise<AuditReport | null>;
    onProgress: (cb: (event: AuditProgressEvent) => void) => () => void;
  };
  readonly graph: {
    build: (opts: GraphBuildOptions) => Promise<GraphBuildResult>;
    cancel: (rootDir: string) => Promise<void>;
    getCached: (rootDir: string) => Promise<CachedGraph | null>;
    onProgress: (cb: (event: GraphProgressEvent) => void) => () => void;
  };
  readonly devServers: {
    list: JsCodeApi['listDevServers'];
    start: JsCodeApi['startDevServer'];
    stop: JsCodeApi['stopDevServer'];
    remove: JsCodeApi['removeDevServer'];
    restart: JsCodeApi['restartDevServer'];
    getLogs: JsCodeApi['getDevServerLogs'];
    openUrl: JsCodeApi['openDevServerUrl'];
    onUpdate: JsCodeApi['onDevServersUpdate'];
    onLog: JsCodeApi['onDevServerLog'];
  };
  readonly overseer: {
    syncAgents: JsCodeApi['syncOverseerAgents'];
    onSpawn: JsCodeApi['onOverseerSpawn'];
    onPrompt: JsCodeApi['onOverseerPrompt'];
    onClose: JsCodeApi['onOverseerClose'];
  };
  readonly team: {
    onPlans: JsCodeApi['onTeamPlans'];
    answer: JsCodeApi['answerTeamPlan'];
  };
}

export function createHostClient(bridge: JsCodeApi = window.jscode): HostClient {
  return {
    get platform() {
      return bridge.platform;
    },
    get backdrop() {
      return bridge.backdrop;
    },
    window: {
      onFullscreen: (...args) => bridge.onWindowFullscreen(...args),
    },
    updateWorkspaces: (action) => bridge.updateWorkspaces(action),
    settings: {
      get: (...args) => bridge.getSettings(...args),
      save: (...args) => bridge.saveSettings(...args),
      pickWallpaper: (...args) => bridge.pickWallpaper(...args),
      clearWallpaper: (...args) => bridge.clearWallpaper(...args),
      pickOverseerIcon: (...args) => bridge.pickOverseerIcon(...args),
      clearOverseerIcon: (...args) => bridge.clearOverseerIcon(...args),
      onUpdated: (...args) => bridge.onSettingsUpdated(...args),
    },
    fs: {
      getHomeDir: (...args) => bridge.getHomeDir(...args),
      pickDirectory: (...args) => bridge.pickDirectory(...args),
      readDir: (...args) => bridge.readDir(...args),
      createDir: (...args) => bridge.createDir(...args),
      createFile: (...args) => bridge.createFile(...args),
      renamePath: (...args) => bridge.renamePath(...args),
      trashPath: (...args) => bridge.trashPath(...args),
      readFile: (...args) => bridge.readFile(...args),
      writeFile: (...args) => bridge.writeFile(...args),
      openExternal: (...args) => bridge.openFileExternal(...args),
      revealInFinder: (...args) => bridge.revealInFinder(...args),
      getPathForFile: (...args) => bridge.getPathForFile(...args),
    },
    images: {
      read: (...args) => bridge.readImage(...args),
      onAgentImage: (...args) => bridge.onAgentImage(...args),
    },
    url: {
      openExternal: (...args) => bridge.openUrlExternal(...args),
    },
    pty: {
      create: (...args) => bridge.createPty(...args),
      write: (...args) => bridge.writePty(...args),
      onChatState: (...args) => bridge.onPtyChatState(...args),
      resize: (...args) => bridge.resizePty(...args),
      kill: (...args) => bridge.killPty(...args),
      onData: (...args) => bridge.onPtyData(...args),
      onExit: (...args) => bridge.onPtyExit(...args),
      onAccess: (...args) => bridge.onPtyAccess(...args),
    },
    chat: {
      send: (...args) => bridge.sendChat(...args),
      abort: (...args) => bridge.abortChat(...args),
      answerPermission: (...args) => bridge.answerChatPermission(...args),
      kill: (...args) => bridge.killChat(...args),
      getModels: (...args) => bridge.getChatModels(...args),
      getHistory: (...args) => bridge.getChatHistory(...args),
      getCommands: (...args) => bridge.getChatCommands(...args),
      onEvent: (...args) => bridge.onChatEvent(...args),
    },
    git: {
      clone: (...args) => bridge.cloneRepo(...args),
      cancelClone: (...args) => bridge.cancelClone(...args),
      getChanges: (...args) => bridge.getGitChanges(...args),
      getFileDiff: (...args) => bridge.getGitFileDiff(...args),
      watchRoots: (...args) => bridge.watchGitRoots(...args),
      onChanged: (...args) => bridge.onGitChanged(...args),
    },
    github: {
      fetch: (...args) => bridge.fetchGitHub(...args),
    },
    plugins: {
      list: (...args) => bridge.listPlugins(...args),
      install: (...args) => bridge.installPlugin(...args),
      update: (...args) => bridge.updatePlugin(...args),
      remove: (...args) => bridge.removePlugin(...args),
      syncAll: (...args) => bridge.syncAllPlugins(...args),
      setTarget: (...args) => bridge.setPluginTarget(...args),
      toggleSkill: (...args) => bridge.togglePluginSkill(...args),
      createSkill: (...args) => bridge.createLocalSkill(...args),
      deleteSkill: (...args) => bridge.deleteLocalSkill(...args),
    },
    usage: {
      get: (...args) => bridge.getCliUsage(...args),
    },
    clipboard: {
      write: (...args) => bridge.copyToClipboard(...args),
      read: (...args) => bridge.readFromClipboard(...args),
      readFiles: (...args) => bridge.readClipboardFiles(...args),
      saveImage: (...args) => bridge.saveClipboardImage(...args),
      saveDroppedImage: (...args) => bridge.saveDroppedImage(...args),
    },
    audit: {
      detect: (cwd) =>
        bridge.detectAudit
          ? bridge.detectAudit(cwd)
          : Promise.resolve({
              ok: false,
              linters: [],
              coverageTools: [],
              existingCoverageFiles: [],
              error: 'Audit engine unavailable.',
            }),
      run: (opts) =>
        bridge.runAudit
          ? bridge.runAudit(opts)
          : Promise.resolve({
              ok: false,
              repoRoot: opts.cwd,
              branch: '',
              ranAt: Date.now(),
              durationMs: 0,
              status: 'warnings',
              tests: { ran: false },
              summary: {
                errors: 0,
                warnings: 0,
                overallCoveragePct: null,
                diffCoveragePct: null,
              },
              diagnostics: [],
              coverage: [],
              changedFiles: [],
              error: 'Audit engine unavailable.',
            }),
      cancel: (repoRoot) =>
        bridge.cancelAudit ? bridge.cancelAudit(repoRoot) : Promise.resolve(),
      getCached: (cwd) =>
        bridge.getCachedAudit ? bridge.getCachedAudit(cwd) : Promise.resolve(null),
      onProgress: (cb) => (bridge.onAuditProgress ? bridge.onAuditProgress(cb) : () => {}),
    },
    graph: {
      build: (opts) =>
        bridge.buildGraph
          ? bridge.buildGraph(opts)
          : Promise.resolve({ ok: false, cancelled: false, error: 'Graph engine unavailable.' }),
      cancel: (rootDir) => (bridge.cancelGraph ? bridge.cancelGraph(rootDir) : Promise.resolve()),
      getCached: (rootDir) =>
        bridge.getCachedGraph ? bridge.getCachedGraph(rootDir) : Promise.resolve(null),
      onProgress: (cb) => (bridge.onGraphProgress ? bridge.onGraphProgress(cb) : () => {}),
    },
    devServers: {
      list: (...args) => bridge.listDevServers(...args),
      start: (...args) => bridge.startDevServer(...args),
      stop: (...args) => bridge.stopDevServer(...args),
      remove: (...args) => bridge.removeDevServer(...args),
      restart: (...args) => bridge.restartDevServer(...args),
      getLogs: (...args) => bridge.getDevServerLogs(...args),
      openUrl: (...args) => bridge.openDevServerUrl(...args),
      onUpdate: (...args) => bridge.onDevServersUpdate(...args),
      onLog: (...args) => bridge.onDevServerLog(...args),
    },
    overseer: {
      syncAgents: (...args) => bridge.syncOverseerAgents(...args),
      onSpawn: (...args) => bridge.onOverseerSpawn(...args),
      onPrompt: (...args) => bridge.onOverseerPrompt(...args),
      onClose: (...args) => bridge.onOverseerClose(...args),
    },
    team: {
      onPlans: (...args) => bridge.onTeamPlans(...args),
      answer: (...args) => bridge.answerTeamPlan(...args),
    },
  };
}
