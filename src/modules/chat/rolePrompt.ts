/** The message without the role instructions the overseer puts in front. See electron/mcp/agentRoles.ts. */
export function withoutRole(text: string): string {
  return text.replace(/^<role>\n[\s\S]*?\n<\/role>\n\n/, '');
}
