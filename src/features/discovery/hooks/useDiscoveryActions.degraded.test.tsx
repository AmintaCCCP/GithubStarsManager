import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import type { DiscoveryRepo } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDiscoveryActions } from './useDiscoveryActions';

vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  getTrendingRepositories: vi.fn(),
  prefetchReadmes: vi.fn(),
  analyzeRepositories: vi.fn(),
  loadAllAnalyses: vi.fn(),
  purgeExpired: vi.fn(),
  saveAnalysis: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn() }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getTrendingRepositories: mocks.getTrendingRepositories,
  }),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {},
  isAbortError: (error: unknown) => error instanceof Error && error.name === 'AbortError',
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    loadAllAnalyses: mocks.loadAllAnalyses,
    purgeExpired: mocks.purgeExpired,
    saveAnalysis: mocks.saveAnalysis,
  },
}));

vi.mock('../../../services/aiAnalysisOptimizer', () => ({
  AIAnalysisOptimizer: class {
    abort = vi.fn();
    isAborted = () => false;
    prefetchReadmes = mocks.prefetchReadmes;
    analyzeRepositories = mocks.analyzeRepositories;
  },
}));

const makeUnhydratedRepo = (owner: string, name: string, rank: number): DiscoveryRepo => ({
  id: 0,
  name,
  full_name: `${owner}/${name}`,
  description: null,
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 0,
  forks_count: 0,
  forks: 0,
  language: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: owner, avatar_url: `https://github.com/${owner}.png` },
  topics: [],
  rank,
  channel: 'trending',
  platform: 'All',
  metadataHydrated: false,
});

describe('useDiscoveryActions & discoverySlice — degraded id: 0 isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadAllAnalyses.mockResolvedValue(
      new Map([
        [
          0,
          {
            ai_summary: 'Poisoned zero-key summary',
            analyzed_at: '2026-01-01T00:00:00.000Z',
          },
        ],
      ]),
    );
    mocks.purgeExpired.mockResolvedValue(0);
    mocks.saveAnalysis.mockResolvedValue(undefined);
    mocks.prefetchReadmes.mockResolvedValue(new Map());

    useAppStore.setState({
      githubToken: 'token-test',
      selectedDiscoveryChannel: 'trending',
      discoveryPlatform: 'All',
      trendingTimeRange: 'weekly',
      discoveryRepos: {
        ...useAppStore.getState().discoveryRepos,
        trending: [
          makeUnhydratedRepo('OwnerA', 'Alpha', 1),
          makeUnhydratedRepo('OwnerB', 'Beta', 2),
        ],
      },
      discoveryHydrationState: {
        ...useAppStore.getState().discoveryHydrationState,
        trending: null,
      },
      activeAIConfig: 'cfg-1',
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'cfg',
          baseUrl: 'https://api.example.test',
          apiKey: 'key',
          model: 'model-x',
          isActive: true,
        },
      ],
    });
  });

  it('updates only the matching normalized full_name repo in updateDiscoveryRepo when id is 0', () => {
    const updatedAlpha: DiscoveryRepo = {
      ...makeUnhydratedRepo('ownera', 'alpha', 1),
      ai_summary: 'Alpha summary only',
      analyzed_at: '2026-03-01T00:00:00.000Z',
    };

    useAppStore.getState().updateDiscoveryRepo(updatedAlpha);

    const trending = useAppStore.getState().discoveryRepos.trending;
    expect(trending[0].full_name.toLowerCase()).toBe('ownera/alpha');
    expect(trending[0].ai_summary).toBe('Alpha summary only');
    expect(trending[1].full_name).toBe('OwnerB/Beta');
    expect(trending[1].ai_summary).toBeUndefined();
  });

  it('merges in-session analysis by full_name on refresh, ignores persisted id: 0 cache, and tracks hydration state', async () => {
    useAppStore.getState().updateDiscoveryRepo({
      ...makeUnhydratedRepo('OwnerA', 'Alpha', 1),
      ai_summary: 'Alpha local analysis',
      analyzed_at: '2026-03-01T00:00:00.000Z',
    });

    mocks.getTrendingRepositories.mockResolvedValueOnce({
      repos: [makeUnhydratedRepo('OwnerA', 'Alpha', 1), makeUnhydratedRepo('OwnerB', 'Beta', 2)],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 2,
      hydrationStatus: 'degraded',
      hydrationReason: 'rate-limit',
    });

    const scrollRef: RefObject<HTMLDivElement | null> = { current: null };
    const { result } = renderHook(() => useDiscoveryActions(scrollRef));

    await act(async () => {
      await result.current.refreshChannel('trending', 1, false);
    });

    const stateAfterDegraded = useAppStore.getState();
    expect(stateAfterDegraded.discoveryHydrationState.trending).toEqual({
      status: 'degraded',
      reason: 'rate-limit',
    });
    expect(stateAfterDegraded.discoveryRepos.trending[0].ai_summary).toBe('Alpha local analysis');
    expect(stateAfterDegraded.discoveryRepos.trending[1].ai_summary).toBeUndefined();

    // Subsequent full hydration clears the banner and preserves Alpha analysis by full_name
    mocks.getTrendingRepositories.mockResolvedValueOnce({
      repos: [
        {
          ...makeUnhydratedRepo('OwnerA', 'Alpha', 1),
          id: 1001,
          metadataHydrated: true,
          stargazers_count: 99,
        },
        {
          ...makeUnhydratedRepo('OwnerB', 'Beta', 2),
          id: 1002,
          metadataHydrated: true,
          stargazers_count: 50,
        },
      ],
      hasMore: false,
      nextPageIndex: 2,
      totalCount: 2,
      hydrationStatus: 'full',
    });

    await act(async () => {
      await result.current.refreshChannel('trending', 1, false);
    });

    const stateAfterFull = useAppStore.getState();
    expect(stateAfterFull.discoveryHydrationState.trending).toBeNull();
    expect(stateAfterFull.discoveryRepos.trending[0].ai_summary).toBe('Alpha local analysis');
    expect(stateAfterFull.discoveryRepos.trending[1].ai_summary).toBeUndefined();
  });

  it('does not persist id: 0 analyses to discoveryAnalysisStorage during handleAnalyzePage', async () => {
    mocks.analyzeRepositories.mockImplementation(
      async (repos, _cache, _svc, _cats, _hints, _onProgress, onResult) => {
        const target = repos[0];
        onResult({
          repo: target,
          success: true,
          summary: 'Alpha AI summary',
          tags: ['security'],
          platforms: ['Linux'],
        });
        return [{ repo: target, success: true }];
      },
    );

    const scrollRef: RefObject<HTMLDivElement | null> = { current: null };
    const { result } = renderHook(() => useDiscoveryActions(scrollRef));

    await act(async () => {
      await result.current.handleAnalyzePage();
    });

    expect(mocks.saveAnalysis).not.toHaveBeenCalled();
    const trending = useAppStore.getState().discoveryRepos.trending;
    expect(trending[0].ai_summary).toBe('Alpha AI summary');
    expect(trending[1].ai_summary).toBeUndefined();
  });
});
