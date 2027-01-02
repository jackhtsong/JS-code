/** Apart from the green, yellow and red of Git changes, which share the sidebar. */
export const AGENT_COLORS = ['#e28b6a', '#4b9bfe', '#c792ea', '#2dd4bf', '#f472b6', '#818cf8', '#67e8f9', '#d6b98c'];

/** The next color after `last` that no open agent has, or simply the next one when all are taken. */
export function nextAgentColor(last: string | undefined, used: (string | undefined)[]): string {
  const start = last ? AGENT_COLORS.indexOf(last) + 1 : 0;
  const order = AGENT_COLORS.map((_, i) => AGENT_COLORS[(start + i) % AGENT_COLORS.length]);
  return order.find((color) => !used.includes(color)) ?? order[0];
}
