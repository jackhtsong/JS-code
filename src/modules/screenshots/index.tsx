import React, { useSyncExternalStore } from 'react';
import { Image } from 'lucide-react';
import type { FeatureModule } from '../../core';
import { displayCliKind, type WorkspacePane } from '../../types';
import type { OpenImagePayload } from '../images';
import type { WorkspaceController } from '../workspace';
import { createScreenshotStore } from './screenshotStore';
import { ScreenshotsPanel } from './ScreenshotsPanel';
import './screenshots.css';

export function createScreenshotsModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const store = createScreenshotStore();

  const Badge: React.FC = () =>
    useSyncExternalStore(store.subscribe, store.hasUnseen) ? <span className="screenshots-badge" /> : null;

  return {
    id: 'screenshots',
    register(api) {
      const stopListening = api.host.images.onAgentImage(({ id, path }) => {
        const pane = ws.panesRef.current.find((p) => p.id === id);
        if (pane?.kind !== 'terminal') return;
        store.add(path, { label: pane.label, cliKind: displayCliKind(pane) }, Date.now());
      });
      const unregisterPanel = api.panels.register({
        id: 'screenshots',
        title: 'Screenshots',
        icon: Image,
        Badge,
        tooltip: 'See the images agents open',
        order: 7,
        render: ({ onClose }) => (
          <ScreenshotsPanel
            store={store}
            onOpenImage={(paths, index) =>
              api.commands.execute<OpenImagePayload>('image:open', { paths, index })
            }
            onClose={onClose}
          />
        ),
      });
      return () => {
        stopListening();
        unregisterPanel();
      };
    },
  };
}
