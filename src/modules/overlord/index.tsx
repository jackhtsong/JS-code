import type { FeatureModule } from '../../core';
import { CLI_PRESETS, type OverlordSpawnRequest, type WorkspacePane } from '../../types';
import { shellQuote } from '../../shell';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import type { LaunchTerminalPayload } from '../terminal';

export interface LaunchOverlordPayload {
  cwd: string;
}

function overlordCommand(mcpUrl: string, root: string): string {
  const mcpConfig = JSON.stringify({ mcpServers: { jscode: { type: 'http', url: mcpUrl } } });
  const instructions = [
    'You are an overlord agent inside JS Code.',
    'Orchestrate work by spawning real terminal agents with the jscode MCP tools (spawn_agent, list_agents, read_agent_output, send_to_agent, close_agent).',
    'Never use your own Task or subagent tool.',
    "You decide placement: 'overlord_tab' puts an agent next to you, 'new_tab' opens it in a new workspace tab.",
    'Check on agents with read_agent_output and talk to them with send_to_agent.',
    `All work stays inside ${root}; agent cwd values are relative to it.`,
    'Do not use wordsoup (jargon and overcomplication) unless absolutely necessary, in your replies and in the prompts you give agents.',
  ].join(' ');
  return `claude --mcp-config ${shellQuote(mcpConfig)} --append-system-prompt ${shellQuote(instructions)}`;
}

function childCommand({ cli, prompt }: OverlordSpawnRequest): string {
  const base = CLI_PRESETS[cli].command;
  if (!prompt || cli === 'shell') return base;
  return cli === 'agy' ? `agy -i ${shellQuote(prompt)}` : `${base} ${shellQuote(prompt)}`;
}

export function createOverlordModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  return {
    id: 'overlord',
    register(api) {
      const launch = (payload: LaunchTerminalPayload) =>
        api.commands.execute('terminal:launch', payload);

      const unsubLaunch = api.commands.register<LaunchOverlordPayload, Promise<void>>(
        'overlord:launch',
        async (payload) => {
          if (!payload) return;
          const id = makeWorkspaceId('term');
          const { mcpUrl } = await api.host.overlord.register({ overlordId: id, root: payload.cwd });
          launch({
            id,
            cwd: payload.cwd,
            cliKind: 'claude',
            command: overlordCommand(mcpUrl, payload.cwd),
            lineage: { kind: 'overlord', mcpUrl },
          });
        }
      );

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
        });
      });

      const unsubClose = api.host.overlord.onClose(({ agentId }) => ws.handleClose(agentId));

      return () => {
        unsubClose();
        unsubSpawn();
        unsubLaunch();
      };
    },
  };
}
