import type { LucideIcon } from 'lucide-react';
import type React from 'react';
import type { KeyAction, KeybindingsMap } from '../keybindings';

export interface BasePane {
  kind: string;
  id: string;
  tabId: string;
  label: string;
  minimized: boolean;
  createdAt: number;
}

export interface PaneRenderProps<TPane extends BasePane = BasePane> {
  pane: TPane;
  homeDir: string;
  keybindings: KeybindingsMap;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  /** CSS grid-area of this pane in the workspace's 2x2 grid (undefined when hidden). */
  gridArea: string | undefined;
  gridOrder: number;
  onFocus: (id: string) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

export interface TrayChipRenderProps<TPane extends BasePane = BasePane> {
  pane: TPane;
  onRestore: (id: string) => void;
  onClose: (id: string) => void;
}

export interface PaneDescriptor<TPane extends BasePane = BasePane> {
  kind: TPane['kind'];
  layoutPreference: 'horizontal' | 'vertical';
  render: (props: PaneRenderProps<TPane>) => React.ReactNode;
  renderTrayChip: (props: TrayChipRenderProps<TPane>) => React.ReactNode;
  confirmClose?: (pane: TPane) => boolean;
  onClose?: (pane: TPane) => void;
  getWorkingDir?: (pane: TPane) => string | null;
  isDirty?: (pane: TPane) => boolean;
  isRunning?: (pane: TPane) => boolean;
}

export interface FileOpener {
  id: string;
  priority: number;
  match: (filePath: string) => boolean;
  open: (filePath: string) => void;
}

export interface PanelRenderProps {
  onClose: () => void;
}

export interface PanelDescriptor {
  id: string;
  title: string;
  /** Stands for the title in the top bar. */
  icon: LucideIcon;
  /** Drawn over the icon. Decides for itself whether there is anything to show. */
  Badge?: React.ComponentType;
  tooltip?: string;
  shortcutAction?: KeyAction;
  order?: number;
  render: (props: PanelRenderProps) => React.ReactNode;
}

export type CommandHandler<TPayload = unknown, TResult = unknown> = (
  payload: TPayload
) => TResult;

export interface PaneRegistry {
  register<TPane extends BasePane>(descriptor: PaneDescriptor<TPane>): () => void;
  get(kind: string): PaneDescriptor | undefined;
  list(): PaneDescriptor[];
}

export interface FileOpenerRegistry {
  register(opener: FileOpener): () => void;
  open(filePath: string): boolean;
  list(): FileOpener[];
}

export interface PanelRegistry {
  register(descriptor: PanelDescriptor): () => void;
  get(id: string): PanelDescriptor | undefined;
  list(): PanelDescriptor[];
}

export interface CommandRegistry {
  register<TPayload = void, TResult = void>(
    id: string,
    handler: CommandHandler<TPayload, TResult>
  ): () => void;
  execute<TPayload = void, TResult = void>(id: string, payload?: TPayload): TResult | undefined;
  has(id: string): boolean;
}

export function createPaneRegistry(): PaneRegistry {
  const map = new Map<string, PaneDescriptor>();
  return {
    register(descriptor) {
      map.set(descriptor.kind, descriptor as unknown as PaneDescriptor);
      return () => {
        if (map.get(descriptor.kind) === (descriptor as unknown as PaneDescriptor)) {
          map.delete(descriptor.kind);
        }
      };
    },
    get(kind) {
      return map.get(kind);
    },
    list() {
      return Array.from(map.values());
    },
  };
}

export function createFileOpenerRegistry(): FileOpenerRegistry {
  const openers = new Map<string, FileOpener>();
  return {
    register(opener) {
      openers.set(opener.id, opener);
      return () => {
        if (openers.get(opener.id) === opener) {
          openers.delete(opener.id);
        }
      };
    },
    open(filePath) {
      const sorted = Array.from(openers.values()).sort((a, b) => b.priority - a.priority);
      for (const opener of sorted) {
        if (opener.match(filePath)) {
          opener.open(filePath);
          return true;
        }
      }
      return false;
    },
    list() {
      return Array.from(openers.values()).sort((a, b) => b.priority - a.priority);
    },
  };
}

export function createPanelRegistry(): PanelRegistry {
  const map = new Map<string, PanelDescriptor>();
  return {
    register(descriptor) {
      map.set(descriptor.id, descriptor);
      return () => {
        if (map.get(descriptor.id) === descriptor) {
          map.delete(descriptor.id);
        }
      };
    },
    get(id) {
      return map.get(id);
    },
    list() {
      return Array.from(map.values()).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    },
  };
}

export function createCommandRegistry(): CommandRegistry {
  const handlers = new Map<string, CommandHandler<unknown, unknown>>();
  return {
    register(id, handler) {
      handlers.set(id, handler as CommandHandler<unknown, unknown>);
      return () => {
        if (handlers.get(id) === (handler as CommandHandler<unknown, unknown>)) {
          handlers.delete(id);
        }
      };
    },
    execute(id, payload) {
      const handler = handlers.get(id);
      if (!handler) {
        console.warn(`Command "${id}" is not registered.`);
        return undefined;
      }
      return handler(payload) as never;
    },
    has(id) {
      return handlers.has(id);
    },
  };
}
