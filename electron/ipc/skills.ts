import { ipcMain } from 'electron';
import {
  listSkills,
  createSkill,
  syncAllSkills,
  toggleSkillTarget,
  deleteSkill,
  ensureJsCodeSkillsDir,
  SkillTarget,
} from '../skillsService';

export function registerSkillsIpc(): void {
  ensureJsCodeSkillsDir().catch((err) => console.error('Failed to init skills dir:', err));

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
}
