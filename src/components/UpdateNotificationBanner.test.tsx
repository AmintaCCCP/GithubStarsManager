import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateNotification } from '../types';
import { TooltipProvider } from './ui/tooltip';

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state: {
    language: string;
    updateNotification: UpdateNotification | null;
    updatePromptDismissedVersion: string | null;
    dismissUpdateNotification: ReturnType<typeof vi.fn>;
    setUpdatePromptDismissedVersion: ReturnType<typeof vi.fn>;
  } = {
    language: 'zh',
    updateNotification: null,
    updatePromptDismissedVersion: null,
    dismissUpdateNotification: vi.fn(),
    setUpdatePromptDismissedVersion: vi.fn(),
  };
  return {
    state,
    listeners,
    version: 0,
    notify: () => {
      mocks.version += 1;
      listeners.forEach((l) => l());
    },
    openDownloadUrl: vi.fn(),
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
      () => mocks.version,
    );
    return selector ? selector(mocks.state) : mocks.state;
  };
  return { useAppStore };
});

vi.mock('../features/settings/hooks/useUpdateActions', () => ({
  useUpdateActions: () => ({
    openDownloadUrl: mocks.openDownloadUrl,
  }),
}));

import { makeT } from '../i18n/useT';
import { UpdateNotificationBanner } from './UpdateNotificationBanner';
import { UpdateDetailsModal } from './UpdateDetailsModal';

const t = makeT('zh', 'app');
const tSettings = makeT('zh', 'settings');

describe('UpdateNotificationBanner + UpdateDetailsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.language = 'zh';
    mocks.state.updatePromptDismissedVersion = null;
    mocks.state.updateNotification = {
      version: '2.0.0',
      releaseDate: '2026-06-01',
      changelog: ['新增桌面端快捷键', '优化同步性能'],
      downloadUrl: 'https://example.com/v2.0.0',
      dismissed: false,
    };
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
  });

  const renderBannerAndModal = () =>
    render(
      <TooltipProvider>
        <UpdateNotificationBanner />
        <UpdateDetailsModal />
      </TooltipProvider>,
    );

  it('opens the shared UpdateDetailsModal with changelog when clicking "View changelog"', async () => {
    const user = userEvent.setup();
    renderBannerAndModal();

    await user.click(
      screen.getByRole('button', { name: tSettings('updateNotification.view-changelog') }),
    );

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('v2.0.0')).toBeTruthy();
    expect(within(dialog).getByText('新增桌面端快捷键')).toBeTruthy();
  });

  it('persists ignored version and hides banner when clicking "Don\'t remind again"', async () => {
    const user = userEvent.setup();
    renderBannerAndModal();

    await user.click(screen.getByRole('button', { name: t('updateChecker.dont-remind-again') }));

    expect(mocks.state.setUpdatePromptDismissedVersion).toHaveBeenCalledWith('2.0.0');
    expect(screen.queryByTestId('update-notification-banner')).toBeNull();
  });

  it('temporarily hides banner without setting ignored version when clicking close icon', async () => {
    const user = userEvent.setup();
    renderBannerAndModal();

    await user.click(screen.getByRole('button', { name: t('updateNotificationBanner.close') }));

    expect(mocks.state.dismissUpdateNotification).toHaveBeenCalled();
    expect(mocks.state.setUpdatePromptDismissedVersion).not.toHaveBeenCalled();
    expect(mocks.state.updateNotification?.version).toBe('2.0.0');
    expect(screen.queryByTestId('update-notification-banner')).toBeNull();
  });

  it('hides the banner when the available version matches the persisted ignored version', () => {
    mocks.state.updatePromptDismissedVersion = '2.0.0';

    renderBannerAndModal();

    expect(screen.queryByTestId('update-notification-banner')).toBeNull();
  });

  it('shows the banner again when a newer version than the ignored one is available', () => {
    mocks.state.updatePromptDismissedVersion = '1.9.0';

    renderBannerAndModal();

    expect(screen.getByTestId('update-notification-banner')).toBeTruthy();
    expect(screen.getByText(/v2\.0\.0/)).toBeTruthy();
  });
});
