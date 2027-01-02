import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { summarizeInput as summarizeAgyInput } from './chat/agents/agy';
import { summarizeInput } from './chat/agents/claude';
import { cleanTranscript } from './claudeTranscript';
import { isImagePath } from './images';

export type ChatCli = 'claude' | 'agy' | 'codex';

export interface ChatState {
  /** Not working, asking, or running background tasks. */
  idle: boolean;
  /** Whether a restart can reopen this conversation. */
  resumable: boolean;
  /** A question is open, so a typed command could be lost. */
  asking: boolean;
  /** claude: the first line of the last message. agy: the conversation's title. */
  task: string | null;
  /** The last tool it started for the current message. */
  step: AgentStep | null;
  /** Subagents that are running. */
  subagents: Subagent[];
}

export interface Subagent {
  id: string;
  name: string;
  /** claude only. */
  step: AgentStep | null;
}

export interface AgentStep {
  tool: string;
  /** The file, command or search it was given. */
  detail: string;
}

/** An image an agent opened. */
export interface AgentImage {
  /** The agent's pane. */
  id: string;
  path: string;
}

interface AgentChat {
  cli: ChatCli;
  cwd: string;
  /** Whether the CLI has reported anything yet. */
  reported: boolean;
  /** The current conversation, as reported by the CLI (also after /clear and /resume). */
  sessionId: string | null;
  transcriptPath: string | null;
  /** claude: from the terminal title, '✳' while idle or asking and a spinner while working. */
  idle: boolean;
  /** Permission prompts waiting for an answer. */
  asks: number;
  /** One of them is a question or plan, where Enter may only move to the next step. */
  multiStep: boolean;
  /** The user moved to a text field of the open question, so digits may be text, not an answer. */
  editing: boolean;
  /** Typed into the message box while a question is open: Enter sends this and answers nothing. */
  message: string;
  backgroundTasks: boolean;
  task: string | null;
  step: AgentStep | null;
  subagents: Subagent[];
  /** claude: subagents it asked for that have not reported their ID yet. */
  requestedSubagents: { type: string; name: string }[];
  changedAt: number;
  titleTail: string;
  settleTimer: NodeJS.Timeout | null;
  sent: string;
}

/** Idle must last this long, since a permission hook can arrive just after the title turns idle. */
const SETTLE_MS = 1500;
const TITLE_RE = /\x1b\]0;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const SESSION_ID_RE = /^[0-9a-f-]{36}$/i;
// Replies xterm sends by itself (focus, cursor position, colors, device attributes).
const TERMINAL_REPLY_RE = /^\x1b(?:\[[IO]$|\[\??[\d;]*[Rcnu]$|\[\?[\d;]*\$y$|\]|P)/;

const postTo = (route: string) =>
  'curl -s -m 2 --noproxy "*" -o /dev/null -X POST -H "X-JSCode-Secret: $JSCODE_OVERLORD_SECRET" ' +
  '-H "X-JSCode-Pty: $JSCODE_PTY_ID" --data-binary @- ' +
  `"$JSCODE_OVERLORD_URL${route}" || true`;

const CLAUDE_SETTINGS = JSON.stringify({
  hooks: Object.fromEntries(
    [
      'SessionStart',
      'UserPromptSubmit',
      'PreToolUse',
      'PermissionRequest',
      'SubagentStart',
      'SubagentStop',
      'Stop',
    ].map((event) => [
      event,
      [{ hooks: [{ type: 'command', command: postTo('/claude/hook'), timeout: 5 }] }],
    ])
  ),
});

// agy runs its window title command on every state change, with the state and chat ID on stdin.
const AGY_SETTINGS = JSON.stringify({
  title: { type: 'command', command: postTo('/agy/state') },
});

function summarizeCodexInput(tool: string, input: unknown): string {
  if (tool === 'apply_patch' && input && typeof input === 'object') {
    const patch = (input as Record<string, unknown>).input;
    if (typeof patch === 'string') {
      const m = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m.exec(patch);
      if (m?.[1]) return m[1].trim().slice(0, 140);
    }
  }
  return summarizeInput(input);
}

function firstLine(text: unknown): string | null {
  if (typeof text !== 'string') return null;
  return text.trim().split('\n', 1)[0].slice(0, 200) || null;
}

function agySubagents(list: unknown): Subagent[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry: Record<string, unknown> | null, index) => {
    const name = firstLine(entry?.name) ?? firstLine(entry?.role);
    return name && entry?.status !== 'completed' ? [{ id: `${index}`, name, step: null }] : [];
  });
}

