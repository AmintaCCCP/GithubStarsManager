import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronMcpClientInfo } from '../../../types/electron-desktop-extensions';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  setMcpConfig: vi.fn(),
  syncMcpElectronBridgeNow: vi.fn(),
  detectClients: vi.fn(),
  previewClientConfig: vi.fn(),
  applyClientConfig: vi.fn(),
  testBridgeConnection: vi.fn(),
  openClientConfigDir: vi.fn(),
  runtimeState: { status: 'stopped', error: null, url: null },
  unsubscribe: () => {},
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

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      mcpConfig: {
        enabled: true,
        host: '127.0.0.1',
        port: 3927,
        token: 'gsm_mcp_test_token',
        redactSensitive: true,
      },
      setMcpConfig: mocks.setMcpConfig,
    }),
}));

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
});
