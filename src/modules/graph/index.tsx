import React from 'react';
import { Workflow, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import type { GraphSession, WorkspacePane } from '../../types';
import { basename, trimTrailingSep } from '../../paths';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { GraphPane } from './GraphPane';

export interface OpenGraphPayload {
  rootDir: string;
}

export function createGraphModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const openGraph = (payload: OpenGraphPayload) => {
    const trimmed = trimTrailingSep(payload.rootDir);
    // '/' and 'C:\\' are only folders with their separator.
    const rootDir = /^([A-Za-z]:)?$/.test(trimmed) ? payload.rootDir : trimmed;
    const existing = ws.panesRef.current.find((p) => p.kind === 'graph' && p.rootDir === rootDir);
    if (existing) {
      ws.focusExistingPane(existing.id);
      return;
    }
    ws.addPane({
      kind: 'graph',
      id: makeWorkspaceId('graph'),
      tabId: ws.activeTabIdRef.current,
      label: basename(rootDir),
      rootDir,
      minimized: false,
      createdAt: Date.now(),
    });
  };

  return {
    id: 'graph',
    register(api) {
      const unsubPane = api.panes.register<GraphSession>({
        kind: 'graph',
        layoutPreference: 'vertical',
        getWorkingDir: (pane) => pane.rootDir,
        onClose: (pane) => void api.host.graph.cancel(pane.rootDir),
        // The workspace renders every pane again when any pane changes, so this list is current.
        render: (props) => <GraphPane {...props} panes={ws.panesRef.current} />,
        renderTrayChip: ({ pane, onRestore, onClose }) => (
          <div
            className="tray-chip"
            onClick={() => onRestore(pane.id)}
            title={`Restore graph of ${pane.rootDir}`}
          >
            <Workflow size={12} style={{ color: '#7dd3fc' }} />
            <span style={{ fontWeight: 500 }}>{pane.label}</span>
            <button
              className="tray-chip-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(pane.id);
              }}
              title="Close"
            >
              <X size={11} />
            </button>
          </div>
        ),
      });
      const unsubCmd = api.commands.register<OpenGraphPayload>('graph:open', (payload) => {
        if (payload) openGraph(payload);
      });
      return () => {
        unsubCmd();
        unsubPane();
      };
    },
  };
}
