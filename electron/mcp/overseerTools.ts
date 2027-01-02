import type { TaskDispatcher } from '../tasks/taskDispatcher';
import { randomBytes } from 'crypto';
import { promises as fsp } from 'fs';
import * as path from 'path';
import type { DevServerManager } from '../devServers';
import type { PtyManager } from '../ptyManager';
import type { McpTool, ToolResult } from './server';
import {
  AGENT_ROLES,
  ROLE_DEFINITIONS,
  isAgentRole,
  permissionMode,
  rolePrompt,
  type AgentRole,
  type AgentRoleConfig,
} from './agentRoles';
import { isInside, stripAnsi, type AgentCli } from './tools';

export interface RunningAgentSummary {
  id: string;
  label: string;
  cliKind: string;
  cwd: string;
  status: string;
  viewMode?: 'terminal' | 'chat';
  /** Unset while the agent hasn't said. */
  state?: 'idle' | 'working' | 'feedback';
}

/** An agent the overseer starts in its own chat pane. */
export interface OverseerSpawnRequest {
  agentId: string;
  cli: AgentCli;
  cwd: string;
  prompt: string;
  label: string;
  role?: AgentRole;
  model?: string;
  mode?: string;
}

/** What the window does for the overseer. Each returns false when there is no window. */
export interface OverseerSink {
  spawn: (req: OverseerSpawnRequest) => boolean;
  prompt: (req: { agentId: string; text: string }) => boolean;
  close: (agentId: string) => boolean;
}

export interface OverseerToolsDeps {
  dispatcher?: TaskDispatcher;
  abortTask?: (agentId: string) => void;
  ptys: PtyManager;
  devServers: DevServerManager;
  /** The attached folders of pinned workspaces. */
  getPinnedRoots: () => string[];
  getRunningAgents: () => RunningAgentSummary[];
  getAgentRoles?: () => Record<AgentRole, AgentRoleConfig>;
  /** What was said in a pane that is in chat mode. */
  getChatTranscript?: (agentId: string) => string | undefined;
  sink?: OverseerSink;
  saveDevServerCommand: (projectRoot: string, entry: { command: string; label?: string } | null) => void;
}

export function OVERSEER_SYSTEM_PROMPT(pinnedRoots: string[]): string {
  const rootsList =
    pinnedRoots.length > 0
      ? pinnedRoots.map((root) => `- ${path.basename(root)}: ${root}`).join('\n')
      : '(No pinned projects yet.)';

  return [
    'You are the Overseer, a multi-project companion inside JS Code.',
    'You help the user brainstorm across their pinned projects, check on running agents, hand work to new agents, and manage local dev servers.',
    'Use the jscode MCP tools to inspect projects, running agents, and dev servers:',
    '- list_pinned_projects: see all pinned project folders.',
    '- list_running_agents / read_agent_output: inspect open workspace agent panes and their recent terminal output.',
    '- spawn_agent: start an agent in its own chat, in any pinned project, on claude, codex or agy. Only do this when the user asks for work to be done. Give it a role when one fits:',
    ...AGENT_ROLES.map((role) => `    - ${role}: ${ROLE_DEFINITIONS[role].summary}`),
    '  The user chose a CLI and model for each role, so leave cli and model out unless they ask for a specific one. An idle agent you started for the same project, CLI and role gets the task as a follow-up; pass fresh: true for a clean chat.',
    '- For a new instance use fresh: true and a unique requestId. Reuse that ID on retries. New instances report back automatically. End your turn instead of polling. Use list_tasks / get_task to recover results.',
    '- send_to_agent / close_agent: talk to or close agents you started. They work in the background, so check on them with list_running_agents and read_agent_output.',
    '- start_dev_server / stop_dev_server / list_dev_servers / read_server_output / open_server_url: manage dev servers for pinned projects.',
    'When asked to start a dev server for a project, read its docs and config (package.json, README.md, AGENTS.md, etc.) to determine the exact dev command, then start it with start_dev_server (which caches the command for instant reuse).',
    'You cannot edit project files yourself. Hand edits to an agent.',
    '',
    'Current pinned projects:',
    rootsList,
  ].join('\n');
}

