import type { CliKind } from '../../types';

export interface Screenshot {
  path: string;
  /** Changes each time the path is opened, since the file may have been overwritten. */
  version: number;
  openedAt: number;
  /** Copied from the agent, whose pane may close before the panel is looked at. */
  agent: { label: string; cliKind: CliKind };
}

export interface ScreenshotStore {
  subscribe: (listener: () => void) => () => void;
  /** Newest first. */
  list: () => readonly Screenshot[];
  hasUnseen: () => boolean;
  add: (path: string, agent: Screenshot['agent'], openedAt: number) => void;
  setPanelOpen: (open: boolean) => void;
}

const MAX_SCREENSHOTS = 100;

export function createScreenshotStore(): ScreenshotStore {
  const listeners = new Set<() => void>();
  let screenshots: readonly Screenshot[] = [];
  let version = 0;
  let unseen = false;
  let panelOpen = false;
  const notify = () => listeners.forEach((listener) => listener());

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    list: () => screenshots,
    hasUnseen: () => unseen,
    add(path, agent, openedAt) {
      version += 1;
      screenshots = [
        { path, version, openedAt, agent },
        ...screenshots.filter((s) => s.path !== path),
      ].slice(0, MAX_SCREENSHOTS);
      unseen = !panelOpen;
      notify();
    },
    setPanelOpen(open) {
      panelOpen = open;
      if (open) unseen = false;
      notify();
    },
  };
}
