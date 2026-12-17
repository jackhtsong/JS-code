import React from 'react';
import { X, FileCode2, FileDiff } from 'lucide-react';
import { CLI_PRESETS, WorkspacePane } from '../types';
import { CliIcon } from './CliIcons';

interface MinimizedTrayProps {
  panes: WorkspacePane[];
  onRestore: (id: string) => void;
  onClose: (id: string) => void;
}

export const MinimizedTray: React.FC<MinimizedTrayProps> = ({
  panes,
  onRestore,
  onClose,
}) => {
  if (panes.length === 0) return null;

  return (
    <div className="minimized-tray">
      <span className="tray-label">Tray</span>
      {panes.map((pane) => {
        if (pane.kind === 'editor') {
          return (
            <div
              key={pane.id}
              className="tray-chip"
              onClick={() => onRestore(pane.id)}
              title={`Restore "${pane.label}" (${pane.filePath})`}
            >
              <FileCode2 size={12} style={{ color: '#60a5fa' }} />
              <span style={{ fontWeight: 500 }}>{pane.label}</span>
              {pane.dirty && <span className="status-dot" style={{ background: '#fbbf24' }} />}
              <button
                className="tray-chip-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(pane.id);
                }}
                title="Close"
              >
                <X size={11} />
              </button>
            </div>
          );
        }

        if (pane.kind === 'diff') {
          return (
            <div
              key={pane.id}
              className="tray-chip"
              onClick={() => onRestore(pane.id)}
              title={`Restore diff "${pane.label}" (${pane.relPath})`}
            >
              <FileDiff size={12} style={{ color: '#fbbf24' }} />
              <span style={{ fontWeight: 500 }}>{pane.label}</span>
              <button
                className="tray-chip-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(pane.id);
                }}
                title="Close"
              >
                <X size={11} />
              </button>
            </div>
          );
        }

        const preset = CLI_PRESETS[pane.cliKind];
        return (
          <div
            key={pane.id}
            className="tray-chip"
            onClick={() => onRestore(pane.id)}
            title={`Restore "${pane.label}" (${pane.cwd})`}
          >
            <span style={{ color: preset.accent, display: 'inline-flex' }}>
              <CliIcon kind={pane.cliKind} size={12} />
            </span>
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
            <span className={`status-dot ${pane.status}`} />
            <button
              className="tray-chip-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(pane.id);
              }}
              title="Close"
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
