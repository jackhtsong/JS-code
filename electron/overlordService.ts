import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { promises as fsp } from 'fs';
import { randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import type { PtyManager } from './ptyManager';

export type AgentCli = 'claude' | 'codex' | 'agy';
export type AgentPlacement = 'overlord_tab' | 'new_tab';

export interface OverlordSpawnRequest {
  overlordId: string;
  agentId: string;
  cli: AgentCli;
  cwd: string;
  prompt?: string;
  label: string;
  placement: AgentPlacement;
  tabTitle?: string;
}

export interface OverlordSink {
  spawn: (req: OverlordSpawnRequest) => boolean;
  close: (agentId: string) => void;
  started: (paneId: string) => void;
  ended: (paneId: string) => void;
}

interface OverlordSession {
  token: string;
  overlordId: string;
  root: string;
}

interface ChildAgent {
  overlordId: string;
  label: string;
  cli: AgentCli;
  cwd: string;
}

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

type ToolResult = { text: string; isError?: boolean };

const CLIS: AgentCli[] = ['claude', 'codex', 'agy'];
const PLACEMENTS: AgentPlacement[] = ['overlord_tab', 'new_tab'];

const TOOLS = [
  {
    name: 'spawn_agent',
    description:
      'Launch a new full terminal agent as a JS Code pane. Returns its agentId.',
    inputSchema: {
      type: 'object',
      properties: {
        cli: { type: 'string', enum: CLIS },
        cwd: { type: 'string', description: 'Working directory relative to your root. Defaults to the root.' },
        prompt: { type: 'string', description: 'Initial task for the agent.' },
        label: { type: 'string', description: 'Short name shown on the pane.' },
        placement: {
          type: 'string',
          enum: PLACEMENTS,
          description: 'overlord_tab: next to you. new_tab: in a new workspace tab.',
        },
        tab_title: { type: 'string', description: 'Title for the new tab (new_tab only).' },
      },
      required: ['cli', 'placement'],
    },
  },
  {
    name: 'list_agents',
    description: 'List the agents you spawned with their status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_agent_output',
    description: 'Read the last lines of an agent terminal, ANSI stripped.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        lines: { type: 'number', description: 'Default 80, max 400.' },
      },
      required: ['agentId'],
    },
  },
  {
    name: 'send_to_agent',
    description: 'Type text into an agent terminal. submit (default true) presses Enter after it.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string' },
        text: { type: 'string' },
        submit: { type: 'boolean' },
      },
      required: ['agentId', 'text'],
    },
  },
  {
    name: 'close_agent',
    description: 'Close an agent pane and stop its process.',
    inputSchema: {
      type: 'object',
      properties: { agentId: { type: 'string' } },
      required: ['agentId'],
    },
  },
];

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[@-Z\\-_]|[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g;

export function stripAnsi(text: string): string {
  return text
    .replace(ANSI_RE, '')
    .split(/\r?\n/)
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n');
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root + path.sep);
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
claude --mcp-config "$cfg" --append-system-prompt "$prompt" "$@"
status=$?
post /overlord/stop "{$pty}" >/dev/null 2>&1
exit $status
`;

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export class OverlordService {
  readonly secret = randomBytes(24).toString('hex');
  private server: http.Server | null = null;
  private port: Promise<number> | null = null;
  private byToken = new Map<string, OverlordSession>();
  private byOverlord = new Map<string, OverlordSession>();
  private children = new Map<string, ChildAgent>();

  constructor(
    private ptys: PtyManager,
    private sink: OverlordSink
  ) {
    ptys.onEnd((id) => this.end(id));
  }

  async register(opts: { overlordId: string; root: string }): Promise<{ mcpUrl: string }> {
    const port = await this.listen();
    let session = this.byOverlord.get(opts.overlordId);
    if (!session) {
      session = {
        token: randomBytes(24).toString('hex'),
        overlordId: opts.overlordId,
        root: await fsp.realpath(opts.root),
      };
      this.byOverlord.set(session.overlordId, session);
      this.byToken.set(session.token, session);
    }
    return { mcpUrl: `http://127.0.0.1:${port}/mcp/${session.token}` };
  }

  unregister(overlordId: string): void {
    const session = this.byOverlord.get(overlordId);
    if (!session) return;
    this.byOverlord.delete(overlordId);
    this.byToken.delete(session.token);
    for (const [id, child] of this.children) {
      if (child.overlordId === overlordId) this.children.delete(id);
    }
  }

  dispose(): void {
    this.server?.close();
    this.server = null;
    this.port = null;
  }

  async installScript(): Promise<void> {
    const file = path.join(OVERLORD_BIN_DIR, 'overlord');
    await fsp.mkdir(OVERLORD_BIN_DIR, { recursive: true });
    const current = await fsp.readFile(file, 'utf8').catch(() => null);
    if (current !== OVERLORD_SCRIPT) await fsp.writeFile(file, OVERLORD_SCRIPT);
    await fsp.chmod(file, 0o755);
  }

  listen(): Promise<number> {
    if (!this.port) {
      const server = http.createServer((req, res) => this.handle(req, res));
      this.server = server;
      this.port = new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
      });
    }
    return this.port;
  }

  private end(paneId: string): void {
    if (!this.byOverlord.has(paneId)) return;
    this.unregister(paneId);
    this.sink.ended(paneId);
  }

  private async start(paneId: string, cwd: unknown): Promise<[number, string]> {
    if (this.byOverlord.has(paneId)) return [409, 'this terminal is already an overlord.'];
    let root: string;
    try {
      root = await fsp.realpath(String(cwd));
    } catch {
      return [400, `cwd "${String(cwd)}" does not exist.`];
    }
    const { mcpUrl } = await this.register({ overlordId: paneId, root });
    const config = JSON.stringify({ mcpServers: { jscode: { type: 'http', url: mcpUrl } } });
    this.sink.started(paneId);
    return [200, `${config}\n${instructions(root).replace(/[\r\n]/g, ' ')}\n`];
  }

  private async control(req: http.IncomingMessage, route: string, body: string): Promise<[number, string]> {
    if (req.headers['x-jscode-secret'] !== this.secret) return [403, 'forbidden'];
    let payload: { ptyId?: unknown; cwd?: unknown };
    try {
      payload = JSON.parse(body);
    } catch {
      return [400, 'invalid JSON'];
    }
    const paneId = String(payload.ptyId ?? '');
    if (this.ptys.status(paneId).status !== 'running') return [404, `unknown terminal "${paneId}".`];
    if (route === 'start') return this.start(paneId, payload.cwd);
    this.end(paneId);
    return [200, 'ok\n'];
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = req.url ?? '';
    const control = /^\/overlord\/(start|stop)$/.exec(url)?.[1];
    const match = /^\/mcp\/([0-9a-f]+)$/.exec(url);
    const session = match ? this.byToken.get(match[1]) : undefined;
    if (!session && !control) {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
    });
    req.on('end', async () => {
      if (!session) {
        const [status, text] = await this.control(req, control!, body);
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(text);
        return;
      }
      let parsed: JsonRpcRequest | JsonRpcRequest[];
      try {
        parsed = JSON.parse(body);
      } catch {
        this.reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      const messages = Array.isArray(parsed) ? parsed : [parsed];
      const responses = (await Promise.all(messages.map((m) => this.dispatch(session, m)))).filter(
        (r): r is object => r !== null
      );
      if (responses.length === 0) {
        res.writeHead(202).end();
      } else {
        this.reply(res, 200, Array.isArray(parsed) ? responses : responses[0]);
      }
    });
  }

  private reply(res: http.ServerResponse, status: number, payload: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  private async dispatch(session: OverlordSession, msg: JsonRpcRequest): Promise<object | null> {
    if (msg.id === undefined || msg.id === null) return null;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    switch (msg.method) {
      case 'initialize':
        return ok({
          protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'jscode', version: '1.0.0' },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        const name = String(msg.params?.name ?? '');
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        let result: ToolResult;
        try {
          result = await this.callTool(session, name, args);
        } catch (err) {
          result = { text: err instanceof Error ? err.message : String(err), isError: true };
        }
        return ok({ content: [{ type: 'text', text: result.text }], isError: result.isError ?? false });
      }
      default:
        return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  }

  private async callTool(
    session: OverlordSession,
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    if (name === 'spawn_agent') return this.spawnAgent(session, args);
    if (name === 'list_agents') {
      const agents = [...this.children.entries()]
        .filter(([, child]) => child.overlordId === session.overlordId)
        .map(([agentId, child]) => ({ agentId, ...child, ...this.ptys.status(agentId) }));
      return { text: JSON.stringify(agents, null, 2) };
    }

    const agentId = String(args.agentId ?? '');
    if (this.children.get(agentId)?.overlordId !== session.overlordId) {
      return { text: `Unknown agentId "${agentId}". Use list_agents to see your agents.`, isError: true };
    }
    switch (name) {
      case 'read_agent_output': {
        const requested = typeof args.lines === 'number' ? Math.floor(args.lines) : 80;
        const lines = Math.min(400, Math.max(1, requested));
        const output = this.ptys.output(agentId);
        if (output === undefined) return { text: `Agent is ${this.ptys.status(agentId).status}; no output.` };
        return { text: stripAnsi(output).trimEnd().split('\n').slice(-lines).join('\n') };
      }
      case 'send_to_agent': {
        if (this.ptys.status(agentId).status !== 'running') {
          return { text: 'Agent is not running.', isError: true };
        }
        this.ptys.write(agentId, String(args.text ?? ''));
        if (args.submit !== false) {
          // A separate, delayed Enter so TUIs don't treat it as part of a paste.
          await new Promise((resolve) => setTimeout(resolve, 120));
          this.ptys.write(agentId, '\r');
        }
        return { text: 'Sent.' };
      }
      case 'close_agent':
        this.children.delete(agentId);
        this.sink.close(agentId);
        return { text: 'Closed.' };
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  }

  private async spawnAgent(session: OverlordSession, args: Record<string, unknown>): Promise<ToolResult> {
    const cli = args.cli as AgentCli;
    const placement = args.placement as AgentPlacement;
    if (!CLIS.includes(cli)) return { text: `cli must be one of ${CLIS.join(', ')}.`, isError: true };
    if (!PLACEMENTS.includes(placement)) {
      return { text: `placement must be one of ${PLACEMENTS.join(', ')}.`, isError: true };
    }

    const requested = optionalString(args.cwd) ?? '.';
    let cwd: string;
    try {
      cwd = await fsp.realpath(path.resolve(session.root, requested));
    } catch {
      return { text: `cwd "${requested}" does not exist.`, isError: true };
    }
    if (!isInside(session.root, cwd)) {
      return { text: `cwd "${requested}" is outside your root ${session.root}.`, isError: true };
    }
    if (!(await fsp.stat(cwd)).isDirectory()) {
      return { text: `cwd "${requested}" is not a directory.`, isError: true };
    }

    const agentId = `term_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const label = optionalString(args.label) ?? `${cli} ${path.basename(cwd)}`;
    const delivered = this.sink.spawn({
      overlordId: session.overlordId,
      agentId,
      cli,
      cwd,
      prompt: optionalString(args.prompt),
      label,
      placement,
      tabTitle: optionalString(args.tab_title),
    });
    if (!delivered) return { text: 'JS Code window is not available.', isError: true };
    this.children.set(agentId, { overlordId: session.overlordId, label, cli, cwd });
    return { text: JSON.stringify({ agentId }) };
  }
}
