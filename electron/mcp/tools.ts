import * as path from 'path';
import { promises as fsp } from 'fs';
import { randomBytes } from 'crypto';
import type { PtyManager } from '../ptyManager';
import type { McpTool, ToolResult } from './server';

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

export interface AgentToolsSink {
  spawn: (req: OverlordSpawnRequest) => boolean;
  close: (agentId: string) => void;
}

/** The overlord a tool call comes from. */
export interface ToolCaller {
  overlordId: string;
  root: string;
  /** Set once the overlord ends; calls still in flight must stop. */
  ended: boolean;
}

interface ChildAgent {
  overlordId: string;
  label: string;
  cli: AgentCli;
  cwd: string;
}

const OVERLORD_ENDED: ToolResult = { text: 'This overlord session has ended.', isError: true };

const CLIS: AgentCli[] = ['claude', 'codex', 'agy'];
const PLACEMENTS: AgentPlacement[] = ['overlord_tab', 'new_tab'];

const TOOLS: McpTool[] = [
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
    // Claude Code moves the cursor right instead of printing spaces between words.
    .replace(/\x1b\[\d*C/g, ' ')
    .replace(ANSI_RE, '')
    .replace(/\r+$/, '')
    .split(/\r*\n/)
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n');
}

export function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export class AgentTools {
  readonly tools = TOOLS;
  private children = new Map<string, ChildAgent>();
  /** Last queued message per agent, so parallel sends can't merge before their Enter. */
  private sends = new Map<string, Promise<ToolResult>>();

  constructor(
    private ptys: PtyManager,
    private sink: AgentToolsSink
  ) {}

  forget(overlordId: string): void {
    for (const [id, child] of this.children) {
      if (child.overlordId === overlordId) this.children.delete(id);
    }
  }

  async call(caller: ToolCaller, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    if (caller.ended) return OVERLORD_ENDED;
    if (name === 'spawn_agent') return this.spawnAgent(caller, args);
    if (name === 'list_agents') {
      const agents = [...this.children.entries()]
        .filter(([, child]) => child.overlordId === caller.overlordId)
        .map(([agentId, child]) => ({ agentId, ...child, ...this.ptys.status(agentId) }));
      return { text: JSON.stringify(agents, null, 2) };
    }

    const agentId = String(args.agentId ?? '');
    if (this.children.get(agentId)?.overlordId !== caller.overlordId) {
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
        const previous = this.sends.get(agentId);
        const send = (async () => {
          await previous;
          if (caller.ended) return OVERLORD_ENDED;
          return this.sendToAgent(agentId, String(args.text ?? ''), args.submit !== false);
        })();
        this.sends.set(agentId, send);
        const result = await send;
        if (this.sends.get(agentId) === send) this.sends.delete(agentId);
        return result;
      }
      case 'close_agent':
        this.children.delete(agentId);
        this.sink.close(agentId);
        return { text: 'Closed.' };
      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  }

  private async sendToAgent(agentId: string, text: string, submit: boolean): Promise<ToolResult> {
    if (this.ptys.status(agentId).status !== 'running') {
      return { text: 'Agent is not running.', isError: true };
    }
    this.ptys.write(agentId, text);
    if (submit) {
      // A separate, delayed Enter so TUIs don't treat it as part of a paste.
      await new Promise((resolve) => setTimeout(resolve, 120));
      this.ptys.write(agentId, '\r');
    }
    return { text: 'Sent.' };
  }

  private async spawnAgent(caller: ToolCaller, args: Record<string, unknown>): Promise<ToolResult> {
    const cli = args.cli as AgentCli;
    const placement = args.placement as AgentPlacement;
    if (!CLIS.includes(cli)) return { text: `cli must be one of ${CLIS.join(', ')}.`, isError: true };
    if (!PLACEMENTS.includes(placement)) {
      return { text: `placement must be one of ${PLACEMENTS.join(', ')}.`, isError: true };
    }

    const requested = optionalString(args.cwd) ?? '.';
    let cwd: string;
    try {
      cwd = await fsp.realpath(path.resolve(caller.root, requested));
    } catch {
      return { text: `cwd "${requested}" does not exist.`, isError: true };
    }
    if (!isInside(caller.root, cwd)) {
      return { text: `cwd "${requested}" is outside your root ${caller.root}.`, isError: true };
    }
    if (!(await fsp.stat(cwd)).isDirectory()) {
      return { text: `cwd "${requested}" is not a directory.`, isError: true };
    }

    // The overlord may have ended during the file checks above.
    if (caller.ended) return OVERLORD_ENDED;

    const agentId = `term_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const label = optionalString(args.label) ?? `${cli} ${path.basename(cwd)}`;
    const delivered = this.sink.spawn({
      overlordId: caller.overlordId,
      agentId,
      cli,
      cwd,
      prompt: optionalString(args.prompt),
      label,
      placement,
      tabTitle: optionalString(args.tab_title),
    });
    if (!delivered) return { text: 'JS Code window is not available.', isError: true };
    this.children.set(agentId, { overlordId: caller.overlordId, label, cli, cwd });
    return { text: JSON.stringify({ agentId }) };
  }
}
