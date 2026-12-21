import { useEffect, type RefObject } from 'react';

let lastPointerX = -1;
let lastPointerY = -1;
let hasPointer = false;
let pointerListenersCount = 0;

function onGlobalPointerMove(e: PointerEvent): void {
  lastPointerX = e.clientX;
  lastPointerY = e.clientY;
  hasPointer = true;
}

function onGlobalPointerLeave(): void {
  hasPointer = false;
}

function attachGlobalPointerTracker(): () => void {
  if (pointerListenersCount === 0) {
    window.addEventListener('pointermove', onGlobalPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onGlobalPointerLeave, {
      passive: true,
    });
  }
  pointerListenersCount += 1;
  return () => {
    pointerListenersCount -= 1;
    if (pointerListenersCount === 0) {
      window.removeEventListener('pointermove', onGlobalPointerMove);
      document.documentElement.removeEventListener('pointerleave', onGlobalPointerLeave);
    }
  };
}

/**
 * Keeps the row/card under the cursor highlighted while scrolling a container
 * without moving the mouse. Adds `.hovered` to the matched row and
 * `.scroll-hover-active` to the container until the pointer moves or leaves.
 */
export function useScrollHover(
  containerRef: RefObject<HTMLElement | null>,
  rowSelector: string
): void {
  useEffect(() => {
    const detachGlobal = attachGlobalPointerTracker();
    const container = containerRef.current;
    if (!container) return detachGlobal;

    let hoveredEl: Element | null = null;
    let rafId: number | null = null;

    const clearHover = () => {
      if (hoveredEl) {
        hoveredEl.classList.remove('hovered');
        hoveredEl = null;
      }
      container.classList.remove('scroll-hover-active');
    };

    const updateHover = () => {
      rafId = null;
      if (!hasPointer) {
        clearHover();
        return;
      }
      const rect = container.getBoundingClientRect();
      if (
        lastPointerX < rect.left ||
        lastPointerX > rect.right ||
        lastPointerY < rect.top ||
        lastPointerY > rect.bottom
      ) {
        clearHover();
        return;
      }

      const hit = document.elementFromPoint(lastPointerX, lastPointerY);
      const matched = hit ? hit.closest(rowSelector) : null;
      const nextRow = matched && container.contains(matched) ? matched : null;

      if (nextRow !== hoveredEl) {
        if (hoveredEl) hoveredEl.classList.remove('hovered');
        hoveredEl = nextRow;
        if (hoveredEl) hoveredEl.classList.add('hovered');
      }
      container.classList.add('scroll-hover-active');
    };

    const onScroll = () => {
      if (rafId === null) {
        rafId = requestAnimationFrame(updateHover);
      }
    };

    const onPointerMove = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      clearHover();
    };

    const onPointerLeave = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      clearHover();
    };

    container.addEventListener('scroll', onScroll, { passive: true });
    container.addEventListener('pointermove', onPointerMove, { passive: true });
    container.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      clearHover();
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('pointermove', onPointerMove);
      container.removeEventListener('pointerleave', onPointerLeave);
      detachGlobal();
    };
  }, [containerRef, rowSelector]);
}
