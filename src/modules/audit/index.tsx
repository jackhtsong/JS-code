import { ClipboardCheck } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { WorkspacePane } from '../../types';
import type { WorkspaceController } from '../workspace';
import { registerAgentHandoff } from './agentHandoff';
import { AuditPanel } from './AuditPanel';

export { AuditPanel } from './AuditPanel';

export interface AuditPanelState {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
}

export function createAuditModule(
  getState: () => AuditPanelState,
  ws: WorkspaceController<WorkspacePane>
): FeatureModule {
  return {
    id: 'audit',
    register(api) {
      const cleanupPanel = api.panels.register({
        id: 'audit',
        title: 'Audit',
        icon: ClipboardCheck,
        tooltip: 'Toggle Audit panel',
        shortcutAction: 'toggleAudit',
        order: 15,
        render: ({ onClose }) => {
          const { activeCwd, availableDirs, onSelectDir } = getState();
          return (
            <AuditPanel
              activeCwd={activeCwd}
              availableDirs={availableDirs}
              onSelectDir={onSelectDir}
              onClose={onClose}
            />
          );
        },
      });
      const cleanupHandoff = registerAgentHandoff(api, ws);
      return () => {
        cleanupHandoff();
        cleanupPanel();
      };
    },
  };
}
