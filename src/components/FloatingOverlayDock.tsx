import React, { useEffect, useRef } from 'react';
import {
  setToastBottomObstacle,
  useBulkToolbarOffsetValue,
} from '../hooks/useToastViewportOffset';

const DOCK_OBSTACLE_ID = 'floating-overlay-dock';
const DOCK_GAP_PX = 16;
const TOAST_CLEARANCE_GAP_PX = 12;
const FALLBACK_DOCK_HEIGHT_PX = 56;
const DOCK_HEIGHT_CSS_VAR = '--app-overlay-dock-height';

function syncDockHeightCssVar(heightPx: number): void {
  if (typeof document === 'undefined') return;
  if (heightPx > 0) {
    document.documentElement.style.setProperty(DOCK_HEIGHT_CSS_VAR, `${Math.ceil(heightPx)}px`);
  } else {
    document.documentElement.style.removeProperty(DOCK_HEIGHT_CSS_VAR);
  }
}

interface FloatingOverlayDockProps {
  children: React.ReactNode;
}

/**
 * Shared bottom-right dock for persistent floating status overlays
 * (e.g. ListsPushIndicator, DebugModeIndicator).
 *
 * Stacks active overlays vertically at z-floating (below z-modal),
 * shifts upward when BulkActionToolbar is visible via --app-bulk-toolbar-offset,
 * and reports its clearance to DialogProvider's toast viewport.
 */
export const FloatingOverlayDock: React.FC<FloatingOverlayDockProps> = ({ children }) => {
  const dockRef = useRef<HTMLElement | null>(null);
  const bulkToolbarOffset = useBulkToolbarOffsetValue();

  useEffect(() => {
    const node = dockRef.current;
    if (!node) return;

    const measure = () => {
      if (node.children.length === 0) {
        setToastBottomObstacle(DOCK_OBSTACLE_ID, null);
        syncDockHeightCssVar(0);
        return;
      }

      const fallbackBottom = DOCK_GAP_PX + bulkToolbarOffset;
      const computedBottom = typeof window !== 'undefined'
        ? Number.parseFloat(window.getComputedStyle(node).bottom)
        : Number.NaN;
      const effectiveBottom = Number.isFinite(computedBottom)
        ? Math.max(fallbackBottom, computedBottom)
        : fallbackBottom;

      const layoutHeight = node.offsetHeight;
      syncDockHeightCssVar(layoutHeight);
      const untransformedClearance = layoutHeight > 0
        ? Math.ceil(effectiveBottom + layoutHeight) + TOAST_CLEARANCE_GAP_PX
        : 0;

      const rect = node.getBoundingClientRect();
      const rectClearance = rect.height > 0 && typeof window !== 'undefined' && window.innerHeight > 0
        ? Math.ceil(window.innerHeight - rect.top) + TOAST_CLEARANCE_GAP_PX
        : 0;

      const clearance = Math.max(untransformedClearance, rectClearance);
      setToastBottomObstacle(
        DOCK_OBSTACLE_ID,
        clearance > 0 ? clearance : effectiveBottom + FALLBACK_DOCK_HEIGHT_PX + TOAST_CLEARANCE_GAP_PX,
      );
    };

    measure();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(measure);
      resizeObserver.observe(node);
    }

    let mutationObserver: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver(measure);
      mutationObserver.observe(node, { childList: true, subtree: false });
    }

    const handleTransitionEnd = (event: TransitionEvent) => {
      if (event.target === node && event.propertyName === 'bottom') {
        measure();
      }
    };

    window.addEventListener('resize', measure, { passive: true });
    node.addEventListener('transitionend', handleTransitionEnd);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', measure);
      node.removeEventListener('transitionend', handleTransitionEnd);
      setToastBottomObstacle(DOCK_OBSTACLE_ID, null);
      syncDockHeightCssVar(0);
    };
  }, [bulkToolbarOffset]);

  return (
    <aside
      ref={dockRef}
      data-floating-overlay-dock="true"
      style={{ bottom: 'var(--app-overlay-dock-bottom)' }}
      className="pointer-events-none fixed right-4 z-floating flex max-w-[calc(100vw_-_2rem)] flex-col items-end gap-2 transition-[bottom] duration-base ease-out-snappy"
    >
      {children}
    </aside>
  );
};

export default FloatingOverlayDock;
