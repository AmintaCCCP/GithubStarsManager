import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from './useKeepAliveViewActive';
import { useSafeWindowVirtualizer } from './useSafeWindowVirtualizer';

interface HarnessProps {
  count?: number;
  enabled?: boolean;
  onRender?: () => void;
  onVirtualizerChange?: () => void;
}

const VirtualizerHarness: React.FC<HarnessProps> = ({
  count = 500,
  enabled,
  onRender,
  onVirtualizerChange,
}) => {
  onRender?.();
  const virtualizer = useSafeWindowVirtualizer({
    count,
    estimateSize: () => 100,
    onChange: () => {
      onVirtualizerChange?.();
    },
    ...(enabled !== undefined ? { enabled } : {}),
  });

  const items = virtualizer.getVirtualItems();

  return (
    <div data-testid="virtual-list" data-item-count={items.length}>
      {items.map((item) => (
        <div key={item.key} data-index={item.index} data-testid={`item-${item.index}`}>
          Item {item.index}
        </div>
      ))}
    </div>
  );
};

describe('useSafeWindowVirtualizer keep-alive gating', () => {
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;
  const originalScrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY');
  let currentScrollY = 0;

  const dispatchScroll = (y: number) => {
    currentScrollY = y;
    window.dispatchEvent(new Event('scroll'));
  };

  beforeEach(() => {
    currentScrollY = 0;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 800 });
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: originalInnerWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: originalInnerHeight });
    if (originalScrollYDescriptor) {
      Object.defineProperty(window, 'scrollY', originalScrollYDescriptor);
    } else {
      delete (window as unknown as { scrollY?: number }).scrollY;
    }
  });

  it('defaults enabled to true outside KeepAliveViewActiveContext and reacts to scroll', () => {
    const onVirtualizerChange = vi.fn();
    const { getByTestId } = render(
      <VirtualizerHarness onVirtualizerChange={onVirtualizerChange} />,
    );

    expect(Number(getByTestId('virtual-list').getAttribute('data-item-count'))).toBeGreaterThan(0);

    onVirtualizerChange.mockClear();
    act(() => {
      dispatchScroll(1500);
    });

    expect(onVirtualizerChange).toHaveBeenCalled();
    expect(getByTestId('virtual-list').querySelector('[data-index="15"]')).not.toBeNull();
  });

  it('triggers 0 onChange notifications and 0 rerenders across 50 window scroll events when inactive', () => {
    const onRender = vi.fn();
    const onVirtualizerChange = vi.fn();

    const { rerender, getByTestId } = render(
      <KeepAliveViewActiveContext.Provider value={true}>
        <VirtualizerHarness onRender={onRender} onVirtualizerChange={onVirtualizerChange} />
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(Number(getByTestId('virtual-list').getAttribute('data-item-count'))).toBeGreaterThan(0);

    // Deactivate keep-alive view
    rerender(
      <KeepAliveViewActiveContext.Provider value={false}>
        <VirtualizerHarness onRender={onRender} onVirtualizerChange={onVirtualizerChange} />
      </KeepAliveViewActiveContext.Provider>,
    );

    onRender.mockClear();
    onVirtualizerChange.mockClear();

    // Simulate 50 window scroll events in another active tab
    act(() => {
      for (let i = 1; i <= 50; i += 1) {
        dispatchScroll(i * 100);
      }
    });

    expect(onVirtualizerChange).toHaveBeenCalledTimes(0);
    expect(onRender).toHaveBeenCalledTimes(0);

    // Reactivate at scrollY = 1200 and verify visible items restore cleanly
    act(() => {
      currentScrollY = 1200;
    });
    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <VirtualizerHarness onRender={onRender} onVirtualizerChange={onVirtualizerChange} />
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(Number(getByTestId('virtual-list').getAttribute('data-item-count'))).toBeGreaterThan(0);
    expect(getByTestId('virtual-list').querySelector('[data-index="12"]')).not.toBeNull();
  });

  it('allows explicit caller enabled option to override KeepAliveViewActiveContext', () => {
    const onVirtualizerChange = vi.fn();

    // Explicit enabled=true overrides inactive context
    const { rerender, getByTestId } = render(
      <KeepAliveViewActiveContext.Provider value={false}>
        <VirtualizerHarness enabled={true} onVirtualizerChange={onVirtualizerChange} />
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(Number(getByTestId('virtual-list').getAttribute('data-item-count'))).toBeGreaterThan(0);
    onVirtualizerChange.mockClear();

    act(() => {
      dispatchScroll(1000);
    });
    expect(onVirtualizerChange).toHaveBeenCalled();

    // Explicit enabled=false overrides active context
    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <VirtualizerHarness enabled={false} onVirtualizerChange={onVirtualizerChange} />
      </KeepAliveViewActiveContext.Provider>,
    );

    onVirtualizerChange.mockClear();
    act(() => {
      dispatchScroll(2000);
    });
    expect(onVirtualizerChange).toHaveBeenCalledTimes(0);
  });
});
