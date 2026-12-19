export { createModuleApi, registerModules, type FeatureModule, type ModuleApi } from './api';
export { ModuleApiProvider, useModuleApi } from './context';
export { createEventBus, type AppEventHandler, type AppEventMap, type AppEventName, type EventBus } from './eventBus';
export { createHostClient, type HostClient } from './hostClient';
export {
  createCommandRegistry,
  createFileOpenerRegistry,
  createPaneRegistry,
  createPanelRegistry,
  type BasePane,
  type CommandHandler,
  type CommandRegistry,
  type FileOpener,
  type FileOpenerRegistry,
  type PaneDescriptor,
  type PaneRegistry,
  type PaneRenderProps,
  type PanelDescriptor,
  type PanelRegistry,
  type PanelRenderProps,
  type TrayChipRenderProps,
} from './registries';
