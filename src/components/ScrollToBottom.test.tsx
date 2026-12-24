import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  state: {
    readmeModalOpen: false,
    themeTokens: { animation: 'normal' as 'normal' | 'reduced' },
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));

import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import { ScrollToBottom } from './ScrollToBottom';

const createScrollableContainer = () => {
  const container = document.createElement('div');
  Object.defineProperty(container, 'scrollTop', { value: 200, configurable: true });
  Object.defineProperty(container, 'scrollHeight', { value: 2000, configurable: true });
  Object.defineProperty(container, 'clientHeight', { value: 600, configurable: true });
  container.scrollTo = vi.fn();
  return container;
};

describe('ScrollToBottom', () => {
  beforeEach(() => {
    mocks.state.readmeModalOpen = false;
    mocks.state.themeTokens.animation = 'normal';
    window.scrollTo = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  });

  it('uses z-floating and BackToTop button tokens without legacy circular or gray-900 classes', () => {
    const container = createScrollableContainer();
    const ref: React.RefObject<HTMLElement | null> = { current: container };
    render(<ScrollToBottom scrollContainerRef={ref} />);

    const button = screen.getByRole('button', { name: /scroll to bottom|滚动到底部/i });
    expect(button.className).toContain('z-floating');
    expect(button.className).toContain('size-9');
    expect(button.className).toContain('rounded-lg');
    expect(button.className).toContain('bg-floating');
    expect(button.className).toContain('shadow-elev-2');
    expect(button.className).not.toContain('z-[1000]');
    expect(button.className).not.toContain('dark:focus:ring-offset-gray-900');
  });

  it('uses instant scrolling when themeTokens.animation is reduced', () => {
    mocks.state.themeTokens.animation = 'reduced';
    const container = createScrollableContainer();
    const ref: React.RefObject<HTMLElement | null> = { current: container };
    render(<ScrollToBottom scrollContainerRef={ref} />);

    fireEvent.click(screen.getByRole('button', { name: /scroll to bottom|滚动到底部/i }));
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'auto' });
  });

  it('uses instant scrolling when prefers-reduced-motion: reduce is active', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const container = createScrollableContainer();
    const ref: React.RefObject<HTMLElement | null> = { current: container };
    render(<ScrollToBottom scrollContainerRef={ref} />);

    fireEvent.click(screen.getByRole('button', { name: /scroll to bottom|滚动到底部/i }));
    expect(window.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'auto' });
  });

  it('keeps smooth scrolling for the normal motion setting', () => {
    const container = createScrollableContainer();
    const ref: React.RefObject<HTMLElement | null> = { current: container };
    render(<ScrollToBottom scrollContainerRef={ref} />);

    fireEvent.click(screen.getByRole('button', { name: /scroll to bottom|滚动到底部/i }));
    expect(container.scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'smooth' });
  });

  it('hides the button and detaches scroll listeners when the keep-alive view is inactive', () => {
    const container = createScrollableContainer();
    const removeSpy = vi.spyOn(container, 'removeEventListener');
    const ref: React.RefObject<HTMLElement | null> = { current: container };

    const { rerender } = render(
      <KeepAliveViewActiveContext.Provider value={true}>
        <ScrollToBottom scrollContainerRef={ref} />
      </KeepAliveViewActiveContext.Provider>,
    );
    expect(
      screen.getByRole('button', { name: /scroll to bottom|滚动到底部/i }),
    ).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext.Provider value={false}>
        <ScrollToBottom scrollContainerRef={ref} />
      </KeepAliveViewActiveContext.Provider>,
    );
    expect(
      screen.queryByRole('button', { name: /scroll to bottom|滚动到底部/i }),
    ).not.toBeInTheDocument();
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function));
  });
});
