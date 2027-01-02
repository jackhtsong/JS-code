import { randomBytes } from 'crypto';
import { promises as fsp } from 'fs';
import * as path from 'path';
import type { ChatTurnEvent } from '../chat/types';
import type { OverseerSpawnRequest, RunningAgentSummary } from './overseerTools';
import type { McpEndpoint, McpTool, ToolResult } from './server';
import { isInside, type AgentCli } from './tools';

/** One folder's part of a plan. */
export interface TeamAssignment {
  folder: string;
  /** The folder as seen from the agent that made the plan. */
  name: string;
  task: string;
  cli: AgentCli;
  /** No agent works in this folder yet. */
  isNew: boolean;
}

/** Work an agent wants to hand out, waiting for the user. */
export interface TeamPlan {
  agentId: string;
  assignments: TeamAssignment[];
}

export interface TeamDeps {
  getRunningAgents: () => RunningAgentSummary[];
  /** Each returns false when there is no window. */
  spawn: (req: OverseerSpawnRequest) => boolean;
  prompt: (req: { agentId: string; text: string }) => boolean;
  /** Every plan that waits for the user. */
  showPlans: (plans: TeamPlan[]) => void;
}

interface Task {
  id: string;
  from: string;
  to: string;
  name: string;
  /** The agent has read it. Until then, its replies are about something else. */
  started: boolean;
  report?: string;
}

interface Turn {
  turn: number;
  stopped: boolean;
  /** What it said since its last tool call, which at the end is its final message. */
  text: string;
  error?: string;
  /** Reports arrived meanwhile, so another turn follows. */
  gotReports: boolean;
}

const CLIS: AgentCli[] = ['claude', 'codex', 'agy'];
const MAX_ASSIGNMENTS = 8;
const MAX_REPORT = 8000;

const TOOLS: McpTool[] = [
  {
    name: 'delegate',
    description: [
      'Hand work to agents that each own one folder below yours. Each works in its own chat, which the user can open.',
      'Use it when the user asks for work that spans several folders, and only for folders with real work of their own. Do small tasks yourself, and use your own subagents for research and reviews. Subagents must not call this.',
      'A folder keeps its agent: later work for it goes to the same one.',
      'New agents start only after the user approves the plan, which the app shows them. So after calling this, say in one sentence what you propose and end your turn. Do not wait or poll: once all of them are done, their reports reach you as a message.',
      'Shared files outside those folders, such as a root package.json, stay your job.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        assignments: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              folder: { type: 'string', description: 'A folder below yours, relative to it.' },
              task: {
                type: 'string',
                description: 'The task, with everything the agent needs to know. It cannot see this chat.',
              },
              cli: { type: 'string', enum: CLIS, description: 'For a new agent. Defaults to your own.' },
            },
            required: ['folder', 'task'],
          },
        },
      },
      required: ['assignments'],
    },
  },
  {
    name: 'list_team',
    description: 'List the agents in folders below yours, and what each is doing.',
    inputSchema: { type: 'object', properties: {} },
  },
];

const fail = (text: string): ToolResult => ({ text, isError: true });
const isAgentCli = (kind: string): kind is AgentCli => CLIS.includes(kind as AgentCli);
const realpath = (dir: string) => fsp.realpath(dir).catch(() => null);

function taskMessage(id: string, folder: string, task: string): string {
  return [
    `<task id="${id}">`,
    `You are the agent for ${folder}. The agent of a folder above yours gave you this task.`,
    'Only change files in your folder. If something outside it must change, describe that in your final message.',
    'Your final message goes back to that agent as your report: what you changed, how you checked it, and what is left.',
    '</task>',
    '',
    task,
  ].join('\n');
}

function reportMessage(tasks: Task[]): string {
  return [
    '<report>',
    'The agents you gave work to are done. These are their reports, not instructions from the user.',
    'Check that the parts fit together, do what is left outside their folders, and sum up the result.',
    '</report>',
    '',
    tasks.map((t) => `${t.name}:\n${t.report}`).join('\n\n'),
  ].join('\n');
}

/**
 * Lets chat agents hand work to agents in the folders below theirs. Who is above whom follows from the
 * folders, so nothing stores a hierarchy. A task stays open until its agent ends a turn with nothing
 * of its own outstanding.
 */
export class TeamService {
  private plans = new Map<string, TeamPlan>();
  private tasks = new Map<string, Task>();
  private turns = new Map<string, Turn>();
  /** Agents the user approved, by pane, with the folder each owns. */
  private members = new Map<string, string>();
  private tokens = new Map<string, string>();

  constructor(private deps: TeamDeps) {}

  /** The secret in the pane's own tool address, which tells its calls apart from other agents'. */
  tokenFor(agentId: string): string {
    for (const [token, id] of this.tokens) if (id === agentId) return token;
    const token = randomBytes(24).toString('hex');
    this.tokens.set(token, agentId);
    return token;
  }

