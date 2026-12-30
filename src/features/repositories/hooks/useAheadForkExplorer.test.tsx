import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../../store/useAppStore');

import { useAheadForkExplorer } from './useAheadForkExplorer';
import { useAppStore } from '../../../store/useAppStore';
import type { Repository } from '../../../types';
import type { AheadForkRepoSummary } from '../application/aheadForkExplorer';

const githubApiMocks = vi.hoisted(() => ({
  getRepositoryWithUpstream: vi.fn(),
  getRepositoryForksPage: vi.fn(),
  compareRepositoryRefs: vi.fn(),
  getRepositoryTags: vi.fn(),
  starRepository: vi.fn(),
  getRateLimitSnapshot: vi.fn(),
}));

const aiMocks = vi.hoisted(() => ({
  generateChatTextDetailed: vi.fn(),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => githubApiMocks,
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {
    generateChatTextDetailed = aiMocks.generateChatTextDetailed;
  },
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
}));

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 100,
  name: 'base-repo',
  full_name: 'acme/base-repo',
  description: 'Base repository',
  html_url: 'https://github.com/acme/base-repo',
  stargazers_count: 500,
  forks_count: 100,
  forks: 100,
  language: 'TypeScript',
  created_at: '2020-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  fork: false,
  owner: { login: 'acme', avatar_url: '' },
  topics: [],
  ...overrides,
});

const makeFork = (id: number, owner: string): AheadForkRepoSummary => ({
  id,
  name: 'base-repo',
  full_name: `${owner}/base-repo`,
  description: `Fork ${id}`,
  html_url: `https://github.com/${owner}/base-repo`,
  stargazers_count: 10 + id,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  pushed_at: '2026-12-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  fork: true,
  owner: { login: owner, avatar_url: '' },
  topics: [],
});

const makeCompareResult = (aheadBy = 3, remaining = 4900, resetAt: number | null = null) => ({
  status: 'ahead' as const,
  aheadBy,
  behindBy: 1,
  totalCommits: aheadBy,
  htmlUrl: 'https://github.com/acme/base-repo/compare/main...fork:main',
  headSha: `head-${aheadBy}`,
  baseSha: 'base-sha',
  commitsTruncated: false,
  mergeBaseCommit: { sha: 'merge-base', date: '2026-01-01T00:00:00Z' },
  commits: [
    {
      sha: `head-${aheadBy}`,
      shortSha: `h${aheadBy}`,
      message: `feat: commit ${aheadBy}`,
      firstLine: `feat: commit ${aheadBy}`,
      authorName: 'Dev',
      date: '2026-12-01T00:00:00Z',
      htmlUrl: 'https://github.com/acme/base-repo/commit/1',
    },
  ],
  rateLimit: { remaining, limit: 5000, resetAt },
});

const makeAbortError = () => {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
};

const makeRateLimitError = () => {
  const err = new Error('GitHub API error: 429 Too Many Requests') as Error & { status?: number };
  err.status = 429;
  return err;
};

