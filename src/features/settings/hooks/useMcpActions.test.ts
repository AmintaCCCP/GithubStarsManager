import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronMcpClientInfo } from '../../../types/electron-desktop-extensions';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  setMcpConfig: vi.fn(),
  updateRepository: vi.fn(),
  repositories: [] as Array<Record<string, unknown>>,
  saveLocalSnippet: vi.fn(),
  deleteLocalSnippet: vi.fn(),
  syncMcpElectronBridgeNow: vi.fn(),
  detectClients: vi.fn(),
  previewClientConfig: vi.fn(),
  applyClientConfig: vi.fn(),
  testBridgeConnection: vi.fn(),
  openClientConfigDir: vi.fn(),
  runtimeState: { status: 'stopped', error: null as string | null, url: null as string | null },
  unsubscribe: () => {},
}));

vi.mock('../../../services/localSnippetStorage', () => ({
  localSnippetStorage: {
    saveSnippet: mocks.saveLocalSnippet,
    deleteSnippet: mocks.deleteLocalSnippet,
  },
}));

vi.mock('../../../services/electronProxy', () => ({
  isElectron: () => true,
}));

vi.mock('../../../services/backendAdapter', () => ({
  backend: {
    isAvailable: false,
    backendUrl: null,
    getMcpStatus: vi.fn(),
    updateMcpConfig: vi.fn(),
  },
}));

