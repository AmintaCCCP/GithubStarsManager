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
  markNotificationThreadRead: vi.fn(),
  markNotificationThreadDone: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  notifyWatchInboxDesktop: vi.fn(),
  subscribeWatchInboxOpenThread: vi.fn<
    (cb: (event: { threadId?: string }) => void) => () => undefined
  >(() => () => undefined),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getNotifications: mocks.getNotifications,
    markNotificationThreadRead: mocks.markNotificationThreadRead,
    markNotificationThreadDone: mocks.markNotificationThreadDone,
    markAllNotificationsRead: mocks.markAllNotificationsRead,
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
    // all=true responses do not overwrite global unreadCount or unread channel lastModified
    expect(useWatchInboxStore.getState().unreadCount).toBe(0);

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
    expect(useWatchInboxStore.getState().unreadCount).toBe(0);
    expect(useWatchInboxStore.getState().lastModified).toBeNull();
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

  it('keeps background polling on unread channel with If-Modified-Since and preserves unreadCount after switching to all tab', async () => {
    vi.useFakeTimers();
    try {
      const initialUnread = Array.from({ length: 12 }, (_, i) =>
        makeThread(`u-${i}`, `Unread ${i}`, true),
      );
      const mixedAll = [
        makeThread('m-1', 'Mixed unread 1', true),
        makeThread('m-2', 'Mixed unread 2', true),
        makeThread('m-3', 'Mixed read 1', false),
      ];

      mocks.getNotifications
        .mockResolvedValueOnce({
          notifications: initialUnread,
          notModified: false,
          lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        })
        .mockResolvedValueOnce({
          notifications: mixedAll,
          notModified: false,
          lastModified: 'Mon, 28 Dec 2026 12:01:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        })
        .mockResolvedValueOnce({
          notifications: [],
          notModified: true,
          lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        });

      const { result, unmount } = renderHook(() => useWatchInbox({ enablePolling: true }));

      await act(async () => {
        await Promise.resolve();
      });

      expect(useWatchInboxStore.getState().unreadCount).toBe(12);
      expect(useWatchInboxStore.getState().lastModified).toBe('Mon, 28 Dec 2026 12:00:00 GMT');

      // Switch to 'all' tab while drawer is open
      await act(async () => {
        useWatchInboxStore.getState().setOpen(true);
        result.current.setReadFilter('all');
        await Promise.resolve();
      });

      // Global unreadCount and unread channel lastModified must NOT be clobbered by 'all' response
      expect(useWatchInboxStore.getState().unreadCount).toBe(12);
      expect(useWatchInboxStore.getState().lastModified).toBe('Mon, 28 Dec 2026 12:00:00 GMT');
      expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['m-1', 'm-2', 'm-3']);

      // Advance timer to trigger background poll
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(mocks.getNotifications).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          all: false,
          ifModifiedSince: 'Mon, 28 Dec 2026 12:00:00 GMT',
        }),
      );
      expect(useWatchInboxStore.getState().unreadCount).toBe(12);
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('retains all-tab threads when a non-304 background poll completes while the drawer is closed', async () => {
    vi.useFakeTimers();
    try {
      const initialUnread = [makeThread('u-1', 'Unread 1', true)];
      const mixedAll = [
        makeThread('m-1', 'Mixed unread', true),
        makeThread('m-2', 'Mixed read', false),
      ];
      const polledUnread = [
        makeThread('u-1', 'Unread 1', true),
        makeThread('u-2', 'Unread 2', true),
      ];

      mocks.getNotifications
        .mockResolvedValueOnce({
          notifications: initialUnread,
          notModified: false,
          lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        })
        .mockResolvedValueOnce({
          notifications: mixedAll,
          notModified: false,
          lastModified: 'Mon, 28 Dec 2026 12:01:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        })
        .mockResolvedValueOnce({
          notifications: polledUnread,
          notModified: false,
          lastModified: 'Mon, 28 Dec 2026 12:02:00 GMT',
          pollIntervalSeconds: 60,
          hasNotificationsScope: true,
        });

      const { result, unmount } = renderHook(() => useWatchInbox({ enablePolling: true }));

      await act(async () => {
        await Promise.resolve();
      });

      // Switch to 'all' tab, then close drawer before the background poll fires
      await act(async () => {
        useWatchInboxStore.getState().setOpen(true);
        result.current.setReadFilter('all');
        await Promise.resolve();
        useWatchInboxStore.getState().setOpen(false);
      });

      expect(useWatchInboxStore.getState().readFilter).toBe('all');
      expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['m-1', 'm-2']);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(useWatchInboxStore.getState().threads.map((t) => t.id)).toEqual(['m-1', 'm-2']);
      expect(useWatchInboxStore.getState().unreadCount).toBe(2);
      expect(useWatchInboxStore.getState().lastModified).toBe('Mon, 28 Dec 2026 12:02:00 GMT');
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets conflicting filters on desktop notification click and switches to all tab when thread is not in unread list', async () => {
    let openHandler: ((event: { threadId?: string }) => void) | null = null;
    mocks.subscribeWatchInboxOpenThread.mockImplementation((cb) => {
      openHandler = cb;
      return () => {
        openHandler = null;
      };
    });

    mocks.getNotifications
      .mockResolvedValueOnce({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      })
      .mockResolvedValueOnce({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:01:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      })
      .mockResolvedValueOnce({
        notifications: [
          makeThread('1', 'Initial unread', true),
          makeThread('target-99', 'Target read thread', false),
        ],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:02:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });

    const { unmount } = renderHook(() => useWatchInbox({ enablePolling: true }));

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      useWatchInboxStore.setState({
        reasonFilter: 'security_alert',
        repoFilter: 'other/repo',
        readFilter: 'unread',
      });
    });

    await act(async () => {
      openHandler?.({ threadId: 'target-99' });
      await Promise.resolve();
      await Promise.resolve();
    });

    const state = useWatchInboxStore.getState();
    expect(state.isOpen).toBe(true);
    expect(state.highlightedThreadId).toBe('target-99');
    expect(state.reasonFilter).toBe('all');
    expect(state.repoFilter).toBeNull();
    expect(state.readFilter).toBe('all');
    expect(state.threads.some((t) => t.id === 'target-99')).toBe(true);
    unmount();
  });

  it('does not flip filter or issue duplicate fetch when open-thread fetch is superseded or unmounted', async () => {
    let openHandler: ((event: { threadId?: string }) => void) | null = null;
    mocks.subscribeWatchInboxOpenThread.mockImplementation((cb) => {
      openHandler = cb;
      return () => {
        openHandler = null;
      };
    });

    let resolveOpenFetch!: (value: unknown) => void;
    let resolveManualRefresh!: (value: unknown) => void;
    let resolveUnmountOpenFetch!: (value: unknown) => void;

    mocks.getNotifications
      .mockResolvedValueOnce({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOpenFetch = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveManualRefresh = resolve;
          }),
      );

    const { result, unmount } = renderHook(() => useWatchInbox({ enablePolling: true }));

    await act(async () => {
      await Promise.resolve();
    });

    // Open thread starts forced fetch (call 2), then manual refresh supersedes it (call 3)
    act(() => {
      openHandler?.({ threadId: 'target-superseded' });
    });
    act(() => {
      void result.current.refresh();
    });

    // Superseded open-thread fetch resolves — must NOT flip readFilter or fire call 4
    await act(async () => {
      resolveOpenFetch({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:01:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useWatchInboxStore.getState().readFilter).toBe('unread');
    expect(mocks.getNotifications).toHaveBeenCalledTimes(3);

    await act(async () => {
      resolveManualRefresh({
        notifications: [makeThread('1', 'Fresh unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:02:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await Promise.resolve();
    });
    unmount();

    // Unmount case: resolving open-thread fetch after unmount must NOT flip filter or refetch
    mocks.getNotifications
      .mockResolvedValueOnce({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:00:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUnmountOpenFetch = resolve;
          }),
      );

    const secondMount = renderHook(() => useWatchInbox({ enablePolling: true }));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      openHandler?.({ threadId: 'target-unmounted' });
    });
    secondMount.unmount();

    const callsBeforeResolve = mocks.getNotifications.mock.calls.length;
    await act(async () => {
      resolveUnmountOpenFetch({
        notifications: [makeThread('1', 'Initial unread', true)],
        notModified: false,
        lastModified: 'Mon, 28 Dec 2026 12:03:00 GMT',
        pollIntervalSeconds: 60,
        hasNotificationsScope: true,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(useWatchInboxStore.getState().readFilter).toBe('unread');
    expect(mocks.getNotifications).toHaveBeenCalledTimes(callsBeforeResolve);
  });

  it('supports clearError and sets/clears error on mutation failure and recovery', async () => {
    mocks.markNotificationThreadRead.mockRejectedValueOnce(new Error('503 Service Unavailable'));

    const { result } = renderHook(() => useWatchInbox());

    act(() => {
      useWatchInboxStore.setState({
        threads: [makeThread('1', 'Unread thread', true)],
        unreadCount: 1,
        readFilter: 'unread',
      });
    });

    await act(async () => {
      await result.current.markThreadRead('1');
    });

    expect(useWatchInboxStore.getState().error).toBe('503 Service Unavailable');
    expect(useWatchInboxStore.getState().unreadCount).toBe(1);

    act(() => {
      result.current.clearError();
    });
    expect(useWatchInboxStore.getState().error).toBeNull();

    // Fail again then succeed to confirm successful mutation clears error
    mocks.markNotificationThreadRead.mockRejectedValueOnce(new Error('Temporary failure'));
    await act(async () => {
      await result.current.markThreadRead('1');
    });
    expect(useWatchInboxStore.getState().error).toBe('Temporary failure');

    mocks.markNotificationThreadRead.mockResolvedValueOnce(undefined);
    await act(async () => {
      await result.current.markThreadRead('1');
    });
    expect(useWatchInboxStore.getState().error).toBeNull();
    expect(useWatchInboxStore.getState().unreadCount).toBe(0);
  });
});
