import React, { useEffect, useState } from 'react';
import type { CliKind } from '../../types';
import { CliIcon } from '../../components/CliIcons';
import { describeStep, formatWait } from '../agents/agentStates';
import { useSteady } from '../agents/useSteadyActivity';
import type { ChatToolCall } from './ChatMessageView';
import { ownStep, runningSubagents } from './subagents';

/** Says what the agent is doing for as long as it works. Mount it per turn: it counts from then. */
export const ChatWorkingRow: React.FC<{
  cliKind: CliKind;
  name: string;
  accent: string;
  tools?: ChatToolCall[];
}> = ({ cliKind, name, accent, tools = [] }) => {
  const [since] = useState(Date.now);
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const subagents = runningSubagents(tools);
  const step = ownStep(tools);
  let doing = `${name} is thinking`;
  if (step) doing = describeStep({ tool: step.name, detail: step.inputSummary });
  else if (subagents.length > 0) doing = `Waiting for ${subagents.length} subagent${subagents.length === 1 ? '' : 's'}`;
  const shown = useSteady(
    {
      doing,
      subagents: subagents.map(({ id, name: label }) => ({ id, label })),
    },
    null,
    !step && subagents.length === 0
  );

  return (
    <div className="chat-working" role="status">
      <div className="chat-working-row">
        <span className="chat-working-icon" style={{ color: accent }}>
          <CliIcon kind={cliKind} size={14} />
        </span>
        <span className="chat-working-text">{shown.doing}</span>
        <span className="chat-working-time">{formatWait(now - since)}</span>
      </div>
      {shown.subagents.map(({ id, label }) => (
        <div key={id} className="chat-working-row chat-working-subagent">
          <span className="chat-working-icon" style={{ color: accent }}>
            <CliIcon kind={cliKind} size={11} />
          </span>
          <span className="chat-working-text">{label}</span>
        </div>
      ))}
    </div>
  );
};
