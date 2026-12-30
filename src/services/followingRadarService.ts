import type {
  DiscoveryChannelId,
  DiscoveryRepo,
  FollowingRadarSortBy,
  FollowingRadarStargazer,
  FollowingRadarWindowDays,
  GitHubFollowingUser,
  GitHubStarredWithTimestamp,
  PaginatedDiscoveryRepositories,
  Repository,
} from '../types';
import type { GitHubApiService } from './githubApi';
import { ACTIVE_PROFILE_ID, scopedKey } from './profileStorage';
import { logger } from './logger';

const FOLLOWING_RADAR_CHANNEL: DiscoveryChannelId = 'following-radar';
const STORAGE_BASE_KEY = 'gsm:following-radar-cache';
const CACHE_VERSION = 1;
const MAX_WINDOW_DAYS = 90;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const FOLLOWING_LIST_TTL_MS = 30 * 60 * 1000; // 30 minutes
const USER_STARS_TTL_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_REQUEST_BUDGET = 25;
const LOW_QUOTA_STOP_THRESHOLD = 150;
const MAX_STARS_PER_USER_CACHED = 50;
const PAGE_SIZE = 30;

export interface FollowingRadarCachedStar {
  starred_at: string;
  repo: Repository;
}

export interface FollowingRadarUserCacheEntry {
  login: string;
  avatar_url: string;
  html_url?: string;
  lastSyncedAt: string | null;
  latestStarredAt: string | null;
  stars: FollowingRadarCachedStar[];
}

export interface FollowingRadarCache {
  version: number;
  following: GitHubFollowingUser[];
  followingSyncedAt: string | null;
  users: Record<string, FollowingRadarUserCacheEntry>;
  syncCursor: number;
  lastFullSyncedAt: string | null;
}

export interface FollowingRadarSyncOptions {
  windowDays: FollowingRadarWindowDays;
  sortBy: FollowingRadarSortBy;
  page?: number;
  forceRefresh?: boolean;
  profileId?: string;
  concurrency?: number;
  requestBudget?: number;
  nowMs?: number;
  signal?: AbortSignal;
}

export type FollowingRadarStopReason = 'request-budget' | 'low-quota' | null;

export interface FollowingRadarSyncResult extends PaginatedDiscoveryRepositories {
  followedCount: number;
  coveredCount: number;
  syncedAt: string | null;
  usedCacheOnly: boolean;
  requestsUsed: number;
  budgetExhausted: boolean;
  stopReason: FollowingRadarStopReason;
}

export function createEmptyFollowingRadarCache(): FollowingRadarCache {
  return {
    version: CACHE_VERSION,
    following: [],
    followingSyncedAt: null,
    users: {},
    syncCursor: 0,
    lastFullSyncedAt: null,
  };
}

export function getFollowingRadarCacheKey(profileId: string = ACTIVE_PROFILE_ID): string {
  return scopedKey(STORAGE_BASE_KEY, profileId);
}

export function readFollowingRadarCache(
  profileId: string = ACTIVE_PROFILE_ID,
): FollowingRadarCache {
  if (typeof window === 'undefined') return createEmptyFollowingRadarCache();
  try {
    const raw = window.localStorage.getItem(getFollowingRadarCacheKey(profileId));
    if (!raw) return createEmptyFollowingRadarCache();
    const parsed = JSON.parse(raw) as Partial<FollowingRadarCache>;
    if (!parsed || parsed.version !== CACHE_VERSION) {
      return createEmptyFollowingRadarCache();
    }
    return {
      version: CACHE_VERSION,
      following: Array.isArray(parsed.following) ? parsed.following : [],
      followingSyncedAt:
        typeof parsed.followingSyncedAt === 'string' ? parsed.followingSyncedAt : null,
      users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {},
      syncCursor:
        typeof parsed.syncCursor === 'number' && Number.isFinite(parsed.syncCursor)
          ? Math.max(0, Math.trunc(parsed.syncCursor))
          : 0,
      lastFullSyncedAt:
        typeof parsed.lastFullSyncedAt === 'string' ? parsed.lastFullSyncedAt : null,
    };
  } catch {
    return createEmptyFollowingRadarCache();
  }
}

