import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNetworkActions } from './useNetworkActions';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  setProxyConfig: vi.fn(),
  setRpcDownloadConfig: vi.fn(),
  backendInit: vi.fn(),
  electronSetProxy: vi.fn(),
  electronTestProxy: vi.fn(),
  testRpcDownload: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../../../services/backendAdapter', () => ({
  backend: {
    isAvailable: false,
    backendUrl: undefined,
    init: mocks.backendInit,
  },
}));
vi.mock('../../../services/electronProxy', () => ({
  isElectron: () => false,
  electronProxy: { setProxy: mocks.electronSetProxy, testProxy: mocks.electronTestProxy },
}));
vi.mock('../../../services/rpcDownloadService', () => ({ testRpcDownload: mocks.testRpcDownload }));

const proxyConfig = {
  enabled: true,
  type: 'http' as const,
  host: '127.0.0.1',
  port: 7890,
  username: 'user',
  password: 'proxy-password',
};
const rpcDownloadConfig = {
  enabled: true,
  host: '127.0.0.1',
  port: 6800,
  secret: 'rpc-secret',
};

const storeState = {
  language: 'zh',
  proxyConfig,
  setProxyConfig: mocks.setProxyConfig,
  rpcDownloadConfig,
  setRpcDownloadConfig: mocks.setRpcDownloadConfig,
  backendApiSecret: null,
};

const mockUseAppStore = vi.mocked(useAppStore);

describe('useNetworkActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.backendInit.mockResolvedValue(undefined);
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    Object.assign(mockUseAppStore, { getState: () => storeState });
  });

  it('keeps settings usable when the optional backend is unavailable', async () => {
    const { result } = renderHook(() => useNetworkActions());

    expect(result.current.canUseProxy).toBe(false);
    await act(async () => {
      await result.current.testRpc();
    });
    expect(mocks.testRpcDownload).toHaveBeenCalledWith(rpcDownloadConfig, undefined);
  });

  it('passes the proxy password to the Store so it persists with the proxy configuration', async () => {
    const { result } = renderHook(() => useNetworkActions());

    await act(async () => {
      await result.current.saveProxy();
    });

    expect(mocks.setProxyConfig).toHaveBeenCalledWith(
      expect.objectContaining({ password: 'proxy-password' }),
    );
  });

  it('passes the RPC secret to the store action so its intentional persistence is retained', async () => {
    const { result } = renderHook(() => useNetworkActions());

    await act(async () => {
      await result.current.saveRpc();
    });

    expect(mocks.setRpcDownloadConfig).toHaveBeenCalledWith(
      expect.objectContaining({ secret: 'rpc-secret' }),
    );
  });

  it('validates required host and port range 1-65535 for proxy and RPC without restricting local hosts', () => {
    const { result } = renderHook(() => useNetworkActions());

    expect(result.current.validateProxy()).toEqual({});
    expect(result.current.validateRpc()).toEqual({});

    act(() => {
      result.current.setForm({ ...proxyConfig, host: '   ', port: 0 });
      result.current.setRpcForm({ ...rpcDownloadConfig, host: '', port: 70000 });
    });

    const proxyErrors = result.current.validateProxy();
    expect(proxyErrors.proxyHost).toBeTruthy();
    expect(proxyErrors.proxyPort).toBeTruthy();

    const rpcErrors = result.current.validateRpc();
    expect(rpcErrors.rpcHost).toBeTruthy();
    expect(rpcErrors.rpcPort).toBeTruthy();
  });
});
