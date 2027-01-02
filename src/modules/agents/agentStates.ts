import type { AgentStep, ChatCliKind, Subagent, TerminalSession, WorkspacePane } from '../../types';

export type AgentState = 'idle' | 'working' | 'feedback';

export const STATE_LABELS: Record<AgentState, string> = {
  idle: 'Idle',
  working: 'Working',
  feedback: 'Feedback',
};

export interface AgentActivity {
  /** Null until the agent reports its first state. */
  state: AgentState | null;
  /** The state, or while working, the kind of work. */
  label: string;
  task: string | null;
  /** What it is doing right now, so never set while idle. */
  step: string | null;
  subagents: { id: string; name: string; label: string; step: string | null }[];
}

export type AgentSession = TerminalSession & { cliKind: ChatCliKind };

export function isRunningAgent(pane: { kind: string }): pane is AgentSession {
  if (pane.kind !== 'terminal') return false;
  const { cliKind, status } = pane as TerminalSession;
  return status === 'running' && (cliKind === 'claude' || cliKind === 'agy' || cliKind === 'codex');
}

/** Panes are reordered when they are added or swapped; the agents should stay put. */
export function runningAgents(panes: WorkspacePane[]) {
  return panes
    .filter(isRunningAgent)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((session) => ({ session, ...describeAgent(session) }));
}

export function describeAgent(agent: AgentSession): AgentActivity {
  if (agent.viewMode === 'chat') {
    const turn = agent.chatTurn;
    if (turn?.asking) return activity('feedback', turn);
    if (agent.teamPlan && !turn?.replying) return activity('feedback', turn);
    return activity(turn?.replying ? 'working' : 'idle', turn);
  }
  const chat = agent.chatState;
  if (!chat) return { state: null, label: '', task: null, step: null, subagents: [] };
  if (chat.askingSince !== null) return activity('feedback', chat);
  // An interrupted subagent never reports its end, so an idle terminal can still list some.
  return activity(chat.idle ? 'idle' : 'working', chat.idle ? { ...chat, subagents: [] } : chat);
}

function activity(
  state: AgentState,
  work: { task: string | null; step: AgentStep | null; subagents?: Subagent[] } | undefined,
  noStep = 'Thinking'
): AgentActivity {
  const step = (state !== 'idle' && work?.step) || null;
  // In chat mode a background subagent is still listed after its agent replied.
  const subagents = work?.subagents ?? [];
  const working = !step && subagents.length > 0 ? 'Delegating' : workLabel(step, noStep);
  return {
    state,
    label: state === 'working' ? working : STATE_LABELS[state],
    task: work?.task ?? null,
    step: step && describeStep(step),
    subagents: subagents.map((a) => ({
      id: a.id,
      name: a.name,
      label: workLabel(a.step, noStep),
      step: a.step && describeStep(a.step),
    })),
  };
}

/** Checked in order, on the command without a leading `cd`. */
const COMMAND_LABELS: [command: RegExp, label: string][] = [
  [/^(cat\s*>|sed -i|tee\b|git apply\b)/, 'Implementing'],
  [/^(cat|ls|rg|grep|find|head|tail|sed -n|wc|git (status|diff|log|show|blame))\b/, 'Investigating'],
  [/\b(tests?|jest|vitest|pytest|playwright|typecheck|tsc|lint|eslint|verify)\b/, 'Testing'],
  [/\bbuild\b/, 'Building'],
  [/\bgit (commit|push)\b/, 'Committing'],
];

const TOOL_LABELS: [tool: RegExp, label: string][] = [
  [/^(agent|task|invoke_subagent|spawn_agent)$/i, 'Delegating'],
  [/todo|plan|^task|update_steps/i, 'Planning'],
  [/edit|write|replace|apply_patch/i, 'Implementing'],
  [/read|view|grep|glob|search|find|fetch/i, 'Investigating'],
];

const COMMAND_TOOL = /bash|shell|command|exec/i;

function workLabel(step: AgentStep | null, noStep: string): string {
  if (!step) return noStep;
  if (step.tool.startsWith('mcp__')) return STATE_LABELS.working;
  if (COMMAND_TOOL.test(step.tool)) {
    const command = step.detail.replace(/^cd \S+\s*(&&|;)\s*/, '');
    return COMMAND_LABELS.find(([pattern]) => pattern.test(command))?.[1] ?? 'Running';
  }
  return TOOL_LABELS.find(([pattern]) => pattern.test(step.tool))?.[1] ?? STATE_LABELS.working;
}

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/** The CLIs name their tools differently, so these match on what the names have in common. */
const STEP_WORDING: [tool: RegExp, wording: (detail: string) => string][] = [
  [/edit|write|replace|apply_patch/i, (file) => `Editing ${fileName(file)}`],
  [COMMAND_TOOL, (command) => `Running ${command.split('\n', 1)[0]}`],
  [/grep|glob|search|find/i, (query) => `Searching for ${query}`],
  [/fetch/i, (url) => `Reading ${url}`],
  [/read|view/i, (file) => `Reading ${fileName(file)}`],
];

export function describeStep({ tool, detail }: AgentStep): string {
  if (/^(agent|task|invoke_subagent|spawn_agent)$/i.test(tool)) return 'Starting a subagent';
  // Input without a file, command or search arrives as JSON.
  const wording =
    detail && !detail.startsWith('{') && !tool.startsWith('mcp__')
      ? STEP_WORDING.find(([pattern]) => pattern.test(tool))?.[1]
      : undefined;
  return wording ? wording(detail) : `Using ${tool.replace(/^mcp__(.+?)__/, '$1 ')}`;
}

const MIN_SHOWN_MS = 600;
const QUIET_MS = 1200;

/**
 * How long to wait before showing newer work of the same state. `quietFor` is how long the agent has had
 * no step, or null if it has one: agents clear their step after each tool call, often just for a moment.
 */
export function steadyDelay(shownFor: number, quietFor: number | null): number {
  return Math.max(0, MIN_SHOWN_MS - shownFor, quietFor === null ? 0 : QUIET_MS - quietFor);
}

export function formatWait(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
