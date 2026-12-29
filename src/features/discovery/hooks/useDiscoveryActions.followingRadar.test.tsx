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
      syncedAt: '2026-12-28T12:00:00Z',
      usedCacheOnly: false,
      requestsUsed: 1,
      budgetExhausted: false,
    });

    useFollowingRadarPrefs.setState({
      windowDays: 30,
      sortBy: 'resonance',
      followedCount: 0,
      syncedAt: null,
      budgetExhausted: false,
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
});
