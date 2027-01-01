import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsDirtyContext, type SettingsDirtyRegistration } from './SettingsDirtyContext';
import { DialogProvider } from '../../hooks/useDialog';
import { useAppStore } from '../../store/useAppStore';
import { changeAppLanguage, i18n } from '../../i18n';
import { VectorSearchSettings } from './VectorSearchSettings';
import { NetworkPanel } from './NetworkPanel';
import { BackendPanel } from './BackendPanel';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../../services/electronProxy', () => ({
  isElectron: vi.fn(() => true),
  electronProxy: {
    setProxy: vi.fn().mockResolvedValue(undefined),
    testProxy: vi.fn().mockResolvedValue({ success: true }),
  },
}));

vi.mock('../../services/backendAdapter', () => ({
  backend: {
    isAvailable: false,
    backendUrl: null,
    configuredUrl: null,
    init: vi.fn().mockResolvedValue(undefined),
    checkHealth: vi.fn().mockResolvedValue(null),
    verifyAuthDetails: vi.fn().mockResolvedValue({ ok: false, code: 'UNAUTHORIZED' }),
    rememberActiveUrl: vi.fn(),
  },
}));

describe('Settings sub-panel dirty-state registration', () => {
  const getT = () => {
    const fixed = i18n.getFixedT('en', 'app');
    return (key: string, params?: Record<string, unknown>) => fixed(key, params ?? {}) as string;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      embeddingConfigs: [],
      activeEmbeddingConfig: null,
      vectorSearchConfig: {
        enabled: false,
        workerUrl: '',
        authToken: '',
        embeddingConfigId: '',
        indexMode: 'description',
        readmeMaxChars: 6000,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
        batchSize: 32,
        embedConcurrency: 1,
      },
      proxyConfig: {
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
      },
      rpcDownloadConfig: {
        enabled: false,
        host: '127.0.0.1',
        port: 6800,
      },
      customCategories: [],
      hiddenDefaultCategoryIds: [],
      defaultCategoryOverrides: {},
      categoryOrder: [],
      backendApiSecret: null,
    });
    await changeAppLanguage('en');
  });

  it('VectorSearchSettings registers isDirty when a field changes and clears on unmount', () => {
    useAppStore.setState({
      vectorSearchConfig: {
        ...useAppStore.getState().vectorSearchConfig,
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
      },
    });
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    const { unmount } = render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <VectorSearchSettings t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);

    const workerUrlInput = screen.getByPlaceholderText(/workers\.dev/i);
    fireEvent.change(workerUrlInput, { target: { value: 'https://demo.workers.dev' } });
    expect(tracker.latest?.isDirty).toBe(true);
    expect(typeof tracker.latest?.onSave).toBe('function');
    expect(typeof tracker.latest?.onDiscard).toBe('function');

    unmount();
    expect(tracker.latest).toBeNull();
  });

  it('NetworkPanel registers isDirty when proxy host is modified', () => {
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <NetworkPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);
    fireEvent.change(screen.getByLabelText(/^Host$/i), { target: { value: '192.168.1.10' } });
    expect(tracker.latest?.isDirty).toBe(true);
    expect(typeof tracker.latest?.onSave).toBe('function');
    expect(typeof tracker.latest?.onDiscard).toBe('function');
  });

  it('BackendPanel registers isDirty when backend URL or secret input is modified', () => {
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <BackendPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);
    fireEvent.change(screen.getByLabelText(/Backend URL/i), {
      target: { value: 'https://backend.example.com' },
    });
    expect(tracker.latest?.isDirty).toBe(true);
    expect(typeof tracker.latest?.onSave).toBe('function');
    expect(typeof tracker.latest?.onDiscard).toBe('function');
  });

  it('VectorSearchSettings stays clean when activeConfig has missing/undefined optional fields and disables password autofill', () => {
    useAppStore.setState({
      vectorSearchConfig: {
        ...useAppStore.getState().vectorSearchConfig,
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
      },
      activeEmbeddingConfig: 'emb-partial',
      embeddingConfigs: [
        {
          id: 'emb-partial',
          name: 'Partial',
          apiType: '' as never,
          baseUrl: undefined as never,
          apiKey: undefined as never,
          model: undefined as never,
          dimensions: 0,
          isActive: true,
        },
      ],
    });
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <VectorSearchSettings t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);
    expect(document.getElementById('embedding-api-key')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    expect(document.getElementById('vectorize-auth-token')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
  });

  it('NetworkPanel normalizes empty vs undefined auth fields without false dirty state', () => {
    useAppStore.setState({
      proxyConfig: {
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
        username: '',
        password: '',
      },
    });
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <NetworkPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);

    // Open optional authentication fields, type a username, then clear it (sets undefined vs store '')
    fireEvent.click(screen.getByRole('button', { name: /Authentication/i }));
    const usernameInput = document.getElementById('proxy-username') as HTMLInputElement;
    const passwordInput = document.getElementById('proxy-password') as HTMLInputElement;
    expect(passwordInput).toHaveAttribute('autocomplete', 'new-password');

    fireEvent.change(usernameInput, { target: { value: 'alice' } });
    expect(tracker.latest?.isDirty).toBe(true);

    fireEvent.change(usernameInput, { target: { value: '' } });
    expect(tracker.latest?.isDirty).toBe(false);
  });

  it('BackendPanel keeps clean state when backendApiSecret hydrates externally and sets autoComplete="new-password"', () => {
    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    const { rerender } = render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <BackendPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);
    expect(document.getElementById('backend-api-secret')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );

    useAppStore.setState({ backendApiSecret: 'restored-secret-from-backend' });
    rerender(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <BackendPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    expect(tracker.latest?.isDirty).toBe(false);
  });

  it('BackendPanel keeps typed secretInput and dirty state when testConnection fails auth', async () => {
    const { backend } = await import('../../services/backendAdapter');
    let resolveVerify!: (value: { ok: boolean; code?: 'UNAUTHORIZED' }) => void;
    vi.mocked(backend.checkHealth).mockResolvedValue({
      status: 'ok',
      version: '0.1.0',
      timestamp: '2026-12-25T00:00:00Z',
    });
    vi.mocked(backend.verifyAuthDetails).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVerify = resolve;
        }),
    );

    const tracker: { latest: SettingsDirtyRegistration | null } = { latest: null };
    render(
      <DialogProvider>
        <SettingsDirtyContext
          value={{
            registerDirtyState: (entry) => {
              tracker.latest = entry;
            },
          }}
        >
          <BackendPanel t={getT()} />
        </SettingsDirtyContext>
      </DialogProvider>,
    );

    await screen.findByText('Connected');

    const secretInput = document.getElementById('backend-api-secret') as HTMLInputElement;
    fireEvent.change(secretInput, { target: { value: 'wrong-secret' } });
    expect(tracker.latest?.isDirty).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Test Connection/i }));
    await waitFor(() => {
      expect(backend.verifyAuthDetails).toHaveBeenCalledTimes(1);
    });
    expect(useAppStore.getState().backendApiSecret).toBe('wrong-secret');

    // Fail auth and revert store; secretInput must NOT be wiped.
    resolveVerify({ ok: false, code: 'UNAUTHORIZED' });
    await waitFor(() => {
      expect(useAppStore.getState().backendApiSecret).toBeNull();
    });

    expect(secretInput).toHaveValue('wrong-secret');
    expect(tracker.latest?.isDirty).toBe(true);
  });
});
