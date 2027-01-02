import React, { useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { PanelDescriptor } from '../../core';

const MIN_HEIGHT = 120;
export const MIN_DOCK_WIDTH = 260;
export const MAX_DOCK_WIDTH = 720;

interface SidePanelDockProps {
  /** The open panels, top to bottom. */
  panels: PanelDescriptor[];
  width: number;
  onWidthChange: (width: number) => void;
  onWidthCommit: (width: number) => void;
  onClose: (id: string) => void;
}

/** Follows the pointer until it is released. */
function drag(e: React.PointerEvent, onMove: (dx: number, dy: number) => void, onEnd?: () => void) {
  e.preventDefault();
  const handle = e.currentTarget as HTMLElement;
  const { clientX, clientY } = e;
  handle.setPointerCapture(e.pointerId);
  const move = (ev: PointerEvent) => onMove(ev.clientX - clientX, ev.clientY - clientY);
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    onEnd?.();
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

export const SidePanelDock: React.FC<SidePanelDockProps> = ({
  panels,
  width,
  onWidthChange,
  onWidthCommit,
  onClose,
}) => {
  /** Shares of the height, by panel. 1 unless resized. */
  const [shares, setShares] = useState<Record<string, number>>({});
  const frames = useRef(new Map<string, HTMLElement>());
  const share = (id: string) => shares[id] ?? 1;

  const resizeWidth = (e: React.PointerEvent) => {
    let next = width;
    drag(
      e,
      (dx) => {
        next = Math.round(Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, width - dx)));
        onWidthChange(next);
      },
      () => onWidthCommit(next)
    );
  };

  const resizeHeights = (e: React.PointerEvent, above: string, below: string) => {
    const a = frames.current.get(above)?.offsetHeight ?? 0;
    const b = frames.current.get(below)?.offsetHeight ?? 0;
    const total = share(above) + share(below);
    if (a + b < MIN_HEIGHT * 2) return;
    drag(e, (_dx, dy) => {
      const height = Math.max(MIN_HEIGHT, Math.min(a + b - MIN_HEIGHT, a + dy));
      const next = (total * height) / (a + b);
      setShares((prev) => ({ ...prev, [above]: next, [below]: total - next }));
    });
  };

  return (
    <div className="side-dock" style={{ width }}>
      <div className="side-dock-width-handle" onPointerDown={resizeWidth} />
      {panels.map((panel, i) => (
        <React.Fragment key={panel.id}>
          {i > 0 && (
            <div
              className="side-dock-height-handle"
              role="separator"
              aria-orientation="horizontal"
              onPointerDown={(e) => resizeHeights(e, panels[i - 1].id, panel.id)}
            />
          )}
          <section
            className="side-dock-panel"
            aria-label={panel.title}
            data-panel-id={panel.id}
            style={{
              // Grow factors that add up to less than 1 would leave part of the dock empty.
              flexGrow: share(panel.id) * 100,
              minHeight: `min(${MIN_HEIGHT}px, calc(${100 / panels.length}% - 1px))`,
            }}
            ref={(el) => {
              if (el) frames.current.set(panel.id, el);
              else frames.current.delete(panel.id);
            }}
          >
            <div className="side-dock-header">
              <span>{panel.title}</span>
              <button
                className="icon-btn"
                onClick={() => onClose(panel.id)}
                title={`Close ${panel.title}`}
                aria-label={`Close ${panel.title}`}
              >
                <X size={13} />
              </button>
            </div>
            {panel.render({ onClose: () => onClose(panel.id) })}
          </section>
        </React.Fragment>
      ))}
    </div>
  );
};
