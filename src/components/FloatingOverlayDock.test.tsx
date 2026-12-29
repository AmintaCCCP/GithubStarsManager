import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FloatingOverlayDock } from './FloatingOverlayDock';
import { DialogProvider } from '../hooks/useDialog';
import { setBulkToolbarOffset } from '../hooks/useToastViewportOffset';
import { assertUniqueNamedLandmarks } from '../test/landmarkHeadingHelpers';

describe('FloatingOverlayDock', () => {
  beforeEach(() => {
    setBulkToolbarOffset(null);
  });

  afterEach(() => {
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

  it('exposes a default localized accessible name and allows overriding ariaLabel', () => {
    const { container, rerender } = render(
      <FloatingOverlayDock>
        <div>Status item</div>
      </FloatingOverlayDock>,
    );

    const dock = screen.getByRole('complementary');
    expect(dock).toHaveAttribute('data-floating-overlay-dock', 'true');
    expect(dock.getAttribute('aria-label')).toBeTruthy();
    assertUniqueNamedLandmarks(container);

    rerender(
      <FloatingOverlayDock ariaLabel="Custom floating dock">
        <div>Status item</div>
      </FloatingOverlayDock>,
    );
    expect(screen.getByRole('complementary', { name: 'Custom floating dock' })).toBeInTheDocument();
  });
});
