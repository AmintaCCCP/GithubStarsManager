import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import type { DiscoveryChannelId, DiscoveryRepo } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDiscoveryActions } from './useDiscoveryActions';

vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  syncWeeklyChannel: vi.fn(),
  abortWeeklySync: vi.fn(),
  syncXTweetChannel: vi.fn(),
  abortXTweetSync: vi.fn(),
  syncTelegramChannel: vi.fn(),
  abortTelegramSync: vi.fn(),
  loadExternalDiscoveryFeed: vi.fn(),
  loadAllAnalyses: vi.fn(),
  purgeExpired: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({}),
}));

vi.mock('../../../services/weeklyIssuesService', () => ({
  syncWeeklyChannel: (...args: unknown[]) => mocks.syncWeeklyChannel(...args),
  abortWeeklySync: () => mocks.abortWeeklySync(),
}));

vi.mock('../../../services/xTweetService', () => ({
  syncXTweetChannel: (...args: unknown[]) => mocks.syncXTweetChannel(...args),
  abortXTweetSync: () => mocks.abortXTweetSync(),
}));

vi.mock('../../../services/telegramService', () => ({
  syncTelegramChannel: (...args: unknown[]) => mocks.syncTelegramChannel(...args),
  abortTelegramSync: () => mocks.abortTelegramSync(),
}));

vi.mock('../../../services/externalDiscoveryFeed', () => ({
  loadExternalDiscoveryFeed: (...args: unknown[]) => mocks.loadExternalDiscoveryFeed(...args),
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    loadAllAnalyses: mocks.loadAllAnalyses,
    purgeExpired: mocks.purgeExpired,
  },
}));

const cachedRepo: DiscoveryRepo = {
  id: 1,
  name: 'cached',
  full_name: 'owner/cached',
  description: 'Existing cached repo',
  html_url: 'https://github.com/owner/cached',
  stargazers_count: 100,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: 'owner', avatar_url: 'https://github.com/owner.png' },
  topics: [],
  rank: 1,
  channel: 'weekly',
  platform: 'All',
};

const renderActions = () =>
  renderHook(() => useDiscoveryActions({ current: null } as RefObject<HTMLDivElement | null>));

