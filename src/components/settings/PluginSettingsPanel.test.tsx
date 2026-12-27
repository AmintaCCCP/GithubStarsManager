import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginSettingsPanel } from './PluginSettingsPanel';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';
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
    getSearchEndpoint: vi.fn(),
    configureWebSearch: vi.fn(),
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
    getSearchEndpoint: mocks.getSearchEndpoint,
    configureWebSearch: mocks.configureWebSearch,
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
    mocks.getSearchEndpoint.mockResolvedValue({ endpoint: '' });
    mocks.configureWebSearch.mockResolvedValue({ success: true });
    mocks.refresh.mockResolvedValue(undefined);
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

  it('renders the local plugin trust warning as a static notice without role=status', async () => {
    render(<PluginSettingsPanel t={t} />);

    const warning = await screen.findByText(/Local plugins with worker\.js are trusted code/);
    expect(warning).not.toHaveAttribute('role');
    expect(warning).not.toHaveAttribute('aria-live');
  });

  it('tracks SearXNG endpoint dirty state, validates invalid URLs inline, allows local HTTP, and resets on discard', async () => {
    mocks.getSearchEndpoint.mockResolvedValue({ endpoint: 'http://localhost:8080' });
    const holder: { current: SettingsDirtyRegistration | null } = { current: null };
    const registerDirtyState = (entry: SettingsDirtyRegistration | null) => {
      holder.current = entry;
    };

    render(
      <SettingsDirtyContext value={{ registerDirtyState }}>
        <PluginSettingsPanel t={t} />
      </SettingsDirtyContext>,
    );

    const input = await screen.findByLabelText(
      t('pluginSettingsPanel.plugin-web-search-service-searxng'),
    );
    await waitFor(() => {
      expect(input).toHaveValue('http://localhost:8080');
    });
    expect(holder.current?.isDirty).toBe(false);

    fireEvent.change(input, { target: { value: 'not-a-url' } });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: /Save/i }));
    await waitFor(() => {
      expect(input).toHaveAttribute('aria-invalid', 'true');
    });
    expect(document.activeElement).toBe(input);
    expect(mocks.configureWebSearch).not.toHaveBeenCalled();

    holder.current?.onDiscard?.();
    await waitFor(() => {
      expect(input).toHaveValue('http://localhost:8080');
      expect(holder.current?.isDirty).toBe(false);
    });

    fireEvent.change(input, { target: { value: 'http://127.0.0.1:8888' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/i }));
    await waitFor(() => {
      expect(mocks.configureWebSearch).toHaveBeenCalledWith('http://127.0.0.1:8888');
    });
    await waitFor(() => {
      expect(holder.current?.isDirty).toBe(false);
    });
  });
});
