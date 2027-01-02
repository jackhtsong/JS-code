import { AgentMcpService } from '../mcp/agentMcp';
import type { OverseerTools } from '../mcp/overseerTools';
import type { TeamService } from '../mcp/team';
import { installAgentHooks } from '../agentHooks';
import type { PtyManager } from '../ptyManager';
import type { AgentChats } from '../agentChats';

export function startAgentMcp(
  ptyManager: PtyManager,
  agentChats: AgentChats,
  overseerTools?: OverseerTools,
  team?: TeamService
): AgentMcpService {
  const service = new AgentMcpService(
    {
      claudeHook: (paneId, payload) => agentChats.onHook(paneId, payload),
      agyState: (paneId, payload) => agentChats.onAgyState(paneId, payload),
      agyHook: (paneId, payload) => agentChats.onAgyHook(paneId, payload),
      codexHook: (paneId, payload) => agentChats.onCodexHook(paneId, payload),
    },
    overseerTools,
    team
  );

  ptyManager.extraEnv = service.listen().then((port) => ({
    JSCODE_HOOK_URL: `http://127.0.0.1:${port}`,
    JSCODE_HOOK_SECRET: service.secret,
  })).catch((err) => {
    console.error('Agent MCP server failed to start:', err);
    return {};
  });
  installAgentHooks().catch((err) => console.error('Failed to install agent hooks:', err));

  return service;
}
