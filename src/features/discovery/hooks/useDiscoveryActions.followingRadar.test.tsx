import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { useDiscoveryActions } from './useDiscoveryActions';
import { useFollowingRadarPrefs } from './useFollowingRadarPrefs';

vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  syncFollowingRadarChannel: vi.fn(),
  loadAllAnalyses: vi.fn(),
  purgeExpired: vi.fn(),
  saveAnalysis: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({}),
}));

vi.mock('../../../services/followingRadarService', () => ({
  syncFollowingRadarChannel: mocks.syncFollowingRadarChannel,
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    loadAllAnalyses: mocks.loadAllAnalyses,
    purgeExpired: mocks.purgeExpired,
    saveAnalysis: mocks.saveAnalysis,
  },
}));

describe('useDiscoveryActions following-radar forceRefresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadAllAnalyses.mockResolvedValue(new Map());
    mocks.purgeExpired.mockResolvedValue(0);
    mocks.saveAnalysis.mockResolvedValue(undefined);
    mocks.syncFollowingRadarChannel.mockResolvedValue({
      repos: [],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 0,
      followedCount: 5,
      coveredCount: 5,
      syncedAt: '2026-12-28T12:00:00Z',
      usedCacheOnly: false,
      requestsUsed: 1,
      budgetExhausted: false,
      stopReason: null,
    });

    useFollowingRadarPrefs.setState({
      windowDays: 30,
      sortBy: 'resonance',
      followedCount: 0,
      coveredCount: 0,
      syncedAt: null,
      budgetExhausted: false,
      stopReason: null,
      ownerSessionIdentity: null,
    });

    useAppStore.setState({
      githubToken: 'token-test',
      selectedDiscoveryChannel: 'following-radar',
      discoveryPlatform: 'All',
    });
  });

  it('defaults to forceRefresh: false on channel entry and forwards forceRefresh: true on explicit refresh', async () => {
    const scrollContainerRef: RefObject<HTMLDivElement | null> = { current: null };
    const { result } = renderHook(() => useDiscoveryActions(scrollContainerRef));

    // Implicit load / channel switch prefers local cache
    await act(async () => {
      await result.current.refreshChannel('following-radar', 1, false);
    });
    expect(mocks.syncFollowingRadarChannel).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        page: 1,
        forceRefresh: false,
      }),
    );

    // Explicit refresh bypasses 15m TTL
    await act(async () => {
      await result.current.refreshChannel('following-radar', 1, false, { forceRefresh: true });
    });
    expect(mocks.syncFollowingRadarChannel).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        page: 1,
        forceRefresh: true,
      }),
    );

    // Pagination append never forces a full refresh
    await act(async () => {
      await result.current.refreshChannel('following-radar', 2, true, { forceRefresh: true });
    });
    expect(mocks.syncFollowingRadarChannel).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        page: 2,
        forceRefresh: false,
      }),
    );
  });

  it('calls resetMeta and clears stale following-radar metadata when authSessionIdentity changes', async () => {
    mocks.syncFollowingRadarChannel.mockResolvedValueOnce({
      repos: [],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 0,
      followedCount: 86,
      coveredCount: 25,
      syncedAt: '2026-12-28T12:00:00Z',
      usedCacheOnly: false,
      requestsUsed: 25,
      budgetExhausted: true,
      stopReason: 'request-budget',
    });

    const resetSpy = vi.spyOn(useFollowingRadarPrefs.getState(), 'resetMeta');
    const scrollContainerRef: RefObject<HTMLDivElement | null> = { current: null };
    const { result } = renderHook(() => useDiscoveryActions(scrollContainerRef));

    await act(async () => {
      await result.current.refreshChannel('following-radar', 1, false);
    });

    expect(useFollowingRadarPrefs.getState().followedCount).toBe(86);
    expect(useFollowingRadarPrefs.getState().coveredCount).toBe(25);
    expect(useFollowingRadarPrefs.getState().budgetExhausted).toBe(true);
    expect(useFollowingRadarPrefs.getState().stopReason).toBe('request-budget');

    // Switch GitHub account
    act(() => {
      useAppStore.setState({
        githubToken: 'token-account-b',
        user: {
          id: 999,
          login: 'account-b',
          name: 'Account B',
          email: 'b@example.com',
          avatar_url: 'https://avatars/b',
        },
      });
    });

    expect(resetSpy).toHaveBeenCalledTimes(1);
    expect(useFollowingRadarPrefs.getState().followedCount).toBe(0);
    expect(useFollowingRadarPrefs.getState().coveredCount).toBe(0);
    expect(useFollowingRadarPrefs.getState().syncedAt).toBeNull();
    expect(useFollowingRadarPrefs.getState().budgetExhausted).toBe(false);
    expect(useFollowingRadarPrefs.getState().stopReason).toBeNull();
  });

  it('resets stale following-radar metadata when account switches while unmounted and preserves it on same-session remount', async () => {
    mocks.syncFollowingRadarChannel.mockResolvedValueOnce({
      repos: [],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 0,
      followedCount: 42,
      coveredCount: 15,
      syncedAt: '2026-12-28T12:00:00Z',
      usedCacheOnly: false,
      requestsUsed: 15,
      budgetExhausted: true,
      stopReason: 'request-budget',
    });

    const scrollContainerRef: RefObject<HTMLDivElement | null> = { current: null };
    const first = renderHook(() => useDiscoveryActions(scrollContainerRef));

    await act(async () => {
      await first.result.current.refreshChannel('following-radar', 1, false);
    });

    expect(useFollowingRadarPrefs.getState().followedCount).toBe(42);
    expect(useFollowingRadarPrefs.getState().coveredCount).toBe(15);

    // Unmount and remount without switching accounts: metadata must persist
    first.unmount();
    const sameAccountRemount = renderHook(() => useDiscoveryActions(scrollContainerRef));
    expect(useFollowingRadarPrefs.getState().followedCount).toBe(42);
    expect(useFollowingRadarPrefs.getState().coveredCount).toBe(15);

    // Unmount, switch account while unmounted, then remount: metadata must reset
    sameAccountRemount.unmount();
    act(() => {
      useAppStore.setState({
        githubToken: 'token-account-c',
        user: {
          id: 777,
          login: 'account-c',
          name: 'Account C',
          email: 'c@example.com',
          avatar_url: 'https://avatars/c',
        },
      });
    });

    renderHook(() => useDiscoveryActions(scrollContainerRef));

    expect(useFollowingRadarPrefs.getState().followedCount).toBe(0);
    expect(useFollowingRadarPrefs.getState().coveredCount).toBe(0);
    expect(useFollowingRadarPrefs.getState().syncedAt).toBeNull();
    expect(useFollowingRadarPrefs.getState().budgetExhausted).toBe(false);
    expect(useFollowingRadarPrefs.getState().stopReason).toBeNull();
    expect(useFollowingRadarPrefs.getState().ownerSessionIdentity).toBe(
      'token-account-c\u0000777\u0000account-c',
    );
  });
});
