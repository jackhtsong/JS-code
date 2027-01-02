import React, { useEffect, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { useModuleApi } from '../../core';
import type { AgentRole, AgentRoles, ChatCliKind, CliModelOption } from '../../types';
import { getAgentUi } from '../chat/agents';

const ROLES: [role: AgentRole, label: string][] = [
  ['planner', 'Planner / architect'],
  ['implementer', 'Implementer'],
  ['reviewer', 'Code reviewer'],
  ['tester', 'Test / QA'],
  ['security', 'Security reviewer'],
  ['docs', 'Documentation'],
];
const CLIS: ChatCliKind[] = ['claude', 'agy', 'codex'];

interface AgentRolesMenuProps {
  roles: AgentRoles;
  onChange: (next: AgentRoles) => void;
}

/** Chooses which CLI and model the overseer uses for each kind of work. */
export const AgentRolesMenu: React.FC<AgentRolesMenuProps> = ({ roles, onChange }) => {
  const { host } = useModuleApi();
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<Partial<Record<ChatCliKind, CliModelOption[]>>>({});
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    for (const cli of CLIS) {
      host.chat
        .getModels(cli)
        .then((catalog) => setModels((prev) => ({ ...prev, [cli]: catalog.models })))
        .catch(() => {});
    }
    const onMouseDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, host]);

  return (
    <div ref={rootRef} className="overseer-cli-dropdown">
      <button
        type="button"
        className={`icon-btn${open ? ' active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label="Agent roles"
        title="Choose the CLI and model for each kind of work"
      >
        <Users size={12} />
      </button>
      {open && (
        <div className="overseer-cli-menu overseer-roles" role="dialog" aria-label="Agent roles">
          {ROLES.map(([role, label]) => {
            const { cli, model } = roles[role];
            const options = models[cli] ?? getAgentUi(cli).fallbackCatalog.models;
            return (
              <div key={role} className="overseer-role">
                <span>{label}</span>
                <select
                  value={cli}
                  aria-label={`${label} CLI`}
                  // Models belong to their CLI.
                  onChange={(e) =>
                    onChange({ ...roles, [role]: { cli: e.target.value as ChatCliKind, model: '' } })
                  }
                >
                  {CLIS.map((c) => (
                    <option key={c} value={c}>
                      {getAgentUi(c).displayName}
                    </option>
                  ))}
                </select>
                <select
                  value={model}
                  aria-label={`${label} model`}
                  onChange={(e) => onChange({ ...roles, [role]: { cli, model: e.target.value } })}
                >
                  {!options.some((o) => o.id === '') && <option value="">Default</option>}
                  {model && !options.some((o) => o.id === model) && <option value={model}>{model}</option>}
                  {options.map((o) => (
                    <option key={o.id || '__default'} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
