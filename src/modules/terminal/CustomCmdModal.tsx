import React, { useState, useEffect } from 'react';
import { basename } from '../../paths';

interface CustomCmdModalProps {
  isOpen: boolean;
  targetDir: string;
  onClose: () => void;
  onSubmit: (opts: { cwd: string; command: string; label?: string }) => void;
}

export const CustomCmdModal: React.FC<CustomCmdModalProps> = ({
  isOpen,
  targetDir,
  onClose,
  onSubmit,
}) => {
  const [command, setCommand] = useState('');
  const [label, setLabel] = useState('');

  useEffect(() => {
    if (isOpen) {
      setCommand('');
      setLabel('');
    }
  }, [isOpen, targetDir]);

  if (!isOpen) return null;

  const folderName = basename(targetDir);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit({
      cwd: targetDir,
      command: command.trim(),
      label: label.trim() || undefined,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="modal-card"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <h3 className="modal-title">Run Custom Command</h3>

        <div className="modal-field">
          <label>Directory</label>
          <div
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 12,
              color: 'var(--text-secondary)',
              background: 'rgba(255, 255, 255, 0.06)',
              padding: '7px 10px',
              borderRadius: 12,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={targetDir}
          >
            {targetDir}
          </div>
        </div>

        <div className="modal-field">
          <label>Command (leave blank for plain shell)</label>
          <input
            className="modal-input mono"
            autoFocus
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="e.g. gemini, opencode, npm run dev"
          />
        </div>

        <div className="modal-field">
          <label>Terminal Label (optional)</label>
          <input
            className="modal-input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={folderName}
          />
        </div>

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-btn">
            Launch
          </button>
        </div>
      </form>
    </div>
  );
};
