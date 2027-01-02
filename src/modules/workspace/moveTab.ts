import type { WorkspaceTab } from '../../types';

/** `tabs` with one moved in front of `beforeId`, or to the end for null. */
export function moveTab(tabs: WorkspaceTab[], tabId: string, beforeId: string | null): WorkspaceTab[] {
  const moved = tabs.find((t) => t.id === tabId);
  if (!moved || tabId === beforeId) return tabs;
  const rest = tabs.filter((t) => t.id !== tabId);
  const index = beforeId === null ? rest.length : rest.findIndex((t) => t.id === beforeId);
  if (index === -1) return tabs;
  return [...rest.slice(0, index), moved, ...rest.slice(index)];
}
