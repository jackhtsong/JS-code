import React from 'react';
import type { FeatureModule } from '../../core';
import type { KeyAction, KeybindingsMap } from '../../keybindings';
import type { CliViewMode } from '../../types';
import { SettingsPanel } from './SettingsPanel';

export { SettingsPanel } from './SettingsPanel';

export interface SettingsPanelState {
  keybindings: KeybindingsMap;
  cliViewMode: CliViewMode;
  onUpdateCliViewMode: (mode: CliViewMode) => void;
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
        tooltip: 'Settings & keybindings',
        shortcutAction: 'toggleSettings',
        order: 30,
        render: ({ onClose }) => {
          const {
            keybindings,
            cliViewMode,
            onUpdateCliViewMode,
            onUpdateKeybinding,
            onResetKeybindings,
          } = getState();
          return (
            <SettingsPanel
              keybindings={keybindings}
              cliViewMode={cliViewMode}
              onUpdateCliViewMode={onUpdateCliViewMode}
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
