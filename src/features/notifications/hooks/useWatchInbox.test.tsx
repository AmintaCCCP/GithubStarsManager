import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubNotificationThread } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useWatchInbox, useWatchInboxStore } from './useWatchInbox';

vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  getNotifications: vi.fn(),
  notifyWatchInboxDesktop: vi.fn(),
  subscribeWatchInboxOpenThread: vi.fn(() => () => undefined),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getNotifications: mocks.getNotifications,
  }),
}));

vi.mock('../../../services/electronProxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/electronProxy')>();
  return {
    ...actual,
    notifyWatchInboxDesktop: mocks.notifyWatchInboxDesktop,
    subscribeWatchInboxOpenThread: mocks.subscribeWatchInboxOpenThread,
  };
});

function makeThread(id: string, title: string, unread: boolean): GitHubNotificationThread {
  return {
    id,
    unread,
    reason: 'mention',
    updated_at: '2026-12-28T12:00:00Z',
    last_read_at: unread ? null : '2026-12-28T12:01:00Z',
    url: `https://api.github.com/notifications/threads/${id}`,
    subject: {
      title,
      url: `https://api.github.com/repos/acme/app/issues/${id}`,
      latest_comment_url: null,
      type: 'Issue',
    },
    repository: {
      id: 1,
      name: 'app',
      full_name: 'acme/app',
      html_url: 'https://github.com/acme/app',
      owner: { login: 'acme', avatar_url: 'https://avatars/acme' },
    },
  };
}

describe('useWatchInbox concurrency and out-of-order guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      githubToken: 'ghp_test_token',
      user: {
        id: 101,
        login: 'octocat',
        name: 'Octocat',
        email: 'octocat@example.com',
        avatar_url: 'https://avatars/octocat',
      },
    });
    useWatchInboxStore.getState().resetForSession(null);
  });

  it('ignores out-of-order stale response when a newer forced fetch settles first', async () => {
    let resolveUnread!: (value: unknown) => void;
    let resolveAll!: (value: unknown) => void;

    mocks.getNotifications
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUnread = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveAll = resolve;
          }),
      );

    const { result } = renderHook(() => useWatchInbox());

    // Start slow unread request (seq 1)
    let unreadPromise!: Promise<void>;
    act(() => {
      unreadPromise = result.current.refresh();
    });

    // Switch filter to 'all' (triggers forced request, seq 2)
    act(() => {
      result.current.setReadFilter('all');
    });

    expect(mocks.getNotifications).toHaveBeenCalledTimes(2);
    expect(mocks.getNotifications).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ all: false }),
    );
    expect(mocks.getNotifications).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ all: true }),
    );

    const allThreads = [
      makeThread('10', 'Unread mention', true),
      makeThread('11', 'Already read issue', false),
    ];
    const staleUnreadThreads = [makeThread('99', 'Stale unread thread', true)];

    // Newer 'all' request resolves first
    await act(async () => {
      resolveAll({
        notifications: allThreads,
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await Promise.resolve();
    });

    expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['10', '11']);
    expect(useWatchInboxStore.getState().unreadCount).toBe(1);

    // Older 'unread' request resolves later — must NOT overwrite newer state
    await act(async () => {
      resolveUnread({
        notifications: staleUnreadThreads,
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 11:00:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await unreadPromise;
    });

    expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['10', '11']);
    expect(useWatchInboxStore.getState().unreadCount).toBe(1);
    expect(useWatchInboxStore.getState().lastModified).toBe('Mon, 28 Dec 2026 12:00:00 GMT');
  });

  it('does not clear inFlightFetch or clobber state when an older request fails while a newer request is still pending', async () => {
    let rejectFirst!: (reason?: unknown) => void;
    let resolveSecond!: (value: unknown) => void;

    mocks.getNotifications
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useWatchInbox({ enablePolling: false }));

    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.refresh();
    });

    let secondPromise!: Promise<void>;
    act(() => {
      secondPromise = result.current.refresh();
    });

    // Older request rejects while newer request is still in-flight
    await act(async () => {
      rejectFirst(new Error('stale network timeout'));
      await firstPromise;
    });

    // Error must be ignored and loading indicator must remain active for the newer request
    expect(useWatchInboxStore.getState().error).toBeNull();
    expect(useWatchInboxStore.getState().isLoading).toBe(true);

    // Newer request resolves cleanly
    await act(async () => {
      resolveSecond({
        notifications: [makeThread('20', 'Fresh thread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:05:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await secondPromise;
    });

    expect(useWatchInboxStore.getState().error).toBeNull();
    expect(useWatchInboxStore.getState().isLoading).toBe(false);
    expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['20']);
  });
});