vi.mock('../../../services/mcpElectronBridge', () => ({
  getMcpRuntimeState: () => mocks.runtimeState,
  subscribeMcpRuntimeState: () => mocks.unsubscribe,
  syncMcpElectronBridgeNow: mocks.syncMcpElectronBridgeNow,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

vi.mock('../../../utils/userFacingError', () => ({
  useUserFacingError: () => (error: unknown) =>
    error instanceof Error ? error.message : 'resolved-error',
}));

vi.mock('../../../store/useAppStore', () => {
  const getState = () => ({
    mcpConfig: {
      enabled: true,
      host: '127.0.0.1',
      port: 3927,
      token: 'gsm_mcp_test_token',
      redactSensitive: true,
    },
    setMcpConfig: mocks.setMcpConfig,
    updateRepository: mocks.updateRepository,
    repositories: mocks.repositories,
  });
  const useAppStore = (selector: (state: unknown) => unknown) => selector(getState());
  useAppStore.getState = getState;
  return { useAppStore };
});

import { useMcpActions } from './useMcpActions';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createClient(id: string): ElectronMcpClientInfo {
  return {
    id,
    name: id,
    installed: true,
    configPath: `/tmp/${id}.json`,
    configDir: '/tmp',
    recommendedTransport: 'stdio',
    status: 'configured',
  };
}

describe('useMcpActions', () => {
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    mocks.toast.mockClear();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.setMcpConfig.mockClear();
    mocks.updateRepository.mockClear();
    mocks.repositories = [];
    mocks.saveLocalSnippet.mockReset().mockResolvedValue(undefined);
    mocks.deleteLocalSnippet.mockReset().mockResolvedValue(undefined);
    mocks.syncMcpElectronBridgeNow.mockReset().mockResolvedValue({
      status: 'running',
      error: null,
      url: 'http://127.0.0.1:3927',
    });
    mocks.detectClients.mockReset().mockResolvedValue({ ok: true, clients: [] });
    mocks.previewClientConfig.mockReset();
    mocks.applyClientConfig.mockReset();
    mocks.testBridgeConnection.mockReset();
    mocks.openClientConfigDir.mockReset();

    window.electronAPI = {
      setProxy: vi.fn(),
      testProxy: vi.fn(),
      mcp: {
        detectClients: mocks.detectClients,
        previewClientConfig: mocks.previewClientConfig,
        applyClientConfig: mocks.applyClientConfig,
        testBridgeConnection: mocks.testBridgeConnection,
        openClientConfigDir: mocks.openClientConfigDir,
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    window.electronAPI = originalElectronAPI;
  });

  it('discards stale detectClients responses', async () => {
    const first = createDeferred<{ ok: boolean; clients: ElectronMcpClientInfo[] }>();
    const second = createDeferred<{ ok: boolean; clients: ElectronMcpClientInfo[] }>();
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));
    mocks.detectClients
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    let firstRun!: Promise<ElectronMcpClientInfo[]>;
    let secondRun!: Promise<ElectronMcpClientInfo[]>;
    act(() => {
      firstRun = result.current.detectClients!();
    });
    act(() => {
      secondRun = result.current.detectClients!();
    });

    await act(async () => {
      second.resolve({ ok: true, clients: [createClient('second')] });
      await secondRun;
    });
    expect(result.current.clients?.map((client) => client.id)).toEqual(['second']);
    expect(result.current.clientsLoading).toBe(false);

    await act(async () => {
      first.resolve({ ok: true, clients: [createClient('first')] });
      await firstRun;
    });
    expect(result.current.clients?.map((client) => client.id)).toEqual(['second']);
    expect(result.current.clientsLoading).toBe(false);
  });

  it('tracks concurrent applyClient calls per client id without clearing each other', async () => {
    const first = createDeferred<{ ok: boolean }>();
    const second = createDeferred<{ ok: boolean }>();
    mocks.applyClientConfig
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    let firstRun!: Promise<boolean>;
    let secondRun!: Promise<boolean>;
    act(() => {
      firstRun = result.current.applyClient!('first');
      secondRun = result.current.applyClient!('second');
    });
    expect(result.current.applyingClientIds?.has('first')).toBe(true);
    expect(result.current.applyingClientIds?.has('second')).toBe(true);

    await act(async () => {
      first.resolve({ ok: true });
      await firstRun;
    });
    expect(result.current.applyingClientIds?.has('first')).toBe(false);
    expect(result.current.applyingClientIds?.has('second')).toBe(true);
    expect(result.current.applyingClientId).toBe('second');

    await act(async () => {
      second.resolve({ ok: true });
      await secondRun;
    });
    expect(result.current.applyingClientIds?.size).toBe(0);
    expect(result.current.applyingClientId).toBeNull();
  });

  it('catches IPC rejections for previewClient, applyClient, and detectClients', async () => {
    mocks.previewClientConfig.mockRejectedValue(new Error('preview boom'));
    mocks.applyClientConfig.mockRejectedValue(new Error('apply boom'));
    mocks.detectClients.mockRejectedValueOnce(new Error('detect boom'));
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      expect(await result.current.previewClient!('cursor')).toBeNull();
      expect(await result.current.applyClient!('cursor')).toBe(false);
      expect(await result.current.detectClients!()).toEqual([]);
    });

    expect(mocks.toast).toHaveBeenCalledWith('useMcpActions.operation-failed', 'error');
    expect(result.current.error).toBe('apply boom');
    expect(result.current.applyingClientIds?.size).toBe(0);
    expect(result.current.clientsLoading).toBe(false);
  });

  it('catches resetToken sync failures and surfaces an error', async () => {
    mocks.syncMcpElectronBridgeNow.mockRejectedValueOnce(new Error('bridge boom'));
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.resetToken();
    });

    expect(result.current.error).toBe('bridge boom');
    expect(result.current.saving).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('useMcpActions.reset-failed', 'error');
  });

  it('ignores late preview rejections after unmount', async () => {
    const pending = createDeferred<never>();
    mocks.previewClientConfig.mockImplementationOnce(() => pending.promise);
    const { result, unmount } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    let previewPromise!: Promise<unknown>;
    act(() => {
      previewPromise = result.current.previewClient!('cursor');
    });
    unmount();
    pending.reject(new Error('late boom'));
    await previewPromise;

    expect(mocks.toast).not.toHaveBeenCalledWith('useMcpActions.operation-failed', 'error');
  });

  it('sets clientsError when detectClients returns ok: false or rejects, and clears it on retry', async () => {
    mocks.detectClients.mockResolvedValueOnce({
      ok: false,
      clients: [],
      error: 'permission denied',
    });
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(result.current.clientsError).toBe('permission denied'));

    mocks.detectClients.mockResolvedValueOnce({
      ok: true,
      clients: [createClient('cursor')],
      bridgeRuntime: {
        available: true,
        command: '/opt/homebrew/bin/node',
        source: 'common_path',
        error: null,
      },
    });
    await act(async () => {
      await result.current.detectClients!();
    });
    expect(result.current.clientsError).toBeNull();
    expect(result.current.clients).toHaveLength(1);
    expect(result.current.bridgeRuntime?.command).toBe('/opt/homebrew/bin/node');
  });

  it('tracks previewingClientId while previewClientConfig is in flight', async () => {
    const pending = createDeferred<{ ok: boolean; clientId: string }>();
    mocks.previewClientConfig.mockImplementationOnce(() => pending.promise);
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    let previewRun!: Promise<unknown>;
    act(() => {
      previewRun = result.current.previewClient!('claude-desktop');
    });
    expect(result.current.previewingClientId).toBe('claude-desktop');

    await act(async () => {
      pending.resolve({ ok: true, clientId: 'claude-desktop' });
      await previewRun;
    });
    expect(result.current.previewingClientId).toBeNull();
  });

  it('triggers debounced detectClients after setRedactSensitive syncs', async () => {
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.setRedactSensitive!(false);
    });

    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(2));
  });

  it('batch-syncs outdated clients with a single detectClients refresh and single summary toast, preserving tokenJustReset on partial failure', async () => {
    const outdatedClients: ElectronMcpClientInfo[] = [
      { ...createClient('claude-desktop'), name: 'Claude Desktop', status: 'token_outdated' },
      { ...createClient('cursor'), name: 'Cursor', status: 'token_outdated' },
      { ...createClient('windsurf'), name: 'Windsurf', status: 'token_outdated' },
    ];
    mocks.detectClients.mockResolvedValue({ ok: true, clients: outdatedClients });

    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(result.current.clients).toHaveLength(3));

    // Trigger resetToken so tokenJustReset becomes true
    await act(async () => {
      await result.current.resetToken();
    });
    expect(result.current.tokenJustReset).toBe(true);
    mocks.toast.mockClear();
    mocks.detectClients.mockClear();

    // Partial failure: 2 succeed, 1 fails
    mocks.applyClientConfig
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'EACCES' })
      .mockResolvedValueOnce({ ok: true });

    await act(async () => {
      await result.current.syncOutdatedClients!();
    });

    expect(mocks.detectClients).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('mcpSettingsPanel.batch-sync-partial', 'error');
    expect(result.current.tokenJustReset).toBe(true);
    expect(result.current.lastSyncFailedClients).toEqual(['Cursor']);

    // All succeed on retry -> clears tokenJustReset & lastSyncFailedClients
    mocks.toast.mockClear();
    mocks.detectClients.mockClear();
    mocks.applyClientConfig.mockResolvedValue({ ok: true });

    await act(async () => {
      await result.current.syncOutdatedClients!();
    });

    expect(mocks.detectClients).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('mcpSettingsPanel.batch-sync-success', 'success');
    expect(result.current.tokenJustReset).toBe(false);
    expect(result.current.lastSyncFailedClients).toEqual([]);
  });

  it('shows readable error toast when openClientConfigDir returns ok: false', async () => {
    mocks.openClientConfigDir.mockResolvedValueOnce({
      ok: false,
      errorCode: 'DIR_NOT_FOUND',
      error: 'Configuration directory does not exist yet',
    });
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.openClientConfigDir!('/tmp/missing-dir');
    });

    expect(mocks.toast).toHaveBeenCalledWith('mcpSettingsPanel.open-config-dir-not-found', 'error');
  });

  it('ignores overlapping syncOutdatedClients calls and stops the loop after unmount', async () => {
    const first = createDeferred<{ ok: boolean }>();
    const second = createDeferred<{ ok: boolean }>();
    const outdatedClients = [
      {
        ...createClient('claude-desktop'),
        name: 'Claude Desktop',
        status: 'token_outdated' as const,
      },
      { ...createClient('cursor'), name: 'Cursor', status: 'token_outdated' as const },
    ];
    mocks.detectClients.mockResolvedValue({ ok: true, clients: outdatedClients });
    mocks.applyClientConfig
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const { result, unmount } = renderHook(() => useMcpActions());
    await waitFor(() => expect(result.current.clients).toHaveLength(2));

    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    act(() => {
      firstRun = result.current.syncOutdatedClients!();
      secondRun = result.current.syncOutdatedClients!();
    });

    expect(mocks.applyClientConfig).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => {
      first.resolve({ ok: true });
      await Promise.all([firstRun, secondRun]);
    });
    expect(mocks.applyClientConfig).toHaveBeenCalledTimes(1);
  });

  it('persists redactSensitive to backend in backend mode and rolls back on failure', async () => {
    const { backend } = await import('../../../services/backendAdapter');
    const mutableBackend = backend as unknown as {
      isAvailable: boolean;
      getMcpStatus: ReturnType<typeof vi.fn>;
      updateMcpConfig: ReturnType<typeof vi.fn>;
    };
    mutableBackend.isAvailable = true;
    mutableBackend.getMcpStatus.mockResolvedValue({
      enabled: true,
      token: 'gsm_mcp_backend',
      redactSensitive: true,
      endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
    });
    mutableBackend.updateMcpConfig
      .mockResolvedValueOnce({ enabled: true, redactSensitive: false })
      .mockRejectedValueOnce(new Error('backend-save-failed'));

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(result.current.backendMode).toBe(true));

      await act(async () => {
        await result.current.setRedactSensitive?.(false);
      });
      expect(mutableBackend.updateMcpConfig).toHaveBeenCalledWith({ redactSensitive: false });
      expect(mocks.setMcpConfig).toHaveBeenCalledWith({ redactSensitive: false });

      // Failure rolls back to previous value and toasts error
      mocks.setMcpConfig.mockClear();
      mocks.toast.mockClear();
      await act(async () => {
        await result.current.setRedactSensitive?.(false);
      });
      expect(mocks.setMcpConfig).toHaveBeenCalledWith({ redactSensitive: false });
      expect(mocks.setMcpConfig).toHaveBeenLastCalledWith({ redactSensitive: true });
      expect(mocks.toast).toHaveBeenCalledWith('useMcpActions.operation-failed', 'error');
    } finally {
      mutableBackend.isAvailable = false;
    }
  });

  it('invalidates bridgeTestResult on toggle(false) and resetToken()', async () => {
    mocks.runtimeState = { status: 'running', error: null, url: 'http://127.0.0.1:3927' };
    mocks.testBridgeConnection.mockResolvedValue({ ok: true, latencyMs: 12, toolCount: 9 });
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.testBridgeConnection?.();
    });
    expect(result.current.bridgeTestResult?.ok).toBe(true);

    await act(async () => {
      await result.current.resetToken();
    });
    expect(result.current.bridgeTestResult).toBeNull();

    await act(async () => {
      await result.current.testBridgeConnection?.();
    });
    expect(result.current.bridgeTestResult?.ok).toBe(true);

    await act(async () => {
      await result.current.toggle(false);
    });
    expect(result.current.bridgeTestResult).toBeNull();
  });

  it('auto-clears tokenJustReset when detectClients reports only url outdated reason', async () => {
    mocks.detectClients
      .mockResolvedValueOnce({ ok: true, clients: [] })
      .mockResolvedValueOnce({
        ok: true,
        clients: [
          {
            ...createClient('cursor'),
            status: 'token_outdated',
            outdatedReasons: ['token'],
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        clients: [
          {
            ...createClient('cursor'),
            status: 'token_outdated',
            outdatedReasons: ['url'],
          },
        ],
      });
    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.resetToken();
    });
    expect(result.current.tokenJustReset).toBe(true);

    await act(async () => {
      await result.current.detectClients?.();
    });
    expect(result.current.tokenJustReset).toBe(false);
  });

  it('blocks clearPreview while preview client is actively applying', async () => {
    const applyDeferred = createDeferred<{ ok: boolean }>();
    mocks.previewClientConfig.mockResolvedValue({
      ok: true,
      clientId: 'cursor',
      clientName: 'Cursor',
      configPath: '/tmp/cursor.json',
      diffLines: [{ type: 'added', text: '"mcpServers": {}' }],
    });
    mocks.applyClientConfig.mockImplementation(() => applyDeferred.promise);

    const { result } = renderHook(() => useMcpActions());
    await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.previewClient?.('cursor');
    });
    expect(result.current.previewData?.clientId).toBe('cursor');

    let applyPromise!: Promise<boolean>;
    act(() => {
      applyPromise = result.current.applyClient!('cursor');
    });
    expect(result.current.applyingClientIds?.has('cursor')).toBe(true);

    act(() => {
      result.current.clearPreview?.();
    });
    // Still open while applying
    expect(result.current.previewData?.clientId).toBe('cursor');

    await act(async () => {
      applyDeferred.resolve({ ok: true });
      await applyPromise;
    });
    expect(result.current.applyingClientIds?.has('cursor')).toBe(false);
  });

  it('deletes newly created local snippet from localSnippetStorage and refreshes snapshot when undoing gsm_save_local_snippet', async () => {
    mocks.runtimeState = { status: 'running', error: null, url: 'http://127.0.0.1:3927/mcp' };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/mcp/admin/history/hist-new-snip/undo')) {
        return new Response(
          JSON.stringify({
            ok: true,
            id: 'hist-new-snip',
            revertedRecord: {
              tool: 'gsm_save_local_snippet',
              targetId: 'mcp-snippet-new-1',
              beforeState: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ pending: [], history: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));
      mocks.syncMcpElectronBridgeNow.mockClear();

      await act(async () => {
        await result.current.undoCurationHistory?.('hist-new-snip');
      });

      expect(mocks.deleteLocalSnippet).toHaveBeenCalledWith('mcp-snippet-new-1');
      expect(mocks.syncMcpElectronBridgeNow).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      mocks.runtimeState = { status: 'stopped', error: null, url: null };
    }
  });

  it('explicitly clears originally empty repo curation fields to undefined when undoing gsm_update_repo_curation', async () => {
    mocks.runtimeState = { status: 'running', error: null, url: 'http://127.0.0.1:3927/mcp' };
    mocks.repositories = [
      {
        id: 42,
        full_name: 'acme/alpha',
        custom_category: 'AI',
        custom_notes: 'written by mcp',
        custom_alias: 'alpha-alias',
        adoption_status: 'adopted',
        custom_tags: ['mcp'],
      },
    ];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/mcp/admin/history/hist-curation-1/undo')) {
        return new Response(
          JSON.stringify({
            ok: true,
            id: 'hist-curation-1',
            revertedRecord: {
              tool: 'gsm_update_repo_curation',
              targetId: '42',
              beforeState: {
                id: 42,
                custom_category: null,
                custom_tags: [],
                custom_notes: null,
                custom_alias: null,
                adoption_status: null,
                last_edited: '2026-01-01T00:00:00.000Z',
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ pending: [], history: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(mocks.detectClients).toHaveBeenCalledTimes(1));

      await act(async () => {
        await result.current.undoCurationHistory?.('hist-curation-1');
      });

      expect(mocks.updateRepository).toHaveBeenCalledTimes(1);
      const updated = mocks.updateRepository.mock.calls[0][0] as Record<string, unknown>;
      expect(updated.custom_category).toBeUndefined();
      expect(updated.custom_notes).toBeUndefined();
      expect(updated.custom_alias).toBeUndefined();
      expect(updated.adoption_status).toBeUndefined();
      expect(updated.custom_tags).toEqual([]);
    } finally {
      fetchSpy.mockRestore();
      mocks.runtimeState = { status: 'stopped', error: null, url: null };
    }
  });

  it('does not pollute localStorage when backend updateMcpConfig fails in setDomainEnabled or setWritePolicy', async () => {
    const { backend } = await import('../../../services/backendAdapter');
    const mutableBackend = backend as unknown as {
      isAvailable: boolean;
      getMcpStatus: ReturnType<typeof vi.fn>;
      updateMcpConfig: ReturnType<typeof vi.fn>;
    };
    window.localStorage.setItem(
      'gsm.mcp.domains.v1',
      JSON.stringify({
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: true,
        curationWrite: false,
      }),
    );
    window.localStorage.setItem('gsm.mcp.writePolicy.v1', 'disabled');

    mutableBackend.isAvailable = true;
    mutableBackend.getMcpStatus.mockResolvedValue({
      enabled: true,
      token: 'gsm_mcp_backend',
      redactSensitive: true,
      domains: {
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: false,
        curationWrite: false,
      },
      writePolicy: 'disabled',
      endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
    });
    mutableBackend.updateMcpConfig.mockRejectedValue(new Error('backend-error'));

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(result.current.backendMode).toBe(true));

      await act(async () => {
        await result.current.setDomainEnabled?.('curationWrite', true);
      });
      expect(result.current.domains?.curationWrite).toBe(false);
      expect(JSON.parse(window.localStorage.getItem('gsm.mcp.domains.v1') || '{}')).toMatchObject({
        curationWrite: false,
      });

      await act(async () => {
        await result.current.setWritePolicy?.('safe_auto');
      });
      expect(result.current.writePolicy).toBe('disabled');
      expect(window.localStorage.getItem('gsm.mcp.writePolicy.v1')).toBe('disabled');
    } finally {
      mutableBackend.isAvailable = false;
      window.localStorage.removeItem('gsm.mcp.domains.v1');
      window.localStorage.removeItem('gsm.mcp.writePolicy.v1');
    }
  });

  it('blocks confirm writePolicy in backend mode, exposes supportedWritePolicies, and supports migrating legacy confirm', async () => {
    const { backend } = await import('../../../services/backendAdapter');
    const mutableBackend = backend as unknown as {
      isAvailable: boolean;
      getMcpStatus: ReturnType<typeof vi.fn>;
      updateMcpConfig: ReturnType<typeof vi.fn>;
    };

    window.localStorage.setItem('gsm.mcp.writePolicy.v1', 'disabled');
    mutableBackend.isAvailable = true;
    mutableBackend.getMcpStatus.mockResolvedValue({
      enabled: true,
      token: 'gsm_mcp_backend',
      redactSensitive: true,
      domains: {
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: false,
        curationWrite: true,
      },
      writePolicy: 'confirm',
      supportedWritePolicies: ['disabled', 'safe_auto'],
      endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
      vectorAvailable: false,
      vectorReason: null,
    });
    mutableBackend.updateMcpConfig.mockResolvedValue({
      enabled: true,
      token: 'gsm_mcp_backend',
      redactSensitive: true,
      domains: {
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: false,
        curationWrite: true,
      },
      writePolicy: 'safe_auto',
      supportedWritePolicies: ['disabled', 'safe_auto'],
      endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
    });

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(result.current.backendMode).toBe(true));

      expect(result.current.writePolicy).toBe('confirm');
      expect(result.current.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);

      // Attempting to save unsupported "confirm" in backend mode is blocked before calling backend
      await act(async () => {
        await result.current.setWritePolicy?.('confirm');
      });
      expect(mutableBackend.updateMcpConfig).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(
        'mcpSettingsPanel.write-policy-confirm-desktop-only-toast',
        'error',
      );
      expect(window.localStorage.getItem('gsm.mcp.writePolicy.v1')).toBe('disabled');

      // Switching to supported "safe_auto" succeeds
      await act(async () => {
        await result.current.setWritePolicy?.('safe_auto');
      });
      expect(mutableBackend.updateMcpConfig).toHaveBeenCalledWith({ writePolicy: 'safe_auto' });
      expect(result.current.writePolicy).toBe('safe_auto');
      expect(window.localStorage.getItem('gsm.mcp.writePolicy.v1')).toBe('safe_auto');
    } finally {
      mutableBackend.isAvailable = false;
      window.localStorage.removeItem('gsm.mcp.writePolicy.v1');
    }
  });

  it('continues supporting confirm writePolicy in Electron local mode', async () => {
    window.localStorage.setItem('gsm.mcp.writePolicy.v1', 'disabled');
    try {
      const { result } = renderHook(() => useMcpActions());
      expect(result.current.backendMode).toBe(false);
      expect(result.current.supportedWritePolicies).toEqual(['disabled', 'confirm', 'safe_auto']);

      await act(async () => {
        await result.current.setWritePolicy?.('confirm');
      });
      expect(result.current.writePolicy).toBe('confirm');
      expect(window.localStorage.getItem('gsm.mcp.writePolicy.v1')).toBe('confirm');
    } finally {
      window.localStorage.removeItem('gsm.mcp.writePolicy.v1');
    }
  });

  it('blocks safe_auto with generic backend-unsupported toast when backend supportedWritePolicies is ["disabled"]', async () => {
    const { backend } = await import('../../../services/backendAdapter');
    const mutableBackend = backend as unknown as {
      isAvailable: boolean;
      getMcpStatus: ReturnType<typeof vi.fn>;
      updateMcpConfig: ReturnType<typeof vi.fn>;
    };

    window.localStorage.setItem('gsm.mcp.writePolicy.v1', 'disabled');
    mutableBackend.isAvailable = true;
    mutableBackend.getMcpStatus.mockResolvedValue({
      enabled: true,
      token: 'gsm_mcp_backend',
      redactSensitive: true,
      domains: {
        repos: true,
        releases: true,
        snippets: true,
        localWorkspace: false,
        curationWrite: true,
      },
      writePolicy: 'disabled',
      supportedWritePolicies: ['disabled'],
      endpoints: { streamableHttp: '/mcp', sse: '/sse', messages: '/messages' },
      vectorAvailable: false,
      vectorReason: null,
    });

    try {
      const { result } = renderHook(() => useMcpActions());
      await waitFor(() => expect(result.current.backendMode).toBe(true));

      expect(result.current.supportedWritePolicies).toEqual(['disabled']);

      await act(async () => {
        await result.current.setWritePolicy?.('safe_auto');
      });
      expect(mutableBackend.updateMcpConfig).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(
        'mcpSettingsPanel.write-policy-backend-unsupported-toast',
        'error',
      );
      expect(result.current.writePolicy).toBe('disabled');
      expect(window.localStorage.getItem('gsm.mcp.writePolicy.v1')).toBe('disabled');

      mocks.toast.mockClear();
      await act(async () => {
        await result.current.setWritePolicy?.('confirm');
      });
      expect(mutableBackend.updateMcpConfig).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(
        'mcpSettingsPanel.write-policy-confirm-desktop-only-toast',
        'error',
      );
    } finally {
      mutableBackend.isAvailable = false;
      window.localStorage.removeItem('gsm.mcp.writePolicy.v1');
    }
  });
});