const TOOLS: McpTool[] = [
  {
    name: 'list_pinned_projects',
    description: 'List the currently pinned project folders in JS Code.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_running_agents',
    description:
      'List open workspace terminal/agent panes with their id, label, cliKind, cwd, and status. state is idle, working, or feedback (waiting for the user).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_agent_output',
    description: 'Read the last lines of an agent pane: its terminal output, or its chat.',
    inputSchema: {
      type: 'object',
      properties: {
        agentId: { type: 'string', description: 'The pane/agent id from list_running_agents.' },
        lines: { type: 'number', description: 'Number of lines to return (default 80, max 400).' },
      },
      required: ['agentId'],
    },
  },
  {
    name: 'list_tasks',
    description: 'List the latest 100 Overseer handoffs, newest first.',
    inputSchema: { type: 'object', properties: {} },
  },
  ...['get_task', 'cancel_task'].map(name => ({
    name,
    description: name === 'get_task' ? 'Read a handoff and its saved result.' : 'Cancel a pending handoff or stop its current turn.',
    inputSchema: { type: 'object' as const, properties: { taskId: { type: 'string' } }, required: ['taskId'] },
  })),
  {
    name: 'spawn_agent',
    description:
      'Start an agent on a task in its own chat pane, in a tab named after its folder. Returns its agentId, and reused: true if an idle agent you started before took the task.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute path of the folder to work in (inside a pinned project or an attached folder).' },
        prompt: { type: 'string', description: 'The task, with everything the agent needs to know. It cannot see this chat.' },
        role: { type: 'string', enum: [...AGENT_ROLES], description: 'Sets its instructions, permissions, CLI and model.' },
        cli: { type: 'string', enum: ['claude', 'codex', 'agy'], description: "Overrides the role's CLI." },
        model: { type: 'string', description: "Overrides the role's model." },
        label: { type: 'string', description: 'Short name shown on the pane.' },
        requestId: { type: 'string', description: 'Unique handoff ID. Reuse only for retries. Implies fresh.' },
        fresh: { type: 'boolean', description: 'Start a new chat even if an idle one could continue (default false).' },
      },
      required: ['cwd', 'prompt'],
    },
  },
  {
    name: 'send_to_agent',
    description: 'Send a follow-up message to an agent you started. It is queued while the agent works.',
    inputSchema: {
      type: 'object',
      properties: { agentId: { type: 'string' }, text: { type: 'string' } },
      required: ['agentId', 'text'],
    },
  },
  {
    name: 'close_agent',
    description: 'Close an agent you started and stop its work.',
    inputSchema: { type: 'object', properties: { agentId: { type: 'string' } }, required: ['agentId'] },
  },
  {
    name: 'start_dev_server',
    description:
      'Start a dev server for a pinned project folder. Detects the localhost URL, opens it in the browser, and optionally caches the command.',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: { type: 'string', description: 'Absolute path to the project folder (must be inside a pinned root).' },
        command: { type: 'string', description: 'Shell command to launch the dev server (e.g. "npm run dev").' },
        label: { type: 'string', description: 'Optional short display label for the server.' },
        cacheCommand: {
          type: 'boolean',
          description: 'Whether to save this command as the default for the project (default true).',
        },
      },
      required: ['projectRoot', 'command'],
    },
  },
  {
    name: 'stop_dev_server',
    description: 'Stop a running dev server by its serverId.',
    inputSchema: {
      type: 'object',
      properties: {
        serverId: { type: 'string', description: 'The server id from list_dev_servers or start_dev_server.' },
      },
      required: ['serverId'],
    },
  },
  {
    name: 'list_dev_servers',
    description: 'List all managed dev servers with their status, URL, command, and projectRoot.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_server_output',
    description: 'Read recent ANSI-stripped stdout/stderr logs from a managed dev server.',
    inputSchema: {
      type: 'object',
      properties: {
        serverId: { type: 'string', description: 'The server id.' },
        lines: { type: 'number', description: 'Number of lines to return (default 80, max 400).' },
      },
      required: ['serverId'],
    },
  },
  {
    name: 'open_server_url',
    description: 'Open a localhost or 127.0.0.1 dev server URL in the default browser.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Localhost URL including port (e.g. "http://localhost:5173").' },
      },
      required: ['url'],
    },
  },
];

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

interface SpawnedAgent {
  cli: AgentCli;
  cwd: string;
  role?: AgentRole;
  model: string;
  /** When it last got a task. The window needs a moment to report that it is working. */
  promptedAt: number;
}

const REPORT_DELAY_MS = 3000;
const NO_WINDOW: ToolResult = { text: 'JS Code window is not available.', isError: true };

export class OverseerTools {
  readonly tools = TOOLS;
  private spawned = new Map<string, SpawnedAgent>();

  constructor(private deps: OverseerToolsDeps) {}

  /** A folder inside a pinned project or an attached folder, with links resolved. */
  private async allowedDir(requested: string): Promise<{ dir: string } | { error: string }> {
    let dir: string;
    try {
      dir = await fsp.realpath(requested);
      if (!path.isAbsolute(requested) || !(await fsp.stat(dir)).isDirectory()) {
        return { error: `"${requested}" is not an absolute folder path.` };
      }
    } catch {
      return { error: `cwd "${requested}" does not exist.` };
    }
    const roots = this.deps.getPinnedRoots();
    const real = await Promise.all(roots.map((root) => fsp.realpath(root).catch(() => null)));
    if (real.some((root) => root !== null && isInside(root, dir))) return { dir };
    return { error: `cwd "${requested}" is outside the pinned projects.` };
  }

