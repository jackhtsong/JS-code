import React, { useState, useEffect, useRef } from 'react';
import { RotateCcw } from 'lucide-react';
import { PanelCloseButton } from '../../components/PanelCloseButton';
import { useScrollHover } from '../../hooks/useScrollHover';
import {
  DEFAULT_KEYBINDINGS,
  KEY_ACTIONS,
  KeyAction,
  KeybindingsMap,
  eventToShortcut,
  formatShortcut,
  IS_MAC,
} from '../../keybindings';
import type { CliViewMode } from '../../types';

export interface SettingsPanelProps {
  keybindings: KeybindingsMap;
  cliViewMode: CliViewMode;
  onUpdateCliViewMode: (mode: CliViewMode) => void;
  onUpdateKeybinding: (action: KeyAction, shortcut: string) => void;
  onResetKeybindings: () => void;
  onClose: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
  keybindings,
  cliViewMode,
  onUpdateCliViewMode,
  onUpdateKeybinding,
  onResetKeybindings,
  onClose,
}) => {
  const [recordingAction, setRecordingAction] = useState<KeyAction | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useScrollHover(bodyRef, '.settings-row');

  useEffect(() => {
    if (!recordingAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecordingAction(null);
        return;
      }
      const combo = eventToShortcut(e);
      if (combo) {
        onUpdateKeybinding(recordingAction, combo);
        setRecordingAction(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [recordingAction, onUpdateKeybinding]);

  const groups: ('Workspace' | 'Terminal & Editor')[] = ['Workspace', 'Terminal & Editor'];

  return (
    <aside className="gh-panel settings-panel">
      <div className="gh-header">
        <div className="gh-header-top">
          <div className="gh-header-actions">
            <button
              className="icon-btn"
              onClick={() => {
                setRecordingAction(null);
                onResetKeybindings();
              }}
              title="Reset all keybindings to defaults"
            >
              <RotateCcw size={13} />
            </button>
            <PanelCloseButton onClose={onClose} title="Close Settings" />
          </div>
          <span className="gh-repo-name" style={{ cursor: 'default' }}>
            Settings
          </span>
        </div>
        <div className="skills-subbar">
          <span className="skills-path" style={{ cursor: 'default' }}>
            {IS_MAC
              ? 'Click a shortcut to rebind — include ⌘, ⌃ or ⌥ (Esc to cancel)'
              : 'Click a shortcut to rebind — include Ctrl or Alt (Esc to cancel)'}
          </span>
        </div>
      </div>

      <div ref={bodyRef} className="gh-body">
        <div className="settings-group">
          <div className="settings-group-title">Interface</div>
          <div className="settings-row">
            <span className="settings-row-label">CLI View Mode</span>
            <div className="settings-segmented" role="radiogroup" aria-label="CLI View Mode">
              <button
                type="button"
                className={`settings-seg-btn${cliViewMode === 'terminal' ? ' active' : ''}`}
                onClick={() => onUpdateCliViewMode('terminal')}
              >
                Terminal
              </button>
              <button
                type="button"
                className={`settings-seg-btn${cliViewMode === 'chat' ? ' active' : ''}`}
                onClick={() => onUpdateCliViewMode('chat')}
              >
                Chat GUI
              </button>
            </div>
          </div>
        </div>

        {groups.map((group) => (
          <div key={group} className="settings-group">
            <div className="settings-group-title">{group}</div>
            {KEY_ACTIONS.filter((item) => item.group === group).map((item) => {
              const isRecording = recordingAction === item.action;
              const current = keybindings[item.action] ?? DEFAULT_KEYBINDINGS[item.action];
              return (
                <div key={item.action} className="settings-row">
                  <span className="settings-row-label">{item.label}</span>
                  <button
                    className={`keybind-btn${isRecording ? ' recording' : ''}`}
                    onClick={() => setRecordingAction(isRecording ? null : item.action)}
                    title="Click and press new key combination"
                  >
                    {isRecording ? 'Press keys...' : formatShortcut(current)}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </aside>
  );
};
