import { useEffect, useSyncExternalStore, type RefObject } from 'react';

const obstacles = new Map<string, number>();
const listeners = new Set<() => void>();
let cachedMaxOffset = 0;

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
        const untransformedClearance = layoutHeight > 0
          ? Math.ceil(bottomInset + layoutHeight) + gapPx
          : 0;

        const rect = node.getBoundingClientRect();
        const rectClearance = rect.height > 0 && window.innerHeight > 0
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
