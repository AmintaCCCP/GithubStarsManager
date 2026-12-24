import React from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from './useKeepAliveViewActive';
import { useSafeWindowVirtualizer } from './useSafeWindowVirtualizer';

const mockMeasure = vi.fn();
interface CapturedOptions {
  enabled?: boolean;
  measureElement?: (
    element: Element,
    entry: ResizeObserverEntry | undefined,
    instance: unknown,
  ) => number;
}

const capturedOptionsHolder: { current: CapturedOptions | null } = { current: null };
const getCapturedOptions = (): CapturedOptions | null => capturedOptionsHolder.current;

vi.mock('@tanstack/react-virtual', () => ({
  measureElement: (el: Element) => el.getBoundingClientRect().height,
  observeWindowRect: vi.fn(),
  useWindowVirtualizer: (options: CapturedOptions) => {
    capturedOptionsHolder.current = options;
    return {
      measure: mockMeasure,
      getVirtualItems: () => [],
      getTotalSize: () => 0,
    };
  },
}));

describe('useSafeWindowVirtualizer keep-alive gating', () => {
  it('defaults enabled to true outside KeepAliveViewActiveContext', () => {
    capturedOptionsHolder.current = null;
    renderHook(() =>
      useSafeWindowVirtualizer({
        count: 10,
        estimateSize: () => 180,
      }),
    );

    expect(getCapturedOptions()?.enabled).toBe(true);
  });

  it('gates enabled on KeepAliveViewActiveContext, preserves cached positive sizes when hidden, and calls measure() on reactivation', () => {
    mockMeasure.mockClear();
    capturedOptionsHolder.current = null;

    let isActive = true;
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <KeepAliveViewActiveContext.Provider value={isActive}>
        {children}
      </KeepAliveViewActiveContext.Provider>
    );

    const { rerender } = renderHook(
      () =>
        useSafeWindowVirtualizer({
          count: 10,
          estimateSize: () => 180,
        }),
      { wrapper },
    );

    expect(getCapturedOptions()?.enabled).toBe(true);

    const mockInstance = {
      options: {
        indexAttribute: 'data-index',
        getItemKey: (index: number) => index,
        estimateSize: () => 180,
      },
      measurementsCache: [],
    };

    // Measure a positive height while active so it gets cached
    const rowEl = document.createElement('div');
    rowEl.setAttribute('data-index', '0');
    rowEl.getBoundingClientRect = () => ({ height: 240 }) as DOMRect;
    expect(getCapturedOptions()?.measureElement?.(rowEl, undefined, mockInstance)).toBe(240);

    // Transition to hidden (display: none -> 0px height)
    isActive = false;
    rerender();
    expect(getCapturedOptions()?.enabled).toBe(false);

    rowEl.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    // Cached positive height (240) is preserved instead of 0
    expect(getCapturedOptions()?.measureElement?.(rowEl, undefined, mockInstance)).toBe(240);

    // Reactivate -> measure() must be called to recover layout
    isActive = true;
    act(() => {
      rerender();
    });
    expect(getCapturedOptions()?.enabled).toBe(true);
    expect(mockMeasure).toHaveBeenCalled();
  });

  it('combines caller enabled with KeepAliveViewActiveContext so hidden views stay gated', () => {
    capturedOptionsHolder.current = null;

    let isActive = false;
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <KeepAliveViewActiveContext.Provider value={isActive}>
        {children}
      </KeepAliveViewActiveContext.Provider>
    );

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        useSafeWindowVirtualizer({
          count: 10,
          estimateSize: () => 180,
          enabled,
        }),
      { wrapper, initialProps: { enabled: true } },
    );

    // Hidden keep-alive view stays disabled even if caller passes enabled=true
    expect(getCapturedOptions()?.enabled).toBe(false);

    // Active keep-alive view still respects caller enabled=false
    isActive = true;
    rerender({ enabled: false });
    expect(getCapturedOptions()?.enabled).toBe(false);

    rerender({ enabled: true });
    expect(getCapturedOptions()?.enabled).toBe(true);
  });
});
