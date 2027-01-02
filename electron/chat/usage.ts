import type { TurnUsage } from './types';

const count = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

function usageOf(input: number | undefined, cached: number | undefined, output: number | undefined): TurnUsage | undefined {
  if (input === undefined && output === undefined) return undefined;
  return {
    ...(input !== undefined ? { inputTokens: input } : {}),
    ...(cached ? { cachedInputTokens: cached } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
  };
}

type Raw = Record<string, unknown> | null | undefined;

/** Claude reports one turn, and leaves everything it read from or wrote to the cache out of `input_tokens`. */
export function claudeUsage(raw: Raw): TurnUsage | undefined {
  const input = count(raw?.input_tokens);
  const read = count(raw?.cache_read_input_tokens) ?? 0;
  const written = count(raw?.cache_creation_input_tokens) ?? 0;
  return usageOf(input === undefined ? undefined : input + read + written, read, count(raw?.output_tokens));
}

/** agy leaves cached tokens out of `input_tokens`. Its steps report themselves, its result the whole conversation. */
export function agyUsage(raw: Raw): TurnUsage | undefined {
  const input = count(raw?.input_tokens);
  const read = count(raw?.cache_read_tokens) ?? 0;
  // A turn that failed reports zeros, whatever it used.
  if (!input && !read && !raw?.output_tokens) return undefined;
  return usageOf(input === undefined ? undefined : input + read, read, count(raw?.output_tokens));
}

/** Codex counts cached tokens in `input_tokens`, and reports the whole thread. */
export function codexUsage(raw: Raw): TurnUsage | undefined {
  return usageOf(count(raw?.input_tokens), count(raw?.cached_input_tokens), count(raw?.output_tokens));
}

export function addUsage(a: TurnUsage | undefined, b: TurnUsage): TurnUsage {
  return usageOf(
    (a?.inputTokens ?? 0) + (b.inputTokens ?? 0),
    (a?.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0),
    (a?.outputTokens ?? 0) + (b.outputTokens ?? 0)
  )!;
}

/** Turns the conversation totals some CLIs report into what the last turn used. */
export class UsageTotals {
  /** `exact` is false once a turn ended without reporting, as its tokens are in the next total. */
  private totals = new Map<string, { usage: TurnUsage; exact: boolean }>();

  /** A turn of this conversation ended without a total. */
  missed(sessionId: string): void {
    const last = this.totals.get(sessionId);
    this.totals.set(sessionId, { usage: last?.usage ?? {}, exact: false });
  }

  /** `resumed`: the conversation had turns before this one. */
  turn(sessionId: string, total: TurnUsage, resumed: boolean): TurnUsage {
    const last = this.totals.get(sessionId);
    this.totals.set(sessionId, { usage: total, exact: true });
    if (!last) return resumed ? { ...total, estimated: true } : total;
    const less = (a: number | undefined, b: number | undefined) => (a ?? 0) - (b ?? 0);
    const input = less(total.inputTokens, last.usage.inputTokens);
    const cached = less(total.cachedInputTokens, last.usage.cachedInputTokens);
    const output = less(total.outputTokens, last.usage.outputTokens);
    // The CLI started counting again.
    if (input < 0 || output < 0 || cached < 0) return { ...total, estimated: true };
    return { ...usageOf(input, cached, output), ...(last.exact ? {} : { estimated: true }) };
  }

  forget(sessionId: string): void {
    this.totals.delete(sessionId);
  }

  clear(): void {
    this.totals.clear();
  }
}
