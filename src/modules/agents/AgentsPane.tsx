import React, { useEffect, useState } from 'react';
import { Activity, ArrowUpRight, ChevronDown, ChevronRight, Maximize2, Minimize2, Minus, X } from 'lucide-react';
import type { PaneRenderProps } from '../../core';
import type { AgentsSession, WorkspacePane } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { AgentDiagram } from './AgentDiagram';
import { describeAgent, formatWait, isRunningAgent } from './agentStates';
import './agents.css';

const WaitTime: React.FC<{ since: number }> = ({ since }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="agent-row-wait">{formatWait(now - since)}</span>;
};

interface AgentsPaneProps extends PaneRenderProps<AgentsSession> {
  panes: WorkspacePane[];
  onOpenAgent: (id: string) => void;
}

export const AgentsPane: React.FC<AgentsPaneProps> = ({
  pane,
  panes,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  gridArea,
  gridOrder,
  onFocus,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
  onOpenAgent,
}) => {
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());

  // Panes are reordered when they are added or swapped; the boxes should stay put.
  const agents = panes
    .filter(isRunningAgent)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((session) => ({ session, ...describeAgent(session) }));

  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/jscode-pane', pane.id);
    e.dataTransfer.effectAllowed = 'move';
    onDragStartPane(pane.id);
  };

  return (
    <div
      data-pane-id={pane.id}
      className={`terminal-pane agents-pane${!isVisible ? ' hidden-pane' : ''}${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}`}
      style={{ order: gridOrder, gridArea }}
      onMouseDown={() => onFocus(pane.id)}
    >
      <div
        className="pane-header"
        draggable
        onDragStart={handleDragStart}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          <span className="pane-cli-mark">
            <Activity size={14} />
          </span>
          <span className="pane-label" style={{ cursor: 'default' }}>
            {pane.label}
          </span>
        </div>
        <div className="pane-actions">
          <button className="icon-btn" onClick={() => onMinimize(pane.id)} title="Minimize to tray">
            <Minus size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={() => onToggleMaximize(pane.id)}
            title={isMaximized ? 'Restore grid' : 'Maximize'}
          >
            {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button className="icon-btn" onClick={() => onClose(pane.id)} title="Close agents">
            <X size={13} />
          </button>
        </div>
      </div>

      {agents.length > 0 ? (
        <div className="agents-body">
          <div className="agents-list" role="group" aria-label="Agents">
            {agents.map(({ session, state, label, task, step, subagents }) => {
              const open = openIds.has(session.id);
              const Chevron = open ? ChevronDown : ChevronRight;
              const graphId = `agent-graph-${session.id}`;
              return (
                <div key={session.id}>
                  <div className="agent-row">
                    <button
                      className="agent-row-toggle"
                      aria-expanded={open}
                      aria-controls={open ? graphId : undefined}
                      onClick={() => toggleOpen(session.id)}
                      title={session.cwd}
                    >
                      <Chevron size={12} className="agent-row-chevron" />
                      <span className="agent-row-icon">
                        <CliIcon kind={session.cliKind} size={13} />
                      </span>
                      <span className="agent-row-name">{session.label}</span>
                      <span className={`agent-row-state${state === 'feedback' ? ' feedback' : ''}`}>
                        {label}
                        {state === 'feedback' && session.chatState?.askingSince && (
                          <WaitTime since={session.chatState.askingSince} />
                        )}
                      </span>
                      <span className="agent-row-work">
                        {task && <span title={task}>{task}</span>}
                        {step && <span className="agent-row-step">{step}</span>}
                      </span>
                    </button>
                    <button
                      className="icon-btn"
                      onClick={() => onOpenAgent(session.id)}
                      title="Go to agent"
                    >
                      <ArrowUpRight size={13} />
                    </button>
                  </div>
                  {open && (
                    <div id={graphId} className="agent-graph">
                      {state ? (
                        <AgentDiagram current={state} label={label} />
                      ) : (
                        <p className="agents-note">This agent hasn't reported what it's doing.</p>
                      )}
                    </div>
                  )}
                  {subagents.length > 0 && (
                    <ul className="agent-subagents" aria-label="Subagents">
                      {subagents.map((subagent) => (
                        <li key={subagent.id}>
                          <span className="agent-row-icon">
                            <CliIcon kind={session.cliKind} size={12} />
                          </span>
                          <span className="agent-subagent-name" title={subagent.name}>
                            {subagent.name}
                          </span>
                          <span className="agent-subagent-label">{subagent.label}</span>
                          <span className="agent-subagent-step">{subagent.step}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="agents-empty">No agents open. Hover a folder in the sidebar to launch one.</div>
      )}
    </div>
  );
};
