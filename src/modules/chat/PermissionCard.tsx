import React from 'react';
import type { PermissionAnswer, PermissionRequest } from '../../types';

/** Asks the user before the agent does something it has no permission for. The agent waits meanwhile. */
export const PermissionCard: React.FC<{
  request: PermissionRequest;
  /** How many other questions are waiting behind this one. */
  more: number;
  onAnswer: (answer: PermissionAnswer) => void;
}> = ({ request, more, onAnswer }) => (
  <div className="team-plan" role="group" aria-label="Permission request">
    <p className="team-plan-title">{request.title}</p>
    {request.detail && <pre className="permission-detail">{request.detail}</pre>}
    <div className="team-plan-actions">
      {more > 0 && <span className="permission-more">{more} more waiting</span>}
      <button type="button" className="secondary-btn" onClick={() => onAnswer('deny')}>
        Deny
      </button>
      {request.canRemember && (
        <button
          type="button"
          className="secondary-btn"
          title="Don't ask again in this chat for exactly this"
          onClick={() => onAnswer('chat')}
        >
          Allow in this chat
        </button>
      )}
      <button type="button" className="primary-btn" onClick={() => onAnswer('allow')}>
        Allow
      </button>
    </div>
  </div>
);
