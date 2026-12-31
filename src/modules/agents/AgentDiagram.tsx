import React, { useId } from 'react';
import { STATE_LABELS, type AgentState } from './agentStates';

const BOX = { width: 92, height: 28 };
const CENTER_Y = 15;

const STATES: [state: AgentState, x: number][] = [
  ['idle', 47],
  ['working', 187],
  ['feedback', 327],
];

const ARROWS = ['M93 10 H139', 'M141 20 H95', 'M233 10 H279', 'M281 20 H235'];

export const AgentDiagram: React.FC<{ current: AgentState; label: string }> = ({ current, label }) => {
  const arrowId = useId();
  return (
    <svg
      className="agent-diagram"
      viewBox="0 0 374 30"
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
  );
};
