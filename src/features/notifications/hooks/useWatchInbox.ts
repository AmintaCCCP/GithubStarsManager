import { useCallback, useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { GitHubNotificationThread } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import {
  GitHubTokenPermissionError,
  MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
  toNotificationHtmlUrl,
} from '../../../services/githubApi';
import {
  notifyWatchInboxDesktop,
  subscribeWatchInboxOpenThread,
} from '../../../services/electronProxy';
import {
  countUnreadNotifications,
  isHighPriorityNotification,
  type WatchInboxReadFilter,
  type WatchInboxReasonFilter,
} from '../application/watchInboxFilters';
import { logger } from '../../../services/logger';
import { isAbortError } from '../../../utils/abortUtils';

export interface WatchInboxState {
  isOpen: boolean;
  threads: GitHubNotificationThread[];
  unreadCount: number;
  isLoading: boolean;
  isRefreshing: boolean;
  isMutating: boolean;
  permissionMissing: boolean;
  error: string | null;
  lastModified: string | null;
  lastSyncedAt: string | null;
  pollIntervalSeconds: number;
  readFilter: WatchInboxReadFilter;
  reasonFilter: WatchInboxReasonFilter;
  repoFilter: string | null;
  highlightedThreadId: string | null;
  sessionKey: string | null;
  notifiedThreadIds: string[];
  setOpen: (open: boolean) => void;
  setReadFilter: (filter: WatchInboxReadFilter) => void;
  setReasonFilter: (filter: WatchInboxReasonFilter) => void;
  setRepoFilter: (repo: string | null) => void;
  setHighlightedThreadId: (threadId: string | null) => void;
  clearError: () => void;
  resetForSession: (sessionKey: string | null) => void;
}

const initialWatchInboxData = {
  threads: [] as GitHubNotificationThread[],
  unreadCount: 0,
  isLoading: false,
  isRefreshing: false,
  isMutating: false,
  permissionMissing: false,
  error: null as string | null,
  lastModified: null as string | null,
  lastSyncedAt: null as string | null,
  pollIntervalSeconds: MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
  readFilter: 'unread' as WatchInboxReadFilter,
  reasonFilter: 'all' as WatchInboxReasonFilter,
  repoFilter: null as string | null,
  highlightedThreadId: null as string | null,
  notifiedThreadIds: [] as string[],
};

export const useWatchInboxStore = create<WatchInboxState>((set) => ({
  isOpen: false,
  sessionKey: null,
  ...initialWatchInboxData,
  setOpen: (isOpen) => set({ isOpen }),
  setReadFilter: (readFilter) => set({ readFilter }),
  setReasonFilter: (reasonFilter) => set({ reasonFilter }),
  setRepoFilter: (repoFilter) => set({ repoFilter }),
  setHighlightedThreadId: (highlightedThreadId) => set({ highlightedThreadId }),
  clearError: () => set({ error: null }),
  resetForSession: (sessionKey) =>
    set({
      ...initialWatchInboxData,
      isOpen: false,
      sessionKey,
    }),
}));

const MAX_NOTIFICATION_BACKOFF_SECONDS = 900;

let activePollTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightFetch: Promise<void> | null = null;
let activeFetchController: AbortController | null = null;
let activeFetchSeq = 0;
let pollSubscribers = 0;
let consecutiveFailures = 0;

function abortActiveFetch(): void {
  if (activeFetchController) {
    activeFetchController.abort();
    activeFetchController = null;
  }
  inFlightFetch = null;
}

function clearPollTimer(): void {
  if (activePollTimer !== null) {
    clearTimeout(activePollTimer);
    activePollTimer = null;
  }
}

export function getNotificationOpenUrl(thread: GitHubNotificationThread): string {
  return toNotificationHtmlUrl(thread);
}

/**
 * 通知收件箱控制器 Hook：
 * - 独立模块管理状态，避免触碰 `src/store/types.ts`
 * - 严格遵循 `If-Modified-Since` / `Last-Modified` / `X-Poll-Interval`（下限 ≥ 60s）
 * - 304 响应不触发列表重绘
 * - 识别 403 / `X-OAuth-Scopes` 缺权并进入平稳降级态
 * - Electron 桌面端收到高优先级未读通知时触发原生桌面通知，点击后自动打开抽屉并定位线程
 */
export function useWatchInbox(options: { enablePolling?: boolean } = {}) {
  const { enablePolling = false } = options;
  const githubToken = useAppStore((s) => s.githubToken);
  const userId = useAppStore((s) => s.user?.id ?? null);
  const userLogin = useAppStore((s) => s.user?.login ?? null);
  const sessionKey = githubToken
    ? `${githubToken}\u0000${userId ?? ''}\u0000${userLogin ?? ''}`
    : null;

  const state = useWatchInboxStore();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const current = useWatchInboxStore.getState();
    if (current.sessionKey !== sessionKey) {
      activeFetchSeq += 1;
      abortActiveFetch();
      inFlightFetch = null;
      consecutiveFailures = 0;
      clearPollTimer();
      current.resetForSession(sessionKey);
    }
  }, [sessionKey]);

  const fetchNotifications = useCallback(
    async (opts: { force?: boolean; includeRead?: boolean } = {}) => {
      if (!githubToken) return;
      if (inFlightFetch && !opts.force) {
        return inFlightFetch;
      }

      if (opts.force) {
        abortActiveFetch();
        consecutiveFailures = 0;
      }

      const seq = ++activeFetchSeq;
      const controller = new AbortController();
      activeFetchController = controller;
      const isCurrentFetch = () =>
        seq === activeFetchSeq &&
        !controller.signal.aborted &&
        useWatchInboxStore.getState().sessionKey === sessionKey;

      const runFetch = async () => {
        const snapshot = useWatchInboxStore.getState();
        const includeRead = opts.includeRead ?? snapshot.readFilter === 'all';
        const isInitial = snapshot.lastSyncedAt === null && snapshot.threads.length === 0;
        const canUseConditional = !opts.force && !includeRead && Boolean(snapshot.lastModified);

        if (isCurrentFetch()) {
          useWatchInboxStore.setState({
            isLoading: isInitial,
            isRefreshing: !isInitial,
            error: null,
          });
        }

        try {
          const api = createGitHubApiService(githubToken);
          const result = await api.getNotifications({
            all: includeRead,
            perPage: 50,
            ifModifiedSince: canUseConditional ? snapshot.lastModified : null,
            maxRetries: opts.force ? undefined : 1,
            signal: controller.signal,
          });

          // 会话在请求期间已切换或已有更新请求发出则丢弃结果
          if (!isCurrentFetch()) return;
          consecutiveFailures = 0;

          if (result.hasNotificationsScope === false) {
            useWatchInboxStore.setState({
              permissionMissing: true,
              isLoading: false,
              isRefreshing: false,
              pollIntervalSeconds: result.pollIntervalSeconds,
              lastSyncedAt: new Date().toISOString(),
            });
            return;
          }

          if (result.notModified) {
            // 304 Not Modified：保留既有列表引用，仅更新轮询间隔与同步时间
            useWatchInboxStore.setState({
              isLoading: false,
              isRefreshing: false,
              permissionMissing: false,
              pollIntervalSeconds: result.pollIntervalSeconds,
              lastModified: result.lastModified ?? snapshot.lastModified,
              lastSyncedAt: new Date().toISOString(),
            });
            return;
          }

          const nextThreads = result.notifications;
          const prevKnownIds = new Set(snapshot.notifiedThreadIds);
          const isFirstSync = snapshot.lastSyncedAt === null;

          // 非首次同步时，对新到达的高优先级未读通知触发 Electron 原生桌面通知
          const newlyArrivedHighPriority = isFirstSync
            ? []
            : nextThreads.filter(
                (thread) => isHighPriorityNotification(thread) && !prevKnownIds.has(thread.id),
              );

          const nextNotifiedIds = Array.from(
            new Set([...snapshot.notifiedThreadIds, ...nextThreads.map((t) => t.id)]),
          ).slice(-300);

          if (!isCurrentFetch()) return;

          const latestSnapshot = useWatchInboxStore.getState();
          const keepAllTabThreads = !includeRead && latestSnapshot.readFilter === 'all';

          useWatchInboxStore.setState({
            threads: keepAllTabThreads ? latestSnapshot.threads : nextThreads,
            unreadCount: includeRead
              ? latestSnapshot.unreadCount
              : countUnreadNotifications(nextThreads),
            isLoading: false,
            isRefreshing: false,
            permissionMissing: false,
            error: null,
            lastModified: includeRead ? latestSnapshot.lastModified : result.lastModified,
            pollIntervalSeconds: result.pollIntervalSeconds,
            lastSyncedAt: new Date().toISOString(),
            notifiedThreadIds: nextNotifiedIds,
          });

          if (newlyArrivedHighPriority.length > 0) {
            const top = newlyArrivedHighPriority[0];
            void notifyWatchInboxDesktop({
              title: top.repository.full_name,
              body: top.subject.title,
              threadId: top.id,
            });
          }
        } catch (err) {
          if (!isCurrentFetch() || isAbortError(err)) return;
          if (err instanceof GitHubTokenPermissionError) {
            consecutiveFailures = 0;
            useWatchInboxStore.setState({
              permissionMissing: true,
              isLoading: false,
              isRefreshing: false,
              error: null,
            });
            return;
          }
          consecutiveFailures += 1;
          logger.warn('watchInbox', 'Failed to fetch notifications', {
            error: err instanceof Error ? err.message : String(err),
            consecutiveFailures,
          });
          useWatchInboxStore.setState({
            isLoading: false,
            isRefreshing: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      };

      const task = runFetch().finally(() => {
        if (activeFetchController === controller) {
          activeFetchController = null;
        }
        if (inFlightFetch === task) {
          inFlightFetch = null;
        }
      });

      inFlightFetch = task;
      return task;
    },
    [githubToken, sessionKey],
  );

  // 定时轮询与 Electron 点击通知打开抽屉监听（仅在 Header 挂载处启用一次）
  useEffect(() => {
    if (!enablePolling || !githubToken) return undefined;

    pollSubscribers += 1;
    let cancelled = false;

    const scheduleNext = () => {
      if (cancelled) return;
      clearPollTimer();
      const baseIntervalSec = Math.max(
        MIN_NOTIFICATION_POLL_INTERVAL_SECONDS,
        useWatchInboxStore.getState().pollIntervalSeconds,
      );
      const backoffMultiplier =
        consecutiveFailures > 0 ? Math.min(2 ** consecutiveFailures, 15) : 1;
      const intervalSec = Math.min(
        MAX_NOTIFICATION_BACKOFF_SECONDS,
        baseIntervalSec * backoffMultiplier,
      );
      activePollTimer = setTimeout(() => {
        if (cancelled) return;
        const current = useWatchInboxStore.getState();
        if (current.permissionMissing) {
          scheduleNext();
          return;
        }
        void fetchNotifications({ force: false, includeRead: false }).finally(scheduleNext);
      }, intervalSec * 1000);
    };

    void fetchNotifications({ force: false, includeRead: false }).finally(scheduleNext);

    const unsubscribeOpen = subscribeWatchInboxOpenThread((event) => {
      if (cancelled) return;
      const targetThreadId = event.threadId ?? null;
      useWatchInboxStore.setState({
        isOpen: true,
        highlightedThreadId: targetThreadId,
        reasonFilter: 'all',
        repoFilter: null,
      });
      const currentReadFilter = useWatchInboxStore.getState().readFilter;
      const fetchPromise = fetchNotifications({
        force: true,
        includeRead: currentReadFilter === 'all',
      });
      const expectedSeq = activeFetchSeq;
      void fetchPromise.then(() => {
        if (cancelled || activeFetchSeq !== expectedSeq || !targetThreadId) return;
        const afterState = useWatchInboxStore.getState();
        if (
          afterState.sessionKey === sessionKey &&
          !afterState.error &&
          !afterState.permissionMissing &&
          afterState.readFilter === 'unread' &&
          afterState.highlightedThreadId === targetThreadId &&
          !afterState.threads.some((t) => t.id === targetThreadId && t.unread)
        ) {
          useWatchInboxStore.setState({ readFilter: 'all' });
          void fetchNotifications({ force: true, includeRead: true });
        }
      });
    });

    return () => {
      cancelled = true;
      unsubscribeOpen();
      pollSubscribers = Math.max(0, pollSubscribers - 1);
      if (pollSubscribers === 0) {
        clearPollTimer();
        abortActiveFetch();
      }
    };
  }, [enablePolling, githubToken, sessionKey, fetchNotifications]);

  const markThreadRead = useCallback(
    async (threadId: string) => {
      if (!githubToken) return;
      const snapshot = useWatchInboxStore.getState();
      const prevThreads = snapshot.threads;
      const prevUnreadCount = snapshot.unreadCount;
      const targetWasUnread = prevThreads.some((t) => t.id === threadId && t.unread);
      const nextThreads = prevThreads.map((t) => (t.id === threadId ? { ...t, unread: false } : t));
      const nextUnreadCount =
        snapshot.readFilter === 'all'
          ? Math.max(0, prevUnreadCount - (targetWasUnread ? 1 : 0))
          : countUnreadNotifications(nextThreads);
      useWatchInboxStore.setState({
        threads: nextThreads,
        unreadCount: nextUnreadCount,
        isMutating: true,
        error: null,
      });
      try {
        const api = createGitHubApiService(githubToken);
        await api.markNotificationThreadRead(threadId);
      } catch (err) {
        useWatchInboxStore.setState({
          threads: prevThreads,
          unreadCount: prevUnreadCount,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        useWatchInboxStore.setState({ isMutating: false });
      }
    },
    [githubToken],
  );

  const markThreadDone = useCallback(
    async (threadId: string) => {
      if (!githubToken) return;
      const snapshot = useWatchInboxStore.getState();
      const prevThreads = snapshot.threads;
      const prevUnreadCount = snapshot.unreadCount;
      const targetWasUnread = prevThreads.some((t) => t.id === threadId && t.unread);
      const nextThreads = prevThreads.filter((t) => t.id !== threadId);
      const nextUnreadCount =
        snapshot.readFilter === 'all'
          ? Math.max(0, prevUnreadCount - (targetWasUnread ? 1 : 0))
          : countUnreadNotifications(nextThreads);
      useWatchInboxStore.setState({
        threads: nextThreads,
        unreadCount: nextUnreadCount,
        isMutating: true,
        error: null,
      });
      try {
        const api = createGitHubApiService(githubToken);
        await api.markNotificationThreadDone(threadId);
      } catch (err) {
        useWatchInboxStore.setState({
          threads: prevThreads,
          unreadCount: prevUnreadCount,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        useWatchInboxStore.setState({ isMutating: false });
      }
    },
    [githubToken],
  );

  const markRepoGroupRead = useCallback(
    async (repoFullName: string) => {
      if (!githubToken) return;
      const normalized = repoFullName.toLowerCase();
      const snapshot = useWatchInboxStore.getState();
      const prevThreads = snapshot.threads;
      const prevUnreadCount = snapshot.unreadCount;
      const targets = prevThreads.filter(
        (t) => t.unread && t.repository?.full_name?.toLowerCase() === normalized,
      );
      if (targets.length === 0) return;

      const targetIds = new Set(targets.map((t) => t.id));
      const nextThreads = prevThreads.map((t) =>
        targetIds.has(t.id) ? { ...t, unread: false } : t,
      );
      const nextUnreadCount =
        snapshot.readFilter === 'all'
          ? Math.max(0, prevUnreadCount - targets.length)
          : countUnreadNotifications(nextThreads);
      useWatchInboxStore.setState({
        threads: nextThreads,
        unreadCount: nextUnreadCount,
        isMutating: true,
        error: null,
      });

      try {
        const api = createGitHubApiService(githubToken);
        await Promise.all(targets.map((t) => api.markNotificationThreadRead(t.id)));
      } catch (err) {
        useWatchInboxStore.setState({
          threads: prevThreads,
          unreadCount: prevUnreadCount,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        useWatchInboxStore.setState({ isMutating: false });
      }
    },
    [githubToken],
  );

  const markAllRead = useCallback(async () => {
    if (!githubToken) return;
    const snapshot = useWatchInboxStore.getState();
    const prevThreads = snapshot.threads;
    const prevUnreadCount = snapshot.unreadCount;
    const nextThreads = prevThreads.map((t) => ({ ...t, unread: false }));
    useWatchInboxStore.setState({
      threads: nextThreads,
      unreadCount: 0,
      isMutating: true,
      error: null,
    });
    try {
      const api = createGitHubApiService(githubToken);
      await api.markAllNotificationsRead();
    } catch (err) {
      useWatchInboxStore.setState({
        threads: prevThreads,
        unreadCount: prevUnreadCount,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      useWatchInboxStore.setState({ isMutating: false });
    }
  }, [githubToken]);

  const handleReadFilterChange = useCallback(
    (nextFilter: WatchInboxReadFilter) => {
      const prev = useWatchInboxStore.getState().readFilter;
      useWatchInboxStore.setState({ readFilter: nextFilter });
      if (prev !== nextFilter) {
        void fetchNotifications({ force: true, includeRead: nextFilter === 'all' });
      }
    },
    [fetchNotifications],
  );

  return {
    ...state,
    refresh: () => fetchNotifications({ force: true }),
    setReadFilter: handleReadFilterChange,
    markThreadRead,
    markThreadDone,
    markRepoGroupRead,
    markAllRead,
  };
}
