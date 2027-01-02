export interface AppEventMap {
  'fs:renamed': { oldPath: string; newPath: string };
  'fs:trashed': { path: string };
  'fs:saved': { path: string };
  'fs:refresh': undefined;
  /** A message for an agent in chat mode, queued while it works. A draft is left for the user to send. */
  'chat:prompt': { paneId: string; text: string; draft?: boolean };
  /** A pane was opened or focused, so anything covering the workspace should go away. */
  'workspace:reveal': undefined;
  'pane:focused': { paneId: string; kind: string; cwd?: string };
}

export type AppEventName = keyof AppEventMap;
export type AppEventHandler<K extends AppEventName> = (payload: AppEventMap[K]) => void;

export interface EventBus {
  on<K extends AppEventName>(event: K, handler: AppEventHandler<K>): () => void;
  emit<K extends AppEventName>(
    event: K,
    ...args: AppEventMap[K] extends undefined ? [] : [payload: AppEventMap[K]]
  ): void;
}

export function createEventBus(): EventBus {
  const listeners = new Map<AppEventName, Set<(payload: unknown) => void>>();

  return {
    on(event, handler) {
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      const wrapped = handler as (payload: unknown) => void;
      set.add(wrapped);
      return () => {
        set?.delete(wrapped);
      };
    },

    emit(event, ...args) {
      const set = listeners.get(event);
      if (!set || set.size === 0) return;
      const payload = args[0];
      for (const listener of Array.from(set)) {
        try {
          listener(payload);
        } catch (err) {
          console.error(`Error in "${event}" event handler:`, err);
        }
      }
    },
  };
}
