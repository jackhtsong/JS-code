import React, { useId } from 'react';
import { STATE_LABELS, type AgentActivity, type AgentState } from './agentStates';

const BOX = { width: 88, height: 28 };
const CENTER_Y = 15;

const STATES: [state: AgentState, x: number][] = [
  ['idle', 44],
  ['working', 158],
  ['feedback', 272],
];

const ARROWS = ['M89 10 H112', 'M113 20 H90', 'M203 10 H226', 'M227 20 H204'];

interface AgentDiagramProps {
  current: AgentState;
  label: string;
  subagents: AgentActivity['subagents'];
}

export const AgentDiagram: React.FC<AgentDiagramProps> = ({ current, label, subagents }) => {
  const arrowId = useId();
  return (
    <div className="agent-diagram">
      <svg
        width="316"
        height="30"
        viewBox="0 0 316 30"
        role="img"
        aria-label={`State diagram. Current state: ${label}`}
      >
        <defs>
          <marker
            id={arrowId}
            viewBox="0 0 8 8"
            refX="6"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0 0.5 L7 4 L0 7.5 Z" />
          </marker>
        </defs>
        {ARROWS.map((path) => (
          <path key={path} className="agent-diagram-edge" d={path} markerEnd={`url(#${arrowId})`} />
        ))}
        {STATES.map(([state, x]) => (
          <g
            key={state}
            className={`agent-diagram-state ${state}${state === current ? ' current' : ''}`}
          >
            <rect x={x - BOX.width / 2} y={CENTER_Y - BOX.height / 2} {...BOX} rx={6} />
            <text x={x} y={CENTER_Y} dy="0.35em" textAnchor="middle">
              {state === current ? label : STATE_LABELS[state]}
            </text>
          </g>
        ))}
      </svg>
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
