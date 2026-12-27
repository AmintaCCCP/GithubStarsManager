import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FloatingOverlayDock } from './FloatingOverlayDock';
import { BackToTop } from './BackToTop';
import { DialogProvider } from '../hooks/useDialog';
import {
  clearToastBottomObstacles,
  setBulkToolbarOffset,
  useToastBottomOffset,
} from '../hooks/useToastViewportOffset';

const ObstacleOffsetProbe: React.FC = () => {
  const offset = useToastBottomOffset();
  return <div data-testid="obstacle-offset">{offset}</div>;
};

const storeMocks = vi.hoisted(() => ({
  state: {
    readmeModalOpen: false,
    themeTokens: { animation: 'normal' as 'normal' | 'reduced' },
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: typeof storeMocks.state) => unknown) =>
    selector(storeMocks.state),
}));

describe('FloatingOverlayDock', () => {
  beforeEach(() => {
    clearToastBottomObstacles();
    setBulkToolbarOffset(null);
    storeMocks.state.readmeModalOpen = false;
    storeMocks.state.themeTokens.animation = 'normal';
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });

  afterEach(() => {
    clearToastBottomObstacles();
    setBulkToolbarOffset(null);
    document.documentElement.style.removeProperty('--app-overlay-dock-height');
  });

  it('stacks children vertically in the bottom-right corner at z-floating using the shared right-inset and dock bottom tokens', () => {
    render(
      <FloatingOverlayDock>
        <div data-testid="push-card">Pushing categories to Lists</div>
        <button type="button" data-testid="debug-pill">
          DEBUG FE
        </button>
      </FloatingOverlayDock>,
    );

    const dock = document.querySelector('[data-floating-overlay-dock="true"]') as HTMLElement;
    expect(dock).not.toBeNull();
    expect(dock.className).toContain('fixed');
    expect(dock.className).toContain('right-4');
    expect(dock.className).toContain('sm:right-(--app-overlay-right-inset)');
    expect(dock.className).toContain('z-floating');
    expect(dock.className).toContain('pointer-events-none');
    expect(dock.className).toContain('flex-col');
    expect(dock.className).toContain('items-end');
    expect(dock.className).toContain('gap-2');
    expect(dock.style.bottom).toBe('var(--app-overlay-dock-bottom)');
    expect(screen.getByTestId('push-card')).toBeInTheDocument();
    expect(screen.getByTestId('debug-pill')).toBeInTheDocument();
  });

  it('synchronizes --app-bulk-toolbar-offset on documentElement while keeping DialogProvider toast viewport anchored at top-center', async () => {
    render(
      <DialogProvider>
        <FloatingOverlayDock>
          <div data-testid="dock-child">Active overlay</div>
        </FloatingOverlayDock>
      </DialogProvider>,
    );

    const viewport = document.querySelector('ol') as HTMLElement;
    expect(viewport.className).toContain('z-toast');
    expect(viewport.className).toContain('left-1/2');
    expect(viewport.className).toContain('-translate-x-1/2');
    expect(viewport.style.bottom).toBe('');

    act(() => {
      setBulkToolbarOffset(72);
    });
    expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
      '72px',
    );

    act(() => {
      setBulkToolbarOffset(null);
    });
    expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe('');
  });

  it('recomputes unified clearance after the bottom transition settles without writing deprecated --app-overlay-dock-height', () => {
    render(
      <DialogProvider>
        <ObstacleOffsetProbe />
        <FloatingOverlayDock>
          <div data-testid="dock-child">Active overlay</div>
        </FloatingOverlayDock>
      </DialogProvider>,
    );

    const dock = document.querySelector('[data-floating-overlay-dock="true"]') as HTMLElement;
    const probe = screen.getByTestId('obstacle-offset');
    Object.defineProperty(dock, 'offsetHeight', { value: 40, configurable: true });
    const computedStyleSpy = vi
      .spyOn(window, 'getComputedStyle')
      .mockReturnValue({ bottom: '88px' } as CSSStyleDeclaration);

    try {
      act(() => {
        fireEvent.transitionEnd(dock, { propertyName: 'bottom' });
      });
      expect(probe.textContent).toBe('140');
      expect(document.documentElement.style.getPropertyValue('--app-overlay-dock-height')).toBe('');

      computedStyleSpy.mockReturnValue({ bottom: '16px' } as CSSStyleDeclaration);
      act(() => {
        fireEvent.transitionEnd(dock, { propertyName: 'bottom' });
      });
      expect(probe.textContent).toBe('68');
    } finally {
      computedStyleSpy.mockRestore();
    }
  });

  it('excludes hidden or readme-modal BackToTop from dock obstacle measurement and clears offset when empty', async () => {
    const { rerender } = render(
      <DialogProvider>
        <ObstacleOffsetProbe />
        <FloatingOverlayDock>
          <BackToTop />
        </FloatingOverlayDock>
      </DialogProvider>,
    );

    const dock = document.querySelector('[data-floating-overlay-dock="true"]') as HTMLElement;
    const probe = screen.getByTestId('obstacle-offset');

    // At scrollY = 0, BackToTop returns null so dock has no children and clears obstacle
    expect(dock.children).toHaveLength(0);
    expect(probe.textContent).toBe('0');

    // Scroll past 300px: BackToTop mounts inside the dock and registers unified obstacle
    Object.defineProperty(window, 'scrollY', { value: 600, configurable: true });
    fireEvent.scroll(window);

    await waitFor(() => {
      expect(dock.children).toHaveLength(1);
      expect(Number(probe.textContent)).toBeGreaterThan(0);
    });

    // Opening ReadmeModal hides BackToTop and clears obstacle
    storeMocks.state.readmeModalOpen = true;
    rerender(
      <DialogProvider>
        <ObstacleOffsetProbe />
        <FloatingOverlayDock>
          <BackToTop />
        </FloatingOverlayDock>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(dock.children).toHaveLength(0);
      expect(probe.textContent).toBe('0');
    });
  });
});
