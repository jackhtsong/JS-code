import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useImage } from '../images/useImage';
import { basename } from '../../paths';

interface ImageOverlayProps {
  paths: string[];
  index: number;
  onClose: () => void;
  /** Keeps the image open beside the chat. */
  onOpenInPane?: (index: number) => void;
}

/** An image over the whole window. A click anywhere but on a button closes it. */
export const ImageOverlay: React.FC<ImageOverlayProps> = ({ paths, index: start, onClose, onOpenInPane }) => {
  const [index, setIndex] = useState(start);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const last = paths.length - 1;
  const path = paths[index];
  const image = useImage(path);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    // Capture phase, so no key reaches the chat or a shortcut behind the image.
    const onKeyDown = (e: KeyboardEvent) => {
      e.stopPropagation();
      const buttons = [...rootRef.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
      const focused = buttons.findIndex((b) => b === document.activeElement);
      if (e.key === 'Escape' || (e.key === ' ' && focused < 0)) {
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'ArrowLeft') {
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        setIndex((i) => Math.min(last, i + 1));
      } else if (e.key === 'Tab') {
        e.preventDefault();
        const from = focused < 0 && e.shiftKey ? 0 : focused;
        buttons[(from + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      before?.focus({ preventScroll: true });
    };
  }, [last]);

  const step = (e: React.MouseEvent, delta: number) => {
    e.stopPropagation();
    setIndex((i) => Math.min(last, Math.max(0, i + delta)));
  };

  return createPortal(
    <div
      ref={rootRef}
      className="modal-backdrop image-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={basename(path)}
      tabIndex={-1}
      onClick={(e) => {
        // A portal's clicks also reach the chat it was opened from.
        e.stopPropagation();
        onClose();
      }}
    >
      {image.status === 'ready' ? (
        <img src={image.url} alt={basename(path)} draggable={false} />
      ) : (
        image.status === 'error' && <p>{image.error}</p>
      )}
      <div className="image-overlay-actions">
        {onOpenInPane && (
          <button
            type="button"
            className="text-btn"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              onOpenInPane(index);
            }}
          >
            Open in pane
          </button>
        )}
        <button type="button" className="icon-btn" title="Close (Esc)" aria-label="Close image">
          <X size={18} />
        </button>
      </div>
      {last > 0 && (
        <>
          <button
            type="button"
            className="icon-btn image-overlay-step previous"
            disabled={index === 0}
            onClick={(e) => step(e, -1)}
            title="Previous image"
          >
            <ChevronLeft size={20} />
          </button>
          <button
            type="button"
            className="icon-btn image-overlay-step next"
            disabled={index === last}
            onClick={(e) => step(e, 1)}
            title="Next image"
          >
            <ChevronRight size={20} />
          </button>
        </>
      )}
    </div>,
    document.body
  );
};
