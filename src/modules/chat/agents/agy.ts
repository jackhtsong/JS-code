import type { AgentUiSubmodule } from './claude';

export const agyUi: AgentUiSubmodule = {
  kind: 'agy',
  displayName: 'agy',
  placeholder: 'Message agy...',
  effortLabel: 'Effort',
  supportsTerminalResume: true,
  fallbackCatalog: {
    models: [
      { id: '', label: 'Default' },
      { id: 'gemini-4-neon-high', label: 'Gemini Neon (High)' },
      { id: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)' },
      { id: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)' },
      { id: 'gemini-4-carbon-medium', label: 'Gemini Carbon (Medium)' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
      { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
    ],
    efforts: [
      { id: '', label: 'Default' },
      { id: 'none', label: 'None' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'XHigh' },
      { id: 'max', label: 'Max' },
    ],
    modes: [
      { id: 'accept-edits', label: 'Accept Edits' },
      { id: 'ask', label: 'Ask' },
      { id: 'auto', label: 'Auto' },
      { id: 'plan', label: 'Plan' },
    ],
    defaultMode: 'accept-edits',
  },
};
