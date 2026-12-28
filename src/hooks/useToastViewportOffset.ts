import { useEffect, useSyncExternalStore, type RefObject } from 'react';

const obstacles = new Map<string, number>();
const listeners = new Set<() => void>();
let cachedMaxOffset = 0;

const bulkToolbarListeners = new Set<() => void>();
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
  for (const listener of bulkToolbarListeners) {
    listener();
  }
}

function subscribeBulkToolbarOffset(listener: () => void): () => void {
  bulkToolbarListeners.add(listener);
  return () => {
    bulkToolbarListeners.delete(listener);
  };
}

function getBulkToolbarOffsetSnapshot(): number {
  return cachedBulkToolbarOffset;
}

export function useBulkToolbarOffsetValue(): number {
  return useSyncExternalStore(
    subscribeBulkToolbarOffset,
    getBulkToolbarOffsetSnapshot,
    getBulkToolbarOffsetSnapshot,
  );
}

export function useBulkToolbarOffset(
  active: boolean,
  elementRef: RefObject<HTMLElement | null>,
  fallbackHeightPx = 72,
): void {
  useEffect(() => {
    if (!active) {
      setBulkToolbarOffset(null);
      return;
    }

    const measure = () => {
      const node = elementRef.current;
      if (node) {
        const layoutHeight = node.offsetHeight;
        const rectHeight = Math.ceil(node.getBoundingClientRect().height);
        const height = Math.max(layoutHeight, rectHeight);
        if (height > 0) {
          setBulkToolbarOffset(height);
          return;
        }
      }
      setBulkToolbarOffset(fallbackHeightPx);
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
  }, [active, elementRef, fallbackHeightPx]);
}

function recomputeAndNotify(): void {
  let nextMax = 0;
  for (const offset of obstacles.values()) {
    if (offset > nextMax) {
      nextMax = offset;
    }
  }
  if (nextMax === cachedMaxOffset) return;
  cachedMaxOffset = nextMax;
  for (const listener of listeners) {
    listener();
  }
}

export function setToastBottomObstacle(id: string, offsetPx: number | null): void {
  if (offsetPx === null || offsetPx <= 0) {
    if (!obstacles.has(id)) return;
    obstacles.delete(id);
  } else {
    const normalized = Math.ceil(offsetPx);
    if (obstacles.get(id) === normalized) return;
    obstacles.set(id, normalized);
  }
  recomputeAndNotify();
}

export function clearToastBottomObstacles(): void {
  if (obstacles.size === 0) return;
  obstacles.clear();
  recomputeAndNotify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): number {
  return cachedMaxOffset;
}

export function useToastBottomOffset(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useToastBottomObstacle(
  id: string,
  active: boolean,
  elementRef: RefObject<HTMLElement | null>,
  fallbackOffsetPx: number,
  gapPx = 12,
): void {
  useEffect(() => {
    if (!active) {
      setToastBottomObstacle(id, null);
      return;
    }

    const measure = () => {
      const node = elementRef.current;
      if (node && typeof window !== 'undefined') {
        const computedBottom = Number.parseFloat(window.getComputedStyle(node).bottom);
        const bottomInset = Number.isFinite(computedBottom) ? Math.max(0, computedBottom) : 0;
        const layoutHeight = node.offsetHeight;
        const untransformedClearance =
          layoutHeight > 0 ? Math.ceil(bottomInset + layoutHeight) + gapPx : 0;

        const rect = node.getBoundingClientRect();
        const rectClearance =
          rect.height > 0 && window.innerHeight > 0
            ? Math.ceil(window.innerHeight - rect.top) + gapPx
            : 0;

        const clearance = Math.max(untransformedClearance, rectClearance);
        if (clearance > 0) {
          setToastBottomObstacle(id, clearance);
          return;
        }
      }
      setToastBottomObstacle(id, fallbackOffsetPx);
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
      setToastBottomObstacle(id, null);
    };
  }, [id, active, elementRef, fallbackOffsetPx, gapPx]);
}
