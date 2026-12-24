import { useSyncExternalStore } from 'react';

export interface ViewportMetrics {
  rootFontSize: number;
  viewportWidth: number;
}

const DEFAULT_ROOT_FONT_SIZE = 16;

const readViewportMetrics = (): ViewportMetrics => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { rootFontSize: DEFAULT_ROOT_FONT_SIZE, viewportWidth: 1200 };
  }
  const rootFontSize =
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
    DEFAULT_ROOT_FONT_SIZE;
  const viewportWidth = window.innerWidth || 0;
  return { rootFontSize, viewportWidth };
};

let currentMetrics: ViewportMetrics = readViewportMetrics();
const listeners = new Set<() => void>();
let fontObserver: MutationObserver | null = null;
let isAttached = false;

const refreshAndNotify = () => {
  const next = readViewportMetrics();
  if (
    next.rootFontSize !== currentMetrics.rootFontSize ||
    next.viewportWidth !== currentMetrics.viewportWidth
  ) {
    currentMetrics = next;
  }
  for (const listener of listeners) {
    listener();
  }
};

const attachGlobalListeners = () => {
  if (isAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  isAttached = true;
  currentMetrics = readViewportMetrics();
  if (typeof MutationObserver !== 'undefined') {
    fontObserver = new MutationObserver(refreshAndNotify);
    fontObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style'],
    });
  }
  window.addEventListener('resize', refreshAndNotify);
};

const detachGlobalListeners = () => {
  if (!isAttached || typeof window === 'undefined') return;
  isAttached = false;
  fontObserver?.disconnect();
  fontObserver = null;
  window.removeEventListener('resize', refreshAndNotify);
};

/**
 * Subscribes a callback to shared root font-size mutations and window resize events.
 * Uses a single module-level MutationObserver and window resize listener across all subscribers.
 */
export const subscribeViewportMetrics = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (listeners.size === 1) {
    attachGlobalListeners();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      detachGlobalListeners();
    }
  };
};

export const getViewportMetrics = (): ViewportMetrics => {
  if (!isAttached) {
    const next = readViewportMetrics();
    if (
      next.rootFontSize !== currentMetrics.rootFontSize ||
      next.viewportWidth !== currentMetrics.viewportWidth
    ) {
      currentMetrics = next;
    }
  }
  return currentMetrics;
};

const SERVER_SNAPSHOT: ViewportMetrics = {
  rootFontSize: DEFAULT_ROOT_FONT_SIZE,
  viewportWidth: 1200,
};

const getServerSnapshot = (): ViewportMetrics => SERVER_SNAPSHOT;

export const useViewportMetrics = (): ViewportMetrics =>
  useSyncExternalStore(subscribeViewportMetrics, getViewportMetrics, getServerSnapshot);
