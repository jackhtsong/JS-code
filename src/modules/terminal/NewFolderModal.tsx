import React, { useState, useEffect } from 'react';
import { Ellipsis } from 'lucide-react';
import { useModuleApi } from '../../core';
import { CLI_PRESETS, CliKind } from '../../types';
import { CliIcon } from '../../components/CliIcons';

interface NewFolderModalProps {
  isOpen: boolean;
  defaultParentDir: string;
  pinnedRoots: string[];
  defaultCliKind: CliKind;
  onClose: () => void;
  onSubmit: (opts: {
    parentDir: string;
    folderName: string;
    repoUrl: string;
    cliKind: CliKind;
    customCommand: string;
  }) => Promise<void>;
}

const CLI_CHOICES: { kind: CliKind; label: string }[] = [
  { kind: 'agy', label: 'agy' },
  { kind: 'claude', label: 'claude' },
  { kind: 'codex', label: 'codex' },
  { kind: 'shell', label: 'zsh' },
  { kind: 'custom', label: 'custom' },
];

export const NewFolderModal: React.FC<NewFolderModalProps> = ({
  isOpen,
  defaultParentDir,
  pinnedRoots,
  defaultCliKind,
  onClose,
  onSubmit,
}) => {
  const { host } = useModuleApi();
  const [parentDir, setParentDir] = useState(defaultParentDir);
  const [folderName, setFolderName] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [cliKind, setCliKind] = useState<CliKind>(defaultCliKind);
  const [customCommand, setCustomCommand] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setParentDir(defaultParentDir || pinnedRoots[0] || '');
      setFolderName('');
      setRepoUrl('');
      setCliKind(defaultCliKind);
      setCustomCommand('');
      setError(null);
      setSubmitting(false);
    }
  }, [isOpen, defaultParentDir, pinnedRoots, defaultCliKind]);

  if (!isOpen) return null;

  const cloning = repoUrl.trim() !== '';

  const handleCancel = () => {
    if (submitting && cloning) host.git.cancelClone();
    else onClose();
  };

  const handleBrowseParent = async () => {
    const picked = await host.fs.pickDirectory();
    if (picked) setParentDir(picked);
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!parentDir.trim()) {
      setError('Pick a parent directory.');
      return;
    }
    if (!cloning && !folderName.trim()) {
      setError('Enter a folder name or a repo URL.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        parentDir: parentDir.trim(),
        folderName: folderName.trim(),
        repoUrl: repoUrl.trim(),
        cliKind,
        customCommand: customCommand.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create folder');
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={submitting ? undefined : onClose}>
      <form
        className="modal-card"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={handleFormSubmit}
      >
        <h3 className="modal-title">Launch</h3>

        <div className="modal-field">
          <label>Parent Directory</label>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="modal-input mono"
              value={parentDir}
              onChange={(e) => setParentDir(e.target.value)}
              placeholder="/path/to/parent"
            />
            <button
              type="button"
              className="secondary-btn"
              style={{ height: 32 }}
              onClick={handleBrowseParent}
            >
              Browse
            </button>
          </div>
        </div>

        <div className="modal-field">
          <label>Folder Name</label>
          <input
            className="modal-input"
            autoFocus
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            placeholder={cloning ? 'Same as the repo' : 'my-project'}
          />
        </div>

        <div className="modal-field">
          <label>Clone Repo (optional)</label>
          <input
            className="modal-input mono"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            disabled={submitting}
            placeholder="owner/repo or git URL"
          />
        </div>

        <div className="modal-field">
          <label>CLI</label>
          <div className="cli-choice-grid">
            {CLI_CHOICES.map((choice) => {
              const preset = CLI_PRESETS[choice.kind];
              const selected = cliKind === choice.kind;
              return (
                <button
                  key={choice.kind}
                  type="button"
                  className={`cli-choice-btn${selected ? ' selected' : ''}`}
                  onClick={() => setCliKind(choice.kind)}
                >
                  <span style={{ color: preset.accent, display: 'inline-flex' }}>
                    {choice.kind === 'custom' ? (
                      <Ellipsis size={14} />
                    ) : (
                      <CliIcon kind={choice.kind} size={14} />
                    )}
                  </span>
                  <span>{choice.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {cliKind === 'custom' && (
          <div className="modal-field">
            <label>Command (leave blank for zsh)</label>
            <input
              className="modal-input mono"
              value={customCommand}
              onChange={(e) => setCustomCommand(e.target.value)}
              placeholder="e.g. gemini, opencode, npm run dev"
            />
          </div>
        )}

        {error && <p className="modal-error">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={handleCancel}>
            Cancel
          </button>
          <button type="submit" className="primary-btn" disabled={submitting}>
            {cloning
              ? submitting ? 'Cloning...' : 'Clone & Launch'
              : submitting ? 'Creating...' : 'Create & Launch'}
          </button>
        </div>
      </form>
    </div>
  );
};
