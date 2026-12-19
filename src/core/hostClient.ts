import type { JCodeApi } from '../types';

export interface HostClient {
  readonly platform: string;
  readonly backdrop: 'vibrancy' | 'acrylic' | 'solid';
  readonly settings: {
    get: JCodeApi['getSettings'];
    save: JCodeApi['saveSettings'];
  };
  readonly fs: {
    getHomeDir: JCodeApi['getHomeDir'];
    pickDirectory: JCodeApi['pickDirectory'];
    readDir: JCodeApi['readDir'];
    createDir: JCodeApi['createDir'];
    createFile: JCodeApi['createFile'];
    renamePath: JCodeApi['renamePath'];
    trashPath: JCodeApi['trashPath'];
    readFile: JCodeApi['readFile'];
    writeFile: JCodeApi['writeFile'];
    openExternal: JCodeApi['openFileExternal'];
    revealInFinder: JCodeApi['revealInFinder'];
    getPathForFile: JCodeApi['getPathForFile'];
  };
  readonly url: {
    openExternal: JCodeApi['openUrlExternal'];
  };
  readonly pty: {
    create: JCodeApi['createPty'];
    write: JCodeApi['writePty'];
    resize: JCodeApi['resizePty'];
    kill: JCodeApi['killPty'];
    onData: JCodeApi['onPtyData'];
    onExit: JCodeApi['onPtyExit'];
  };
  readonly git: {
    getChanges: JCodeApi['getGitChanges'];
    getFileDiff: JCodeApi['getGitFileDiff'];
  };
  readonly github: {
    fetch: JCodeApi['fetchGitHub'];
  };
  readonly skills: {
    list: JCodeApi['listSkills'];
    create: JCodeApi['createSkill'];
    syncAll: JCodeApi['syncAllSkills'];
    toggleTarget: JCodeApi['toggleSkillTarget'];
    delete: JCodeApi['deleteSkill'];
  };
  readonly usage: {
    get: JCodeApi['getCliUsage'];
  };
  readonly clipboard: {
    write: JCodeApi['copyToClipboard'];
    read: JCodeApi['readFromClipboard'];
    saveImage: JCodeApi['saveClipboardImage'];
  };
}

export function createHostClient(bridge: JCodeApi = window.jcode): HostClient {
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
