/** How full an agent's context window is. */
export interface ContextUse {
  used: number;
  /** Missing until the CLI says how big the window is, which agy never does. */
  window?: number;
}

type Raw = Record<string, unknown> | null | undefined;

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** What one Claude reply read and wrote. Cached tokens are not in `input_tokens`. */
export function claudeContext(usage: Raw): number {
  return (
    count(usage?.input_tokens) +
    count(usage?.cache_read_input_tokens) +
    count(usage?.cache_creation_input_tokens) +
    count(usage?.output_tokens)
  );
}

/** What one agy step read and wrote. Cached tokens are not in `input_tokens`. */
export function agyContext(usage: Raw): number {
  return count(usage?.input_tokens) + count(usage?.cache_read_tokens) + count(usage?.output_tokens);
}

/** The window size per model, from the `modelUsage` of a Claude result. */
export function claudeWindows(modelUsage: unknown): Record<string, number> {
  if (!modelUsage || typeof modelUsage !== 'object') return {};
  return Object.fromEntries(
    Object.entries(modelUsage as Record<string, { contextWindow?: unknown } | null>).flatMap(([model, usage]) => {
      const size = count(usage?.contextWindow);
      return size ? [[model, size]] : [];
    })
  );
}

/** The last count in a Codex session file. `codex exec` itself only reports totals of the whole thread. */
export function codexContext(jsonl: string): ContextUse | undefined {
  const lines = jsonl.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('token_count')) continue;
    try {
      const { payload } = JSON.parse(lines[i]) as {
        payload?: {
          type?: string;
          info?: { last_token_usage?: { total_tokens?: unknown }; model_context_window?: unknown } | null;
        };
      };
      const used = payload?.type === 'token_count' ? count(payload.info?.last_token_usage?.total_tokens) : 0;
      if (!used) continue;
      const window = count(payload?.info?.model_context_window);
      return window ? { used, window } : { used };
    } catch {
      // A line that is still being written
    }
  }
  return undefined;
}

/** Remembers window sizes, as Claude reports them only at the end of a turn. */
export class ContextWindows {
  private sizes = new Map<string, number>();

  learn(windows: Record<string, number>): void {
    for (const [model, size] of Object.entries(windows)) this.sizes.set(model, size);
  }

  /** The names can differ by a suffix, such as `[1m]` for a bigger window. */
  of(model: string): number | undefined {
    const exact = this.sizes.get(model);
    if (exact) return exact;
    for (const [name, size] of this.sizes) if (name.startsWith(`${model}[`)) return size;
    return undefined;
  }
}
