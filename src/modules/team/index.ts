import type { FeatureModule } from '../../core';
import type { WorkspacePane } from '../../types';
import type { WorkspaceController } from '../workspace';

export { PlanCard } from './PlanCard';

/** Puts each agent's plan on its pane, which shows it until the user answers. */
export function createTeamModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  return {
    id: 'team',
    register: (api) =>
      api.host.team.onPlans((plans) =>
        ws.setPanes((prev) =>
          prev.map((p) => {
            if (p.kind !== 'terminal') return p;
            const teamPlan = plans.find((plan) => plan.agentId === p.id);
            return teamPlan || p.teamPlan ? { ...p, teamPlan } : p;
          })
        )
      ),
  };
}
