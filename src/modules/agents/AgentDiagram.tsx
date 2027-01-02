import React from 'react';
import { STATE_LABELS, type AgentActivity, type AgentState } from './agentStates';

const STATES: AgentState[] = ['idle', 'working', 'feedback'];

/** One arrow each way between two states. */
const Arrows: React.FC = () => (
  <svg className="agent-diagram-arrows" width="22" height="28" viewBox="0 0 22 28" aria-hidden="true">
    <path className="agent-diagram-edge" d="M1 9 H16 M21 19 H6" />
    <path className="agent-diagram-head" d="M14 5.5 L21 9 L14 12.5 Z M8 15.5 L1 19 L8 22.5 Z" />
  </svg>
);

interface AgentDiagramProps {
  current: AgentState;
  label: string;
  subagents: AgentActivity['subagents'];
}

export const AgentDiagram: React.FC<AgentDiagramProps> = ({ current, label, subagents }) => {
  return (
    <div className="agent-diagram" role="group" aria-label={`State diagram. Current state: ${label}`}>
      {STATES.map((state, i) => (
        <React.Fragment key={state}>
          {i > 0 && <Arrows />}
          <div
            className={`agent-diagram-state ${state}${state === current ? ' current' : ''}`}
            aria-current={state === current || undefined}
          >
            {state === current ? label : STATE_LABELS[state]}
          </div>
        </React.Fragment>
      ))}
      {subagents.length > 0 && (
        <ul className="agent-diagram-subagents" aria-label="Subagents">
          {subagents.map(({ id, name, label: work, step }) => (
            <li key={id}>
              <div className="agent-diagram-subagent" title={step ? `${name}\n${step}` : name}>
                <span>{name}</span>
                <span className="agent-diagram-subagent-step">{step ?? work}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
