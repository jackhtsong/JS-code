import React from 'react';
import type { FeatureModule } from '../../core';
import type { KeyAction, KeybindingsMap } from '../../keybindings';
import { SettingsPanel } from './SettingsPanel';

export { SettingsPanel } from './SettingsPanel';

export interface SettingsPanelState {
  keybindings: KeybindingsMap;
  onUpdateKeybinding: (action: KeyAction, shortcut: string) => void;
  onResetKeybindings: () => void;
}

export function createSettingsModule(getState: () => SettingsPanelState): FeatureModule {
  return {
    id: 'settings',
    register(api) {
      return api.panels.register({
        id: 'settings',
        title: 'Settings',
        tooltip: 'Customize keybindings',
        shortcutAction: 'toggleSettings',
        order: 30,
        render: ({ onClose }) => {
          const { keybindings, onUpdateKeybinding, onResetKeybindings } = getState();
          return (
            <SettingsPanel
              keybindings={keybindings}
              onUpdateKeybinding={onUpdateKeybinding}
              onResetKeybindings={onResetKeybindings}
              onClose={onClose}
            />
          );
        },
      });
    },
  };
}
