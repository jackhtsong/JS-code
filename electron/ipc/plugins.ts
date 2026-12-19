import { ipcMain } from 'electron';
import {
  AgentTarget,
  createLocalSkill,
  deleteLocalSkill,
  ensurePluginDirs,
  installPlugin,
  listPlugins,
  removePlugin,
  setPluginTarget,
  syncAllPlugins,
  toggleSkillTarget,
  updatePlugin,
} from '../pluginsService';

export function registerPluginsIpc(): void {
  ensurePluginDirs().catch((err) => console.error('Failed to init plugin dirs:', err));

  ipcMain.handle('plugins:list', async () => listPlugins());
  ipcMain.handle('plugins:install', async (_event, url: string) => installPlugin(url));
  ipcMain.handle('plugins:update', async (_event, id: string) => updatePlugin(id));
  ipcMain.handle('plugins:remove', async (_event, id: string) => removePlugin(id));
  ipcMain.handle('plugins:syncAll', async () => syncAllPlugins());
  ipcMain.handle(
    'plugins:setTarget',
    async (_event, { id, target, enabled }: { id: string; target: AgentTarget; enabled: boolean }) =>
      setPluginTarget(id, target, enabled)
  );
  ipcMain.handle(
    'plugins:toggleSkill',
    async (_event, { id, slug, target }: { id: string; slug: string; target: AgentTarget }) =>
      toggleSkillTarget(id, slug, target)
  );
  ipcMain.handle('plugins:createSkill', async (_event, opts: { name: string; description: string }) =>
    createLocalSkill(opts)
  );
  ipcMain.handle('plugins:deleteSkill', async (_event, slug: string) => deleteLocalSkill(slug));
}
