import type { JsCodeApi } from '../types';

export interface HostClient {
  readonly platform: string;
  readonly backdrop: 'vibrancy' | 'acrylic' | 'solid';
  readonly settings: {
    get: JsCodeApi['getSettings'];
    save: JsCodeApi['saveSettings'];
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
  readonly url: {
    openExternal: JsCodeApi['openUrlExternal'];
  };
  readonly pty: {
    create: JsCodeApi['createPty'];
    write: JsCodeApi['writePty'];
    resize: JsCodeApi['resizePty'];
    kill: JsCodeApi['killPty'];
    onData: JsCodeApi['onPtyData'];
    onExit: JsCodeApi['onPtyExit'];
  };
  readonly git: {
    getChanges: JsCodeApi['getGitChanges'];
    getFileDiff: JsCodeApi['getGitFileDiff'];
  };
  readonly github: {
    fetch: JsCodeApi['fetchGitHub'];
  };
  readonly skills: {
    list: JsCodeApi['listSkills'];
    create: JsCodeApi['createSkill'];
    syncAll: JsCodeApi['syncAllSkills'];
    toggleTarget: JsCodeApi['toggleSkillTarget'];
    delete: JsCodeApi['deleteSkill'];
  };
  readonly usage: {
    get: JsCodeApi['getCliUsage'];
  };
  readonly clipboard: {
    write: JsCodeApi['copyToClipboard'];
    read: JsCodeApi['readFromClipboard'];
    saveImage: JsCodeApi['saveClipboardImage'];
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
    settings: {
      get: (...args) => bridge.getSettings(...args),
      save: (...args) => bridge.saveSettings(...args),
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
    url: {
      openExternal: (...args) => bridge.openUrlExternal(...args),
    },
    pty: {
      create: (...args) => bridge.createPty(...args),
      write: (...args) => bridge.writePty(...args),
      resize: (...args) => bridge.resizePty(...args),
      kill: (...args) => bridge.killPty(...args),
      onData: (...args) => bridge.onPtyData(...args),
      onExit: (...args) => bridge.onPtyExit(...args),
    },
    git: {
      getChanges: (...args) => bridge.getGitChanges(...args),
      getFileDiff: (...args) => bridge.getGitFileDiff(...args),
    },
    github: {
      fetch: (...args) => bridge.fetchGitHub(...args),
    },
    skills: {
      list: (...args) => bridge.listSkills(...args),
      create: (...args) => bridge.createSkill(...args),
      syncAll: (...args) => bridge.syncAllSkills(...args),
      toggleTarget: (...args) => bridge.toggleSkillTarget(...args),
      delete: (...args) => bridge.deleteSkill(...args),
    },
    usage: {
      get: (...args) => bridge.getCliUsage(...args),
    },
    clipboard: {
      write: (...args) => bridge.copyToClipboard(...args),
      read: (...args) => bridge.readFromClipboard(...args),
      saveImage: (...args) => bridge.saveClipboardImage(...args),
    },
  };
}
