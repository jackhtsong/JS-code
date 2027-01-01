import { Image, X } from 'lucide-react';
import type { FeatureModule } from '../../core';
import { isImagePath } from '../../images';
import { basename, dirname } from '../../paths';
import type { ImageSession, WorkspacePane } from '../../types';
import { makeWorkspaceId, type WorkspaceController } from '../workspace';
import { ImagePane } from './ImagePane';
import {
  clampList,
  findReusablePane,
  renameInList,
  stepList,
  trashFromList,
  type ImageList,
} from './imageList';

export interface OpenImagePayload {
  /** What the arrow keys step through. */
  paths: string[];
  index: number;
}

function withList(pane: ImageSession, list: ImageList): ImageSession {
  if (list === pane) return pane;
  return { ...pane, ...list, label: basename(list.paths[list.index]) };
}

export function createImagesModule(ws: WorkspaceController<WorkspacePane>): FeatureModule {
  const openImage = (payload: OpenImagePayload) => {
    const list = clampList(payload);
    if (!list) return;
    const tabId = ws.activeTabIdRef.current;
    // A new id remounts the pane, which reads the file again.
    const next: ImageSession = {
      kind: 'image',
      id: makeWorkspaceId('image'),
      tabId,
      label: basename(list.paths[list.index]),
      paths: list.paths,
      index: list.index,
      minimized: false,
      createdAt: Date.now(),
    };
    const reusable = findReusablePane(ws.panesRef.current, tabId, ws.focusedIdRef.current);
    if (reusable) ws.replacePane(reusable.id, next);
    else ws.addPane(next);
  };

  const stepImage = (id: string, delta: number) => {
    ws.setPanes((prev) =>
      prev.map((p) => (p.kind === 'image' && p.id === id ? withList(p, stepList(p, delta)) : p))
    );
  };

  return {
    id: 'images',
    register(api) {
      const unsubPane = api.panes.register<ImageSession>({
        kind: 'image',
        layoutPreference: 'vertical',
        getWorkingDir: (pane) => dirname(pane.paths[pane.index]),
        render: (props) => (
          <ImagePane
            session={props.pane}
            homeDir={props.homeDir}
            isVisible={props.isVisible}
            isMaximized={props.isMaximized}
            isFocused={props.isFocused}
            isSwapTarget={props.isSwapTarget}
            gridArea={props.gridArea}
            gridOrder={props.gridOrder}
            onFocus={props.onFocus}
            onStep={stepImage}
            onToggleMaximize={props.onToggleMaximize}
            onMinimize={props.onMinimize}
            onClose={props.onClose}
            onDragStartPane={props.onDragStartPane}
            onDragEndPane={props.onDragEndPane}
          />
        ),
        renderTrayChip: ({ pane, onRestore, onClose }) => (
          <div
            className="tray-chip"
            onClick={() => onRestore(pane.id)}
            title={`Restore "${pane.label}" (${pane.paths[pane.index]})`}
          >
            <Image size={12} />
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

      const unsubOpener = api.files.register({
        id: 'images:default',
        priority: 10,
        match: isImagePath,
        open: (filePath) => openImage({ paths: [filePath], index: 0 }),
      });

      const unsubCmd = api.commands.register<OpenImagePayload>('image:open', (payload) => {
        if (payload) openImage(payload);
      });

      const unsubRenamed = api.events.on('fs:renamed', ({ oldPath, newPath }) => {
        ws.setPanes((prev) =>
          prev.map((p) => (p.kind === 'image' ? withList(p, renameInList(p, oldPath, newPath)) : p))
        );
      });

      const unsubTrashed = api.events.on('fs:trashed', ({ path: trashedPath }) => {
        ws.setPanes((prev) =>
          prev.flatMap((p): WorkspacePane[] => {
            if (p.kind !== 'image') return [p];
            const list = trashFromList(p, trashedPath);
            return list ? [withList(p, list)] : [];
          })
        );
      });

      return () => {
        unsubTrashed();
        unsubRenamed();
        unsubCmd();
        unsubOpener();
        unsubPane();
      };
    },
  };
}
