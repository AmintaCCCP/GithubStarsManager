import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAICacheManagement } from './useAICacheManagement';
import { useAppStore } from '../../../store/useAppStore';
import { DEFAULT_AI_CACHE_SETTINGS } from '../../../types';

const mocks = vi.hoisted(() => {
  const releaseListeners = new Set<() => void>();
  const discoveryListeners = new Set<() => void>();
  return {
    useAppStore: vi.fn(),
    setAICacheSettings: vi.fn(),
    releaseCount: vi.fn(),
    releasePurgeExpired: vi.fn(),
    releaseClearAll: vi.fn(),
    releaseSubscribe: vi.fn((listener: () => void) => {
      releaseListeners.add(listener);
      return () => {
        releaseListeners.delete(listener);
      };
    }),
    emitReleaseEvent: () => {
      releaseListeners.forEach((listener) => listener());
    },
    getReleaseListenerCount: () => releaseListeners.size,
    discoveryCount: vi.fn(),
    discoveryPurgeExpired: vi.fn(),
    discoveryClearAll: vi.fn(),
    discoverySubscribe: vi.fn((listener: () => void) => {
      discoveryListeners.add(listener);
      return () => {
        discoveryListeners.delete(listener);
      };
    }),
    emitDiscoveryEvent: () => {
      discoveryListeners.forEach((listener) => listener());
    },
    getDiscoveryListenerCount: () => discoveryListeners.size,
  };
});

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../services/releaseSummaryCacheStorage', () => ({
  releaseSummaryCacheStorage: {
    count: mocks.releaseCount,
    purgeExpired: mocks.releasePurgeExpired,
    clearAll: mocks.releaseClearAll,
    subscribe: mocks.releaseSubscribe,
  },
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    count: mocks.discoveryCount,
    purgeExpired: mocks.discoveryPurgeExpired,
    clearAll: mocks.discoveryClearAll,
    subscribe: mocks.discoverySubscribe,
  },
}));

describe('useAICacheManagement', () => {
  let storeState: {
    aiCacheSettings?: typeof DEFAULT_AI_CACHE_SETTINGS;
    setAICacheSettings: typeof mocks.setAICacheSettings;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    storeState = {
      aiCacheSettings: {
        releaseSummary: { enabled: true, retentionDays: 30 },
        discoveryAnalysis: { enabled: true, retentionDays: 30 },
      },
      setAICacheSettings: mocks.setAICacheSettings,
    };
    vi.mocked(useAppStore).mockImplementation(((
      selector?: (state: typeof storeState) => unknown,
    ) => (selector ? selector(storeState) : storeState)) as typeof useAppStore);
    mocks.releaseCount.mockResolvedValue(4);
    mocks.discoveryCount.mockResolvedValue(7);
    mocks.releasePurgeExpired.mockResolvedValue(1);
    mocks.discoveryPurgeExpired.mockResolvedValue(2);
    mocks.releaseClearAll.mockResolvedValue(undefined);
    mocks.discoveryClearAll.mockResolvedValue(undefined);
  });

  it('loads counts on mount, subscribes to storage updates, and unsubscribes on unmount', async () => {
    const { result, unmount } = renderHook(() => useAICacheManagement());

    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(4);
      expect(result.current.discoveryAnalysisCount).toBe(7);
    });
    expect(mocks.getReleaseListenerCount()).toBe(1);
    expect(mocks.getDiscoveryListenerCount()).toBe(1);

    mocks.releaseCount.mockResolvedValue(9);
    mocks.discoveryCount.mockResolvedValue(12);
    act(() => {
      mocks.emitReleaseEvent();
      mocks.emitDiscoveryEvent();
    });

    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(9);
      expect(result.current.discoveryAnalysisCount).toBe(12);
    });

    unmount();
    expect(mocks.getReleaseListenerCount()).toBe(0);
    expect(mocks.getDiscoveryListenerCount()).toBe(0);
  });

  it('defaults aiCacheSettings safely when store field is missing', async () => {
    storeState.aiCacheSettings = undefined;
    const { result } = renderHook(() => useAICacheManagement());

    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(4);
    });
    expect(result.current.aiCacheSettings).toEqual(DEFAULT_AI_CACHE_SETTINGS);
  });

  it('updates policies and immediately purges expired items when retentionDays > 0', async () => {
    const { result } = renderHook(() => useAICacheManagement());
    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(4);
    });

    await act(async () => {
      await result.current.setReleaseSummaryPolicy({ enabled: false });
    });
    expect(mocks.setAICacheSettings).toHaveBeenCalledWith({ releaseSummary: { enabled: false } });
    expect(mocks.releasePurgeExpired).not.toHaveBeenCalled();

    mocks.releaseCount.mockResolvedValue(2);
    await act(async () => {
      await result.current.setReleaseSummaryPolicy({ retentionDays: 7 });
    });
    expect(mocks.setAICacheSettings).toHaveBeenCalledWith({ releaseSummary: { retentionDays: 7 } });
    expect(mocks.releasePurgeExpired).toHaveBeenCalledWith(7);
    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(2);
    });

    await act(async () => {
      await result.current.setReleaseSummaryPolicy({ retentionDays: 0 });
    });
    expect(mocks.releasePurgeExpired).toHaveBeenCalledTimes(1);

    mocks.discoveryCount.mockResolvedValue(5);
    await act(async () => {
      await result.current.setDiscoveryAnalysisPolicy({ retentionDays: 90 });
    });
    expect(mocks.setAICacheSettings).toHaveBeenCalledWith({
      discoveryAnalysis: { retentionDays: 90 },
    });
    expect(mocks.discoveryPurgeExpired).toHaveBeenCalledWith(90);
    await waitFor(() => {
      expect(result.current.discoveryAnalysisCount).toBe(5);
    });
  });

  it('tracks clearing state and refreshes count for both caches, resetting flags on failure', async () => {
    let resolveReleaseClear!: () => void;
    mocks.releaseClearAll.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveReleaseClear = resolve;
        }),
    );

    const { result } = renderHook(() => useAICacheManagement());
    await waitFor(() => {
      expect(result.current.releaseSummaryCount).toBe(4);
    });

    let pendingClear!: Promise<void>;
    act(() => {
      pendingClear = result.current.clearReleaseSummaryCache();
    });
    expect(result.current.isClearingReleaseSummary).toBe(true);

    mocks.releaseCount.mockResolvedValue(0);
    await act(async () => {
      resolveReleaseClear();
      await pendingClear;
    });
    expect(result.current.isClearingReleaseSummary).toBe(false);
    expect(result.current.releaseSummaryCount).toBe(0);

    mocks.discoveryClearAll.mockRejectedValueOnce(new Error('disk error'));
    await expect(
      act(async () => {
        await result.current.clearDiscoveryAnalysisCache();
      }),
    ).rejects.toThrow('disk error');
    expect(result.current.isClearingDiscoveryAnalysis).toBe(false);
  });
});
