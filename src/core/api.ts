import { createEventBus, type EventBus } from './eventBus';
import {
  createCommandRegistry,
  createFileOpenerRegistry,
  createPaneRegistry,
  createPanelRegistry,
  type CommandRegistry,
  type FileOpenerRegistry,
  type PaneRegistry,
  type PanelRegistry,
} from './registries';
import { createHostClient, type HostClient } from './hostClient';
import type { JsCodeApi } from '../types';

export interface ModuleApi {
  readonly host: HostClient;
  readonly events: EventBus;
  readonly panes: PaneRegistry;
  readonly files: FileOpenerRegistry;
  readonly panels: PanelRegistry;
  readonly commands: CommandRegistry;
}

export interface FeatureModule {
  id: string;
  register: (api: ModuleApi) => void | (() => void);
}

export function createModuleApi(bridge?: JsCodeApi): ModuleApi {
  return {
    host: createHostClient(bridge),
    events: createEventBus(),
    panes: createPaneRegistry(),
    files: createFileOpenerRegistry(),
    panels: createPanelRegistry(),
    commands: createCommandRegistry(),
  };
}

export function registerModules(api: ModuleApi, modules: FeatureModule[]): () => void {
  const cleanups: (() => void)[] = [];
  for (const mod of modules) {
    const cleanup = mod.register(api);
    if (typeof cleanup === 'function') {
      cleanups.push(cleanup);
    }
  }
  return () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      cleanups[i]();
    }
  };
}
