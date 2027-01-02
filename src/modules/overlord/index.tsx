import type { FeatureModule } from '../../core';
import {
  CLI_PRESETS,
  type OverlordSpawnRequest,
  type TerminalLineage,
  type WorkspacePane,
} from '../../types';
import { shellQuote } from '../../shell';
import type { WorkspaceController } from '../workspace';
import type { LaunchTerminalPayload } from '../terminal';

function childCommand({ cli, prompt }: OverlordSpawnRequest): string {
  const base = CLI_PRESETS[cli].command;
  if (!prompt) return base;
  return cli === 'agy' ? `agy -i ${shellQuote(prompt)}` : `${base} ${shellQuote(prompt)}`;
}

export function createOverlordModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  return {
    id: 'overlord',
    register(api) {
      const launch = (payload: LaunchTerminalPayload) =>
        api.commands.execute('terminal:launch', payload);

      const setLineage = (paneId: string, lineage: TerminalLineage) =>
        ws.setPanes((prev) =>
          prev.map((p) => (p.id === paneId && p.kind === 'terminal' ? { ...p, lineage } : p))
        );
      const unsubStarted = api.host.overlord.onStarted(({ paneId }) =>
        setLineage(paneId, { kind: 'overlord' })
      );
      const unsubEnded = api.host.overlord.onEnded(({ paneId }) => setLineage(paneId, { kind: 'solo' }));

      const unsubSpawn = api.host.overlord.onSpawn((req) => {
        const overlord = ws.panesRef.current.find((p) => p.id === req.overlordId);
        if (!overlord) return;
        const targetTabId =
          req.placement === 'new_tab'
            ? ws.createTabWithTitle(req.tabTitle || req.label, { background: true })
            : overlord.tabId;
        launch({
          id: req.agentId,
          cwd: req.cwd,
          cliKind: req.cli,
          command: childCommand(req),
          customLabel: req.label,
          targetTabId,
          lineage: { kind: 'spawned', overlordId: req.overlordId },
          background: true,
          // The overlord's tools read and write its children's terminals.
          viewMode: 'terminal',
        });
      });

      const unsubClose = api.host.overlord.onClose(({ agentId }) => ws.handleClose(agentId));

      return () => {
        unsubClose();
        unsubSpawn();
        unsubEnded();
        unsubStarted();
      };
    },
  };
}
