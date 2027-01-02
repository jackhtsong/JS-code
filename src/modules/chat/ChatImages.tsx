import React, { useState } from 'react';
import { useImage } from '../images/useImage';
import { basename } from '../../paths';
import { ImageOverlay } from './ImageOverlay';

const Thumbnail: React.FC<{ path: string; nameMissing?: boolean; onOpen: () => void }> = ({
  path,
  nameMissing,
  onOpen,
}) => {
  const image = useImage(path);
  if (image.status !== 'ready') {
    return nameMissing && image.status === 'error' ? (
      <span className="chat-attachment-chip" title={`${path}\n${image.error}`}>
        {basename(path)}
      </span>
    ) : null;
  }
  return (
    <button type="button" className="chat-image" onClick={onOpen} title={path}>
      <img src={image.url} alt={basename(path)} />
    </button>
  );
};

export const ChatImages: React.FC<{
  paths: string[];
  /** Show the name of an image that can't be read. An agent's text can name images that were never there. */
  nameMissing?: boolean;
  /** Opens the images in a pane of their own. */
  onOpenInPane?: (paths: string[], index: number) => void;
}> = ({ paths, nameMissing, onOpenInPane }) => {
  const [open, setOpen] = useState<number | null>(null);
  if (paths.length === 0) return null;
  return (
    <div className="chat-images">
      {paths.map((path, index) => (
        <Thumbnail key={path} path={path} nameMissing={nameMissing} onOpen={() => setOpen(index)} />
      ))}
      {open !== null && (
        <ImageOverlay
          paths={paths}
          index={open}
          onClose={() => setOpen(null)}
          onOpenInPane={onOpenInPane && ((index) => onOpenInPane(paths, index))}
        />
      )}
    </div>
  );
};