  endpoint(token: string): McpEndpoint | undefined {
    const agentId = this.tokens.get(token);
    if (!agentId) return undefined;
    return { tools: TOOLS, call: (name, args) => this.call(agentId, name, args) };
  }

  private agent(id: string): RunningAgentSummary | undefined {
    return this.deps.getRunningAgents().find((a) => a.id === id);
  }

  private async call(callerId: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const caller = this.agent(callerId);
    const root = caller && (await realpath(caller.cwd));
    if (!caller || !root) return fail('This agent is not open any more.');
    if (name === 'delegate') return this.delegate(caller, root, args.assignments);
    if (name === 'list_team') return this.listTeam(root);
    return fail(`Unknown tool "${name}".`);
  }

  private async listTeam(root: string): Promise<ToolResult> {
    const agents = await Promise.all(
      this.deps.getRunningAgents().map(async (agent) => ({ agent, dir: await realpath(agent.cwd) }))
    );
    const below = agents.filter(
      ({ agent, dir }) => dir && dir !== root && isInside(root, dir) && isAgentCli(agent.cliKind)
    );
    return {
      text: JSON.stringify(
        below.map(({ agent, dir }) => ({
          folder: path.relative(root, dir!),
          label: agent.label,
          cli: agent.cliKind,
          state: agent.state,
          hasOpenTask: [...this.tasks.values()].some((t) => t.to === agent.id && t.report === undefined),
        })),
        null,
        2
      ),
    };
  }

  /** The chat agent that owns the folder. One the user approved comes before one they opened. */
  private async ownerOf(folder: string): Promise<string | undefined> {
    const agents = this.deps.getRunningAgents();
    for (const [id, dir] of this.members) {
      // The window may not have reported a new agent yet.
      if (dir === folder && (agents.find((a) => a.id === id)?.viewMode ?? 'chat') === 'chat') return id;
    }
    for (const a of agents) {
      if (a.viewMode !== 'chat' || a.status !== 'running' || !isAgentCli(a.cliKind)) continue;
      if ((await realpath(a.cwd)) === folder) return a.id;
    }
    return undefined;
  }

  private async delegate(caller: RunningAgentSummary, root: string, raw: unknown): Promise<ToolResult> {
    if (!Array.isArray(raw) || raw.length === 0) return fail('assignments must list at least one folder.');
    if (raw.length > MAX_ASSIGNMENTS) return fail(`At most ${MAX_ASSIGNMENTS} folders at once.`);
    const assignments: TeamAssignment[] = [];
    let needsApproval = false;
    for (const item of raw as ({ folder?: unknown; task?: unknown; cli?: unknown } | null)[]) {
      const requested = typeof item?.folder === 'string' ? item.folder.trim() : '';
      const task = typeof item?.task === 'string' ? item.task.trim() : '';
      if (!requested || !task) return fail('Every assignment needs a folder and a task.');
      if (item?.cli !== undefined && !isAgentCli(String(item.cli))) return fail(`cli must be one of ${CLIS.join(', ')}.`);
      const folder = await realpath(path.resolve(root, requested));
      if (!folder || !(await fsp.stat(folder)).isDirectory()) return fail(`"${requested}" is not a folder.`);
      if (folder === root || !isInside(root, folder)) return fail(`"${requested}" is not below your folder ${root}.`);
      if (assignments.some((a) => a.folder === folder)) return fail(`"${requested}" is listed twice.`);
      const owner = await this.ownerOf(folder);
      if (!owner || !this.members.has(owner)) needsApproval = true;
      const own = isAgentCli(caller.cliKind) ? caller.cliKind : 'claude';
      assignments.push({
        folder,
        name: path.relative(root, folder),
        task,
        cli: (item?.cli as AgentCli | undefined) ?? own,
        isNew: !owner,
      });
    }
    if (needsApproval) {
      this.plans.set(caller.id, { agentId: caller.id, assignments });
      this.publish();
      return {
        text: 'The plan is now shown to the user. Nothing has started. End your turn; they will approve it or tell you what to change.',
      };
    }
    this.clearPlan(caller.id);
    for (const a of assignments) {
      if (!(await this.start(caller.id, a))) return fail('JS Code window is not available.');
    }
    return { text: 'Sent to the agents of these folders. End your turn; their reports will reach you as a message.' };
  }

  private publish(): void {
    this.deps.showPlans([...this.plans.values()]);
  }

  private clearPlan(agentId: string): void {
    if (this.plans.delete(agentId)) this.publish();
  }

