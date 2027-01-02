import { useEffect, useRef, useState } from 'react';
import { steadyDelay, type AgentActivity } from './agentStates';

/**
 * `next`, but without the flicker of quick tool calls. A new `phase` shows at once.
 * `quiet`: nothing is running right now, which is often just the gap between two calls.
 * `next` must survive JSON.stringify, which is how changes are noticed.
 */
export function useSteady<T>(next: T, phase: string | null, quiet: boolean): T {
  const [shown, setShown] = useState({ value: next, phase });
  const shownAt = useRef(Date.now());
  const quietSince = useRef<number | null>(null);
  // The value is a new object on every render.
  const key = JSON.stringify([phase, next]);

  useEffect(() => {
    const now = Date.now();
    if (!quiet) quietSince.current = null;
    else quietSince.current ??= now;
    if (key === JSON.stringify([shown.phase, shown.value])) return;
    const quietFor = quietSince.current === null ? null : now - quietSince.current;
    const delay = shown.phase === phase ? steadyDelay(now - shownAt.current, quietFor) : 0;
    const timer = setTimeout(() => {
      shownAt.current = Date.now();
      setShown({ value: next, phase });
    }, delay);
    return () => clearTimeout(timer);
  }, [key, quiet]);

  return shown.phase === phase ? shown.value : next;
}

export function useSteadyActivity(next: AgentActivity): AgentActivity {
  const shown = useSteady(next, next.state, !next.step && next.subagents.length === 0);
  return { ...shown, task: next.task };
}
