import { useEffect, useState } from 'react';
import { useModuleApi } from '../../core';
import type { ChatCliKind, SlashCommand } from '../../types';

/** The commands `cli` takes in `cwd`. Read again after each turn, as claude then reports its own list. */
export function useSlashCommands(cli: ChatCliKind, cwd: string, streaming: boolean): SlashCommand[] {
  const { host } = useModuleApi();
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  useEffect(() => {
    if (streaming || !cwd) return;
    let stale = false;
    host.chat
      .getCommands(cli, cwd)
      .then((next) => {
        if (!stale) setCommands(next);
      })
      .catch((err) => console.error('Failed to list commands:', err));
    return () => {
      stale = true;
    };
  }, [host, cli, cwd, streaming]);
  return commands;
}
