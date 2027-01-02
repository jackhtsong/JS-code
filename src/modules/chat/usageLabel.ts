import type { TurnUsage } from '../../types';

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** What the last turn used. A number the CLI did not report is never shown as zero. */
export function usageLabel(usage: TurnUsage): { text: string; title: string } {
  const { inputTokens, cachedInputTokens, outputTokens, estimated } = usage;
  if (inputTokens === undefined && outputTokens === undefined) {
    return { text: 'Tokens unavailable', title: 'The CLI did not report what the last turn used.' };
  }
  const about = estimated ? '~' : '';
  const short = (n: number | undefined) => (n === undefined ? '?' : `${about}${formatTokens(n)}`);
  const full = (n: number | undefined) => (n === undefined ? 'unknown' : n.toLocaleString('en-US'));
  return {
    text: `${short(inputTokens)} in · ${short(outputTokens)} out`,
    title: [
      `Last turn: ${full(inputTokens)} input${
        cachedInputTokens ? ` (${full(cachedInputTokens)} from cache)` : ''
      }, ${full(outputTokens)} output tokens.`,
      ...(estimated ? ['Estimated: it may include an earlier turn that was stopped.'] : []),
    ].join('\n'),
  };
}
