import type { AgentUiSubmodule } from './claude';

export const codexUi: AgentUiSubmodule = {
  kind: 'codex',
  displayName: 'Codex',
  placeholder: 'Message Codex...',
  effortLabel: 'Reasoning',
  supportsTerminalResume: false,
  fallbackCatalog: {
    models: [
      { id: '', label: 'Default' },
      { id: 'gpt-5.4', label: 'GPT-5.4' },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
      { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
      { id: 'o4-mini', label: 'o4-mini' },
    ],
    efforts: [
      { id: '', label: 'Default' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'XHigh' },
    ],
    modes: [
      { id: 'workspace-write', label: 'Accept Edits' },
      { id: 'ask', label: 'Ask' },
      { id: 'full-auto', label: 'Auto' },
      { id: 'read-only', label: 'Plan' },
    ],
    defaultMode: 'workspace-write',
  },
};
