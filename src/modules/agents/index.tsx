import React from 'react';
import { Activity } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { WorkspacePane } from '../../types';
import type { WorkspaceController } from '../workspace';
import { AgentsPanel } from './AgentsPanel';

export function createAgentsModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  return {
    id: 'agents',
    register(api) {
      return api.panels.register({
        id: 'agents',
        title: 'Agents',
        icon: Activity,
        tooltip: 'See what each agent is doing',
        order: 5,
        // The app renders the panel again when any pane changes, so this list is current.
        render: ({ onClose }) => (
          <AgentsPanel panes={ws.panesRef.current} onOpenAgent={ws.focusExistingPane} onClose={onClose} />
        ),
      });
    },
  };
}
