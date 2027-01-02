import type { TurnUsage } from '../../types';
import type { ChatTurnMessage } from './ChatMessageView';

export interface ChatPaneCache {
  messages: ChatTurnMessage[];
  restartCount: number;
  usage?: TurnUsage;
}

/**
 * Keeps Chat GUI transcripts alive in memory across Terminal <-> Chat switches for the same pane.
 * Cleared when a pane is closed or restarted.
 */
const cache = new Map<string, ChatPaneCache>();

export function getCachedChat(id: string, restartCount: number): ChatPaneCache | undefined {
  const entry = cache.get(id);
  if (!entry || entry.restartCount !== restartCount) return undefined;
  return entry;
}

export function setCachedChat(id: string, entry: ChatPaneCache): void {
  cache.set(id, entry);
}

export function clearCachedChat(id: string): void {
  cache.delete(id);
}
