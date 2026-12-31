import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promises as fsp } from 'fs';
import { randomBytes } from 'crypto';
import type { PtyManager } from '../ptyManager';
import { McpHttpServer } from './server';
import { AgentTools, type AgentToolsSink } from './tools';

export interface OverlordSink extends AgentToolsSink {
  started: (paneId: string) => void;
  ended: (paneId: string) => void;
  /** A hook event from a claude terminal launched by JS Code (see agentChats.ts). */
  claudeHook: (paneId: string, payload: Record<string, unknown>) => void;
  agyState: (paneId: string, payload: Record<string, unknown>) => void;
}

interface OverlordSession {
  token: string;
  overlordId: string;
  root: string;
  ended: boolean;
}

function instructions(root: string): string {
  return [
    'You are an overlord agent inside JS Code.',
    'Orchestrate work by spawning real terminal agents with the jscode MCP tools (spawn_agent, list_agents, read_agent_output, send_to_agent, close_agent).',
    'Never use your own Task or subagent tool.',
    "You decide placement: 'overlord_tab' puts an agent next to you, 'new_tab' opens it in a new workspace tab.",
    'Check on agents with read_agent_output and talk to them with send_to_agent.',
    `All work stays inside ${root}; agent cwd values are relative to it.`,
    'Do not use wordsoup (jargon and overcomplication) unless absolutely necessary.',
  ].join(' ');
}

export const OVERLORD_BIN_DIR = path.join(os.homedir(), '.js-code', 'bin');

const OVERLORD_SCRIPT = `#!/bin/sh
if [ -z "$JSCODE_PTY_ID" ] || [ -z "$JSCODE_OVERLORD_URL" ] || [ -z "$JSCODE_OVERLORD_SECRET" ]; then
  echo "overlord: run this inside a JS Code terminal." >&2
  exit 1
fi

json_escape() { printf '%s' "$1" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g'; }

post() {
  curl -sS --fail-with-body -X POST \\
    -H "X-JSCode-Secret: $JSCODE_OVERLORD_SECRET" \\
    -H 'Content-Type: application/json' \\
    --data-binary "$2" "$JSCODE_OVERLORD_URL$1"
}

pty="\\"ptyId\\":\\"$(json_escape "$JSCODE_PTY_ID")\\""
if ! resp=$(post /overlord/start "{$pty,\\"cwd\\":\\"$(json_escape "$PWD")\\"}"); then
  [ -n "$resp" ] && echo "overlord: $resp" >&2
  exit 1
fi
cfg=$(printf '%s\\n' "$resp" | sed -n 1p)
prompt=$(printf '%s\\n' "$resp" | sed -n 2p)

trap ':' INT
claude --permission-mode acceptEdits --mcp-config "$cfg" --append-system-prompt "$prompt" "$@"
status=$?
post /overlord/stop "{$pty}" >/dev/null 2>&1
exit $status
`;

export class OverlordService {
  readonly secret = randomBytes(24).toString('hex');
  private byToken = new Map<string, OverlordSession>();
  private byOverlord = new Map<string, OverlordSession>();
  /** Starts still waiting on I/O. `end` removes the entry, which cancels the start. */
  private starting = new Map<string, symbol>();
  private tools: AgentTools;
  private server: McpHttpServer;

  constructor(
    private ptys: PtyManager,
    private sink: OverlordSink
  ) {
    this.tools = new AgentTools(ptys, sink);
    this.server = new McpHttpServer({
      endpoint: (token) => {
        const session = this.byToken.get(token);
        if (!session) return undefined;
        return { tools: this.tools.tools, call: (name, args) => this.tools.call(session, name, args) };
      },
      text: {
        '/overlord/start': (req, body) => this.control(req, 'start', body),
        '/overlord/stop': (req, body) => this.control(req, 'stop', body),
        '/claude/hook': (req, body) => this.agentReport(req, body, this.sink.claudeHook),
        '/agy/state': (req, body) => this.agentReport(req, body, this.sink.agyState),
      },
    });
    ptys.onEnd((id) => this.end(id));
  }

  listen(): Promise<number> {
    return this.server.listen();
  }

  dispose(): void {
    this.server.dispose();
  }

  /** Synchronous, so nothing can end the terminal between the caller's checks and this. */
  private register(overlordId: string, root: string): OverlordSession {
    const session = { token: randomBytes(24).toString('hex'), overlordId, root, ended: false };
    this.byOverlord.set(overlordId, session);
    this.byToken.set(session.token, session);
    return session;
  }

  private unregister(overlordId: string): void {
    const session = this.byOverlord.get(overlordId);
    if (!session) return;
    session.ended = true;
    this.byOverlord.delete(overlordId);
    this.byToken.delete(session.token);
    this.tools.forget(overlordId);
  }

  async installScript(): Promise<void> {
    const file = path.join(OVERLORD_BIN_DIR, 'overlord');
    await fsp.mkdir(OVERLORD_BIN_DIR, { recursive: true });
    const current = await fsp.readFile(file, 'utf8').catch(() => null);
    if (current !== OVERLORD_SCRIPT) await fsp.writeFile(file, OVERLORD_SCRIPT);
    await fsp.chmod(file, 0o755);
  }

  private end(paneId: string): void {
    this.starting.delete(paneId);
    if (!this.byOverlord.has(paneId)) return;
    this.unregister(paneId);
    this.sink.ended(paneId);
  }

  private async start(paneId: string, cwd: unknown): Promise<[number, string]> {
    if (this.byOverlord.has(paneId) || this.starting.has(paneId)) {
      return [409, 'this terminal is already an overlord.'];
    }
    const attempt = Symbol(paneId);
    this.starting.set(paneId, attempt);
    let root: string;
    let port: number;
    try {
      port = await this.listen();
      try {
        root = await fsp.realpath(String(cwd));
      } catch {
        return [400, `cwd "${String(cwd)}" does not exist.`];
      }
      // The terminal may have closed or restarted (same id, new process) in the meantime.
      if (this.starting.get(paneId) !== attempt) return [409, 'this terminal ended while starting.'];
    } finally {
      if (this.starting.get(paneId) === attempt) this.starting.delete(paneId);
    }
    const mcpUrl = `http://127.0.0.1:${port}/mcp/${this.register(paneId, root).token}`;
    const config = JSON.stringify({ mcpServers: { jscode: { type: 'http', url: mcpUrl } } });
    this.sink.started(paneId);
    return [200, `${config}\n${instructions(root).replace(/[\r\n]/g, ' ')}\n`];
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

  private async control(req: http.IncomingMessage, route: 'start' | 'stop', body: string): Promise<[number, string]> {
    if (req.headers['x-jscode-secret'] !== this.secret) return [403, 'forbidden'];
    let payload: { ptyId?: unknown; cwd?: unknown };
    try {
      payload = JSON.parse(body);
    } catch {
      return [400, 'invalid JSON'];
    }
    if (!payload || typeof payload !== 'object') return [400, 'invalid JSON'];
    const paneId = String(payload.ptyId ?? '');
    if (this.ptys.status(paneId).status !== 'running') return [404, `unknown terminal "${paneId}".`];
    if (route === 'start') return this.start(paneId, payload.cwd);
    this.end(paneId);
    return [200, 'ok\n'];
  }
}
