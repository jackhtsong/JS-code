import { AgentChatAdapter, ChatCliKind } from '../types';
import { claudeAdapter } from './claude';
import { agyAdapter } from './agy';
import { codexAdapter } from './codex';

const ADAPTERS: Record<ChatCliKind, AgentChatAdapter> = {
  claude: claudeAdapter,
  agy: agyAdapter,
  codex: codexAdapter,
};

export function getAgentAdapter(kind: ChatCliKind): AgentChatAdapter {
  return ADAPTERS[kind];
}
