import React from 'react';
import { Activity, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { AgentsSession, WorkspacePane } from '../../types';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { AgentsPane } from './AgentsPane';

export function createAgentsModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const openAgents = () => {
    const existing = ws.panesRef.current.find((p) => p.kind === 'agents');
    if (existing) {
      ws.focusExistingPane(existing.id);
      return;
    }
    ws.addPane({
      kind: 'agents',
      id: makeWorkspaceId('agents'),
      tabId: ws.activeTabIdRef.current,
      label: 'Agents',
      minimized: false,
      createdAt: Date.now(),
    });
  };

  return {
    id: 'agents',
    register(api) {
      const unsubPane = api.panes.register<AgentsSession>({
        kind: 'agents',
        layoutPreference: 'vertical',
        // The workspace renders every pane again when any pane changes, so this list is current.
        render: (props) => (
          <AgentsPane {...props} panes={ws.panesRef.current} onOpenAgent={ws.focusExistingPane} />
        ),
        renderTrayChip: ({ pane, onRestore, onClose }) => (
          <div className="tray-chip" onClick={() => onRestore(pane.id)} title="Restore agents">
            <Activity size={12} />
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
            <button
              className="tray-chip-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(pane.id);
              }}
              title="Close"
            >
              <X size={11} />
            </button>
          </div>
        ),
      });
      const unsubCmd = api.commands.register('agents:open', openAgents);
      return () => {
        unsubCmd();
        unsubPane();
      };
    },
  };
}
