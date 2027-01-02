import type { SlashCommand } from '../../types';

/** What was typed after the `/` (or `$`), while the message is nothing but the start of a command. */
export function slashQuery(value: string): string | null {
  return /^[/$](\S*)$/.exec(value)?.[1] ?? null;
}

/** Commands that match, those that start with the query first. */
export function matchCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  const rank = ({ name, description }: SlashCommand) => {
    const n = name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.includes(q)) return 1;
    return q.length > 2 && description.toLowerCase().includes(q) ? 2 : 3;
  };
  return commands
    .map((command) => ({ command, rank: rank(command) }))
    .filter((c) => c.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((c) => c.command);
}

/** Puts a command in front of the message, in place of the one being typed. */
export function insertCommand(value: string, command: SlashCommand): string {
  const rest = slashQuery(value) === null ? value.trimStart() : '';
  return `${command.insert} ${rest}`;
}

/** Commands only work at the start of a message, so attached files go after them. */
export function composePrompt(text: string, attachments: string[]): string {
  const files = attachments.join('\n');
  if (!files || !text) return files || text;
  return /^[/$]\S/.test(text) ? `${text}\n\n${files}` : `${files}\n\n${text}`;
}
