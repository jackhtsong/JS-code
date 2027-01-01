import React, { useState, useEffect, useRef } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { useScrollHover } from '../../hooks/useScrollHover';
import {
  DEFAULT_KEYBINDINGS,
  KEY_ACTIONS,
  KeyAction,
  KeybindingsMap,
  eventToShortcut,
  IS_MAC,
  formatShortcut,
} from '../../keybindings';
import type { CliViewMode } from '../../types';

const DEFAULT_UI_BG = '#141416';

const UI_BG_PRESETS: { label: string; color: string }[] = [
  { label: 'Obsidian', color: '#141416' },
  { label: 'Pitch', color: '#0a0a0c' },
  { label: 'Slate', color: '#141b26' },
  { label: 'Midnight', color: '#0f1628' },
  { label: 'Forest', color: '#101d17' },
  { label: 'Plum', color: '#1c1424' },
  { label: 'Espresso', color: '#1e1712' },
  { label: 'Bordeaux', color: '#211316' },
];

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: Math.round(h * 60), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = lig - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

export interface SettingsPanelProps {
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
  onClose: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({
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
}) => {
  const [recordingAction, setRecordingAction] = useState<KeyAction | null>(null);
  const [hsl, setHsl] = useState(() => hexToHsl(uiBgColor));
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const parsed = hexToHsl(uiBgColor);
    setHsl((prev) => ({
      h: parsed.s === 0 ? prev.h : parsed.h,
      s: parsed.s,
      l: parsed.l,
    }));
  }, [uiBgColor]);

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
      <div ref={bodyRef} className="gh-body">
        <div className="settings-group">
          <div className="settings-group-title">Interface</div>
          <div className="settings-row">
            <span className="settings-row-label">CLI view mode</span>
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

          {IS_MAC && (
            <div className="settings-row">
              <span className="settings-row-label">Option key</span>
              <div className="settings-segmented" role="radiogroup" aria-label="Option key in terminals">
                <button
                  type="button"
                  className={`settings-seg-btn${optionAsMeta ? '' : ' active'}`}
                  onClick={() => onUpdateOptionAsMeta(false)}
                  title="Option types characters such as € and é"
                >
                  Characters
                </button>
                <button
                  type="button"
                  className={`settings-seg-btn${optionAsMeta ? ' active' : ''}`}
                  onClick={() => onUpdateOptionAsMeta(true)}
                  title="Option+letter is a shortcut in the shell and the agents"
                >
                  Shortcuts
                </button>
              </div>
            </div>
          )}

          <div className="settings-color-block">
            <div className="settings-color-header">
              <span className="settings-row-label">Background</span>
              <div className="settings-color-meta">
                <span
                  className="settings-color-swatch"
                  style={{ background: uiBgColor }}
                  title={uiBgColor}
                />
                <span className="settings-color-hex">{uiBgColor}</span>
                {uiBgColor.toLowerCase() !== DEFAULT_UI_BG && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => onCommitUiBgColor(DEFAULT_UI_BG)}
                    title="Reset background colour"
                  >
                    <RotateCcw size={12} />
                  </button>
                )}
              </div>
            </div>

            <div className="settings-color-presets" role="group" aria-label="Background presets">
              {UI_BG_PRESETS.map((preset) => {
                const active = uiBgColor.toLowerCase() === preset.color;
                return (
                  <button
                    key={preset.color}
                    type="button"
                    className={`settings-preset-swatch${active ? ' active' : ''}`}
                    style={{ background: preset.color }}
                    title={`${preset.label} (${preset.color})`}
                    aria-label={preset.label}
                    onClick={() => onCommitUiBgColor(preset.color)}
                  />
                );
              })}
            </div>

            <label className="settings-slider-row">
              <span className="settings-slider-label">Hue</span>
              <input
                type="range"
                className="settings-color-slider hue"
                min={0}
                max={360}
                value={hsl.h}
                onChange={(e) => {
                  const h = Number(e.target.value);
                  const s = hsl.s === 0 ? 22 : hsl.s;
                  const next = { h, s, l: hsl.l };
                  setHsl(next);
                  onUpdateUiBgColor(hslToHex(next.h, next.s, next.l));
                }}
                onMouseUp={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
                onTouchEnd={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
              />
            </label>

            <label className="settings-slider-row">
              <span className="settings-slider-label">Tint</span>
              <input
                type="range"
                className="settings-color-slider"
                min={0}
                max={60}
                value={hsl.s}
                style={{
                  background: `linear-gradient(90deg, ${hslToHex(hsl.h, 0, Math.max(hsl.l, 18))}, ${hslToHex(hsl.h, 60, Math.max(hsl.l, 28))})`,
                }}
                onChange={(e) => {
                  const s = Number(e.target.value);
                  const next = { ...hsl, s };
                  setHsl(next);
                  onUpdateUiBgColor(hslToHex(next.h, next.s, next.l));
                }}
                onMouseUp={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
                onTouchEnd={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
              />
            </label>

            <label className="settings-slider-row">
              <span className="settings-slider-label">Shade</span>
              <input
                type="range"
                className="settings-color-slider"
                min={3}
                max={26}
                value={hsl.l}
                style={{
                  background: `linear-gradient(90deg, ${hslToHex(hsl.h, hsl.s, 3)}, ${hslToHex(hsl.h, hsl.s, 26)})`,
                }}
                onChange={(e) => {
                  const l = Number(e.target.value);
                  const next = { ...hsl, l };
                  setHsl(next);
                  onUpdateUiBgColor(hslToHex(next.h, next.s, next.l));
                }}
                onMouseUp={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
                onTouchEnd={() => onCommitUiBgColor(hslToHex(hsl.h, hsl.s, hsl.l))}
              />
            </label>

            <label className="settings-slider-row">
              <span className="settings-slider-label">Frost</span>
              <input
                type="range"
                className="settings-color-slider"
                min={0}
                max={100}
                step={10}
                value={uiFrost}
                style={{
                  background: `linear-gradient(90deg, rgba(255, 255, 255, 0.08), ${uiBgColor})`,
                }}
                onChange={(e) => onUpdateUiFrost(Number(e.target.value))}
                onMouseUp={(e) => onCommitUiFrost(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => onCommitUiFrost(Number((e.target as HTMLInputElement).value))}
              />
            </label>

            <label className="settings-slider-row">
              <span className="settings-slider-label">Chat</span>
              <input
                type="range"
                className="settings-color-slider"
                min={0}
                max={100}
                step={10}
                value={chatFrost}
                style={{
                  background: `linear-gradient(90deg, rgba(255, 255, 255, 0.08), #0e0e12)`,
                }}
                onChange={(e) => onUpdateChatFrost(Number(e.target.value))}
                onMouseUp={(e) => onCommitChatFrost(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => onCommitChatFrost(Number((e.target as HTMLInputElement).value))}
              />
            </label>
          </div>

          <div className="settings-row">
            <span className="settings-row-label">Workspace image</span>
            <div className="settings-wallpaper-actions">
              {workspaceBgImage && (
                <span
                  className="settings-wallpaper-thumb"
                  style={{ backgroundImage: `url(${workspaceBgImage})` }}
                />
              )}
              <button
                type="button"
                className="secondary-btn"
                onClick={onPickWallpaper}
              >
                {workspaceBgImage ? 'Change' : 'Upload'}
              </button>
              {workspaceBgImage && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={onClearWallpaper}
                  title="Remove workspace image"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>

        {groups.map((group) => (
          <div key={group} className="settings-group">
            <div className="settings-group-header">
              <div className="settings-group-title">{group}</div>
              {group === 'Workspace' && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => {
                    setRecordingAction(null);
                    onResetKeybindings();
                  }}
                  title="Reset all keybindings to defaults"
                >
                  <RotateCcw size={12} />
                </button>
              )}
            </div>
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
