import type { ChatCliKind } from '../../../types';
import { claudeUi, type AgentUiSubmodule } from './claude';
import { agyUi } from './agy';
import { codexUi } from './codex';

export type { AgentUiSubmodule };

const UI_SUBMODULES: Record<ChatCliKind, AgentUiSubmodule> = {
  claude: claudeUi,
  agy: agyUi,
  codex: codexUi,
};

export function getAgentUi(kind: ChatCliKind): AgentUiSubmodule {
  return UI_SUBMODULES[kind];
}