  private async spawnAgent(args: Record<string, unknown>): Promise<ToolResult> {
    const sink = this.deps.sink;
    if (!sink) return NO_WINDOW;
    const prompt = optionalString(args.prompt);
    const requested = optionalString(args.cwd);
    if (!requested) return { text: 'cwd is required.', isError: true };
    if (!prompt) return { text: 'prompt is required.', isError: true };
    if (args.role !== undefined && !isAgentRole(args.role)) {
      return { text: `role must be one of ${AGENT_ROLES.join(', ')}.`, isError: true };
    }
    if (args.cli !== undefined && !['claude', 'codex', 'agy'].includes(String(args.cli))) {
      return { text: 'cli must be one of claude, codex, agy.', isError: true };
    }
    const role = args.role as AgentRole | undefined;
    const config = role && this.deps.getAgentRoles?.()[role];
    const cli = (args.cli as AgentCli | undefined) ?? config?.cli ?? 'claude';
    // A role's model belongs to its CLI.
    const model = optionalString(args.model) ?? (config?.cli === cli ? config.model : '');

    const allowed = await this.allowedDir(requested);
    if ('error' in allowed) return { text: allowed.error, isError: true };
    const cwd = allowed.dir;

    const requestId = optionalString(args.requestId);
    if (!requestId && args.fresh !== true) {
      const idle = this.findIdle({ cli, cwd, role, model });
      if (idle) {
        if (!sink.prompt({ agentId: idle, text: prompt })) return NO_WINDOW;
        this.spawned.get(idle)!.promptedAt = Date.now();
        return { text: JSON.stringify({ agentId: idle, cli, reused: true }) };
      }
    }

    const dispatcher = this.deps.dispatcher;
    const agentId = `${dispatcher ? 'task' : 'term'}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const request = {
      agentId,
      cli,
      cwd,
      prompt: rolePrompt(role, prompt),
      label: optionalString(args.label) ?? (role ? ROLE_DEFINITIONS[role].title : path.basename(cwd)),
      role,
      model: model || undefined,
      mode: permissionMode(cli, role),
    };
    if (dispatcher) {
      try {
        const task = dispatcher.queue.enqueue(request, requestId);
        dispatcher.wake();
        return { text: JSON.stringify({ taskId: task.id, agentId: task.request.agentId, cli, reused: false, status: task.status }) };
      } catch (error) {
        return { text: String(error), isError: true };
      }
    }
    if (!sink.spawn(request)) return NO_WINDOW;
    this.spawned.set(agentId, { cli, cwd, role, model, promptedAt: Date.now() });
    return { text: JSON.stringify({ agentId, cli, reused: false }) };
  }

  async permitted(cwd: string) {
    const result = await this.allowedDir(cwd);
    return 'dir' in result && result.dir === cwd;
  }

  launchQueued(request: OverseerSpawnRequest) {
    if (!this.deps.sink?.spawn(request)) return false;
    const { cli, cwd, role, model } = request;
    this.spawned.set(request.agentId, { cli, cwd, role, model: model ?? '', promptedAt: Date.now() });
    return true;
  }

  private findIdle(want: Omit<SpawnedAgent, 'promptedAt'>): string | undefined {
    for (const agent of this.deps.getRunningAgents()) {
      const mine = this.spawned.get(agent.id);
      if (!mine || agent.viewMode !== 'chat' || agent.state !== 'idle') continue;
      if (this.deps.dispatcher?.queue.running(agent.id)) continue;
      if (Date.now() - mine.promptedAt < REPORT_DELAY_MS) continue;
      if (mine.cli === want.cli && mine.cwd === want.cwd && mine.role === want.role && mine.model === want.model) {
        return agent.id;
      }
    }
    return undefined;
  }

  /** The agent if the overseer started it and its pane is still open. */
  private ownAgent(agentId: string): SpawnedAgent | undefined {
    const agent = this.spawned.get(agentId);
    if (!agent) return undefined;
    const open = this.deps.getRunningAgents().some((a) => a.id === agentId);
    if (open || Date.now() - agent.promptedAt < REPORT_DELAY_MS) return agent;
    this.spawned.delete(agentId);
    return undefined;
  }

  async call(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (name) {
      case 'list_pinned_projects': {
        const projects = this.deps.getPinnedRoots().map((root) => ({
          path: root,
          name: path.basename(root),
        }));
        return { text: JSON.stringify(projects, null, 2) };
      }

      case 'list_running_agents': {
        const agents = this.deps.getRunningAgents().map((agent) => ({
          id: agent.id,
          label: agent.label,
          cliKind: agent.cliKind,
          cwd: agent.cwd,
          status: agent.status,
          viewMode: agent.viewMode,
          state: agent.state,
          startedByYou: this.spawned.has(agent.id) || undefined,
        }));
        return { text: JSON.stringify(agents, null, 2) };
      }

      case 'read_agent_output': {
        const agentId = String(args.agentId ?? '');
        if (!agentId) return { text: 'agentId is required.', isError: true };
        const requested = typeof args.lines === 'number' ? Math.floor(args.lines) : 80;
        const lines = Math.min(400, Math.max(1, requested));
        const inChat = this.deps.getRunningAgents().some((a) => a.id === agentId && a.viewMode === 'chat');
        const chat = this.deps.getChatTranscript?.(agentId);
        const output = inChat ? (chat ?? '(No messages yet.)') : (this.deps.ptys.output(agentId) ?? chat);
        if (output === undefined) {
          return { text: `Agent "${agentId}" is ${this.deps.ptys.status(agentId).status}; no output.` };
        }
        return { text: stripAnsi(output).trimEnd().split('\n').slice(-lines).join('\n') };
      }

      case 'list_tasks':
      case 'get_task':
      case 'cancel_task': {
        const queue = this.deps.dispatcher?.queue;
        if (!queue) return { text: 'Queue unavailable', isError: true };
        if (name === 'list_tasks') return { text: JSON.stringify(queue.list()) };
        const task = queue.get(String(args.taskId));
        if (!task) return { text: 'Unknown task', isError: true };
        if (name === 'cancel_task') {
          queue.finish(task.id, 'cancelled', 'Cancelled by Overseer');
          if (task.status === 'running') this.deps.abortTask?.(task.request.agentId);
        }
        return { text: JSON.stringify(queue.get(task.id)) };
      }
      case 'spawn_agent':
        return this.spawnAgent(args);

      case 'send_to_agent':
      case 'close_agent': {
        const agentId = String(args.agentId ?? '');
        const agent = this.ownAgent(agentId);
        if (!agent) return { text: `You did not start an agent "${agentId}", or it was closed.`, isError: true };
        if (name === 'close_agent') {
          if (!this.deps.sink?.close(agentId)) return NO_WINDOW;
          this.spawned.delete(agentId);
          return { text: 'Closed.' };
        }
        const text = optionalString(args.text);
        if (!text) return { text: 'text is required.', isError: true };
        if (this.deps.getRunningAgents().some((a) => a.id === agentId && a.viewMode === 'terminal')) {
          return { text: 'The user is working with this agent in a terminal, so it takes no messages.', isError: true };
        }
        if (!this.deps.sink?.prompt({ agentId, text })) return NO_WINDOW;
        agent.promptedAt = Date.now();
        return { text: 'Sent.' };
      }

      case 'start_dev_server': {
        const projectRoot = optionalString(args.projectRoot);
        const command = optionalString(args.command);
        const label = optionalString(args.label);
        if (!projectRoot) return { text: 'projectRoot is required.', isError: true };
        if (!command) return { text: 'command is required.', isError: true };

        const result = await this.deps.devServers.start({
          projectRoot,
          command,
          label,
        });
        if (!result.ok || !result.server) {
          return { text: result.error || 'Failed to start dev server.', isError: true };
        }
        if (args.cacheCommand !== false) {
          this.deps.saveDevServerCommand(result.server.projectRoot, {
            command,
            label: label ?? result.server.label,
          });
        }
        return { text: JSON.stringify(result, null, 2) };
      }

      case 'stop_dev_server': {
        const serverId = String(args.serverId ?? '');
        if (!serverId) return { text: 'serverId is required.', isError: true };
        const stopped = this.deps.devServers.stop(serverId);
        return stopped
          ? { text: `Stopped dev server "${serverId}".` }
          : { text: `Dev server "${serverId}" is not running.`, isError: true };
      }

      case 'list_dev_servers': {
        return { text: JSON.stringify(this.deps.devServers.list(), null, 2) };
      }

      case 'read_server_output': {
        const serverId = String(args.serverId ?? '');
        if (!serverId) return { text: 'serverId is required.', isError: true };
        const requested = typeof args.lines === 'number' ? Math.floor(args.lines) : 80;
        const lines = Math.min(400, Math.max(1, requested));
        const logs = this.deps.devServers.getLogs(serverId, lines);
        return { text: logs || '(No output yet.)' };
      }

      case 'open_server_url': {
        const url = optionalString(args.url);
        if (!url) return { text: 'url is required.', isError: true };
        const res = this.deps.devServers.openUrl(url);
        return res.ok
          ? { text: `Opened ${url}.` }
          : { text: res.error || 'Failed to open URL.', isError: true };
      }

      default:
        return { text: `Unknown tool "${name}".`, isError: true };
    }
  }
}
