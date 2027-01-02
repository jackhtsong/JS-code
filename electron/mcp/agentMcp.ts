import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promises as fsp } from 'fs';
import { randomBytes } from 'crypto';
import { McpHttpServer } from './server';
import type { AgentMcpConfig } from '../chat/types';
import type { OverseerTools } from './overseerTools';
import type { TeamService } from './team';

export interface OverseerMcpConfig {
  url: string;
  claudeConfigPath: string;
  agySettingsPath: string;
  agyWorkspace: string;
}

/**
 * agy has no per-session MCP flag and rejects `mcpServers` in `--settings`. It does read
 * `<workspace>/.agents/mcp_config.json`, so the overseer's agy runs in this private folder: only
 * sessions started here see the jscode tools, never the user's other agy sessions.
 */
export const OVERSEER_AGY_WORKSPACE = path.join(os.homedir(), '.js-code', 'overseer-agy');

export interface AgentHookSink {
  /** A hook event from a claude terminal launched by JS Code (see agentChats.ts). */
  claudeHook: (paneId: string, payload: Record<string, unknown>) => void;
  agyState: (paneId: string, payload: Record<string, unknown>) => void;
  agyHook: (paneId: string, payload: Record<string, unknown>) => void;
  codexHook: (paneId: string, payload: Record<string, unknown>) => void;
}

export class AgentMcpService {
  readonly secret = randomBytes(24).toString('hex');
  private readonly overseerToken = randomBytes(24).toString('hex');
  private overseerMcpCache: { port: number; config: OverseerMcpConfig } | null = null;
  private server: McpHttpServer;

  constructor(
    private sink: AgentHookSink,
    private overseerTools?: OverseerTools,
    private team?: TeamService
  ) {
    this.server = new McpHttpServer({
      endpoint: (token) => {
        if (token === this.overseerToken && this.overseerTools) {
          return {
            tools: this.overseerTools.tools,
            call: (name, args) => this.overseerTools!.call(name, args),
          };
        }
        return this.team?.endpoint(token);
      },
      text: {
        '/claude/hook': (req, body) => this.agentReport(req, body, this.sink.claudeHook),
        '/agy/state': (req, body) => this.agentReport(req, body, this.sink.agyState),
        '/agy/hook': (req, body) => this.agentReport(req, body, this.sink.agyHook),
        '/codex/hook': (req, body) => this.agentReport(req, body, this.sink.codexHook),
      },
    });
  }

  listen(): Promise<number> {
    return this.server.listen();
  }

  dispose(): void {
    this.overseerMcpCache = null;
    this.server.dispose();
  }

  async getOverseerMcp(): Promise<OverseerMcpConfig> {
    const port = await this.listen();
    if (this.overseerMcpCache && this.overseerMcpCache.port === port) {
      return this.overseerMcpCache.config;
    }
    const url = `http://127.0.0.1:${port}/mcp/${this.overseerToken}`;
    const runDir = path.join(os.homedir(), '.js-code', 'run');
    await fsp.mkdir(runDir, { recursive: true });

    const agyConfigDir = path.join(OVERSEER_AGY_WORKSPACE, '.agents');
    await fsp.mkdir(agyConfigDir, { recursive: true });

    const claudeConfigPath = path.join(runDir, 'overseer-claude-mcp.json');
    const agySettingsPath = path.join(runDir, 'overseer-agy-settings.json');
    const claudeConfig = JSON.stringify({ mcpServers: { jscode: { type: 'http', url } } }, null, 2);
    const agyMcpConfig = JSON.stringify({ mcpServers: { jscode: { serverUrl: url } } }, null, 2);
    // Headless agy denies MCP calls it cannot ask about, so allow the jscode tools for this session only.
    const agySettings = JSON.stringify({ permissions: { allow: ['mcp(jscode/*)'] } }, null, 2);

    await Promise.all([
      fsp.writeFile(claudeConfigPath, claudeConfig, { mode: 0o600 }),
      fsp.writeFile(path.join(agyConfigDir, 'mcp_config.json'), agyMcpConfig, { mode: 0o600 }),
      fsp.writeFile(agySettingsPath, agySettings, { mode: 0o600 }),
    ]);

    const config: OverseerMcpConfig = {
      url,
      claudeConfigPath,
      agySettingsPath,
      agyWorkspace: OVERSEER_AGY_WORKSPACE,
    };
    this.overseerMcpCache = { port, config };
    return config;
  }

  /** The team tools for one chat pane. Not for agy, which has no way to load them per session. */
  async getTeamMcp(paneId: string): Promise<AgentMcpConfig | undefined> {
    if (!this.team) return undefined;
    const url = `http://127.0.0.1:${await this.listen()}/mcp/${this.team.tokenFor(paneId)}`;
    const claudeConfigPath = JSON.stringify({ mcpServers: { jscode: { type: 'http', url } } });
    return { url, claudeConfigPath, canEdit: true };
  }

  private async agentReport(
    req: http.IncomingMessage,
    body: string,
    report: (paneId: string, payload: Record<string, unknown>) => void
  ): Promise<[number, string]> {
    if (req.headers['x-jscode-secret'] !== this.secret) return [403, 'forbidden'];
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return [400, 'invalid JSON'];
    }
    if (payload && typeof payload === 'object') {
      report(String(req.headers['x-jscode-pty'] ?? ''), payload as Record<string, unknown>);
    }
    return [200, ''];
  }
}
