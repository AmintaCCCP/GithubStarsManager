import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubFollowingUser, GitHubStarredWithTimestamp, Repository } from '../types';
import type { GitHubApiService } from './githubApi';
import {
  buildFollowingRadarRepos,
  createEmptyFollowingRadarCache,
  getFollowingRadarCacheKey,
  mergeUserStarsIncremental,
  readFollowingRadarCache,
  syncFollowingRadarChannel,
  writeFollowingRadarCache,
} from './followingRadarService';

function makeRepo(id: number, fullName: string, stars = 1000): Repository {
  const [owner, name] = fullName.split('/');
  return {
    id,
    name,
    full_name: fullName,
    description: `${name} description`,
    html_url: `https://github.com/${fullName}`,
    stargazers_count: stars,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2026-12-28T00:00:00Z',
    pushed_at: '2026-12-28T00:00:00Z',
    owner: { login: owner, avatar_url: `https://avatars/${owner}` },
    topics: ['devtools'],
    forks: 50,
    forks_count: 50,
    open_issues_count: 5,
    default_branch: 'main',
  };
}

describe('followingRadarService', () => {
  const NOW_MS = Date.parse('2026-12-28T12:00:00Z');

  beforeEach(() => {
    window.localStorage.clear();
  });

  it('isolates cache per profileId', () => {
    const cacheA = createEmptyFollowingRadarCache();
    cacheA.following = [
      { id: 1, login: 'alice', avatar_url: '', html_url: 'https://github.com/alice' },
    ];
    writeFollowingRadarCache(cacheA, 'profile-a');

    const cacheB = createEmptyFollowingRadarCache();
    cacheB.following = [
      { id: 2, login: 'bob', avatar_url: '', html_url: 'https://github.com/bob' },
    ];
    writeFollowingRadarCache(cacheB, 'profile-b');

    expect(getFollowingRadarCacheKey('profile-a')).not.toBe(getFollowingRadarCacheKey('profile-b'));
    expect(readFollowingRadarCache('profile-a').following[0].login).toBe('alice');
    expect(readFollowingRadarCache('profile-b').following[0].login).toBe('bob');

    window.localStorage.removeItem(getFollowingRadarCacheKey('profile-a'));
    expect(readFollowingRadarCache('profile-a').following).toEqual([]);
    expect(readFollowingRadarCache('profile-b').following[0].login).toBe('bob');
  });

  it('merges incremental stars, deduplicates repos, and prunes items older than 90 days', () => {
    const oldRepo = makeRepo(1, 'old/repo');
    const sharedRepo = makeRepo(2, 'shared/repo');
    const freshRepo = makeRepo(3, 'fresh/repo');
    const user: GitHubFollowingUser = {
      id: 1,
      login: 'alice',
      avatar_url: 'https://a',
      html_url: 'https://github.com/alice',
    };

    const existing = {
      login: 'alice',
      avatar_url: 'https://a',
      lastSyncedAt: '2026-12-10T00:00:00Z',
      latestStarredAt: '2026-12-10T00:00:00Z',
      stars: [
        { starred_at: '2026-08-01T00:00:00Z', repo: oldRepo }, // > 90d old
        { starred_at: '2026-12-10T00:00:00Z', repo: sharedRepo },
      ],
    };
    const incoming: GitHubStarredWithTimestamp[] = [
      { starred_at: '2026-12-20T00:00:00Z', repo: sharedRepo }, // newer timestamp wins
      { starred_at: '2026-12-27T00:00:00Z', repo: freshRepo },
    ];

    const merged = mergeUserStarsIncremental(existing, user, incoming, NOW_MS);
    expect(merged.stars.map((item) => item.repo.id)).toEqual([3, 2]);
    expect(merged.stars[1].starred_at).toBe('2026-12-20T00:00:00Z');
  });

  it('filters by 30/60/90-day window and sorts by resonance or recent star', () => {
    const repoA = makeRepo(10, 'acme/alpha', 500);
    const repoB = makeRepo(20, 'acme/beta', 900);
    const repoC = makeRepo(30, 'acme/gamma', 1200);

    const cache = createEmptyFollowingRadarCache();
    cache.following = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'bob', avatar_url: 'https://b', html_url: 'https://github.com/bob' },
    ];
    cache.users = {
      alice: {
        login: 'alice',
        avatar_url: 'https://a',
        lastSyncedAt: '2026-12-28T12:00:00Z',
        latestStarredAt: '2026-12-26T00:00:00Z',
        stars: [
          { starred_at: '2026-12-20T00:00:00Z', repo: repoA }, // 8d ago (shared)
          { starred_at: '2026-12-26T00:00:00Z', repo: repoB }, // 2d ago (most recent)
          { starred_at: '2026-11-10T00:00:00Z', repo: repoC }, // 48d ago (in 60d window, outside 30d)
        ],
      },
      bob: {
        login: 'bob',
        avatar_url: 'https://b',
        lastSyncedAt: '2026-12-28T12:00:00Z',
        latestStarredAt: '2026-12-21T00:00:00Z',
        stars: [{ starred_at: '2026-12-21T00:00:00Z', repo: repoA }], // 7d ago (shared)
      },
    };

    const resonance30 = buildFollowingRadarRepos(cache, {
      windowDays: 30,
      sortBy: 'resonance',
      nowMs: NOW_MS,
    });
    expect(resonance30.map((r) => r.id)).toEqual([10, 20]);
    expect(resonance30[0].followingRadar?.resonanceCount).toBe(2);
    expect(resonance30[0].followingRadar?.stargazers.map((s) => s.login)).toEqual(['bob', 'alice']);

    const recent30 = buildFollowingRadarRepos(cache, {
      windowDays: 30,
      sortBy: 'recent',
      nowMs: NOW_MS,
    });
    expect(recent30.map((r) => r.id)).toEqual([20, 10]);

    const resonance60 = buildFollowingRadarRepos(cache, {
      windowDays: 60,
      sortBy: 'resonance',
      nowMs: NOW_MS,
    });
    expect(resonance60.map((r) => r.id)).toEqual([10, 20, 30]);
  });

  it('uses cache on second visit without redundant network requests and enforces request budget', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'bob', avatar_url: 'https://b', html_url: 'https://github.com/bob' },
      { id: 3, login: 'charlie', avatar_url: 'https://c', html_url: 'https://github.com/charlie' },
    ];
    const sharedRepo = makeRepo(100, 'vitejs/vite', 70000);

    const getUserFollowing = vi.fn().mockResolvedValue(followingUsers);
    const getUserStarredWithTimestamps = vi.fn().mockResolvedValue({
      items: [{ starred_at: '2026-12-27T00:00:00Z', repo: sharedRepo }],
      headers: {
        link: null,
        rateLimitRemaining: 4490,
        retryAfterSeconds: null,
      },
    });

    const mockApi = {
      getUserFollowing,
      getUserStarredWithTimestamps,
    } as unknown as GitHubApiService;

    // First sync with tight budget of 2 (1 for following + 1 for first user)
    const first = await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'test-profile',
      requestBudget: 2,
      nowMs: NOW_MS,
    });
    expect(first.followedCount).toBe(3);
    expect(first.requestsUsed).toBe(2);
    expect(first.budgetExhausted).toBe(true);
    expect(first.repos).toHaveLength(1);

    // Second sync with enough budget should skip fresh following & alice, syncing only bob & charlie
    const second = await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'test-profile',
      requestBudget: 10,
      nowMs: NOW_MS + 60_000,
    });
    expect(second.requestsUsed).toBe(2);
    expect(second.repos[0].followingRadar?.resonanceCount).toBe(3);

    // Third sync within TTL uses cache only (0 requests)
    const third = await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'test-profile',
      requestBudget: 10,
      nowMs: NOW_MS + 120_000,
    });
    expect(third.usedCacheOnly).toBe(true);
    expect(third.requestsUsed).toBe(0);
  });

  it('advances syncCursor by maxAdvancedOffset when concurrent workers finish out of order', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'u0', avatar_url: 'https://a', html_url: 'https://github.com/u0' },
      { id: 2, login: 'u1', avatar_url: 'https://b', html_url: 'https://github.com/u1' },
      { id: 3, login: 'u2', avatar_url: 'https://c', html_url: 'https://github.com/u2' },
      { id: 4, login: 'u3', avatar_url: 'https://d', html_url: 'https://github.com/u3' },
      { id: 5, login: 'u4', avatar_url: 'https://e', html_url: 'https://github.com/u4' },
    ];
    const seedCache = createEmptyFollowingRadarCache();
    seedCache.following = followingUsers;
    seedCache.followingSyncedAt = new Date(NOW_MS).toISOString();
    seedCache.syncCursor = 3; // start at u3 -> batch of 3 processes u3 (offset 0), u4 (offset 1), u0 (offset 2)
    writeFollowingRadarCache(seedCache, 'cursor-profile');

    const resolvers = new Map<string, () => void>();
    const repo = makeRepo(200, 'acme/cursor', 500);
    const getUserStarredWithTimestamps = vi.fn().mockImplementation((login: string) => {
      return new Promise((resolve) => {
        resolvers.set(login, () =>
          resolve({
            items: [{ starred_at: '2026-12-27T00:00:00Z', repo }],
            headers: {
              link: null,
              rateLimitRemaining: 4500,
              retryAfterSeconds: null,
            },
          }),
        );
      });
    });

    const mockApi = {
      getUserFollowing: vi.fn().mockResolvedValue(followingUsers),
      getUserStarredWithTimestamps,
    } as unknown as GitHubApiService;

    const syncPromise = syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'cursor-profile',
      concurrency: 3,
      requestBudget: 3,
      nowMs: NOW_MS + 1000,
    });

    await vi.waitFor(() => {
      expect(resolvers.size).toBe(3);
    });

    // Resolve in reverse order: u0 (offset 2) -> u4 (offset 1) -> u3 (offset 0)
    resolvers.get('u0')?.();
    await Promise.resolve();
    resolvers.get('u4')?.();
    await Promise.resolve();
    resolvers.get('u3')?.();

    const result = await syncPromise;
    expect(result.requestsUsed).toBe(3);
    expect(result.budgetExhausted).toBe(true);
    expect(result.stopReason).toBe('request-budget');
    expect(result.coveredCount).toBe(3);
    // (startCursor=3 + maxAdvancedOffset=3) % 5 === 1 (NOT 4 from u3 finishing last)
    expect(readFollowingRadarCache('cursor-profile').syncCursor).toBe(1);
  });

  it('throws when following list hits cache and all star fetches in the batch fail', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'bob', avatar_url: 'https://b', html_url: 'https://github.com/bob' },
    ];
    const seedCache = createEmptyFollowingRadarCache();
    seedCache.following = followingUsers;
    seedCache.followingSyncedAt = new Date(NOW_MS).toISOString();
    writeFollowingRadarCache(seedCache, 'all-fail-profile');

    const mockApi = {
      getUserFollowing: vi.fn(),
      getUserStarredWithTimestamps: vi
        .fn()
        .mockRejectedValue(new Error('GitHub API rate limit exceeded (403)')),
    } as unknown as GitHubApiService;

    await expect(
      syncFollowingRadarChannel(mockApi, {
        windowDays: 30,
        sortBy: 'resonance',
        profileId: 'all-fail-profile',
        nowMs: NOW_MS + 1000,
      }),
    ).rejects.toThrow('GitHub API rate limit exceeded (403)');
    expect(mockApi.getUserFollowing).not.toHaveBeenCalled();
  });

  it('persists freshly fetched following list before throwing when all star fetches fail', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'bob', avatar_url: 'https://b', html_url: 'https://github.com/bob' },
    ];
    const mockApi = {
      getUserFollowing: vi.fn().mockResolvedValue(followingUsers),
      getUserStarredWithTimestamps: vi
        .fn()
        .mockRejectedValue(new Error('GitHub API rate limit exceeded (403)')),
    } as unknown as GitHubApiService;

    await expect(
      syncFollowingRadarChannel(mockApi, {
        windowDays: 30,
        sortBy: 'resonance',
        profileId: 'cold-all-fail-profile',
        nowMs: NOW_MS,
      }),
    ).rejects.toThrow('GitHub API rate limit exceeded (403)');

    const persisted = readFollowingRadarCache('cold-all-fail-profile');
    expect(persisted.following).toEqual(followingUsers);
    expect(persisted.followingSyncedAt).toBe(new Date(NOW_MS).toISOString());
    expect(persisted.syncCursor).toBe(0);
    expect(persisted.lastFullSyncedAt).toBeNull();

    // Retry within TTL reuses persisted following list instead of re-fetching
    mockApi.getUserStarredWithTimestamps = vi.fn().mockResolvedValue({
      items: [{ starred_at: '2026-12-27T00:00:00Z', repo: makeRepo(401, 'acme/retry', 100) }],
      headers: { link: null, rateLimitRemaining: 4500, retryAfterSeconds: null },
    });

    await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'cold-all-fail-profile',
      nowMs: NOW_MS + 60_000,
    });
    expect(mockApi.getUserFollowing).toHaveBeenCalledTimes(1);
  });

  it('returns aggregated results when some users fail but at least one user succeeds', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'ghost', avatar_url: 'https://b', html_url: 'https://github.com/ghost' },
    ];
    const seedCache = createEmptyFollowingRadarCache();
    seedCache.following = followingUsers;
    seedCache.followingSyncedAt = new Date(NOW_MS).toISOString();
    writeFollowingRadarCache(seedCache, 'partial-fail-profile');

    const repo = makeRepo(300, 'acme/resilient', 900);
    const mockApi = {
      getUserFollowing: vi.fn(),
      getUserStarredWithTimestamps: vi.fn().mockImplementation((login: string) => {
        if (login === 'ghost') {
          return Promise.reject(new Error('404 Not Found'));
        }
        return Promise.resolve({
          items: [{ starred_at: '2026-12-27T00:00:00Z', repo }],
          headers: { link: null, rateLimitRemaining: 4500, retryAfterSeconds: null },
        });
      }),
    } as unknown as GitHubApiService;

    const result = await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'partial-fail-profile',
      nowMs: NOW_MS + 1000,
    });

    expect(result.repos.map((r) => r.id)).toEqual([300]);
    expect(result.coveredCount).toBe(1);
    expect(result.budgetExhausted).toBe(false);
    expect(result.stopReason).toBeNull();
  });

  it('reports low-quota stopReason and coveredCount when remaining quota drops below threshold', async () => {
    const followingUsers: GitHubFollowingUser[] = [
      { id: 1, login: 'alice', avatar_url: 'https://a', html_url: 'https://github.com/alice' },
      { id: 2, login: 'bob', avatar_url: 'https://b', html_url: 'https://github.com/bob' },
    ];
    const seedCache = createEmptyFollowingRadarCache();
    seedCache.following = followingUsers;
    seedCache.followingSyncedAt = new Date(NOW_MS).toISOString();
    writeFollowingRadarCache(seedCache, 'low-quota-profile');

    const repo = makeRepo(301, 'acme/quota', 400);
    const mockApi = {
      getUserFollowing: vi.fn(),
      getUserStarredWithTimestamps: vi.fn().mockResolvedValue({
        items: [{ starred_at: '2026-12-27T00:00:00Z', repo }],
        headers: { link: null, rateLimitRemaining: 120, retryAfterSeconds: null },
      }),
    } as unknown as GitHubApiService;

    const result = await syncFollowingRadarChannel(mockApi, {
      windowDays: 30,
      sortBy: 'resonance',
      profileId: 'low-quota-profile',
      concurrency: 1,
      nowMs: NOW_MS + 1000,
    });

    expect(result.budgetExhausted).toBe(true);
    expect(result.stopReason).toBe('low-quota');
    expect(result.coveredCount).toBe(1);
    expect(result.followedCount).toBe(2);
  });
});
