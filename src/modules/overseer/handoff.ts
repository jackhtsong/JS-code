import type { ChatCliKind } from '../../types';

export interface OverseerHandoffMessage {
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
}

const MAX_HANDOFF_MESSAGES = 16;
const MAX_HANDOFF_CHARS = 12_000;
const MAX_SINGLE_MESSAGE_CHARS = 4_000;

function formatSingleMessage(msg: OverseerHandoffMessage): string | null {
  const trimmedText = msg.text.trim();
  const tools = (msg.tools ?? []).map((t) => t.trim()).filter(Boolean);
  if (!trimmedText && tools.length === 0) return null;

  const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
  const parts: string[] = [];

  if (tools.length > 0) {
    const uniqueTools = Array.from(new Set(tools));
    const shown = uniqueTools.slice(0, 8);
    const extra = uniqueTools.length > shown.length ? ` (+${uniqueTools.length - shown.length} more)` : '';
    parts.push(`[Tools: ${shown.join(', ')}${extra}]`);
  }

  if (trimmedText) {
    const body =
      trimmedText.length > MAX_SINGLE_MESSAGE_CHARS
        ? `${trimmedText.slice(0, MAX_SINGLE_MESSAGE_CHARS).trimEnd()}… [truncated]`
        : trimmedText;
    parts.push(body);
  }

  return `${roleLabel}: ${parts.join('\n')}`;
}

export function buildCliHandoffPrompt(
  messages: OverseerHandoffMessage[],
  nextUserPrompt: string,
  fromCli: ChatCliKind,
  toCli: ChatCliKind
): string {
  if (messages.length === 0) return nextUserPrompt;

  const formattedAll: string[] = [];
  for (const msg of messages) {
    const entry = formatSingleMessage(msg);
    if (entry) formattedAll.push(entry);
  }

  if (formattedAll.length === 0) return nextUserPrompt;

  const selected: string[] = [];
  let totalChars = 0;

  for (let i = formattedAll.length - 1; i >= 0; i--) {
    if (selected.length >= MAX_HANDOFF_MESSAGES) break;
    const entry = formattedAll[i];
    const sepLen = selected.length > 0 ? 2 : 0;
    if (selected.length > 0 && totalChars + sepLen + entry.length > MAX_HANDOFF_CHARS) {
      break;
    }
    selected.unshift(entry);
    totalChars += sepLen + entry.length;
  }

  const omittedCount = formattedAll.length - selected.length;
  const lines: string[] = [
    `[Conversation handoff from ${fromCli} to ${toCli}. Continue assisting the user with this prior context.]`,
    '',
  ];

  if (omittedCount > 0) {
    lines.push(`[... ${omittedCount} earlier ${omittedCount === 1 ? 'message' : 'messages'} omitted]`);
    lines.push('');
  }

  lines.push(selected.join('\n\n'));
  lines.push('');
  lines.push('[Latest user message]');
  lines.push(nextUserPrompt);

  return lines.join('\n');
}