describe('useAheadForkExplorer', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'en',
      repositories: [makeRepo()],
      aiConfigs: [],
      activeAIConfig: null,
    });
    githubApiMocks.getRepositoryTags.mockResolvedValue(new Map<string, string>());
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 4900,
      limit: null,
      resetAt: null,
    });
  });

  it('marks rate-limited and aborted items as paused without incrementing comparedCount, then resumes them', async () => {
    const baseRepo = makeRepo();
    const forks = [makeFork(201, 'alice'), makeFork(202, 'bob'), makeFork(203, 'carol')];
    const resetAtMs = Date.parse('2026-12-30T16:00:00Z');

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, fork: false, archived: false, default_branch: 'main' },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 10, limit: 5000, resetAt: resetAtMs },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks,
      rateLimit: { remaining: 9, limit: 5000, resetAt: resetAtMs },
    });
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 0,
      limit: null,
      resetAt: resetAtMs,
    });

    // Pass 1: alice succeeds, bob hits 429 rate limit, carol hits abort
    githubApiMocks.compareRepositoryRefs
      .mockImplementationOnce(async () => makeCompareResult(5, 4900))
      .mockImplementationOnce(async () => {
        throw makeRateLimitError();
      })
      .mockImplementationOnce(async () => {
        throw makeAbortError();
      });

    const { result } = renderHook(() =>
      useAheadForkExplorer({ repository: baseRepo, isOpen: true }),
    );

    await waitFor(() => {
      expect(result.current.scanStats.stage).toBe('done');
    });

    expect(result.current.scanStats.rateLimited).toBe(true);
    expect(result.current.scanStats.comparedCount).toBe(1);
    expect(result.current.pausedCount).toBe(2);
    expect(result.current.items.find((i) => i.id === 201)?.compareStatus).toBe('ready');
    expect(result.current.items.find((i) => i.id === 202)?.compareStatus).toBe('paused');
    expect(result.current.items.find((i) => i.id === 203)?.compareStatus).toBe('paused');

    // Pass 2: resume — bob hits abort (stays paused, comparedCount stays 1), carol succeeds (comparedCount -> 2)
    githubApiMocks.compareRepositoryRefs
      .mockImplementationOnce(async () => {
        throw makeAbortError();
      })
      .mockImplementationOnce(async () => makeCompareResult(7, 4890));

    await act(async () => {
      await result.current.resumeRemainingCompares();
    });

    expect(result.current.scanStats.comparedCount).toBe(2);
    expect(result.current.pausedCount).toBe(1);
    expect(result.current.items.find((i) => i.id === 202)?.compareStatus).toBe('paused');
    expect(result.current.items.find((i) => i.id === 203)?.compareStatus).toBe('ready');
  });

  it('resets forkFetchSort by repoId on repository switch without issuing a redundant newest scan', async () => {
    const repoA = makeRepo({ id: 101, name: 'repo-a', full_name: 'acme/repo-a' });
    const repoB = makeRepo({ id: 102, name: 'repo-b', full_name: 'acme/repo-b' });

    githubApiMocks.getRepositoryWithUpstream.mockImplementation(
      async (owner: string, name: string) => ({
        context: {
          currentRepo: {
            ...(name === 'repo-a' ? repoA : repoB),
            owner: { login: owner, avatar_url: '' },
            fork: false,
            archived: false,
            default_branch: 'main',
          },
          parent: null,
          source: null,
        },
        rateLimit: { remaining: 4990, limit: 5000, resetAt: null },
      }),
    );
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [],
      rateLimit: { remaining: 4989, limit: 5000, resetAt: null },
    });

    const { result, rerender } = renderHook(
      ({ repository }) => useAheadForkExplorer({ repository, isOpen: true }),
      { initialProps: { repository: repoA } },
    );

    await waitFor(() => {
      expect(result.current.scanStats.stage).toBe('done');
    });

    // Switch repo A to newest sampling
    act(() => {
      result.current.setForkFetchSort('newest');
    });
    await waitFor(() => {
      expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledWith(
        'acme',
        'repo-a',
        expect.objectContaining({ sort: 'newest' }),
        expect.any(AbortSignal),
      );
    });

    githubApiMocks.getRepositoryForksPage.mockClear();

    // Switch to repo B — must immediately fetch with 'stargazers' ONCE (never 'newest')
    rerender({ repository: repoB });

    await waitFor(() => {
      expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledTimes(1);
    });

    expect(result.current.forkFetchSort).toBe('stargazers');
    expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledWith(
      'acme',
      'repo-b',
      expect.objectContaining({ sort: 'stargazers' }),
      expect.any(AbortSignal),
    );
    // Ensure no trailing second call fires
    expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledTimes(1);
  });

  it('retries paused/error/pending items when not scanning and decrements comparedCount if error retry hits rate limit', async () => {
    const baseRepo = makeRepo({ id: 300, name: 'retry-repo', full_name: 'acme/retry-repo' });
    const forks = [makeFork(301, 'alice'), makeFork(302, 'bob')];
    const resetAtMs = Date.parse('2026-12-30T17:00:00Z');

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, fork: false, archived: false, default_branch: 'main' },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 50, limit: 5000, resetAt: resetAtMs },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks,
      rateLimit: { remaining: 49, limit: 5000, resetAt: resetAtMs },
    });

    // alice hits generic 500 error (counted as completed), bob hits 429 (paused, not counted)
    githubApiMocks.compareRepositoryRefs
      .mockImplementationOnce(async () => {
        throw new Error('500 Internal Server Error');
      })
      .mockImplementationOnce(async () => {
        throw makeRateLimitError();
      });

    const { result } = renderHook(() =>
      useAheadForkExplorer({ repository: baseRepo, isOpen: true }),
    );

    await waitFor(() => {
      expect(result.current.scanStats.stage).toBe('done');
    });

    expect(result.current.scanStats.comparedCount).toBe(1);
    const aliceError = result.current.items.find((i) => i.id === 301)!;
    expect(aliceError.compareStatus).toBe('error');

    // Retrying alice (error) hits 429 -> becomes paused and decrements comparedCount to 0
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 0,
      limit: null,
      resetAt: resetAtMs,
    });
    githubApiMocks.compareRepositoryRefs.mockImplementationOnce(async () => {
      throw makeRateLimitError();
    });

    await act(async () => {
      await result.current.retryCompareFork(aliceError);
    });

    expect(result.current.items.find((i) => i.id === 301)?.compareStatus).toBe('paused');
    expect(result.current.scanStats.comparedCount).toBe(0);
    expect(result.current.scanStats.rateLimited).toBe(true);

    // Calling retryCompareFork on a synthetic pending item when NOT scanning runs and succeeds
    githubApiMocks.compareRepositoryRefs.mockImplementationOnce(async () =>
      makeCompareResult(9, 4800),
    );
    await act(async () => {
      await result.current.retryCompareFork({
        ...result.current.items.find((i) => i.id === 302)!,
        compareStatus: 'pending',
      });
    });

    expect(result.current.items.find((i) => i.id === 302)?.compareStatus).toBe('ready');
    expect(result.current.scanStats.comparedCount).toBe(1);
  });

  it('preserves rateLimited=true and rateLimitResetAt set by retryCompareFork during overlapping resumeRemainingCompares', async () => {
    const baseRepo = makeRepo({ id: 400, name: 'overlap-repo', full_name: 'acme/overlap-repo' });
    const forks = [makeFork(401, 'alice'), makeFork(402, 'bob')];
    const retryResetAt = Date.parse('2026-12-30T18:30:00Z');

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, fork: false, archived: false, default_branch: 'main' },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 50, limit: 5000, resetAt: null },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks,
      rateLimit: { remaining: 49, limit: 5000, resetAt: null },
    });

    // Initial scan: both hit 429 so both become paused
    githubApiMocks.compareRepositoryRefs.mockImplementation(async () => {
      throw makeRateLimitError();
    });

    const { result } = renderHook(() =>
      useAheadForkExplorer({ repository: baseRepo, isOpen: true }),
    );
    await waitFor(() => {
      expect(result.current.scanStats.stage).toBe('done');
    });
    expect(result.current.pausedCount).toBe(2);

    const alicePaused = result.current.items.find((i) => i.id === 401)!;

    // Start resumeRemainingCompares with deferred resolves
    let resolveResumeAlice!: (value: ReturnType<typeof makeCompareResult>) => void;
    let resolveResumeBob!: (value: ReturnType<typeof makeCompareResult>) => void;
    githubApiMocks.compareRepositoryRefs
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResumeAlice = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResumeBob = resolve;
          }),
      );

    let resumePromise!: Promise<void>;
    act(() => {
      resumePromise = result.current.resumeRemainingCompares();
    });

    // While resume is still in-flight, retryCompareFork runs on alice and hits 429 with retryResetAt
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 0,
      limit: null,
      resetAt: retryResetAt,
    });
    githubApiMocks.compareRepositoryRefs.mockImplementationOnce(async () => {
      throw makeRateLimitError();
    });

    await act(async () => {
      await result.current.retryCompareFork(alicePaused);
    });

    expect(result.current.scanStats.rateLimited).toBe(true);
    expect(result.current.scanStats.rateLimitResetAt).toBe(retryResetAt);

    // Now resumeRemainingCompares finishes with healthy 200 responses (local rateLimited = false)
    await act(async () => {
      resolveResumeAlice(makeCompareResult(4, 4800));
      resolveResumeBob(makeCompareResult(6, 4799));
      await resumePromise;
    });

    expect(result.current.scanStats.stage).toBe('done');
    expect(result.current.scanStats.rateLimited).toBe(true);
    expect(result.current.scanStats.rateLimitResetAt).toBe(retryResetAt);
  });

  it('cancels an active batch AI summarization run and resets isBatchSummarizing', async () => {
    const baseRepo = makeRepo({ id: 500, name: 'batch-ai-repo', full_name: 'acme/batch-ai-repo' });
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'en',
      repositories: [baseRepo],
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'OpenAI',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      activeAIConfig: 'cfg-1',
    });

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, fork: false, archived: false, default_branch: 'main' },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 50, limit: 5000, resetAt: null },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [makeFork(501, 'alice'), makeFork(502, 'bob')],
      rateLimit: { remaining: 49, limit: 5000, resetAt: null },
    });
    githubApiMocks.compareRepositoryRefs.mockImplementation(async () => makeCompareResult(4, 4800));

    let capturedSignal: AbortSignal | undefined;
    aiMocks.generateChatTextDetailed.mockImplementation(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          capturedSignal = signal;
          signal?.addEventListener('abort', () => reject(makeAbortError()), { once: true });
        }),
    );

    const { result } = renderHook(() =>
      useAheadForkExplorer({ repository: baseRepo, isOpen: true }),
    );
    await waitFor(() => {
      expect(result.current.scanStats.stage).toBe('done');
    });

    let batchPromise!: Promise<void>;
    act(() => {
      batchPromise = result.current.batchSummarizeTopForks();
    });

    await waitFor(() => {
      expect(result.current.isBatchSummarizing).toBe(true);
      expect(capturedSignal).toBeDefined();
    });

    act(() => {
      result.current.cancelBatchSummarize();
    });

    await act(async () => {
      await batchPromise;
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(result.current.isBatchSummarizing).toBe(false);
    expect(result.current.batchProgress).toEqual({ current: 0, total: 0 });
  });
});
