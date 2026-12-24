import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePluginLifecycleActions } from './usePluginLifecycleActions';
import type { InstalledPlugin } from '../../plugins/types';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  uninstall: vi.fn(),
}));

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../plugins/pluginRegistry', () => ({
  pluginRegistry: {
    enable: mocks.enable,
    disable: mocks.disable,
    uninstall: mocks.uninstall,
  },
}));

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key;

const makePlugin = (overrides: Partial<InstalledPlugin> = {}): InstalledPlugin =>
  ({
    directoryName: 'com.example.demo',
    enabled: false,
    status: 'disabled',
    grantedPermissions: ['storage'],
    manifest: {
      manifestVersion: 1,
      id: 'com.example.demo',
      name: 'Demo Plugin',
      version: '1.0.0',
      apiVersion: '1',
      permissions: ['storage', 'network'],
      contributes: {},
    },
    ...overrides,
  }) as InstalledPlugin;

describe('usePluginLifecycleActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.enable.mockResolvedValue({ success: true });
    mocks.disable.mockResolvedValue({ success: true });
    mocks.uninstall.mockResolvedValue({ success: true, dataRemoved: true });
  });

  it('enables a plugin after confirmation approval and resets busyPluginId', async () => {
    let resolveEnable!: (value: { success: true }) => void;
    mocks.enable.mockReturnValue(
      new Promise((resolve) => {
        resolveEnable = resolve;
      }),
    );

    const plugin = makePlugin();
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    let enablePromise!: Promise<void>;
    await act(async () => {
      enablePromise = result.current.enable(plugin);
      await Promise.resolve();
    });

    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Demo Plugin'),
      expect.stringContaining('storage'),
      expect.objectContaining({ type: 'warning' }),
    );
    expect(result.current.busyPluginId).toBe('com.example.demo');

    await act(async () => {
      resolveEnable({ success: true });
      await enablePromise;
    });

    expect(mocks.enable).toHaveBeenCalledWith('com.example.demo', ['storage', 'network']);
    expect(mocks.toast).toHaveBeenCalledWith('pluginSettingsPanel.plugin-enabled', 'success');
    expect(result.current.busyPluginId).toBeNull();
  });

  it('exits early without toggling busyPluginId when enable confirmation is canceled', async () => {
    mocks.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    await act(async () => {
      await result.current.enable(makePlugin());
    });

    expect(mocks.enable).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(result.current.busyPluginId).toBeNull();
  });

  it('toasts user-facing error without leaking raw messages and resets busyPluginId when enable fails or throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    mocks.enable.mockResolvedValueOnce({
      success: false,
      error: { code: 'ERR', message: 'enable failed' },
    });
    await act(async () => {
      await result.current.enable(makePlugin());
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.failed-to-enable-plugin',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();

    mocks.enable.mockRejectedValueOnce(new Error('network boom'));
    await act(async () => {
      await result.current.enable(makePlugin());
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'pluginSettingsPanel.failed-to-enable-plugin',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();

    mocks.enable.mockRejectedValueOnce('unknown');
    await act(async () => {
      await result.current.enable(makePlugin());
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'pluginSettingsPanel.failed-to-enable-plugin',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();
    errorSpy.mockRestore();
  });

  it('disables a plugin and reports user-facing error toasts on failure while resetting busyPluginId', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    await act(async () => {
      await result.current.disable('com.example.demo');
    });
    expect(mocks.disable).toHaveBeenCalledWith('com.example.demo');
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(result.current.busyPluginId).toBeNull();

    mocks.disable.mockResolvedValueOnce({
      success: false,
      error: { code: 'ERR', message: 'disable failed' },
    });
    await act(async () => {
      await result.current.disable('com.example.demo');
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.failed-to-disable-plugin',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();

    mocks.disable.mockRejectedValueOnce(new Error('disable crash'));
    await act(async () => {
      await result.current.disable('com.example.demo');
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'pluginSettingsPanel.failed-to-disable-plugin',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();
    errorSpy.mockRestore();
  });

  it('no-ops confirmUninstall when uninstallTarget is null', async () => {
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    await act(async () => {
      await result.current.confirmUninstall(true);
    });

    expect(mocks.uninstall).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('clears uninstallTarget before awaiting uninstall and handles keep-data, delete-data, and partial removal warning', async () => {
    let resolveUninstall!: (value: { success: true; dataRemoved?: boolean }) => void;
    mocks.uninstall.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUninstall = resolve;
      }),
    );

    const plugin = makePlugin();
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    act(() => {
      result.current.setUninstallTarget(plugin);
    });
    expect(result.current.uninstallTarget).toBe(plugin);

    let uninstallPromise!: Promise<void>;
    await act(async () => {
      uninstallPromise = result.current.confirmUninstall(false);
    });
    expect(result.current.uninstallTarget).toBeNull();
    expect(result.current.busyPluginId).toBe('com.example.demo');

    await act(async () => {
      resolveUninstall({ success: true });
      await uninstallPromise;
    });
    expect(mocks.uninstall).toHaveBeenCalledWith('com.example.demo', false);
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.plugin-uninstalled-its-data-was-kept',
      'success',
    );
    expect(result.current.busyPluginId).toBeNull();

    // Remove data succeeded
    mocks.uninstall.mockResolvedValueOnce({ success: true, dataRemoved: true });
    act(() => {
      result.current.setUninstallTarget(plugin);
    });
    await act(async () => {
      await result.current.confirmUninstall(true);
    });
    expect(mocks.uninstall).toHaveBeenCalledWith('com.example.demo', true);
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.plugin-uninstalled-and-its-data-was-deleted',
      'success',
    );

    // Partial data removal warning
    mocks.uninstall.mockResolvedValueOnce({ success: true, dataRemoved: false });
    act(() => {
      result.current.setUninstallTarget(plugin);
    });
    await act(async () => {
      await result.current.confirmUninstall(true);
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.plugin-uninstalled-but-some-data-could-not-be-de',
      'warning',
    );
  });

  it('toasts user-facing error without leaking raw messages and resets busyPluginId when uninstall returns failure or throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const plugin = makePlugin();
    const { result } = renderHook(() => usePluginLifecycleActions(t));

    mocks.uninstall.mockResolvedValueOnce({
      success: false,
      error: { code: 'ERR', message: 'cannot remove' },
    });
    act(() => {
      result.current.setUninstallTarget(plugin);
    });
    await act(async () => {
      await result.current.confirmUninstall(false);
    });
    expect(mocks.toast).toHaveBeenCalledWith(
      'pluginSettingsPanel.plugin-uninstall-failed',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();

    mocks.uninstall.mockRejectedValueOnce(new Error('fs error'));
    act(() => {
      result.current.setUninstallTarget(plugin);
    });
    await act(async () => {
      await result.current.confirmUninstall(true);
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      'pluginSettingsPanel.plugin-uninstall-failed',
      'error',
    );
    expect(result.current.busyPluginId).toBeNull();
    errorSpy.mockRestore();
  });
});
