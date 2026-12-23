import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearToastBottomObstacles, useToastBottomOffset } from '../hooks/useToastViewportOffset';

const mocks = vi.hoisted(() => ({
  state: {
    readmeModalOpen: false,
    themeTokens: { animation: 'normal' as 'normal' | 'reduced' },
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));

import { BackToTop } from './BackToTop';

const ToastOffsetProbe = () => {
  const offset = useToastBottomOffset();
  return <output data-testid="toast-offset">{offset}</output>;
};

describe('BackToTop', () => {
  beforeEach(() => {
    clearToastBottomObstacles();
    mocks.state.readmeModalOpen = false;
    mocks.state.themeTokens.animation = 'normal';
    Object.defineProperty(window, 'scrollY', { value: 400, configurable: true });
    window.scrollTo = vi.fn();
    window.matchMedia = vi.fn().mockReturnValue({ matches: false });
  });

  afterEach(() => {
    clearToastBottomObstacles();
  });

  it('uses instant scrolling when reduced motion is enabled', () => {
    mocks.state.themeTokens.animation = 'reduced';
    render(<BackToTop />);

    fireEvent.click(screen.getByRole('button', { name: /back to top|返回顶部/i }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('keeps smooth scrolling for the normal motion setting', () => {
    render(<BackToTop />);

    fireEvent.click(screen.getByRole('button', { name: /back to top|返回顶部/i }));
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('uses instant scrolling when the system requests reduced motion', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    render(<BackToTop />);

    fireEvent.click(screen.getByRole('button', { name: /back to top|返回顶部/i }));
    expect(window.matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
    expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' });
  });

  it('renders as a flow item inside FloatingOverlayDock without fixed positioning or independent toast obstacle registration', () => {
    render(
      <>
        <BackToTop />
        <ToastOffsetProbe />
      </>,
    );

    const button = screen.getByRole('button', { name: /back to top|返回顶部/i });
    expect(button.className).toContain('pointer-events-auto');
    expect(button.className).not.toContain('fixed');
    expect(button.className).not.toContain('bottom-(--app-back-to-top-bottom)');
    expect(button.className).not.toContain('sm:right-6');
    expect(screen.getByTestId('toast-offset')).toHaveTextContent('0');
  });

  it('returns null when below scroll threshold or when readmeModalOpen is true', () => {
    Object.defineProperty(window, 'scrollY', { value: 100, configurable: true });
    const { rerender } = render(<BackToTop />);
    expect(screen.queryByRole('button', { name: /back to top|返回顶部/i })).toBeNull();

    Object.defineProperty(window, 'scrollY', { value: 400, configurable: true });
    fireEvent.scroll(window);
    expect(screen.getByRole('button', { name: /back to top|返回顶部/i })).toBeInTheDocument();

    mocks.state.readmeModalOpen = true;
    rerender(<BackToTop />);
    expect(screen.queryByRole('button', { name: /back to top|返回顶部/i })).toBeNull();
  });

  it('preserves gsm:back-to-top-bounce animation when visible', () => {
    render(<BackToTop />);
    const button = screen.getByRole('button', { name: /back to top|返回顶部/i });
    expect(button.className).not.toContain('animate-bounce-twice');

    act(() => {
      window.dispatchEvent(new Event('gsm:back-to-top-bounce'));
    });
    expect(button.className).toContain('animate-bounce-twice');
  });

  it('ignores gsm:back-to-top-bounce while readmeModalOpen is true', () => {
    mocks.state.readmeModalOpen = true;
    const { rerender } = render(<BackToTop />);

    act(() => {
      window.dispatchEvent(new Event('gsm:back-to-top-bounce'));
    });

    mocks.state.readmeModalOpen = false;
    rerender(<BackToTop />);

    const button = screen.getByRole('button', { name: /back to top|返回顶部/i });
    expect(button.className).not.toContain('animate-bounce-twice');
  });
});