export function writeFollowingRadarCache(
  cache: FollowingRadarCache,
  profileId: string = ACTIVE_PROFILE_ID,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(getFollowingRadarCacheKey(profileId), JSON.stringify(cache));
  } catch (err) {
    logger.warn('followingRadar', 'Failed to persist following radar cache', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 合并单个关注开发者的增量星标记录：
 * - 丢弃早于 90 天保留窗口的数据，避免本地缓存无限膨胀
 * - 按仓库 ID 去重并保留最新的 `starred_at`
 * - 仅保留最近 `MAX_STARS_PER_USER_CACHED` 条
 */
export function mergeUserStarsIncremental(
  existing: FollowingRadarUserCacheEntry | undefined,
  user: GitHubFollowingUser,
  incoming: GitHubStarredWithTimestamp[],
  nowMs: number,
): FollowingRadarUserCacheEntry {
  const retentionCutoffMs = nowMs - MAX_WINDOW_DAYS * MS_PER_DAY;
  const byRepoId = new Map<number, FollowingRadarCachedStar>();

  const ingest = (entry: FollowingRadarCachedStar) => {
    if (!entry?.repo?.id || !entry.starred_at) return;
    const ts = Date.parse(entry.starred_at);
    if (!Number.isFinite(ts) || ts < retentionCutoffMs) return;
    const prev = byRepoId.get(entry.repo.id);
    if (!prev || Date.parse(prev.starred_at) < ts) {
      byRepoId.set(entry.repo.id, {
        starred_at: entry.starred_at,
        repo: entry.repo,
      });
    }
  };

  for (const prevStar of existing?.stars ?? []) {
    ingest(prevStar);
  }
  for (const freshStar of incoming) {
    ingest({ starred_at: freshStar.starred_at, repo: freshStar.repo });
  }

  const mergedStars = Array.from(byRepoId.values())
    .sort((a, b) => Date.parse(b.starred_at) - Date.parse(a.starred_at))
    .slice(0, MAX_STARS_PER_USER_CACHED);

  return {
    login: user.login,
    avatar_url: user.avatar_url,
    html_url: user.html_url,
    lastSyncedAt: new Date(nowMs).toISOString(),
    latestStarredAt: mergedStars[0]?.starred_at ?? existing?.latestStarredAt ?? null,
    stars: mergedStars,
  };
}

/**
 * 从缓存聚合输出指定时间窗与排序规则下的关注雷达仓库列表（纯函数）。
 */
export function buildFollowingRadarRepos(
  cache: FollowingRadarCache,
  options: {
    windowDays: FollowingRadarWindowDays;
    sortBy: FollowingRadarSortBy;
    nowMs?: number;
  },
): DiscoveryRepo[] {
  const nowMs = options.nowMs ?? Date.now();
  const cutoffMs = nowMs - options.windowDays * MS_PER_DAY;
  const activeLogins = new Set(cache.following.map((u) => u.login.toLowerCase()));

  const aggregated = new Map<
    number,
    {
      repo: Repository;
      stargazersByLogin: Map<string, FollowingRadarStargazer>;
      latestStarredAtMs: number;
      latestStarredAt: string;
    }
  >();

  for (const userEntry of Object.values(cache.users)) {
    if (!userEntry?.login) continue;
    const normalizedLogin = userEntry.login.toLowerCase();
    if (activeLogins.size > 0 && !activeLogins.has(normalizedLogin)) continue;

    for (const star of userEntry.stars ?? []) {
      const starredMs = Date.parse(star.starred_at);
      if (!Number.isFinite(starredMs) || starredMs < cutoffMs) continue;
      const repoId = star.repo?.id;
      if (!repoId) continue;

      let bucket = aggregated.get(repoId);
      if (!bucket) {
        bucket = {
          repo: star.repo,
          stargazersByLogin: new Map(),
          latestStarredAtMs: starredMs,
          latestStarredAt: star.starred_at,
        };
        aggregated.set(repoId, bucket);
      }

      const existingStargazer = bucket.stargazersByLogin.get(normalizedLogin);
      if (!existingStargazer || Date.parse(existingStargazer.starred_at) < starredMs) {
        bucket.stargazersByLogin.set(normalizedLogin, {
          login: userEntry.login,
          avatar_url: userEntry.avatar_url,
          html_url: userEntry.html_url,
          starred_at: star.starred_at,
        });
      }

      if (starredMs > bucket.latestStarredAtMs) {
        bucket.latestStarredAtMs = starredMs;
        bucket.latestStarredAt = star.starred_at;
        bucket.repo = star.repo;
      }
    }
  }

  const items = Array.from(aggregated.values()).map((bucket) => {
    const stargazers = Array.from(bucket.stargazersByLogin.values()).sort(
      (a, b) => Date.parse(b.starred_at) - Date.parse(a.starred_at),
    );
    return {
      bucket,
      stargazers,
      resonanceCount: stargazers.length,
    };
  });

  items.sort((a, b) => {
    if (options.sortBy === 'resonance') {
      if (b.resonanceCount !== a.resonanceCount) {
        return b.resonanceCount - a.resonanceCount;
      }
      if (b.bucket.latestStarredAtMs !== a.bucket.latestStarredAtMs) {
        return b.bucket.latestStarredAtMs - a.bucket.latestStarredAtMs;
      }
      return (b.bucket.repo.stargazers_count ?? 0) - (a.bucket.repo.stargazers_count ?? 0);
    }
    if (b.bucket.latestStarredAtMs !== a.bucket.latestStarredAtMs) {
      return b.bucket.latestStarredAtMs - a.bucket.latestStarredAtMs;
    }
    if (b.resonanceCount !== a.resonanceCount) {
      return b.resonanceCount - a.resonanceCount;
    }
    return (b.bucket.repo.stargazers_count ?? 0) - (a.bucket.repo.stargazers_count ?? 0);
  });

  return items.map((item, index) => ({
    ...item.bucket.repo,
    rank: index + 1,
    channel: FOLLOWING_RADAR_CHANNEL,
    platform: 'All',
    metadataHydrated: true,
    followingRadar: {
      stargazers: item.stargazers,
      resonanceCount: item.resonanceCount,
      latestStarredAt: item.bucket.latestStarredAt,
    },
  }));
}

/**
 * 同步并读取「关注雷达」频道数据：
 * 1. 二次进入优先命中按 Profile 隔离的本地增量缓存，不重复全量拉取所有关注者。
 * 2. 需要增量同步时，限制并发数（默认 3）和单次请求预算（默认 25），并维护游标断点续扫。
 * 3. 若主 API 剩余配额低于安全阈值，提前停止本轮增量拉取并返回已缓存数据。
 */
export async function syncFollowingRadarChannel(
  api: GitHubApiService,
  options: FollowingRadarSyncOptions,
): Promise<FollowingRadarSyncResult> {
  const profileId = options.profileId ?? ACTIVE_PROFILE_ID;
  const nowMs = options.nowMs ?? Date.now();
  const page = Math.max(1, options.page ?? 1);
  const concurrency = Math.max(1, Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, 6));
  const requestBudget = Math.max(1, options.requestBudget ?? DEFAULT_REQUEST_BUDGET);
  const cache = readFollowingRadarCache(profileId);

  let requestsUsed = 0;
  let budgetExhausted = false;
  let stopReason: FollowingRadarStopReason = null;
  let usedCacheOnly = true;

  const isFollowingFresh =
    cache.followingSyncedAt !== null &&
    nowMs - Date.parse(cache.followingSyncedAt) < FOLLOWING_LIST_TTL_MS &&
    cache.following.length > 0;

  let followingFetched = false;
  if (options.forceRefresh || !isFollowingFresh) {
    usedCacheOnly = false;
    const following = await api.getUserFollowing({
      perPage: 100,
      maxPages: 3,
      signal: options.signal,
    });
    followingFetched = true;
    requestsUsed += Math.max(1, Math.ceil(following.length / 100));
    cache.following = following;
    cache.followingSyncedAt = new Date(nowMs).toISOString();

    const activeSet = new Set(following.map((u) => u.login.toLowerCase()));
    for (const cachedLogin of Object.keys(cache.users)) {
      if (!activeSet.has(cachedLogin.toLowerCase())) {
        delete cache.users[cachedLogin];
      }
    }
  }

  const followingList = cache.following;
  if (followingList.length > 0) {
    const startCursor = cache.syncCursor % followingList.length;
    const orderedUsers: Array<{ user: GitHubFollowingUser; index: number; offset: number }> = [];
    for (let offset = 0; offset < followingList.length; offset++) {
      const idx = (startCursor + offset) % followingList.length;
      const user = followingList[idx];
      const existing = cache.users[user.login.toLowerCase()];
      const lastSyncedMs = existing?.lastSyncedAt ? Date.parse(existing.lastSyncedAt) : 0;
      const isUserFresh =
        Number.isFinite(lastSyncedMs) &&
        lastSyncedMs > 0 &&
        nowMs - lastSyncedMs < USER_STARS_TTL_MS;
      if (options.forceRefresh || !isUserFresh) {
        orderedUsers.push({ user, index: idx, offset });
      }
    }

    const remainingBudget = Math.max(0, requestBudget - requestsUsed);
    const batch = orderedUsers.slice(0, remainingBudget);
    if (orderedUsers.length > batch.length) {
      budgetExhausted = true;
      stopReason = 'request-budget';
    }

    if (batch.length > 0) {
      usedCacheOnly = false;
      let cursor = 0;
      let stopForLowQuota = false;
      let maxAdvancedOffset = 0;
      let succeededCount = 0;
      let failedCount = 0;
      let lastError: unknown = null;

      const worker = async () => {
        while (cursor < batch.length && !stopForLowQuota && !options.signal?.aborted) {
          const item = batch[cursor++];
          if (!item) break;
          try {
            const { items, headers } = await api.getUserStarredWithTimestamps(item.user.login, {
              page: 1,
              perPage: 30,
              signal: options.signal,
            });
            requestsUsed += 1;
            succeededCount += 1;
            const key = item.user.login.toLowerCase();
            cache.users[key] = mergeUserStarsIncremental(cache.users[key], item.user, items, nowMs);
            maxAdvancedOffset = Math.max(maxAdvancedOffset, item.offset + 1);

            if (
              headers.rateLimitRemaining !== null &&
              headers.rateLimitRemaining < LOW_QUOTA_STOP_THRESHOLD
            ) {
              stopForLowQuota = true;
              budgetExhausted = true;
              stopReason = 'low-quota';
            }
          } catch (err) {
            if (options.signal?.aborted) break;
            failedCount += 1;
            lastError = err;
            logger.warn('followingRadar', 'Failed to fetch starred repos for followed user', {
              login: item.user.login,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(concurrency, batch.length) }, () => worker()),
      );

      if (!options.signal?.aborted && succeededCount === 0 && failedCount > 0) {
        if (followingFetched) {
          writeFollowingRadarCache(cache, profileId);
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError));
      }

      cache.syncCursor = (startCursor + maxAdvancedOffset) % followingList.length;
      if (!budgetExhausted) {
        cache.lastFullSyncedAt = new Date(nowMs).toISOString();
      }
    }
  }

  writeFollowingRadarCache(cache, profileId);

  let coveredCount = 0;
  for (const user of cache.following) {
    const entry = cache.users[user.login.toLowerCase()];
    const lastSyncedMs = entry?.lastSyncedAt ? Date.parse(entry.lastSyncedAt) : 0;
    if (
      Number.isFinite(lastSyncedMs) &&
      lastSyncedMs > 0 &&
      nowMs - lastSyncedMs < USER_STARS_TTL_MS
    ) {
      coveredCount += 1;
    }
  }

  const allRepos = buildFollowingRadarRepos(cache, {
    windowDays: options.windowDays,
    sortBy: options.sortBy,
    nowMs,
  });

  const startIndex = (page - 1) * PAGE_SIZE;
  const pageRepos = allRepos.slice(startIndex, startIndex + PAGE_SIZE);
  const hasMore = startIndex + PAGE_SIZE < allRepos.length;

  return {
    repos: pageRepos,
    hasMore,
    nextPageIndex: page + 1,
    totalCount: allRepos.length,
    followedCount: cache.following.length,
    coveredCount,
    syncedAt: cache.lastFullSyncedAt ?? cache.followingSyncedAt,
    usedCacheOnly,
    requestsUsed,
    budgetExhausted,
    stopReason,
  };
}
