import { Plug } from 'lucide-react';
import type { FeatureModule } from '../../core';
import { PluginsPanel } from './PluginsPanel';

export { PluginsPanel } from './PluginsPanel';

export function createPluginsModule(): FeatureModule {
  return {
    id: 'plugins',
    register(api) {
      return api.panels.register({
        id: 'plugins',
        title: 'Plugins',
        icon: Plug,
        tooltip: 'Plugins and skills shared with agy, claude and codex',
        shortcutAction: 'togglePlugins',
        order: 10,
        render: ({ onClose }) => <PluginsPanel onClose={onClose} />,
      });
    },
  };
}
