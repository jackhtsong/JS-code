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

export interface ChatSendOptions {
  id: string;
  cliKind: ChatCliKind;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: string;
  extraDirs?: string[];
  /** Identifies the turn; its events carry the same number. */
  turn: number;
}

export type ChatEvent =
  | { id: string; type: 'session'; sessionId: string }
  | { id: string; type: 'assistant_delta'; text: string }
  | { id: string; type: 'thinking_delta'; text: string }
  | { id: string; type: 'tool_use'; toolId: string; name: string; inputSummary: string }
  | { id: string; type: 'tool_result'; toolId: string; ok: boolean; outputSummary: string }
  | { id: string; type: 'permission_request'; requestId: string; title: string; detail: string }
  | { id: string; type: 'turn_done'; usage?: { inputTokens?: number; outputTokens?: number } }
  | { id: string; type: 'error'; message: string }
  | { id: string; type: 'exit'; exitCode: number };

export type ChatTurnEvent = ChatEvent & { turn: number };

export interface AgentTurnOptions {
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: string;
  extraDirs?: string[];
  sessionId?: string;
}

export interface AgentChatAdapter {
  readonly kind: ChatCliKind;
  getModels(): Promise<CliModelCatalog>;
  buildCommand(opts: AgentTurnOptions): { command: string; stdinLine?: string };
  parseLine(line: string, id: string): ChatEvent[];
  /** Reserved for Phase 2 interactive permission popups. */
  respondPermission?(id: string, requestId: string, allow: boolean): void;
}
