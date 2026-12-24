import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  measureElement as defaultMeasureElement,
  observeWindowRect,
  useWindowVirtualizer,
  type Key,
  type PartialKeys,
  type ReactVirtualizer,
  type ReactVirtualizerOptions,
  type Rect,
  type Virtualizer,
} from '@tanstack/react-virtual';
import { useKeepAliveViewActive } from './useKeepAliveViewActive';

const FALLBACK_VIEWPORT_WIDTH = 1200;
const FALLBACK_VIEWPORT_HEIGHT = 800;

const getInitialWindowRect = (): Rect => {
  if (typeof window === 'undefined') {
    return { width: FALLBACK_VIEWPORT_WIDTH, height: FALLBACK_VIEWPORT_HEIGHT };
  }
  return {
    width: window.innerWidth > 0 ? window.innerWidth : FALLBACK_VIEWPORT_WIDTH,
    height: window.innerHeight > 0 ? window.innerHeight : FALLBACK_VIEWPORT_HEIGHT,
  };
};

const safeObserveWindowRect = <TItemElement extends Element, TKey extends Key>(
  instance: Virtualizer<Window, TItemElement, TKey>,
  cb: (rect: Rect) => void,
) =>
  observeWindowRect(instance, (rect) => {
    cb({
      width: rect.width > 0 ? rect.width : FALLBACK_VIEWPORT_WIDTH,
      height: rect.height > 0 ? rect.height : FALLBACK_VIEWPORT_HEIGHT,
    });
  });

export type SafeWindowVirtualizerOptions<
  TItemElement extends Element,
  TKey extends Key = Key,
> = PartialKeys<
  ReactVirtualizerOptions<Window, TItemElement, TKey>,
  'getScrollElement' | 'observeElementRect' | 'observeElementOffset' | 'scrollToFn'
>;

/**
 * Wrapper around `useWindowVirtualizer` that preserves dynamic browser measurement
 * while falling back to a non-zero viewport rect and `estimateSize` when layout rects
 * are zero (e.g., jsdom tests), and suspends virtualization while a keep-alive view is hidden.
 */
export function useSafeWindowVirtualizer<
  TItemElement extends Element = HTMLElement,
  TKey extends Key = Key,
>(
  options: SafeWindowVirtualizerOptions<TItemElement, TKey>,
): ReactVirtualizer<Window, TItemElement, TKey> {
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = useRef(isViewActive);
  const wasViewActiveRef = useRef(isViewActive);
  const cachedSizesRef = useRef<Map<Key, number>>(new Map());

  useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  const measureElement = useCallback(
    (
      element: TItemElement,
      entry: ResizeObserverEntry | undefined,
      instance: Virtualizer<Window, TItemElement, TKey>,
    ): number => {
      const indexAttr = element.getAttribute(instance.options.indexAttribute);
      const index = indexAttr !== null ? Number.parseInt(indexAttr, 10) : Number.NaN;
      const hasValidIndex = Number.isFinite(index);
      const itemKey = hasValidIndex ? instance.options.getItemKey(index) : undefined;
      const existingCachedSize =
        itemKey !== undefined
          ? (cachedSizesRef.current.get(itemKey) ?? instance.measurementsCache[index]?.size)
          : undefined;

      if (!isViewActiveRef.current) {
        if (existingCachedSize !== undefined && existingCachedSize > 0) {
          return existingCachedSize;
        }
        return hasValidIndex
          ? instance.options.estimateSize(index)
          : instance.options.estimateSize(0);
      }

      const measured = defaultMeasureElement(element, entry, instance);
      if (measured > 0) {
        if (itemKey !== undefined) {
          cachedSizesRef.current.set(itemKey, measured);
        }
        return measured;
      }

      if (existingCachedSize !== undefined && existingCachedSize > 0) {
        return existingCachedSize;
      }

      return hasValidIndex
        ? instance.options.estimateSize(index)
        : instance.options.estimateSize(0);
    },
    [],
  );

  const virtualizer = useWindowVirtualizer({
    initialRect: getInitialWindowRect(),
    observeElementRect: safeObserveWindowRect,
    measureElement,
    ...options,
    enabled: isViewActive && (options.enabled ?? true),
  });

  useEffect(() => {
    const wasActive = wasViewActiveRef.current;
    wasViewActiveRef.current = isViewActive;
    if (!wasActive && isViewActive) {
      virtualizer.measure();
    }
  }, [isViewActive, virtualizer]);

  return virtualizer;
}
