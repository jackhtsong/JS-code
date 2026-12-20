import React from 'react';
import { ArrowRight } from 'lucide-react';

interface PanelCloseButtonProps {
  onClose: () => void;
  title: string;
}

// Closes a right-side panel with a right-pointing arrow indicating it collapses back to the right.
export const PanelCloseButton: React.FC<PanelCloseButtonProps> = ({ onClose, title }) => (
  <button className="icon-btn" onClick={onClose} title={title}>
    <ArrowRight size={14} />
  </button>
);
