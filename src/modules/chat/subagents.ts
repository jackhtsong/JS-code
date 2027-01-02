import type { Subagent } from '../../types';
import type { ChatToolCall } from './ChatMessageView';

export const isSubagent = (tool: ChatToolCall) =>
  /^(agent|task|invoke_subagent|spawn_agent)$/i.test(tool.name);

/** A background subagent goes on after the call that started it has returned. */
export const isToolRunning = (tool: ChatToolCall) => tool.background ?? !tool.done;

/** What the agent itself is doing, apart from its subagents. */
export function ownStep(tools: ChatToolCall[] = []): ChatToolCall | undefined {
  return tools.filter((t) => !t.done && !t.parentToolId && !isSubagent(t)).at(-1);
}

/** The running subagents, each with its latest step and the last place it touched. */
export function runningSubagents(tools: ChatToolCall[] = []): Subagent[] {
  return tools
    .filter((t) => isSubagent(t) && !t.parentToolId && isToolRunning(t))
    .map((t) => {
      const own = tools.filter((child) => child.parentToolId === t.toolId);
      const last = own.at(-1);
      const path = own.filter((child) => child.path).at(-1)?.path ?? t.path;
      return {
        id: t.toolId,
        name: t.inputSummary && !t.inputSummary.startsWith('{') ? t.inputSummary : 'Subagent',
        step: last ? { tool: last.name, detail: last.inputSummary } : null,
        ...(path ? { path } : {}),
      };
    });
}
