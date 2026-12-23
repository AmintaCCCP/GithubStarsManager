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

const safeMeasureElement = <TItemElement extends Element, TKey extends Key>(
  element: TItemElement,
  entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<Window, TItemElement, TKey>,
): number => {
  const measured = defaultMeasureElement(element, entry, instance);
  if (measured > 0) return measured;
  const indexAttr = element.getAttribute(instance.options.indexAttribute);
  const index = indexAttr !== null ? Number.parseInt(indexAttr, 10) : Number.NaN;
  return Number.isFinite(index) ? instance.options.estimateSize(index) : instance.options.estimateSize(0);
};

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
 * are zero (e.g., jsdom tests).
 */
export function useSafeWindowVirtualizer<
  TItemElement extends Element = HTMLElement,
  TKey extends Key = Key,
>(
  options: SafeWindowVirtualizerOptions<TItemElement, TKey>,
): ReactVirtualizer<Window, TItemElement, TKey> {
  const isViewActive = useKeepAliveViewActive();

  return useWindowVirtualizer({
    enabled: isViewActive,
    initialRect: getInitialWindowRect(),
    observeElementRect: safeObserveWindowRect,
    measureElement: safeMeasureElement,
    ...options,
  });
}
