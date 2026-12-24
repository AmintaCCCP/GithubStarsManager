import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const calls: string[] = [];
  const unsubscribe = vi.fn(() => calls.push('unsubscribe'));
  return {
    calls,
    unsubscribe,
    backend: {
      init: vi.fn(async () => {
        calls.push('backend.init');
      }),
      isAvailable: true,
    },
    tryRestoreAuthFromBackend: vi.fn(async () => {
      calls.push('restore-auth');
      return false;
    }),
    syncLocalGitHubTokenToBackend: vi.fn(async () => {
      calls.push('sync-local-token');
    }),
    syncFromBackend: vi.fn(async () => {
      calls.push('sync-from-backend');
    }),
    startAutoSync: vi.fn(() => {
      calls.push('start-auto-sync');
      return unsubscribe;
    }),
    stopAutoSync: vi.fn(() => {
      calls.push('stop-auto-sync');
    }),
    startMcpElectronBridge: vi.fn(() => {
      calls.push('start-mcp');
    }),
    refreshMcpElectronBridge: vi.fn(() => {
      calls.push('refresh-mcp');
    }),
    stopMcpElectronBridge: vi.fn(() => {
      calls.push('stop-mcp');
    }),
    startPluginSnapshotBridge: vi.fn(() => {
      calls.push('start-plugin-snapshot');
    }),
    stopPluginSnapshotBridge: vi.fn(() => {
      calls.push('stop-plugin-snapshot');
    }),
    pluginClient: {
      isSupported: vi.fn(() => true),
    },
    pluginRegistry: {
      ensureLoaded: vi.fn(async () => {
        calls.push('ensure-plugins-loaded');
      }),
    },
  };
});

vi.mock('../../../services/backendAdapter', () => ({ backend: mocks.backend }));
vi.mock('../../../services/autoSync', () => ({
  tryRestoreAuthFromBackend: mocks.tryRestoreAuthFromBackend,
  syncLocalGitHubTokenToBackend: mocks.syncLocalGitHubTokenToBackend,
  syncFromBackend: mocks.syncFromBackend,
  startAutoSync: mocks.startAutoSync,
  stopAutoSync: mocks.stopAutoSync,
}));
vi.mock('../../../services/mcpElectronBridge', () => ({
  startMcpElectronBridge: mocks.startMcpElectronBridge,
  refreshMcpElectronBridge: mocks.refreshMcpElectronBridge,
  stopMcpElectronBridge: mocks.stopMcpElectronBridge,
}));
vi.mock('../../../plugins/pluginSnapshotBridge', () => ({
  startPluginSnapshotBridge: mocks.startPluginSnapshotBridge,
  stopPluginSnapshotBridge: mocks.stopPluginSnapshotBridge,
}));
vi.mock('../../../plugins/pluginClient', () => ({
  pluginClient: mocks.pluginClient,
}));
vi.mock('../../../plugins/pluginRegistry', () => ({
  pluginRegistry: mocks.pluginRegistry,
}));

import { useBackendLifecycle } from './useBackendLifecycle';

describe('useBackendLifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.splice(0);
    mocks.backend.isAvailable = true;
    mocks.pluginClient.isSupported.mockReturnValue(true);
  });

  it('starts local bridges immediately after hydration and refreshes MCP after backend sync', async () => {
    const { rerender } = renderHook(({ hasHydrated }) => useBackendLifecycle(hasHydrated), {
      initialProps: { hasHydrated: false },
    });

    expect(mocks.backend.init).not.toHaveBeenCalled();
    expect(mocks.startMcpElectronBridge).not.toHaveBeenCalled();

    rerender({ hasHydrated: true });
    await waitFor(() => expect(mocks.refreshMcpElectronBridge).toHaveBeenCalledOnce());

    expect(mocks.calls).toEqual([
      'start-mcp',
      'start-plugin-snapshot',
      'ensure-plugins-loaded',
      'backend.init',
      'restore-auth',
      'sync-local-token',
      'sync-from-backend',
      'start-auto-sync',
      'refresh-mcp',
    ]);
  });

  it('does not block local bridge startup on a slow pending backend probe', async () => {
    let resolveInit!: () => void;
    mocks.backend.init.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveInit = resolve;
        }),
    );
    mocks.backend.isAvailable = false;

    renderHook(() => useBackendLifecycle(true));

    // Local bridges start synchronously without waiting for backend.init()
    expect(mocks.startMcpElectronBridge).toHaveBeenCalledOnce();
    expect(mocks.startPluginSnapshotBridge).toHaveBeenCalledOnce();
    expect(mocks.pluginRegistry.ensureLoaded).toHaveBeenCalledOnce();
    expect(mocks.refreshMcpElectronBridge).not.toHaveBeenCalled();

    resolveInit();
    await waitFor(() => expect(mocks.refreshMcpElectronBridge).toHaveBeenCalledOnce());
  });

  it('keeps local startup available when backend probing fails', async () => {
    mocks.backend.init.mockRejectedValueOnce(new Error('backend unavailable'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    renderHook(() => useBackendLifecycle(true));
    await waitFor(() => expect(mocks.refreshMcpElectronBridge).toHaveBeenCalledOnce());

    expect(mocks.startMcpElectronBridge).toHaveBeenCalledOnce();
    expect(mocks.startPluginSnapshotBridge).toHaveBeenCalledOnce();
    expect(mocks.pluginRegistry.ensureLoaded).toHaveBeenCalledOnce();
    expect(mocks.tryRestoreAuthFromBackend).not.toHaveBeenCalled();
    expect(mocks.syncFromBackend).not.toHaveBeenCalled();
    expect(mocks.startAutoSync).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('stops auto-sync and local bridges on unmount', async () => {
    const { unmount } = renderHook(() => useBackendLifecycle(true));
    await waitFor(() => expect(mocks.startAutoSync).toHaveBeenCalledOnce());

    unmount();

    expect(mocks.stopAutoSync).toHaveBeenCalledWith(mocks.unsubscribe);
    expect(mocks.stopMcpElectronBridge).toHaveBeenCalledOnce();
    expect(mocks.stopPluginSnapshotBridge).toHaveBeenCalledOnce();
  });
});
