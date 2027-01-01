import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { CliIcon } from '../../components/CliIcons';
import { useImage } from '../images/useImage';
import type { Screenshot, ScreenshotStore } from './screenshotStore';
import './screenshots.css';

const formatTime = (time: number) =>
  new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const fileName = (filePath: string) => filePath.split(/[\\/]/).pop() ?? filePath;

const Picture: React.FC<{ screenshot: Screenshot; onRatio: (ratio: number) => void }> = ({
  screenshot,
  onRatio,
}) => {
  const image = useImage(screenshot.path, screenshot.version);
  if (image.status === 'loading') return null;
  if (image.status === 'error') return <span className="screenshots-missing">{image.error}</span>;
  return (
    <img
      src={image.url}
      alt={fileName(screenshot.path)}
      draggable={false}
      onLoad={({ currentTarget: img }) => onRatio(img.naturalWidth / img.naturalHeight)}
    />
  );
};

interface ScreenshotItemProps {
  screenshot: Screenshot;
  listRef: React.RefObject<HTMLDivElement | null>;
  onOpen: () => void;
}

const ScreenshotItem: React.FC<ScreenshotItemProps> = ({ screenshot, listRef, onOpen }) => {
  const frameRef = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  // Keeps the height while the image is not loaded, so the list does not jump.
  const [ratio, setRatio] = useState(16 / 10);

  useEffect(() => {
    // rootMargin only reaches past the scrolling list when that list is the root.
    const observer = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), {
      root: listRef.current,
      rootMargin: '600px 0px',
    });
    observer.observe(frameRef.current!);
    return () => observer.disconnect();
  }, [listRef]);

  const { agent, path, openedAt } = screenshot;
  return (
    <section className="screenshots-item" aria-label={fileName(path)}>
      <button
        ref={frameRef}
        className="screenshots-image"
        style={{ aspectRatio: ratio }}
        onClick={onOpen}
        title="Open image"
      >
        {near && <Picture screenshot={screenshot} onRatio={setRatio} />}
      </button>
      <div className="screenshots-caption">
        <CliIcon kind={agent.cliKind} size={13} />
        <span className="screenshots-agent">{agent.label}</span>
        <span className="screenshots-file" title={path}>
          {fileName(path)}
        </span>
        <time className="screenshots-time">{formatTime(openedAt)}</time>
      </div>
    </section>
  );
};

interface ScreenshotsPanelProps {
  store: ScreenshotStore;
  onOpenImage: (paths: string[], index: number) => void;
  onClose: () => void;
}

export const ScreenshotsPanel: React.FC<ScreenshotsPanelProps> = ({ store, onOpenImage, onClose }) => {
  const screenshots = useSyncExternalStore(store.subscribe, store.list);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    store.setPanelOpen(true);
    return () => store.setPanelOpen(false);
  }, [store]);

  return (
    <aside className="gh-panel screenshots-panel" aria-label="Screenshots">
      <div className="screenshots-header">
        <span>Screenshots</span>
        <button className="icon-btn" onClick={onClose} title="Close screenshots">
          <X size={13} />
        </button>
      </div>
      {screenshots.length > 0 ? (
        <div ref={listRef} className="screenshots-list">
          {screenshots.map((screenshot, index) => (
            <ScreenshotItem
              key={screenshot.path}
              screenshot={screenshot}
              listRef={listRef}
              onOpen={() => onOpenImage(screenshots.map((s) => s.path), index)}
            />
          ))}
        </div>
      ) : (
        <div className="screenshots-empty">Images that claude opens in a terminal will show here.</div>
      )}
    </aside>
  );
};
