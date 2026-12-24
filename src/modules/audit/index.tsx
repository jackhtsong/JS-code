import React from 'react';
import type { FeatureModule } from '../../core';
import { AuditPanel } from './AuditPanel';

export { AuditPanel } from './AuditPanel';

export interface AuditPanelState {
  activeCwd: string;
  availableDirs: { label: string; path: string }[];
  onSelectDir: (dir: string) => void;
}

export function createAuditModule(getState: () => AuditPanelState): FeatureModule {
  return {
    id: 'audit',
    register(api) {
      return api.panels.register({
        id: 'audit',
        title: 'Audit',
        tooltip: 'Toggle Audit panel',
        shortcutAction: 'toggleAudit',
        order: 15,
        render: () => {
          const { activeCwd, availableDirs, onSelectDir } = getState();
          return (
            <AuditPanel
              activeCwd={activeCwd}
              availableDirs={availableDirs}
              onSelectDir={onSelectDir}
            />
          );
        },
      });
    },
  };
}
