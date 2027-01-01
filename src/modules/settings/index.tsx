import { Settings } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { KeyAction, KeybindingsMap } from '../../keybindings';
import type { CliViewMode } from '../../types';
import { SettingsPanel } from './SettingsPanel';

export { SettingsPanel } from './SettingsPanel';

export interface SettingsPanelState {
  keybindings: KeybindingsMap;
  cliViewMode: CliViewMode;
  optionAsMeta: boolean;
  uiBgColor: string;
  uiFrost: number;
  chatFrost: number;
  workspaceBgImage?: string;
  onUpdateCliViewMode: (mode: CliViewMode) => void;
  onUpdateOptionAsMeta: (on: boolean) => void;
  onUpdateUiBgColor: (color: string) => void;
  onCommitUiBgColor: (color: string) => void;
  onUpdateUiFrost: (frost: number) => void;
  onCommitUiFrost: (frost: number) => void;
  onUpdateChatFrost: (frost: number) => void;
  onCommitChatFrost: (frost: number) => void;
  onPickWallpaper: () => void;
  onClearWallpaper: () => void;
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
        icon: Settings,
        tooltip: 'Settings & keybindings',
        shortcutAction: 'toggleSettings',
        order: 30,
        render: ({ onClose }) => {
          const {
            keybindings,
            cliViewMode,
            optionAsMeta,
            uiBgColor,
            uiFrost,
            chatFrost,
            workspaceBgImage,
            onUpdateCliViewMode,
            onUpdateOptionAsMeta,
            onUpdateUiBgColor,
            onCommitUiBgColor,
            onUpdateUiFrost,
            onCommitUiFrost,
            onUpdateChatFrost,
            onCommitChatFrost,
            onPickWallpaper,
            onClearWallpaper,
            onUpdateKeybinding,
            onResetKeybindings,
          } = getState();
          return (
            <SettingsPanel
              keybindings={keybindings}
              cliViewMode={cliViewMode}
              optionAsMeta={optionAsMeta}
              uiBgColor={uiBgColor}
              uiFrost={uiFrost}
              chatFrost={chatFrost}
              workspaceBgImage={workspaceBgImage}
              onUpdateCliViewMode={onUpdateCliViewMode}
              onUpdateOptionAsMeta={onUpdateOptionAsMeta}
              onUpdateUiBgColor={onUpdateUiBgColor}
              onCommitUiBgColor={onCommitUiBgColor}
              onUpdateUiFrost={onUpdateUiFrost}
              onCommitUiFrost={onCommitUiFrost}
              onUpdateChatFrost={onUpdateChatFrost}
              onCommitChatFrost={onCommitChatFrost}
              onPickWallpaper={onPickWallpaper}
              onClearWallpaper={onClearWallpaper}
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
