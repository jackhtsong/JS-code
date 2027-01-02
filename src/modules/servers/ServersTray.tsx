import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { DevServerInfo } from '../../types';

export interface ServersTrayProps {
  servers: DevServerInfo[];
  logsById: Record<string, string>;
  onLoadLogs: (id: string) => void;
  onOpenUrl: (url: string) => void;
  onRestart: (id: string) => void;
  onStop: (id: string) => void;
  /** Ends the server and takes it off the list. */
  onRemove: (id: string) => void;
  onRedetect: (server: DevServerInfo) => void;
}

function formatDisplayUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

export const ServersTray: React.FC<ServersTrayProps> = ({
  servers,
  logsById,
  onLoadLogs,
  onOpenUrl,
  onRestart,
  onStop,
  onRemove,
  onRedetect,
}) => {
  const [open, setOpen] = useState(false);
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const logPreRef = useRef<HTMLPreElement | null>(null);

  // Otherwise the next server to start would open the list by itself.
  const empty = servers.length === 0;
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  // Keep expanded log drawer scrolled to latest line.
  const activeLogText = expandedLogsId ? logsById[expandedLogsId] ?? '' : '';
  useEffect(() => {
    const el = logPreRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeLogText, expandedLogsId]);

  if (empty) return null;

  const hasRunning = servers.some((s) => s.status === 'running');
  const hasStarting = servers.some((s) => s.status === 'starting');
  const pillDotClass = hasRunning ? 'running' : hasStarting ? 'starting' : 'exited';

  const handleToggleLogs = (id: string) => {
    if (expandedLogsId === id) {
      setExpandedLogsId(null);
    } else {
      setExpandedLogsId(id);
      onLoadLogs(id);
    }
  };

  return (
    <div ref={containerRef} className="servers-tray">
      {open && (
        <div className="servers-popover" role="dialog" aria-label="Dev Servers">
          <div className="servers-list">
            {servers.map((server) => {
              const logsOpen = expandedLogsId === server.id;
              const isExitedError =
                server.status === 'exited' && server.exitCode !== null && server.exitCode !== 0;
              const dotClass = isExitedError ? 'error' : server.status;
              return (
                <div key={server.id} className="server-item">
                  <div className="server-item-main">
                    <span
                      className={`server-status-dot ${dotClass}`}
                      title={
                        server.status === 'exited' && server.exitCode !== null
                          ? `Exited (${server.exitCode})`
                          : server.status
                      }
                    />
                    <div className="server-item-info">
                      <div className="server-item-top">
                        <span className="server-item-label" title={server.projectRoot}>
                          {server.label}
                        </span>
                        {server.url && (
                          <button
                            type="button"
                            className="server-url-link"
                            onClick={() => onOpenUrl(server.url!)}
                            title={`Open ${server.url}`}
                          >
                            {formatDisplayUrl(server.url)}
                          </button>
                        )}
                      </div>
                      <div className="server-item-cmd" title={server.command}>
                        {server.command}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onRemove(server.id)}
                      title={server.status === 'exited' ? 'Remove from list' : 'Stop and remove from list'}
                      aria-label={`Remove ${server.label}`}
                    >
                      <X size={13} />
                    </button>
                  </div>

                  <div className="server-item-actions">
                    <button
                      type="button"
                      className={`text-btn${logsOpen ? ' active' : ''}`}
                      aria-expanded={logsOpen}
                      onClick={() => handleToggleLogs(server.id)}
                    >
                      Logs
                    </button>
                    <button type="button" className="text-btn" onClick={() => onRestart(server.id)}>
                      {server.status === 'exited' ? 'Start' : 'Restart'}
                    </button>
                    {server.status !== 'exited' && (
                      <button type="button" className="text-btn" onClick={() => onStop(server.id)}>
                        Stop
                      </button>
                    )}
                    <button
                      type="button"
                      className="text-btn server-find-command"
                      onClick={() => {
                        setOpen(false);
                        onRedetect(server);
                      }}
                      title="Stop this server and ask the Overseer to find the right command"
                    >
                      Find command again
                    </button>
                  </div>

                  {logsOpen && (
                    <pre ref={logPreRef} className="server-log-drawer">
                      {logsById[server.id] || 'Waiting for output...'}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <button
        type="button"
        className={`servers-pill${open ? ' active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title="Dev servers"
      >
        <span className={`server-status-dot ${pillDotClass}`} />
        <span>{servers.length === 1 ? '1 server' : `${servers.length} servers`}</span>
      </button>
    </div>
  );
};
