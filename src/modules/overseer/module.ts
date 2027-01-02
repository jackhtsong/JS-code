import type { FeatureModule } from '../../core';
import { basename } from '../../paths';
import type { WorkspacePane } from '../../types';
import type { LaunchTerminalPayload } from '../terminal';
import { agentsInProject, projectOf, type ProjectFolder } from '../terminal/launchPlan';
import type { WorkspaceController } from '../workspace';

/** How long a new tab can be missing from `tabsRef`, which follows the next render. */
const RENDER_DELAY_MS = 1000;

/** Opens, prompts and closes the agents the overseer asks for. */
export function createOverseerModule(
  ws: WorkspaceController<WorkspacePane>,
  /** The attached folders of pinned workspaces. */
  getProjects: () => ProjectFolder[],
  getWorkspaceName?: (id: string) => string | undefined
): FeatureModule {
  return {
    id: 'overseer',
    register(api) {
      const madeTabs = new Map<string, { tabId: string; at: number }>();

      /** The workspace's or project's tab, which all its agents share. */
      const tabFor = (cwd: string): string => {
        const open = agentsInProject(ws.panesRef.current, cwd, getProjects()).at(-1);
        if (open) return open.tabId;
        const project = projectOf(cwd, getProjects());
        const made = madeTabs.get(project);
        if (made && (ws.tabsRef.current.some((t) => t.id === made.tabId) || Date.now() - made.at < RENDER_DELAY_MS)) {
          return made.tabId;
        }
        const title = getWorkspaceName?.(project) || basename(project) || project;
        const tabId = ws.createTabWithTitle(title, { background: true });
        madeTabs.set(project, { tabId, at: Date.now() });
        return tabId;
      };

      const unsubSpawn = api.host.overseer.onSpawn((req) => {
        api.commands.execute<LaunchTerminalPayload>('terminal:launch', {
          id: req.agentId,
          cwd: req.cwd,
          cliKind: req.cli,
          customLabel: req.label,
          targetTabId: tabFor(req.cwd),
          background: true,
          viewMode: 'chat',
          model: req.model,
          mode: req.mode,
          initialPrompt: req.prompt,
        });
      });
      const unsubPrompt = api.host.overseer.onPrompt(({ agentId, text }) =>
        api.events.emit('chat:prompt', { paneId: agentId, text })
      );
      const unsubClose = api.host.overseer.onClose(({ agentId }) => ws.handleClose(agentId));
      return () => {
        unsubClose();
        unsubPrompt();
        unsubSpawn();
      };
    },
  };
}
