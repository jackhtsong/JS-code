import type { CliModelCatalog } from '../../../types';

export interface AgentUiSubmodule {
  readonly kind: 'claude' | 'codex' | 'agy';
  readonly displayName: string;
  readonly placeholder: string;
  readonly effortLabel: string;
  readonly supportsTerminalResume: boolean;
  readonly fallbackCatalog: CliModelCatalog;
}

export const claudeUi: AgentUiSubmodule = {
  kind: 'claude',
  displayName: 'Claude',
  placeholder: 'Message Claude...',
  effortLabel: 'Thinking',
  supportsTerminalResume: true,
  fallbackCatalog: {
    models: [
      { id: '', label: 'Default' },
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus', label: 'Opus' },
      { id: 'haiku', label: 'Haiku' },
    ],
    efforts: [
      { id: '', label: 'Default' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'max', label: 'Max' },
    ],
    modes: [
      { id: 'acceptEdits', label: 'Accept Edits' },
      { id: 'auto', label: 'Auto' },
      { id: 'default', label: 'Ask' },
      { id: 'plan', label: 'Plan' },
    ],
    defaultMode: 'acceptEdits',
  },
};
