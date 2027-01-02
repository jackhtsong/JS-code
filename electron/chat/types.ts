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
  claudeConfigPath: string;
  /** Session-only agy settings (`--settings`): permission to call the jscode tools. */
  agySettingsPath: string;
  /** Folder with `.agents/mcp_config.json`; agy loads the jscode server only when started here. */
  agyWorkspace: string;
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

/** What one turn used. Missing numbers were not reported. */
export interface TurnUsage {
  /** Everything the model read, cached or not. */
  inputTokens?: number;
  /** The part of `inputTokens` that came from the cache. */
  cachedInputTokens?: number;
  outputTokens?: number;
  /** Includes tokens of an earlier turn that could not be told apart. */
  estimated?: boolean;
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
  | { id: string; type: 'tool_use'; toolId: string; name: string; inputSummary: string }
  | { id: string; type: 'tool_result'; toolId: string; ok: boolean; outputSummary: string }
  | { id: string; type: 'permission_request'; requestId: string; title: string; detail: string }
  | { id: string; type: 'turn_done'; usage?: TurnUsage; usageIsTotal?: boolean }
  /** A part of the turn. ChatManager adds them up and does not pass them on. */
  | { id: string; type: 'usage'; usage: TurnUsage }
  /** The commands the CLI says it has. ChatManager keeps them for the picker. */
  | { id: string; type: 'commands'; names: string[] }
  | { id: string; type: 'error'; message: string }
  | { id: string; type: 'exit'; exitCode: number };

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
}

export interface AgentChatAdapter {
  readonly kind: ChatCliKind;
  getModels(): Promise<CliModelCatalog>;
  buildCommand(opts: AgentTurnOptions): { command: string; stdinLine?: string };
  parseLine(line: string, id: string): ChatEvent[];
  /** Reserved for Phase 2 interactive permission popups. */
  respondPermission?(id: string, requestId: string, allow: boolean): void;
}
