import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, FolderOpen, Plus, Trash2, ExternalLink } from 'lucide-react';
import { useModuleApi } from '../../core';
import { PanelCloseButton } from '../../components/PanelCloseButton';
import { CLI_PRESETS, LinkStatus, SkillsPayload, SkillTarget } from '../../types';
import { CliIcon } from '../../components/CliIcons';

interface SkillsPanelProps {
  onClose: () => void;
}

const TARGETS: SkillTarget[] = ['agy', 'claude', 'codex'];

export const SkillsPanel: React.FC<SkillsPanelProps> = ({ onClose }) => {
  const { host } = useModuleApi();
  const [data, setData] = useState<SkillsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await host.skills.list();
      setData(res);
    } finally {
      setLoading(false);
    }
  }, [host]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Enter a skill name.');
      return;
    }
    setError(null);
    try {
      const { payload, skillMdPath } = await host.skills.create({
        name: name.trim(),
        description: description.trim(),
      });
      setData(payload);
      setName('');
      setDescription('');
      setCreating(false);
      host.fs.openExternal(skillMdPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create skill');
    }
  };

  const handleSyncAll = async () => {
    setLoading(true);
    try {
      const res = await host.skills.syncAll();
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  const handleToggle = async (slug: string, target: SkillTarget) => {
    const res = await host.skills.toggleTarget(slug, target);
    setData(res);
  };

  const handleDelete = async (slug: string, displayName: string) => {
    if (
      !window.confirm(
        `Delete the skill "${displayName}"?\n\nIt will be unlinked from agy, claude and codex, and its folder moved to the Trash.`
      )
    ) {
      return;
    }
    try {
      const res = await host.skills.delete(slug);
      setData(res);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Failed to delete skill');
    }
  };

  const targetTitle = (target: SkillTarget, status: LinkStatus) => {
    if (status === 'linked') return `Synced to ${target} (click to unlink)`;
    if (status === 'conflict') return `${target} already has a different skill with this name`;
    return `Not linked to ${target} (click to link)`;
  };

  return (
    <aside className="gh-panel">
      <div className="gh-header">
        <div className="gh-header-top">
          <div className="gh-title-group">
            <span className="gh-repo-name" style={{ cursor: 'default' }}>
              Skills
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            {data?.rootDir && (
              <button
                className="icon-btn"
                onClick={() => host.fs.revealInFinder(data.rootDir)}
                title={`Reveal ${data.rootDir} in Finder`}
              >
                <FolderOpen size={13} />
              </button>
            )}
            <button
              className="icon-btn"
              onClick={() => setCreating((prev) => !prev)}
              title="New universal skill"
            >
              <Plus size={14} />
            </button>
            <button className="icon-btn" onClick={load} title="Refresh skills">
              <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            </button>
            <PanelCloseButton onClose={onClose} title="Close Skills panel" />
          </div>
        </div>

        <div className="skills-subbar">
          <span
            className="skills-path"
            onClick={() => data?.rootDir && host.fs.revealInFinder(data.rootDir)}
            title="Click to open ~/.js-code/skills in Finder"
          >
            ~/.js-code/skills
          </span>
          <div style={{ display: 'flex', gap: 4 }}>
            <button className="text-btn" style={{ height: 22, fontSize: 12 }} onClick={handleSyncAll}>
              Sync All
            </button>
            <button
              className="text-btn"
              style={{ height: 22, fontSize: 12, color: '#ffffff' }}
              onClick={() => setCreating((prev) => !prev)}
            >
              + New
            </button>
          </div>
        </div>

        {creating && (
          <form className="skill-create-form" onSubmit={handleCreate}>
            <input
              className="modal-input"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Skill name (e.g. pr-review)"
            />
            <input
              className="modal-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short description (optional)"
            />
            {error && <p className="modal-error">{error}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  setCreating(false);
                  setError(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="primary-btn">
                Create & Sync
              </button>
            </div>
          </form>
        )}
      </div>

      <div className="gh-body">
        {!data || data.skills.length === 0 ? (
          <div className="gh-status-msg">
            No skills in <code>~/.js-code/skills</code> yet. Click <strong>+ New</strong> to create
            one and sync it to agy, claude, and codex.
          </div>
        ) : (
          data.skills.map((skill) => (
            <div key={skill.slug} className="gh-item-card" style={{ cursor: 'default' }}>
              <div className="gh-item-top">
                <span
                  className="gh-item-title"
                  style={{ cursor: 'pointer' }}
                  onClick={() => host.fs.openExternal(skill.skillMdPath)}
                  title="Open SKILL.md"
                >
                  {skill.name}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  <button
                    className="icon-btn"
                    onClick={() => host.fs.openExternal(skill.skillMdPath)}
                    title="Open SKILL.md"
                  >
                    <ExternalLink size={12} />
                  </button>
                  <button
                    className="icon-btn"
                    onClick={() => handleDelete(skill.slug, skill.name)}
                    title="Delete skill and unlink from CLIs"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>

              {skill.description && <div className="skill-desc">{skill.description}</div>}

              <div className="skill-targets-row">
                {TARGETS.map((target) => {
                  const status = skill.targets[target];
                  const preset = CLI_PRESETS[target];
                  const isLinked = status === 'linked';
                  const isConflict = status === 'conflict';
                  return (
                    <button
                      key={target}
                      className={`skill-target-btn${isLinked ? ' linked' : ''}${
                        isConflict ? ' conflict' : ''
                      }`}
                      style={
                        isLinked
                          ? {
                              color: preset.accent,
                              background: preset.subtleBg,
                            }
                          : undefined
                      }
                      onClick={() => !isConflict && handleToggle(skill.slug, target)}
                      title={targetTitle(target, status)}
                    >
                      <CliIcon kind={target} size={11} />
                      <span>{target}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
