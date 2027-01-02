/**
 * The message without the instructions JS Code puts in front: roles (electron/mcp/agentRoles.ts), and
 * the tasks and reports agents send each other (electron/mcp/team.ts).
 */
export function withoutRole(text: string): string {
  return text.replace(/^<(role|task|report)( id="\w+")?>\n[\s\S]*?\n<\/\1>\n\n/, '');
}
