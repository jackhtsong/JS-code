import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  RefreshCw,
  FolderOpen,
  Plus,
  Trash2,
  ExternalLink,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { PanelCloseButton } from '../../components/PanelCloseButton';
import {
  AgentTarget,
  CLI_PRESETS,
  LinkStatus,
  PluginItem,
  PluginSkill,
  PluginsPayload,
} from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { useScrollHover } from '../../hooks/useScrollHover';

interface PluginsPanelProps {
  onClose: () => void;
}

const TARGETS: AgentTarget[] = ['agy', 'claude', 'codex'];

type PluginTargetState = 'all' | 'some' | 'none';

function pluginTargetState(plugin: PluginItem, target: AgentTarget): {
  state: PluginTargetState;
  linked: number;
  conflicts: number;
  total: number;
} {
  const total = plugin.skills.length;
  const linked = plugin.skills.filter((s) => s.targets[target] === 'linked').length;
  const conflicts = plugin.skills.filter((s) => s.targets[target] === 'conflict').length;
  const linkable = total - conflicts;
  const state: PluginTargetState =
    linked === 0 ? 'none' : linked >= linkable ? 'all' : 'some';
  return { state, linked, conflicts, total };
}

function errorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  // Electron prefixes IPC errors with "Error invoking remote method '...': Error: ".
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export const PluginsPanel: React.FC<PluginsPanelProps> = ({ onClose }) => {
  const { host } = useModuleApi();
  const [data, setData] = useState<PluginsPayload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useScrollHover(bodyRef, '.gh-item-card');

  const [url, setUrl] = useState('');
  const [addError, setAddError] = useState<string | null>(null);

  const [creatingSkill, setCreatingSkill] = useState(false);
  const [skillName, setSkillName] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillError, setSkillError] = useState<string | null>(null);

  const run = useCallback(
    async (label: string, fn: () => Promise<PluginsPayload>): Promise<boolean> => {
      setBusy(label);
      try {
        setData(await fn());
        return true;
      } catch (err) {
        window.alert(errorMessage(err, 'Something went wrong'));
        return false;
      } finally {
        setBusy(null);
      }
    },
    []
  );

  const load = useCallback(() => run('Loading…', () => host.plugins.list()), [host, run]);

  useEffect(() => {
    load();
  }, [load]);

  const install = async (source: string) => {
    setAddError(null);
    setBusy('Installing…');
    try {
      setData(await host.plugins.install(source));
      setUrl('');
    } catch (err) {
      setAddError(errorMessage(err, 'Install failed'));
    } finally {
      setBusy(null);
    }
  };

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) {
      setAddError('Paste a GitHub repo link.');
      return;
    }
    install(url.trim());
  };

  const handleRemove = (plugin: PluginItem) => {
    if (
      !window.confirm(
        `Remove the plugin "${plugin.name}"?\n\nIts ${plugin.skills.length} skills will be unlinked from agy, claude and codex, and its folder moved to the Trash.`
      )
    ) {
      return;
    }
    run('Removing…', () => host.plugins.remove(plugin.id));
  };

  const handlePluginTarget = (plugin: PluginItem, target: AgentTarget) => {
    const { state } = pluginTargetState(plugin, target);
    run('Linking…', () => host.plugins.setTarget(plugin.id, target, state !== 'all'));
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skillName.trim()) {
      setSkillError('Enter a skill name.');
      return;
    }
    setSkillError(null);
    try {
      const { payload, skillMdPath } = await host.plugins.createSkill({
        name: skillName.trim(),
        description: skillDesc.trim(),
      });
      setData(payload);
      setSkillName('');
      setSkillDesc('');
      setCreatingSkill(false);
      setExpanded((prev) => ({ ...prev, local: true }));
      host.fs.openExternal(skillMdPath);
    } catch (err) {
      setSkillError(errorMessage(err, 'Failed to create skill'));
    }
  };

  const handleDeleteSkill = (skill: PluginSkill) => {
    if (
      !window.confirm(
        `Delete the skill "${skill.name}"?\n\nIt will be unlinked from agy, claude and codex, and its folder moved to the Trash.`
      )
    ) {
      return;
    }
    run('Deleting…', () => host.plugins.deleteSkill(skill.slug));
  };

  const skillTargetTitle = (target: AgentTarget, status: LinkStatus) => {
    if (status === 'linked') return `Linked to ${target} (click to unlink)`;
    if (status === 'conflict') return `${target} already has a different skill with this name`;
    return `Not linked to ${target} (click to link)`;
  };

  const renderTargetButton = (
    target: AgentTarget,
    opts: { linked: boolean; partial?: boolean; conflict?: boolean; title: string; onClick: () => void; label?: string }
  ) => {
    const preset = CLI_PRESETS[target];
    const active = opts.linked || opts.partial;
    return (
      <button
        key={target}
        className={`skill-target-btn${opts.linked ? ' linked' : ''}${opts.partial ? ' partial' : ''}${
          opts.conflict ? ' conflict' : ''
        }`}
        style={active ? { color: preset.accent, background: preset.subtleBg } : undefined}
        onClick={opts.conflict ? undefined : opts.onClick}
        disabled={!!busy}
        title={opts.title}
      >
        <CliIcon kind={target} size={11} />
        <span>{opts.label ?? target}</span>
      </button>
    );
  };

  return (
    <aside className="gh-panel">
      <div className="gh-header">
        <div className="gh-header-top">
          <div className="gh-header-actions">
            <button className="icon-btn" onClick={load} title="Refresh" disabled={!!busy}>
              <RefreshCw size={13} className={busy ? 'spin' : undefined} />
            </button>
            <PanelCloseButton onClose={onClose} title="Close Plugins panel" />
          </div>
          <span className="gh-repo-name" style={{ cursor: 'default' }}>
            Plugins
          </span>
        </div>

        <div className="skills-subbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}>
            <span
              className="skills-path"
              onClick={() => data?.rootDir && host.fs.revealInFinder(data.rootDir)}
              title="Plugins live in ~/.js-code/plugins, your own skills in ~/.js-code/skills"
            >
              {busy ?? '~/.js-code'}
            </span>
            {data?.rootDir && (
              <button
                className="icon-btn"
                onClick={() => host.fs.revealInFinder(data.rootDir)}
                title={`Reveal ${data.rootDir} in Finder`}
              >
                <FolderOpen size={12} />
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className="text-btn"
              style={{ height: 22, fontSize: 12 }}
              disabled={!!busy}
              onClick={() => run('Syncing…', () => host.plugins.syncAll())}
              title="Link every skill of every plugin to agy, claude and codex"
            >
              Sync All Agents
            </button>
          </div>
        </div>

        <form className="plugin-add-form" onSubmit={handleAddSubmit}>
          <input
            className="modal-input"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setAddError(null);
            }}
            placeholder="GitHub repo link, e.g. github.com/owner/repo/tree/main/plugin"
            disabled={!!busy}
          />
          <button type="submit" className="primary-btn" disabled={!!busy || !url.trim()}>
            {busy === 'Installing…' ? 'Installing…' : 'Install'}
          </button>
        </form>
        {addError && <p className="modal-error">{addError}</p>}
      </div>

      <div ref={bodyRef} className="gh-body">
        {data?.plugins.map((plugin) => {
          const isOpen = !!expanded[plugin.id];
          return (
            <div key={plugin.id} className="gh-item-card" style={{ cursor: 'default' }}>
              <div className="gh-item-top">
                <span
                  className="gh-item-title plugin-title"
                  onClick={() => setExpanded((prev) => ({ ...prev, [plugin.id]: !isOpen }))}
                  title={isOpen ? 'Hide skills' : 'Show skills'}
                >
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {plugin.name}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                  {plugin.local && (
                    <button
                      className="icon-btn"
                      onClick={() => setCreatingSkill((prev) => !prev)}
                      title="New local skill"
                    >
                      <Plus size={12} />
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    onClick={() => host.fs.revealInFinder(plugin.rootDir)}
                    title="Reveal in Finder"
                  >
                    <FolderOpen size={12} />
                  </button>
                  {!plugin.local && (
                    <>
                      <button
                        className="icon-btn"
                        disabled={!!busy}
                        onClick={() => run('Updating…', () => host.plugins.update(plugin.id))}
                        title="Update from git"
                      >
                        <RefreshCw size={12} />
                      </button>
                      <button
                        className="icon-btn"
                        disabled={!!busy}
                        onClick={() => handleRemove(plugin)}
                        title="Remove plugin and unlink its skills"
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {plugin.description && <div className="skill-desc plugin-desc">{plugin.description}</div>}
              <div className="plugin-meta">
                {plugin.skills.length} skill{plugin.skills.length === 1 ? '' : 's'}
                {plugin.version ? ` · v${plugin.version}` : ''}
                {plugin.source ? (
                  <>
                    {' · '}
                    <span
                      className="plugin-source"
                      onClick={() => plugin.source && host.url.openExternal(plugin.source)}
                      title={plugin.source}
                    >
                      source
                    </span>
                  </>
                ) : null}
              </div>

              {plugin.skills.length > 0 && (
                <div className="skill-targets-row">
                  {TARGETS.map((target) => {
                    const { state, linked, conflicts, total } = pluginTargetState(plugin, target);
                    const conflictNote = conflicts ? `, ${conflicts} name clash${conflicts === 1 ? '' : 'es'}` : '';
                    return renderTargetButton(target, {
                      linked: state === 'all',
                      partial: state === 'some',
                      label: state === 'some' ? `${target} ${linked}/${total}` : target,
                      title:
                        state === 'all'
                          ? `All skills linked to ${target}${conflictNote} (click to unlink all)`
                          : `${linked}/${total} skills linked to ${target}${conflictNote} (click to link all)`,
                      onClick: () => handlePluginTarget(plugin, target),
                    });
                  })}
                </div>
              )}

              {plugin.local && creatingSkill && (
                <form className="skill-create-form" onSubmit={handleCreateSkill}>
                  <input
                    className="modal-input"
                    autoFocus
                    value={skillName}
                    onChange={(e) => setSkillName(e.target.value)}
                    placeholder="Skill name (e.g. pr-review)"
                  />
                  <input
                    className="modal-input"
                    value={skillDesc}
                    onChange={(e) => setSkillDesc(e.target.value)}
                    placeholder="Short description (optional)"
                  />
                  {skillError && <p className="modal-error">{skillError}</p>}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => {
                        setCreatingSkill(false);
                        setSkillError(null);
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

              {isOpen && (
                <div className="plugin-skill-list">
                  {plugin.skills.length === 0 && (
                    <div className="plugin-meta">
                      {plugin.local ? (
                        <>
                          No skills yet. Click <strong>+</strong> to create one.
                        </>
                      ) : (
                        'No skills found.'
                      )}
                    </div>
                  )}
                  {plugin.skills.map((skill) => (
                    <div key={skill.slug} className="plugin-skill-row">
                      <div className="gh-item-top">
                        <span
                          className="plugin-skill-name"
                          onClick={() => host.fs.openExternal(skill.skillMdPath)}
                          title={skill.description || 'Open SKILL.md'}
                        >
                          {skill.name}
                        </span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                          <button
                            className="icon-btn"
                            onClick={() => host.fs.openExternal(skill.skillMdPath)}
                            title="Open SKILL.md"
                          >
                            <ExternalLink size={11} />
                          </button>
                          {plugin.local && (
                            <button
                              className="icon-btn"
                              onClick={() => handleDeleteSkill(skill)}
                              title="Delete skill and unlink from agents"
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="skill-targets-row">
                        {TARGETS.map((target) => {
                          const status = skill.targets[target];
                          return renderTargetButton(target, {
                            linked: status === 'linked',
                            conflict: status === 'conflict',
                            title: skillTargetTitle(target, status),
                            onClick: () =>
                              run('Linking…', () => host.plugins.toggleSkill(plugin.id, skill.slug, target)),
                          });
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
};
