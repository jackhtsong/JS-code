import type { ContextUse } from '../../types';

function formatTokens(n: number): string {
  if (n >= 999_500) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** `percent` is null while the size of the window is unknown. */
export function contextLabel(context: ContextUse | undefined): { percent: number | null; text: string } {
  if (!context) return { percent: null, text: 'Shown after the first reply' };
  const { used, window } = context;
  if (!window) return { percent: null, text: `${formatTokens(used)} tokens` };
  const percent = Math.min(100, Math.round((used / window) * 100));
  return { percent, text: `${formatTokens(used)} of ${formatTokens(window)} · ${percent}%` };
}
