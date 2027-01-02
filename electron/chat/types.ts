export type ChatCliKind = 'claude' | 'agy' | 'codex';

export interface CliModelOption {
  id: string;
  label: string;
}

export interface CliModelCatalog {
  models: CliModelOption[];
  efforts: CliModelOption[];
  modes: CliModelOption[];
  defaultModel?: string;
  defaultEffort?: string;
  defaultMode?: string;
}

export interface AgentMcpConfig {
  url: string;
  /** A file, or the JSON itself. */
  claudeConfigPath: string;
  /** Session-only agy settings (`--settings`): permission to call the jscode tools. */
  agySettingsPath?: string;
  /** Folder with `.agents/mcp_config.json`; agy loads the jscode server only when started here. */
  agyWorkspace?: string;
  /** Not for the overseer, which never edits files itself. */
  canEdit?: boolean;
}

export interface ChatSendOptions {
  id: string;
  cliKind: ChatCliKind;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: string;
  extraDirs?: string[];
  systemPrompt?: string;
  mcp?: AgentMcpConfig;
  isOverseer?: boolean;
  /** Identifies the turn; its events carry the same number. */
  turn: number;
}

/** A command the picker offers. */
export interface SlashCommand {
  name: string;
  description: string;
  /** What goes in the message: `/name`, or `$name` for codex skills. */
  insert: string;
}

export type ChatEvent =
  | { id: string; type: 'session'; sessionId: string }
  | { id: string; type: 'assistant_delta'; text: string }
  | { id: string; type: 'thinking_delta'; text: string }
  | {
      id: string;
      type: 'tool_use';
      toolId: string;
      name: string;
      inputSummary: string;
      /** The call that started the subagent which makes this one. */
      parentToolId?: string;
      /** Subagents only: the file or folder it was given. */
      path?: string;
    }
  | { id: string; type: 'tool_result'; toolId: string; ok: boolean; outputSummary: string; path?: string }
  /** A subagent that outlives the call that started it, and its end. */
  | { id: string; type: 'background_task'; toolId: string; running: boolean; path?: string }
  /** How full the context window is. Adapters may leave the window out; ChatManager adds it. */
  | { id: string; type: 'context'; used: number; window?: number; model?: string }
  /** The window size per model. ChatManager keeps them and does not pass them on. */
  | { id: string; type: 'context_windows'; windows: Record<string, number> }
  /** The CLI waits for an answer. */
  | {
      id: string;
      type: 'permission_request';
      requestId: string;
      title: string;
      detail: string;
      /** Identical for the same action. ChatManager keeps it and passes on `canRemember`. */
      rememberKey?: string;
      canRemember?: boolean;
    }
  /** It was answered, or the CLI no longer asks. */
  | { id: string; type: 'permission_resolved'; requestId: string }
  | { id: string; type: 'turn_done' }
  /** The commands the CLI says it has. ChatManager keeps them for the picker. */
  | { id: string; type: 'commands'; names: string[] }
  | { id: string; type: 'error'; message: string }
  | { id: string; type: 'exit'; exitCode: number };

/** `chat` also allows the same action for the rest of the pane's conversation. */
export type PermissionAnswer = 'allow' | 'chat' | 'deny';

export type ChatTurnEvent = ChatEvent & { turn: number };

export interface ChatHistoryToolCall {
  toolId: string;
  name: string;
  inputSummary: string;
  done: boolean;
  ok?: boolean;
  outputSummary?: string;
}

export interface ChatHistoryMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  thinking?: string;
  tools?: ChatHistoryToolCall[];
}

export interface AgentTurnOptions {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: string;
  extraDirs?: string[];
  sessionId?: string;
  systemPrompt?: string;
  mcp?: AgentMcpConfig;
  /** Start the CLI so that it can ask for permission, for `liveTurn`. */
  live?: boolean;
}

export interface LiveIo {
  send: (message: object) => void;
  /** Close the CLI's input, which ends it. */
  end: () => void;
}

/** A turn whose CLI keeps its input open, so it can ask for permission. */
export interface LiveTurn {
  start(): void;
  parse(line: string): ChatEvent[];
  answer(requestId: string, allow: boolean): void;
  /** Without it, the CLI is interrupted with a signal. */
  stop?(): void;
  closed?(): void;
}

export interface AgentChatAdapter {
  readonly kind: ChatCliKind;
  getModels(): Promise<CliModelCatalog>;
  buildCommand(opts: AgentTurnOptions): { command: string; stdinLine?: string };
  parseLine(line: string, id: string): ChatEvent[];
  /** The modes in which it asks for permission. In the others, it denies what it would ask. */
  readonly askModes: readonly string[];
  liveTurn(opts: AgentTurnOptions, io: LiveIo, id: string): LiveTurn;
}
