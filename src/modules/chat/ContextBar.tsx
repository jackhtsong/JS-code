import React from 'react';
import type { ContextUse } from '../../types';
import { contextLabel } from './contextLabel';

const NEARLY_FULL = 80;

/** How full the agent's context window is. */
export const ContextBar: React.FC<{ context?: ContextUse }> = ({ context }) => {
  const { percent, text } = contextLabel(context);
  return (
    <div className="chat-context">
      <span>Context</span>
      <div
        className="chat-context-track"
        role="progressbar"
        aria-label="Context window"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        aria-valuetext={text}
      >
        <div
          className={`chat-context-fill${percent !== null && percent >= NEARLY_FULL ? ' nearly-full' : ''}`}
          style={{ width: `${percent ?? 0}%` }}
        />
      </div>
      <span>{text}</span>
    </div>
  );
};