describe('useDiscoveryActions handleAbortChannel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadAllAnalyses.mockResolvedValue(new Map());
    mocks.purgeExpired.mockResolvedValue(0);
    mocks.abortWeeklySync.mockResolvedValue(undefined);
    mocks.abortXTweetSync.mockResolvedValue(undefined);
    mocks.abortTelegramSync.mockResolvedValue(undefined);

    useAppStore.setState({
      githubToken: 'token-test',
      discoveryChannels: [
        {
          id: 'external:custom' as DiscoveryChannelId,
          name: 'Custom Feed',
          nameEn: 'Custom Feed',
          icon: 'search',
          description: '',
          sourceUrl: 'https://example.com/feed.json',
          sourceKind: 'json',
          enabled: true,
        },
      ],
      discoveryRepos: {
        weekly: [cachedRepo],
        'x-tweet': [{ ...cachedRepo, channel: 'x-tweet' }],
        telegram: [{ ...cachedRepo, channel: 'telegram' }],
        'external:custom': [{ ...cachedRepo, channel: 'external:custom' as DiscoveryChannelId }],
      } as unknown as Record<DiscoveryChannelId, DiscoveryRepo[]>,
      discoveryIsLoading: {} as Record<DiscoveryChannelId, boolean>,
      discoveryIsLoadingMore: {} as Record<DiscoveryChannelId, boolean>,
      discoveryError: {} as Record<DiscoveryChannelId, string | null>,
      discoveryLoadMoreError: {} as Record<DiscoveryChannelId, string | null>,
      weeklySyncStatus: null,
      xTweetSyncStatus: null,
      telegramSyncStatus: null,
    });
  });

  it('aborts weekly sync, clears progress and loading state, keeps cached repos, and suppresses AbortError', async () => {
    let rejectSync!: (err: Error) => void;
    mocks.syncWeeklyChannel.mockImplementation(
      (_api: unknown, _page: number, _onlyCollected: boolean, onStatus: (s: unknown) => void) => {
        onStatus({ phase: 'syncing', current: 25, total: 0 });
        return new Promise((_resolve, reject) => {
          rejectSync = reject;
        });
      },
    );

    const { result } = renderActions();

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refreshChannel('weekly', 1, false);
    });

    expect(useAppStore.getState().discoveryIsLoading.weekly).toBe(true);
    expect(useAppStore.getState().weeklySyncStatus).toEqual({
      phase: 'syncing',
      current: 25,
      total: 0,
    });

    act(() => {
      result.current.handleAbortChannel('weekly');
    });

    expect(mocks.abortWeeklySync).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().discoveryIsLoading.weekly).toBe(false);
    expect(useAppStore.getState().discoveryIsLoadingMore.weekly).toBe(false);
    expect(useAppStore.getState().weeklySyncStatus).toBeNull();

    // Settling the aborted promise with AbortError must not set discoveryError or clear repos
    await act(async () => {
      rejectSync(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      await refreshPromise;
    });

    expect(useAppStore.getState().discoveryError.weekly).toBeNull();
    expect(useAppStore.getState().discoveryRepos.weekly).toHaveLength(1);
    expect(mocks.toast).not.toHaveBeenCalled();

    // A subsequent refresh works cleanly
    mocks.syncWeeklyChannel.mockResolvedValueOnce({
      repos: [{ ...cachedRepo, id: 2, full_name: 'owner/fresh' }],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 1,
    });
    await act(async () => {
      await result.current.refreshChannel('weekly', 1, false);
    });
    expect(useAppStore.getState().discoveryRepos.weekly[0].full_name).toBe('owner/fresh');
  });

  it('dispatches abortXTweetSync and abortTelegramSync and clears their sync status', () => {
    const { result } = renderActions();
    act(() => {
      useAppStore.setState({
        discoveryIsLoading: { 'x-tweet': true, telegram: true } as Record<
          DiscoveryChannelId,
          boolean
        >,
        discoveryIsLoadingMore: { 'x-tweet': true, telegram: true } as Record<
          DiscoveryChannelId,
          boolean
        >,
        xTweetSyncStatus: { phase: 'syncing', current: 1, total: 3 },
        telegramSyncStatus: { phase: 'enriching', current: 2, total: 5 },
      });
    });

    act(() => {
      result.current.handleAbortChannel('x-tweet');
      result.current.handleAbortChannel('telegram');
    });

    expect(mocks.abortXTweetSync).toHaveBeenCalledTimes(1);
    expect(mocks.abortTelegramSync).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().xTweetSyncStatus).toBeNull();
    expect(useAppStore.getState().telegramSyncStatus).toBeNull();
    expect(useAppStore.getState().discoveryIsLoading['x-tweet']).toBe(false);
    expect(useAppStore.getState().discoveryIsLoadingMore['x-tweet']).toBe(false);
    expect(useAppStore.getState().discoveryIsLoading.telegram).toBe(false);
    expect(useAppStore.getState().discoveryIsLoadingMore.telegram).toBe(false);
  });

  it('aborts in-flight external feed AbortController without writing errors', async () => {
    let observedSignal: AbortSignal | undefined;
    mocks.loadExternalDiscoveryFeed.mockImplementation(
      (_url: string, _channelId: string, _api: unknown, _kind: string, signal?: AbortSignal) => {
        observedSignal = signal;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
            },
            { once: true },
          );
        });
      },
    );

    const { result } = renderActions();
    const channelId = 'external:custom' as DiscoveryChannelId;

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.refreshChannel(channelId, 1, false);
    });

    expect(useAppStore.getState().discoveryIsLoading[channelId]).toBe(true);

    await act(async () => {
      result.current.handleAbortChannel(channelId);
      await refreshPromise;
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(useAppStore.getState().discoveryIsLoading[channelId]).toBe(false);
    expect(useAppStore.getState().discoveryError[channelId]).toBeNull();
    expect(useAppStore.getState().discoveryRepos[channelId]).toHaveLength(1);
  });
});
