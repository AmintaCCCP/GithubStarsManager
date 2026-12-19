import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FloatingOverlayDock } from './FloatingOverlayDock';
import { DialogProvider } from '../hooks/useDialog';
import {
  clearToastBottomObstacles,
  setBulkToolbarOffset,
} from '../hooks/useToastViewportOffset';

describe('FloatingOverlayDock', () => {
  beforeEach(() => {
    clearToastBottomObstacles();
    setBulkToolbarOffset(null);
  });

  afterEach(() => {
    clearToastBottomObstacles();
    setBulkToolbarOffset(null);
  });

  it('stacks children vertically in the bottom-right corner at z-floating using the overlay dock bottom token', () => {
    render(
      <FloatingOverlayDock>
        <div data-testid="push-card">Pushing categories to Lists</div>
        <button type="button" data-testid="debug-pill">DEBUG FE</button>
      </FloatingOverlayDock>,
    );

    const dock = document.querySelector('[data-floating-overlay-dock="true"]') as HTMLElement;
    expect(dock).not.toBeNull();
    expect(dock.className).toContain('fixed');
    expect(dock.className).toContain('right-4');
    expect(dock.className).toContain('z-floating');
    expect(dock.className).toContain('flex-col');
    expect(dock.className).toContain('items-end');
    expect(dock.className).toContain('gap-2');
    expect(dock.style.bottom).toBe('var(--app-overlay-dock-bottom)');
    expect(screen.getByTestId('push-card')).toBeInTheDocument();
    expect(screen.getByTestId('debug-pill')).toBeInTheDocument();
  });

  it('synchronizes --app-bulk-toolbar-offset on documentElement and reports dock clearance to DialogProvider', async () => {
    const { rerender } = render(
      <DialogProvider>
        <FloatingOverlayDock>
          <div data-testid="dock-child">Active overlay</div>
        </FloatingOverlayDock>
      </DialogProvider>,
    );

    const viewport = document.querySelector('ol') as HTMLElement;
    expect(viewport.className).toContain('z-toast');
    expect(viewport.style.bottom).not.toBe('');

    act(() => {
      setBulkToolbarOffset(72);
    });
    expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe('72px');

    act(() => {
      setBulkToolbarOffset(null);
    });
    expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe('');

    rerender(
      <DialogProvider>
        <FloatingOverlayDock>{null}</FloatingOverlayDock>
      </DialogProvider>,
    );
    await waitFor(() => {
      expect(viewport.style.bottom).toBe('');
    });
  });
});
