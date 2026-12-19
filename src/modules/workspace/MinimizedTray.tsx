import React from 'react';
import { useModuleApi, type BasePane } from '../../core';

interface MinimizedTrayProps {
  panes: BasePane[];
  onRestore: (id: string) => void;
  onClose: (id: string) => void;
}

export const MinimizedTray: React.FC<MinimizedTrayProps> = ({
  panes,
  onRestore,
  onClose,
}) => {
  const api = useModuleApi();
  if (panes.length === 0) return null;

  return (
    <div className="minimized-tray">
      <span className="tray-label">Tray</span>
      {panes.map((pane) => {
        const desc = api.panes.get(pane.kind);
        if (!desc) return null;
        return (
          <React.Fragment key={pane.id}>
            {desc.renderTrayChip({ pane, onRestore, onClose })}
          </React.Fragment>
        );
      })}
    </div>
  );
};
