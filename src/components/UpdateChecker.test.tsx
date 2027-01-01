import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateNotification } from '../types';

/**
 * 更新弹窗交互：
 * 手动检查仅展示共享弹窗不叠加横幅；
 * 通用设置页直接订阅全局可用版本状态；
 * "不再提示"持久化忽略版本号并同步关闭弹窗与横幅。
 */
const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state: {
    language: string;
    updateNotification: UpdateNotification | null;
    updatePromptDismissedVersion: string | null;
    setUpdateNotification: ReturnType<typeof vi.fn>;
    dismissUpdateNotification: ReturnType<typeof vi.fn>;
    setUpdatePromptDismissedVersion: ReturnType<typeof vi.fn>;
  } = {
    language: 'zh',
    updateNotification: null,
    updatePromptDismissedVersion: null,
    setUpdateNotification: vi.fn(),
    dismissUpdateNotification: vi.fn(),
    setUpdatePromptDismissedVersion: vi.fn(),
  };

  const notify = () => {
    listeners.forEach((listener) => listener());
  };

  return {
    state,
    listeners,
    notify,
    checkForUpdates: vi.fn(),
    openDownloadUrl: vi.fn(),
    toast: vi.fn(),
  };
});

vi.mock('../store/useAppStore', async () => {
  const React = await import('react');
  const useAppStore = (selector?: (s: typeof mocks.state) => unknown) => {
    React.useSyncExternalStore(
      (listener) => {
        mocks.listeners.add(listener);
        return () => mocks.listeners.delete(listener);
      },
      () => mocks.state,
    );
    return selector ? selector(mocks.state) : mocks.state;
  };
  return { useAppStore };
});
vi.mock('../features/settings/hooks/useUpdateActions', async () => {
  const actual = await vi.importActual<
    typeof import('../features/settings/hooks/useUpdateActions')
  >('../features/settings/hooks/useUpdateActions');
  return {
    ...actual,
    useUpdateActions: () => ({
      checkForUpdates: mocks.checkForUpdates,
      openDownloadUrl: mocks.openDownloadUrl,
    }),
  };
});
vi.mock('../hooks/useDialog', () => ({ useDialog: () => ({ toast: mocks.toast }) }));

import { makeT } from '../i18n/useT';
import { UpdateCheckError } from '../features/settings/hooks/useUpdateActions';
import { UpdateChecker } from './UpdateChecker';
import { UpdateDetailsModal } from './UpdateDetailsModal';

const t = makeT('zh', 'app');
const tSettings = makeT('zh', 'settings');

const latestVersion = {
  number: '1.2.0',
  releaseDate: '2026-01-01',
  changelog: ['修复若干问题'],
  downloadUrl: 'https://example.com/download',
};

const renderCheckerWithModal = () =>
  render(
    <>
      <UpdateChecker />
      <UpdateDetailsModal />
    </>,
  );

const openUpdateDialog = async () => {
  const user = userEvent.setup();
  renderCheckerWithModal();
  await user.click(screen.getByRole('button', { name: t('updateChecker.check-for-updates') }));
  await screen.findByRole('dialog');
  return user;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.language = 'zh';
  mocks.state.updateNotification = null;
  mocks.state.updatePromptDismissedVersion = null;
  mocks.state.setUpdateNotification = vi.fn((next: UpdateNotification | null) => {
    mocks.state.updateNotification = next;
    mocks.notify();
  });
  mocks.state.dismissUpdateNotification = vi.fn(() => {
    if (mocks.state.updateNotification) {
      mocks.state.updateNotification = { ...mocks.state.updateNotification, dismissed: true };
      mocks.notify();
    }
  });
  mocks.state.setUpdatePromptDismissedVersion = vi.fn((version: string | null) => {
    mocks.state.updatePromptDismissedVersion = version;
    if (version && mocks.state.updateNotification?.version === version) {
      mocks.state.updateNotification = { ...mocks.state.updateNotification, dismissed: true };
    }
    mocks.notify();
  });
  mocks.checkForUpdates.mockResolvedValue({
    hasUpdate: true,
    currentVersion: '1.0.0',
    latestVersion,
  });
});

