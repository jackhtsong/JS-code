import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Image,
  Maximize2,
  Minimize2,
  Minus,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useModuleApi } from '../../core';
import { formatShortPath } from '../../paths';
import type { ImageSession } from '../../types';
import { useImage } from './useImage';
import './images.css';

interface ImagePaneProps {
  session: ImageSession;
  homeDir: string;
  isVisible: boolean;
  isMaximized: boolean;
  isFocused: boolean;
  isSwapTarget: boolean;
  gridArea: string | undefined;
  gridOrder: number;
  onFocus: (id: string) => void;
  onStep: (id: string, delta: number) => void;
  onToggleMaximize: (id: string) => void;
  onMinimize: (id: string) => void;
  onClose: (id: string) => void;
  onDragStartPane: (id: string) => void;
  onDragEndPane: () => void;
}

export const ImagePane: React.FC<ImagePaneProps> = ({
  session,
  homeDir,
  isVisible,
  isMaximized,
  isFocused,
  isSwapTarget,
  gridArea,
  gridOrder,
  onFocus,
  onStep,
  onToggleMaximize,
  onMinimize,
  onClose,
  onDragStartPane,
  onDragEndPane,
}) => {
  const { host } = useModuleApi();
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [actualSize, setActualSize] = useState(false);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  const filePath = session.paths[session.index];
  const image = useImage(filePath);
  const error =
    image.status === 'error'
      ? image.error
      : image.status === 'ready' && image.url === brokenUrl
        ? 'Could not show this image.'
        : null;

  // The arrow keys only reach the pane while it holds the keyboard, so they are never taken from others.
  useEffect(() => {
    if (!isFocused || !isVisible || document.querySelector('.modal-backdrop')) return;
    if (document.activeElement?.matches('input, textarea:not(.xterm-helper-textarea)')) return;
    paneRef.current?.focus({ preventScroll: true });
  }, [isFocused, isVisible]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    onStep(session.id, e.key === 'ArrowLeft' ? -1 : 1);
  };

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/jscode-pane', session.id);
    e.dataTransfer.effectAllowed = 'move';
    onDragStartPane(session.id);
  };

  return (
    <div
      ref={paneRef}
      data-pane-id={session.id}
      className={`terminal-pane image-pane${!isVisible ? ' hidden-pane' : ''}${isFocused ? ' focused' : ''}${isSwapTarget ? ' drag-over' : ''}`}
      style={{ order: gridOrder, gridArea }}
      tabIndex={-1}
      onMouseDown={() => onFocus(session.id)}
      onClick={(e) => {
        // A button clicked with the mouse would keep the keyboard, and lose it once disabled.
        if (e.detail > 0) paneRef.current?.focus({ preventScroll: true });
      }}
      onKeyDown={handleKeyDown}
    >
      <div
        className="pane-header"
        draggable
        onDragStart={handleDragStart}
        onDragEnd={onDragEndPane}
        title="Drag header to reorder"
      >
        <div className="pane-header-left">
          <span className="pane-cli-mark">
            <Image size={14} />
          </span>
          <span className="pane-label" style={{ cursor: 'default' }}>
            {session.label}
          </span>
          <span className="pane-cwd" title={filePath}>
            {formatShortPath(filePath, homeDir)}
          </span>
        </div>

        <div className="pane-actions">
          {session.paths.length > 1 && (
            <>
              <button
                className="icon-btn"
                disabled={session.index === 0}
                onClick={() => onStep(session.id, -1)}
                title="Previous image"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="image-count">
                {session.index + 1} of {session.paths.length}
              </span>
              <button
                className="icon-btn"
                disabled={session.index === session.paths.length - 1}
                onClick={() => onStep(session.id, 1)}
                title="Next image"
              >
                <ChevronRight size={14} />
              </button>
            </>
          )}
          <button
            className="icon-btn"
            onClick={() => setActualSize((prev) => !prev)}
            title={actualSize ? 'Fit to pane' : 'Actual size'}
          >
            {actualSize ? <ZoomOut size={13} /> : <ZoomIn size={13} />}
          </button>
          <button
            className="icon-btn"
            onClick={() => void host.fs.revealInFinder(filePath)}
            title="Reveal in Finder"
          >
            <FolderOpen size={13} />
          </button>
          <button className="icon-btn" onClick={() => onMinimize(session.id)} title="Minimize to tray">
            <Minus size={13} />
          </button>
          <button
            className="icon-btn"
            onClick={() => onToggleMaximize(session.id)}
            title={isMaximized ? 'Restore grid' : 'Maximize'}
          >
            {isMaximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>
          <button className="icon-btn" onClick={() => onClose(session.id)} title="Close image">
            <X size={13} />
          </button>
        </div>
      </div>

      <div className={`image-body${actualSize ? ' actual-size' : ''}`}>
        {error !== null ? (
          <div className="image-message">{error}</div>
        ) : image.status === 'ready' ? (
          <img
            // The density makes the image's natural size its size in points, as on the screen it was taken from.
            srcSet={`${image.url} ${window.devicePixelRatio}x`}
            alt={session.label}
            draggable={false}
            onClick={() => setActualSize((prev) => !prev)}
            onError={() => setBrokenUrl(image.url)}
          />
        ) : (
          <div className="image-message image-loading">Loading...</div>
        )}
      </div>
    </div>
  );
};
