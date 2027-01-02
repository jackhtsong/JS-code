import React from 'react';
import { CliIcon } from '../../components/CliIcons';
import { CLI_PRESETS, type TeamPlan } from '../../types';

/** Asks the user before an agent hands work to agents of its subfolders. */
export const PlanCard: React.FC<{ plan: TeamPlan; onAnswer: (approved: boolean) => void }> = ({ plan, onAnswer }) => {
  const added = plan.assignments.filter((a) => a.isNew).length;
  return (
    <div className="team-plan" role="group" aria-label="Plan">
      <p className="team-plan-title">
        {added > 0 ? `Start ${added} agent${added === 1 ? '' : 's'}?` : 'Send this work?'}
      </p>
      <ul>
        {plan.assignments.map((a) => (
          <li key={a.folder}>
            <span className="team-plan-folder" title={a.folder}>
              <span style={{ color: CLI_PRESETS[a.cli].accent, display: 'inline-flex' }}>
                <CliIcon kind={a.cli} size={12} />
              </span>
              {a.name}
              {!a.isNew && <span className="team-plan-open">already open</span>}
            </span>
            <span className="team-plan-task">{a.task}</span>
          </li>
        ))}
      </ul>
      <div className="team-plan-actions">
        <button type="button" className="secondary-btn" onClick={() => onAnswer(false)}>
          Not now
        </button>
        <button type="button" className="primary-btn" onClick={() => onAnswer(true)}>
          {added > 0 ? 'Start' : 'Send'}
        </button>
      </div>
    </div>
  );
};