describe('UpdateChecker', () => {
  it('shows the shared update dialog with banner hidden after a manual check', async () => {
    await openUpdateDialog();

    expect(within(screen.getByRole('dialog')).getByText('v1.2.0')).toBeTruthy();
    expect(mocks.state.setUpdateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        version: '1.2.0',
        dismissed: true,
      }),
    );
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('shows synced available update controls when banner was temporarily dismissed and opens shared modal directly', async () => {
    mocks.state.updateNotification = {
      version: '1.2.0',
      releaseDate: '2026-01-01',
      changelog: ['修复若干问题'],
      downloadUrl: 'https://example.com/download',
      dismissed: true,
    };

    const user = userEvent.setup();
    renderCheckerWithModal();

    expect(
      screen.getByText(tSettings('updateChecker.new-version-badge', { version: '1.2.0' })),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: tSettings('updateChecker.view-update') }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('v1.2.0')).toBeTruthy();
    expect(mocks.checkForUpdates).not.toHaveBeenCalled();
  });

  it('records the dismissed version, hides the banner, and closes the dialog on "Don\'t remind"', async () => {
    const user = await openUpdateDialog();

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: t('updateChecker.dont-remind-again'),
      }),
    );

    expect(mocks.state.setUpdatePromptDismissedVersion).toHaveBeenCalledWith('1.2.0');
    expect(mocks.state.dismissUpdateNotification).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens download URL, hides banner, and closes dialog on "Download now"', async () => {
    const user = await openUpdateDialog();

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: t('updateChecker.download-now'),
      }),
    );

    expect(mocks.openDownloadUrl).toHaveBeenCalledWith('https://example.com/download');
    expect(mocks.state.dismissUpdateNotification).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes without recording ignored version when choosing "Later"', async () => {
    const user = await openUpdateDialog();

    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: t('updateChecker.later') }),
    );

    expect(mocks.state.setUpdatePromptDismissedVersion).not.toHaveBeenCalled();
    expect(mocks.state.updateNotification?.version).toBe('1.2.0');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('toasts "already latest" when no update is available', async () => {
    mocks.checkForUpdates.mockResolvedValue({ hasUpdate: false, currentVersion: '1.2.0' });
    const user = userEvent.setup();
    renderCheckerWithModal();
    await user.click(screen.getByRole('button', { name: t('updateChecker.check-for-updates') }));

    expect(mocks.toast).toHaveBeenCalledWith(
      t('updateChecker.you-are-already-using-the-latest-version'),
      'info',
    );
  });

  it.each([
    ['NETWORK_ERROR', 'updateChecker.error-network'],
    ['HTTP_ERROR', 'updateChecker.error-http'],
    ['PARSE_ERROR', 'updateChecker.error-parse'],
  ] as const)(
    'renders one localized inline alert with Retry and fires zero toasts on %s',
    async (code, expectedKey) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.checkForUpdates.mockRejectedValueOnce(new UpdateCheckError(code, 'internal details'));
      const user = userEvent.setup();
      renderCheckerWithModal();

      await user.click(screen.getByRole('button', { name: t('updateChecker.check-for-updates') }));

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText(t(expectedKey))).toBeTruthy();
      expect(within(alert).getByRole('button', { name: t('updateChecker.retry') })).toBeTruthy();
      expect(mocks.toast).not.toHaveBeenCalled();
      consoleError.mockRestore();
    },
  );

  it('clears the inline alert and re-runs checkForUpdatesRemote when Retry is clicked', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.checkForUpdates
      .mockRejectedValueOnce(new UpdateCheckError('PARSE_ERROR', 'invalid xml'))
      .mockResolvedValueOnce({ hasUpdate: false, currentVersion: '1.2.0' });
    const user = userEvent.setup();
    renderCheckerWithModal();

    await user.click(screen.getByRole('button', { name: t('updateChecker.check-for-updates') }));
    const alert = await screen.findByRole('alert');
    expect(mocks.toast).not.toHaveBeenCalled();

    await user.click(within(alert).getByRole('button', { name: t('updateChecker.retry') }));

    expect(mocks.checkForUpdates).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(
      t('updateChecker.you-are-already-using-the-latest-version'),
      'info',
    );
    consoleError.mockRestore();
  });
});
