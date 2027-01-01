import React, { useEffect, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import type { WorkspacePane } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { AgentDiagram } from './AgentDiagram';
import { formatWait, runningAgents } from './agentStates';
import './agents.css';

const WaitTime: React.FC<{ since: number }> = ({ since }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="agents-wait">Waiting {formatWait(now - since)}</span>;
};

interface AgentsPanelProps {
  panes: WorkspacePane[];
  onOpenAgent: (id: string) => void;
  onClose: () => void;
}

export const AgentsPanel: React.FC<AgentsPanelProps> = ({ panes, onOpenAgent, onClose }) => {
  const agents = runningAgents(panes);
  return (
    <aside className="gh-panel agents-panel" aria-label="Agents">
      <div className="agents-header">
        <span>Agents</span>
        <button className="icon-btn" onClick={onClose} title="Close agents">
          <X size={13} />
        </button>
      </div>
      {agents.length > 0 ? (
        <div className="agents-list">
          {agents.map(({ session, state, label, task, step, subagents }) => {
            const askingSince = state === 'feedback' && session.chatState?.askingSince;
            return (
              <section key={session.id} className="agents-item" aria-label={session.label}>
                <div className="agents-title" title={session.cwd}>
                  <CliIcon kind={session.cliKind} size={13} />
                  <span className="agents-name">{session.label}</span>
                  {task && (
                    <span className="agents-task" title={task}>
                      {task}
                    </span>
                  )}
                  <button className="icon-btn" onClick={() => onOpenAgent(session.id)} title="Go to agent">
                    <ArrowUpRight size={13} />
                  </button>
                </div>
                {(askingSince || step) && (
                  <p className="agents-step" title={step ?? undefined}>
                    {askingSince && <WaitTime since={askingSince} />}
                    {step}
                  </p>
                )}
                {state ? (
                  <AgentDiagram current={state} label={label} subagents={subagents} />
                ) : (
                  <p className="agents-note">This agent hasn't reported what it's doing.</p>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="agents-empty">No agents open. Hover a folder in the sidebar to launch one.</div>
      )}
    </aside>
  );
};