/** Where Claude saved a chat whose path no hook reported (one started in chat mode), or null. */
function findClaudeTranscript(sessionId: string): string | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  try {
    for (const dir of fs.readdirSync(root)) {
      const file = path.join(root, dir, `${sessionId}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  } catch {
    // No saved chats
  }
  return null;
}

/**
 * Follows the claude and agy terminals JS Code launches, so a restart can resume the same chat, and
 * reports when each one is idle: folders can only be removed then, because that restarts the CLI.
 */
export class AgentChats {
  private sessions = new Map<string, AgentChat>();
  /** The latest launch per id: an older one that is still waiting must not replace its chat. */
  private launches = new Map<string, symbol>();
  /** Chat mode processes that have not exited yet, by pane. */
  private chatProcesses = new Map<string, Set<Promise<void>>>();

  constructor(
    private onState: (id: string, state: ChatState) => void,
    private onImage: (image: AgentImage) => void = () => {}
  ) {}

  /**
   * The command to launch: resumes the terminal's last conversation if there is one for this folder,
   * without its old /add-dir commands (agy never saves those). `exited` waits for the previous process
   * and tells whether it is really gone.
   */
  async launch(
    id: string,
    cli: ChatCli,
    cwd: string,
    command: string,
    resumeCommand: string,
    exited: () => Promise<boolean>
  ): Promise<string> {
    const token = Symbol(id);
    this.launches.set(id, token);
    // A chat mode turn may still be writing to this conversation, or about to report its ID.
    if (this.chatProcesses.has(id)) await this.waitForChatExit(id, 5000);
    if (this.launches.get(id) !== token) return command;
    const last = this.sessions.get(id);
    if (last?.settleTimer) clearTimeout(last.settleTimer);
    let resumeId = cli !== 'codex' && last?.cli === cli && last.cwd === cwd ? last.sessionId : null;
    let transcriptPath: string | null = null;
    if (cli === 'claude' && resumeId) {
      transcriptPath = last!.transcriptPath ?? findClaudeTranscript(resumeId);
      if (!transcriptPath || !fs.existsSync(transcriptPath)) resumeId = null;
    }
    if (resumeId) {
      const gone = await exited();
      if (cli === 'claude' && gone && !(await cleanTranscript(transcriptPath!))) resumeId = null;
      // Closed or launched again meanwhile: the caller won't start this one.
      if (this.launches.get(id) !== token) return command;
    }
    this.sessions.set(id, {
      cli,
      cwd,
      reported: false,
      sessionId: resumeId,
      transcriptPath: resumeId ? transcriptPath : null,
      idle: false,
      asks: 0,
      multiStep: false,
      editing: false,
      message: '',
      backgroundTasks: false,
      task: null,
      step: null,
      subagents: [],
      requestedSubagents: [],
      changedAt: Date.now(),
      titleTail: '',
      settleTimer: null,
      sent: '',
    });
    if (cli === 'codex') {
      return command.includes('--dangerously-bypass-hook-trust')
        ? command
        : command.replace(/^codex\b/, 'codex --dangerously-bypass-hook-trust');
    }
    const flag = cli === 'claude' ? '--resume ' : '--conversation=';
    const base = resumeId ? `${resumeCommand} ${flag}${resumeId}` : command;
    const settings = cli === 'claude' ? CLAUDE_SETTINGS : AGY_SETTINGS;
    return `${base} --settings '${settings.replace(/'/g, `'\\''`)}'`;
  }

  forget(id: string): void {
    this.suspend(id);
    this.sessions.delete(id);
  }

  /** The terminal is gone but the pane stays, in chat mode: keep its conversation. */
  suspend(id: string): void {
    this.onEnd(id);
    this.launches.delete(id);
  }

  /** Session ID and transcript path for loading conversation history into Chat mode. */
  sessionInfo(id: string, cli: ChatCli, cwd: string): { sessionId: string | null; transcriptPath: string | null } | null {
    const s = this.sessions.get(id);
    if (!s || s.cli !== cli || s.cwd !== cwd) return null;
    return { sessionId: s.sessionId, transcriptPath: s.transcriptPath };
  }

  /**
   * The conversation a chat mode turn should continue, if this pane has one for the CLI and folder.
   * Only call this once the pane's previous process has exited.
   */
  async resumeForChat(id: string, cli: ChatCli, cwd: string): Promise<string | null> {
    const s = this.sessions.get(id);
    if (!s || s.cli !== cli || s.cwd !== cwd || !s.sessionId) return null;
    const { sessionId, transcriptPath } = s;
    if (cli === 'claude' && transcriptPath) {
      // Claude reports a terminal chat before its first message, when nothing is saved yet.
      if (!fs.existsSync(transcriptPath) || !(await cleanTranscript(transcriptPath))) return null;
    }
    return sessionId;
  }

  trackChatProcess(id: string, exited: Promise<void>): void {
    const live = this.chatProcesses.get(id) ?? new Set();
    this.chatProcesses.set(id, live.add(exited));
    void exited.then(() => {
      live.delete(exited);
      if (live.size === 0 && this.chatProcesses.get(id) === live) this.chatProcesses.delete(id);
    });
  }

  /** Wait for this pane's chat mode processes to be gone. False if one is still there after `ms`. */
  async waitForChatExit(id: string, ms: number): Promise<boolean> {
    const live = this.chatProcesses.get(id);
    if (!live) return true;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const gone = await Promise.race([Promise.all(live).then(() => true), timeout]);
    clearTimeout(timer);
    return gone;
  }

  /** Record a session ID discovered in Chat GUI mode so switching to Terminal can resume it. */
  rememberSession(id: string, cli: ChatCli, cwd: string, sessionId: string): void {
    const prev = this.sessions.get(id);
    if (prev && prev.cli === cli && prev.cwd === cwd) {
      if (prev.sessionId !== sessionId) prev.transcriptPath = null;
      prev.sessionId = sessionId;
      return;
    }
    this.sessions.set(id, {
      cli,
      cwd,
      reported: true,
      sessionId,
      transcriptPath: null,
      idle: true,
      asks: 0,
      multiStep: false,
      editing: false,
      message: '',
      backgroundTasks: false,
      task: null,
      step: null,
      subagents: [],
      requestedSubagents: [],
      changedAt: Date.now(),
      titleTail: '',
      settleTimer: null,
      sent: '',
    });
  }

  /** The process ended. The conversation is kept so a restart can resume it. */
  onEnd(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    s.idle = false;
    this.check(id, s);
  }

  /** agy's state, from its title command. */
  onAgyState(id: string, payload: Record<string, unknown>): void {
    const s = this.sessions.get(id);
    if (s?.cli !== 'agy') return;
    s.reported = true;
    const state = payload.agent_state;
    // While signing in, agy hasn't loaded the chat yet and reports no ID.
    if (state !== 'authenticating') {
      const chatId = payload.conversation_id;
      s.sessionId = typeof chatId === 'string' && SESSION_ID_RE.test(chatId) ? chatId : null;
    }
    s.task = firstLine(payload.conversation_title) ?? s.task;
    s.subagents = agySubagents(payload.subagents);
    s.asks = payload.tool_confirmation_pending ? 1 : 0;
    const idle = state === 'idle' && !payload.tool_confirmation_pending && !payload.task_count;
    if (idle) s.step = null;
    if (idle !== s.idle) {
      s.idle = idle;
      s.changedAt = Date.now();
    }
    this.check(id, s);
  }

  /** An agy lifecycle hook event (camelCase protojson payload). */
  onAgyHook(id: string, payload: Record<string, unknown>): void {
    const s = this.sessions.get(id);
    if (s?.cli !== 'agy') return;
    s.reported = true;
    s.changedAt = Date.now();
    switch (payload.hookEventName) {
      case 'PreToolUse': {
        const toolCall = payload.toolCall as Record<string, unknown> | null | undefined;
        if (typeof toolCall?.name === 'string' && toolCall.name) {
          s.step = { tool: toolCall.name, detail: summarizeAgyInput(toolCall.args) };
        }
        if (!s.task) s.task = firstLine(payload.lastUserInput);
        s.idle = false;
        break;
      }
      case 'PostToolUse':
      case 'Stop':
        s.step = null;
        break;
    }
    this.check(id, s);
  }

  /** A Codex lifecycle hook event. */
  onCodexHook(id: string, payload: Record<string, unknown>): void {
    const s = this.sessions.get(id);
    if (s?.cli !== 'codex') return;
    s.reported = true;
    s.changedAt = Date.now();
    if (typeof payload.transcript_path === 'string' && payload.transcript_path) {
      s.transcriptPath = payload.transcript_path;
    }
    switch (payload.hook_event_name) {
      case 'SessionStart':
        if (typeof payload.session_id === 'string' && SESSION_ID_RE.test(payload.session_id)) {
          s.sessionId = payload.session_id;
        }
        this.clearAsks(s);
        s.idle = true;
        s.backgroundTasks = false;
        s.task = null;
        s.step = null;
        s.subagents = [];
        break;
      case 'UserPromptSubmit':
        s.idle = false;
        s.task = firstLine(payload.prompt);
        s.step = null;
        break;
      case 'PreToolUse':
        s.idle = false;
        if (typeof payload.tool_name === 'string' && payload.tool_name) {
          s.step = {
            tool: payload.tool_name,
            detail: summarizeCodexInput(payload.tool_name, payload.tool_input),
          };
        }
        break;
      case 'PostToolUse':
        s.step = null;
        break;
      case 'Stop':
        this.clearAsks(s);
        s.idle = true;
        s.step = null;
        break;
    }
    this.check(id, s);
  }

  /** A Claude hook event. */
  onHook(id: string, payload: Record<string, unknown>): void {
    const s = this.sessions.get(id);
    if (s?.cli !== 'claude') return;
    s.reported = true;
    s.changedAt = Date.now();
    if (typeof payload.transcript_path === 'string' && payload.transcript_path) {
      s.transcriptPath = payload.transcript_path;
    }
    switch (payload.hook_event_name) {
      case 'SessionStart':
        if (typeof payload.session_id === 'string' && SESSION_ID_RE.test(payload.session_id)) {
          s.sessionId = payload.session_id;
          s.transcriptPath = typeof payload.transcript_path === 'string' ? payload.transcript_path : null;
        }
        this.clearAsks(s);
        s.backgroundTasks = false;
        s.task = null;
        s.step = null;
        s.subagents = [];
        s.requestedSubagents = [];
        break;
      case 'UserPromptSubmit':
        // Claude also sends itself a message when a background subagent finishes.
        if (typeof payload.prompt === 'string' && payload.prompt.startsWith('<task-notification>')) break;
        s.task = firstLine(payload.prompt);
        s.step = null;
        s.requestedSubagents = [];
        // An interrupted subagent never reports its end.
        if (!s.backgroundTasks) s.subagents = [];
        break;
      case 'PreToolUse':
        this.onClaudeStep(s, payload);
        this.reportImage(id, s, payload);
        break;
      case 'SubagentStart':
        this.claudeSubagent(s, payload);
        break;
      case 'SubagentStop':
        s.subagents = s.subagents.filter((a) => a.id !== payload.agent_id);
        break;
      case 'PermissionRequest':
        s.asks += 1;
        if (payload.tool_name === 'AskUserQuestion' || payload.tool_name === 'ExitPlanMode') s.multiStep = true;
        break;
      case 'Stop':
        this.clearAsks(s);
        s.backgroundTasks = Array.isArray(payload.background_tasks) && payload.background_tasks.length > 0;
        s.step = null;
        break;
    }
    this.check(id, s);
  }

  onData(id: string, data: string): void {
    const s = this.sessions.get(id);
    if (s?.cli !== 'claude') return;
    const text = s.titleTail + data;
    let title: string | null = null;
    let end = 0;
    for (const m of text.matchAll(TITLE_RE)) {
      title = m[1];
      end = m.index + m[0].length;
    }
    // Keep a title that is split between two chunks.
    const open = text.lastIndexOf('\x1b]0;');
    s.titleTail = open >= end && open !== -1 ? text.slice(open, open + 400) : text.slice(end).slice(-3);
    if (title === null) return;

    const idle = title.startsWith('✳');
    if (idle === s.idle) return;
    // Back to work after a question means it was answered.
    if (!idle && s.multiStep) this.clearAsks(s);
    s.idle = idle;
    s.changedAt = Date.now();
    this.check(id, s);
  }

  /** `addingDir`: Claude's /add-dir question is on top, so the key doesn't answer the one below it. */
  onInput(id: string, data: string, addingDir = false): void {
    const s = this.sessions.get(id);
    if (!s || TERMINAL_REPLY_RE.test(data)) return;
    // This may have sent a message or approved a command: wait for the CLI to report it.
    if (s.asks > 0 || /[\r\n]/.test(data)) s.changedAt = Date.now();
    if (s.asks > 0 && !addingDir) {
      if (data === '\x1b' || data === '\x03') this.clearAsks(s);
      else if (s.cli === 'claude' && !s.multiStep) this.onAnswerKey(s, data);
    }
    this.check(id, s);
  }

  private onClaudeStep(s: AgentChat, payload: Record<string, unknown>): void {
    if (typeof payload.tool_name !== 'string') return;
    const step = { tool: payload.tool_name, detail: summarizeInput(payload.tool_input) };
    const input = payload.tool_input as Record<string, unknown> | null | undefined;
    if (step.tool === 'Agent' || step.tool === 'Task') {
      const type = typeof input?.subagent_type === 'string' ? input.subagent_type : 'general-purpose';
      s.requestedSubagents.push({ type, name: firstLine(input?.description) ?? type });
    }
    const subagent = this.claudeSubagent(s, payload);
    if (!subagent) s.step = step;
    else s.subagents = s.subagents.map((a) => (a.id === subagent.id ? { ...a, step } : a));
  }

  private reportImage(id: string, s: AgentChat, payload: Record<string, unknown>): void {
    if (payload.tool_name !== 'Read') return;
    const filePath = (payload.tool_input as Record<string, unknown> | null | undefined)?.file_path;
    if (typeof filePath !== 'string' || !isImagePath(filePath)) return;
    this.onImage({ id, path: path.resolve(s.cwd, filePath) });
  }

  /** The subagent a hook event is about, added if it is new. Undefined for the main agent. */
  private claudeSubagent(s: AgentChat, payload: Record<string, unknown>): Subagent | undefined {
    const id = payload.agent_id;
    if (typeof id !== 'string') return undefined;
    const known = s.subagents.find((a) => a.id === id);
    if (known) return known;
    // Its start carries no description, so take it from the oldest request for the same type.
    const type = typeof payload.agent_type === 'string' ? payload.agent_type : 'subagent';
    const index = s.requestedSubagents.findIndex((r) => r.type === type);
    const name = index === -1 ? type : s.requestedSubagents.splice(index, 1)[0].name;
    const added: Subagent = { id, name, step: null };
    s.subagents = [...s.subagents, added];
    return added;
  }

  /** A key pressed while Claude asks for permission. */
  private onAnswerKey(s: AgentChat, data: string): void {
    const enter = /^[\r\n]$/.test(data);
    if (s.message) {
      if (enter || data === '\x15') s.message = '';
      else if (data === '\x7f') s.message = s.message.slice(0, -1);
      else if (!data.startsWith('\x1b')) s.message += data;
    } else if (enter || (!s.editing && /^[1-9]$/.test(data))) {
      s.asks -= 1;
      s.editing = false;
    } else if (data === '\t' || data.startsWith('\x1b')) {
      s.editing = true;
    } else if (!s.editing && data >= ' ' && data !== '\x7f') {
      s.message = data;
    }
  }

  private clearAsks(s: AgentChat): void {
    s.asks = 0;
    s.multiStep = false;
    s.editing = false;
    s.message = '';
  }

  /** Report the state if it changed, and look again once an idle CLI has settled. */
  private check(id: string, s: AgentChat): void {
    if (s.settleTimer) clearTimeout(s.settleTimer);
    s.settleTimer = null;
    const quiet = s.idle && s.asks === 0 && !s.backgroundTasks;
    const remaining = SETTLE_MS - (Date.now() - s.changedAt);
    if (quiet && remaining > 0) {
      s.settleTimer = setTimeout(() => this.check(id, s), remaining);
    }
    // agy has no chat ID before the first message, so then a restart loses nothing.
    // codex terminals never auto-resume via AgentChats.
    const resumable = s.cli !== 'codex' && (s.sessionId !== null || (s.cli === 'agy' && s.reported));
    const state: ChatState = { idle: quiet && remaining <= 0, resumable, asking: s.asks > 0, task: s.task, step: s.step, subagents: s.subagents };
    const key = JSON.stringify(state);
    if (!s.reported || key === s.sent || this.sessions.get(id) !== s) return;
    s.sent = key;
    this.onState(id, state);
  }
}
