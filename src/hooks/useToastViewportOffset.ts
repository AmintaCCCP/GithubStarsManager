import { useEffect, type RefObject } from 'react';

let cachedBulkToolbarOffset = 0;

let cachedAppHeaderOffset: number | null = null;

function syncAppHeaderOffsetCssVar(offsetPx: number | null): void {
  if (typeof document === 'undefined') return;
  if (offsetPx !== null && offsetPx > 0) {
    document.documentElement.style.setProperty('--app-header-offset', `${offsetPx}px`);
  } else {
    document.documentElement.style.removeProperty('--app-header-offset');
  }
}

export function setAppHeaderOffset(offsetPx: number | null): void {
  const normalized =
    offsetPx !== null && Number.isFinite(offsetPx) && offsetPx > 0 ? Math.ceil(offsetPx) : null;
  if (normalized === cachedAppHeaderOffset) return;
  cachedAppHeaderOffset = normalized;
  syncAppHeaderOffsetCssVar(normalized);
}

export function useAppHeaderOffset(elementRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const measure = () => {
      const node = elementRef.current;
      if (!node) {
        setAppHeaderOffset(null);
        return;
      }
      const layoutHeight = node.offsetHeight;
      const rectHeight = Math.ceil(node.getBoundingClientRect().height);
      const height = Math.max(layoutHeight, rectHeight);
      if (height > 0) {
        setAppHeaderOffset(height);
      } else {
        setAppHeaderOffset(null);
      }
    };

    measure();

    const node = elementRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(measure);
      resizeObserver.observe(node);
    }

    window.addEventListener('resize', measure, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', measure);
      setAppHeaderOffset(null);
    };
  }, [elementRef]);
}

function syncBulkToolbarOffsetCssVar(offsetPx: number): void {
  if (typeof document === 'undefined') return;
  if (offsetPx > 0) {
    document.documentElement.style.setProperty('--app-bulk-toolbar-offset', `${offsetPx}px`);
  } else {
    document.documentElement.style.removeProperty('--app-bulk-toolbar-offset');
  }
}

export function setBulkToolbarOffset(offsetPx: number | null): void {
  const normalized = offsetPx !== null && offsetPx > 0 ? Math.ceil(offsetPx) : 0;
  if (normalized === cachedBulkToolbarOffset) return;
  cachedBulkToolbarOffset = normalized;
  syncBulkToolbarOffsetCssVar(normalized);
}

function readComputedBottomInsetPx(node: HTMLElement): number {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return 0;
  }
  const rawBottom = window.getComputedStyle(node).bottom;
  const parsed = Number.parseFloat(rawBottom);
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : 0;
}

export function useBulkToolbarOffset(
  active: boolean,
  elementRef: RefObject<HTMLElement | null>,
  fallbackHeightPx = 72,
  fallbackBottomInsetPx = 0,
): void {
  useEffect(() => {
    if (!active) {
      setBulkToolbarOffset(null);
      return;
    }

    const measure = () => {
      const node = elementRef.current;
      if (node) {
        const rect = node.getBoundingClientRect();
        const layoutHeight = node.offsetHeight;
        const rectHeight = Math.ceil(rect.height);
        const elementHeight = Math.max(layoutHeight, rectHeight);

        const viewportHeight =
          typeof window !== 'undefined' && Number.isFinite(window.innerHeight)
            ? window.innerHeight
            : 0;
        if (
          rect.height > 0 &&
          viewportHeight > 0 &&
          rect.bottom > 0 &&
          rect.top >= 0 &&
          rect.top < viewportHeight
        ) {
          const occupiedFromViewportBottom = Math.ceil(viewportHeight - rect.top);
          if (occupiedFromViewportBottom >= elementHeight) {
            setBulkToolbarOffset(occupiedFromViewportBottom);
            return;
          }
        }

        const computedBottomInset = readComputedBottomInsetPx(node);
        const effectiveBottomInset =
          computedBottomInset > 0 ? computedBottomInset : Math.max(0, fallbackBottomInsetPx);

        if (elementHeight > 0) {
          setBulkToolbarOffset(elementHeight + effectiveBottomInset);
          return;
        }
      }
      setBulkToolbarOffset(fallbackHeightPx + Math.max(0, fallbackBottomInsetPx));
    };

    measure();

    const node = elementRef.current;
    let resizeObserver: ResizeObserver | null = null;
    if (node && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(measure);
      resizeObserver.observe(node);
    }

    window.addEventListener('resize', measure, { passive: true });
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', measure);
      setBulkToolbarOffset(null);
    };
  }, [active, elementRef, fallbackHeightPx, fallbackBottomInsetPx]);
}
