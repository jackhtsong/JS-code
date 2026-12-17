import React from 'react';
import { PanelRightClose, X } from 'lucide-react';
import { IS_MAC } from '../keybindings';

interface PanelCloseButtonProps {
  onClose: () => void;
  title: string;
}

// Closes a right-side panel. Off macOS the panel header sits beside the native window
// buttons, so an X here would read as "close the app"; a collapse-panel icon does not.
export const PanelCloseButton: React.FC<PanelCloseButtonProps> = ({ onClose, title }) => (
  <button className="icon-btn" onClick={onClose} title={title}>
    {IS_MAC ? <X size={14} /> : <PanelRightClose size={15} />}
  </button>
);
