import { useCallback, useEffect, useState } from 'react';
import { useModuleApi } from '../../core';
import type { DevServerInfo, DevServerStartOptions } from '../../types';

const MAX_LOG_CHARS = 32_000;

function appendLog(existing: string | undefined, chunk: string): string {
  const combined = (existing ?? '') + chunk;
  if (combined.length <= MAX_LOG_CHARS) return combined;
  return combined.slice(combined.length - MAX_LOG_CHARS);
}

export function useDevServers() {
  const { host } = useModuleApi();
  const [servers, setServers] = useState<DevServerInfo[]>([]);
  const [logsById, setLogsById] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    host.devServers
      .list()
      .then((list) => {
        if (active && Array.isArray(list)) setServers(list);
      })
      .catch(() => {});

    const unsubUpdate = host.devServers.onUpdate((next) => {
      setServers(next);
    });

    const unsubLog = host.devServers.onLog(({ id, chunk }) => {
      setLogsById((prev) => ({
        ...prev,
        [id]: appendLog(prev[id], chunk),
      }));
    });

    return () => {
      active = false;
      unsubUpdate();
      unsubLog();
    };
  }, [host]);

  const loadLogs = useCallback(
    async (id: string) => {
      try {
        const text = await host.devServers.getLogs(id, 200);
        setLogsById((prev) => ({
          ...prev,
          [id]: text.length > MAX_LOG_CHARS ? text.slice(text.length - MAX_LOG_CHARS) : text,
        }));
      } catch {
        // Ignore transient log read failures
      }
    },
    [host]
  );

  const start = useCallback(
    (opts: DevServerStartOptions) => host.devServers.start(opts),
    [host]
  );

  const stop = useCallback((id: string) => host.devServers.stop(id), [host]);

  const remove = useCallback((id: string) => host.devServers.remove(id), [host]);

  const restart = useCallback((id: string) => host.devServers.restart(id), [host]);

  const openUrl = useCallback((url: string) => host.devServers.openUrl(url), [host]);

  return {
    servers,
    logsById,
    loadLogs,
    start,
    stop,
    remove,
    restart,
    openUrl,
  };
}