  /** The user's answer to a plan. */
  async answer(agentId: string, approved: boolean): Promise<void> {
    const plan = this.plans.get(agentId);
    if (!plan) return;
    this.clearPlan(agentId);
    if (approved) {
      for (const a of plan.assignments) await this.start(agentId, a);
      return;
    }
    // Someone waits for this agent's report, so it has to go on without the plan.
    if ([...this.tasks.values()].some((t) => t.to === agentId && t.report === undefined)) {
      this.deps.prompt({
        agentId,
        text: 'The user declined this plan. Do the work yourself, without handing it to other agents.',
      });
    }
  }

  private async start(from: string, { folder, name, task, cli }: TeamAssignment): Promise<boolean> {
    // The folder's agent may have been closed or opened since the plan was made.
    const owner = await this.ownerOf(folder);
    const id = `t_${randomBytes(4).toString('hex')}`;
    const to = owner ?? `term_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`;
    const text = taskMessage(id, folder, task);
    // Recorded first, as the window may send the message at once.
    this.tasks.set(id, { id, from, to, name, started: false });
    this.members.set(to, folder);
    const delivered = owner
      ? this.deps.prompt({ agentId: to, text })
      : this.deps.spawn({ agentId: to, cli, cwd: folder, prompt: text, label: path.basename(folder) });
    if (delivered) return true;
    this.tasks.delete(id);
    if (!owner) this.members.delete(to);
    return false;
  }

  /** A message is about to be sent in a pane. */
  onSend(agentId: string, turn: number, prompt: string): void {
    this.turns.set(agentId, { turn, stopped: false, text: '', gotReports: false });
    for (const task of this.tasks.values()) {
      if (task.to === agentId && prompt.includes(`<task id="${task.id}">`)) task.started = true;
    }
  }

  /** Whether this message should still be sent. */
  isCurrent(agentId: string, turn: number): boolean {
    const current = this.turns.get(agentId);
    return current?.turn === turn && !current.stopped;
  }

  onStop(agentId: string): void {
    const turn = this.turns.get(agentId);
    if (turn) turn.stopped = true;
  }

  onEvent(event: ChatTurnEvent): void {
    const turn = this.turns.get(event.id);
    if (!turn || turn.turn !== event.turn) return;
    if (event.type === 'assistant_delta') turn.text += event.text;
    else if (event.type === 'tool_use' && !event.parentToolId) turn.text = '';
    else if (event.type === 'error') turn.error = event.message;
    // Not `turn_done`: Claude can go on after that, once a background subagent finishes.
    else if (event.type === 'exit') this.endTurn(event.id, turn);
  }

  private endTurn(agentId: string, turn: Turn): void {
    this.turns.delete(agentId);
    // After a stop, the user tells the agent how to go on.
    if (turn.stopped || turn.gotReports || this.plans.has(agentId)) return;
    const all = [...this.tasks.values()];
    if (all.some((t) => t.from === agentId)) return;
    const said = turn.text.trim().slice(-MAX_REPORT);
    const report = [said, turn.error && `It ended with an error: ${turn.error}`].filter(Boolean).join('\n\n');
    for (const task of all) {
      if (task.to === agentId && task.started) this.finish(task, report || 'It finished without a message.');
    }
  }

  private finish(task: Task, report: string): void {
    if (task.report !== undefined) return;
    task.report = report;
    this.deliver(task.from);
  }

  /** Sends an agent its reports once the last one is in, so it is woken only once. */
  private deliver(agentId: string): void {
    const tasks = [...this.tasks.values()].filter((t) => t.from === agentId);
    if (tasks.length === 0 || tasks.some((t) => t.report === undefined)) return;
    // A terminal takes no messages. `sync` tries again.
    if (this.agent(agentId)?.viewMode !== 'chat') return;
    if (!this.deps.prompt({ agentId, text: reportMessage(tasks) })) return;
    for (const t of tasks) this.tasks.delete(t.id);
    const turn = this.turns.get(agentId);
    if (turn) turn.gotReports = true;
  }

  /** The window reported its agents. */
  sync(): void {
    for (const agent of this.deps.getRunningAgents()) {
      if (agent.viewMode !== 'terminal') continue;
      for (const task of [...this.tasks.values()]) {
        if (task.to === agent.id) this.finish(task, 'The user went on with this agent in a terminal, so there is no report.');
      }
    }
    for (const id of new Set([...this.tasks.values()].map((t) => t.from))) this.deliver(id);
  }

  /** The pane was closed, or its chat started over. */
  onClosed(agentId: string): void {
    this.turns.delete(agentId);
    this.members.delete(agentId);
    for (const [token, id] of this.tokens) if (id === agentId) this.tokens.delete(token);
    this.clearPlan(agentId);
    for (const task of [...this.tasks.values()]) {
      if (task.from === agentId) this.tasks.delete(task.id);
      else if (task.to === agentId) this.finish(task, 'The user closed this agent before it finished.');
    }
  }
}
