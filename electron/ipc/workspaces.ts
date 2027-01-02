import { dialog, ipcMain } from 'electron';
import * as os from 'os';
import * as path from 'path';
import { WorkspaceStore, type WorkspaceAction } from '../workspaces';
import { setWorkspaceRoots } from './settings';

export const WORKSPACES_DIR = path.join(os.homedir(), '.js-code', 'workspaces');

export function registerWorkspaceIpc() {
  const store = new WorkspaceStore(WORKSPACES_DIR);
  setWorkspaceRoots(() => store.roots());
  ipcMain.handle('workspaces:update', async (_event, action: WorkspaceAction) => {
    if (action.type !== 'attach' || action.paths) return store.update(action);
    const file = action.pick === 'file';
    const result = await dialog.showOpenDialog({
      title: file ? 'Attach files' : 'Attach folders',
      buttonLabel: 'Attach',
      properties: [file ? 'openFile' : 'openDirectory', 'multiSelections'],
    });
    return store.update({ ...action, paths: result.canceled ? [] : result.filePaths });
  });
  return (oldPath: string, newPath?: string) => {
    try {
      store.pathChanged(oldPath, newPath);
    } catch (error) {
      console.error('Could not update workspace references after filesystem change', error);
    }
  };
}
