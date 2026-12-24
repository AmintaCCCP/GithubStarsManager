import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginSettingsPanel } from './PluginSettingsPanel';
import { makeT } from '../../i18n/useT';
import type { InstalledPlugin } from '../../plugins/types';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const snapshot = { plugins: [] as InstalledPlugin[], invalidPlugins: [] };
  return {
    isSupported: vi.fn(() => true),
    refresh: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    installLocal: vi.fn(),
    uninstall: vi.fn(),
    openPluginsDir: vi.fn(),
    getIconOverride: vi.fn(() => null),
    setIconOverride: vi.fn(),
    toast: vi.fn(),
    confirm: vi.fn(),
    store: {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot() {
        return snapshot;
      },
    },
  };
});

vi.mock('../../plugins/pluginClient', () => ({
  pluginClient: {
    isSupported: mocks.isSupported,
    openPluginsDir: mocks.openPluginsDir,
    getSearchEndpoint: vi.fn().mockResolvedValue({ endpoint: '' }),
  },
}));

vi.mock('../../plugins/pluginRegistry', () => ({
  pluginRegistry: {
    subscribe: mocks.store.subscribe,
    getSnapshot: mocks.store.getSnapshot,
    refresh: mocks.refresh,
    enable: mocks.enable,
    disable: mocks.disable,
    installLocal: mocks.installLocal,
    uninstall: mocks.uninstall,
  },
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('./PluginRegistrySection', () => ({
  PluginRegistrySection: () => <div data-testid="plugin-registry-section" />,
}));

vi.mock('./PluginMarketplaceDialog', () => ({
  PluginMarketplaceDialog: () => null,
}));

const t = makeT('en', 'app');

describe('PluginSettingsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders PluginListSkeleton while scanning local plugins with empty snapshot', async () => {
    let resolveRefresh!: () => void;
    mocks.refresh.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveRefresh = resolve;
      }),
    );

    const { container } = render(<PluginSettingsPanel t={t} />);

    const skeleton = await waitFor(() => {
      const el = container.querySelector('[data-slot="plugin-list-skeleton"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });

    expect(skeleton).toHaveAttribute('role', 'status');
    expect(skeleton).toHaveAttribute('aria-live', 'polite');
    expect(skeleton).toHaveTextContent('Scanning plugins…');
    expect(
      container.querySelector('[data-slot="plugin-list-skeleton"] svg.animate-spin'),
    ).toBeNull();

    resolveRefresh();
    await waitFor(() => {
      expect(container.querySelector('[data-slot="plugin-list-skeleton"]')).toBeNull();
    });
  });
});
