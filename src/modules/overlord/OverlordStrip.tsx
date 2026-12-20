import React from 'react';
import { CLI_PRESETS, type TerminalSession } from '../../types';
import { CliIcon } from '../../components/CliIcons';

interface OverlordStripProps {
  agents: TerminalSession[];
  onSelect: (id: string) => void;
}

export const OverlordStrip: React.FC<OverlordStripProps> = ({ agents, onSelect }) => (
  <div className="overlord-strip">
    <span className="overlord-strip-title">Agents</span>
    {agents.length === 0 ? (
      <span className="overlord-strip-empty">none yet</span>
    ) : (
      agents.map((agent) => (
        <button
          key={agent.id}
          className="overlord-chip"
          onClick={(e) => {
            e.stopPropagation();
            onSelect(agent.id);
          }}
          title={`${agent.label} (${agent.cwd})`}
        >
          <span style={{ color: CLI_PRESETS[agent.cliKind].accent, display: 'inline-flex' }}>
            <CliIcon kind={agent.cliKind} size={11} />
          </span>
          <span className="overlord-chip-label">{agent.label}</span>
          <span className={`status-dot ${agent.status}`} />
        </button>
      ))
    )}
  </div>
);
