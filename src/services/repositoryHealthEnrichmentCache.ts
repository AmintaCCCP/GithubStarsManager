import type { RepositoryHealthEnrichment } from '../types/health';
import { ACTIVE_PROFILE_ID, scopedKey } from './profileStorage';

const STORAGE_BASE_KEY = 'gsm_repo_health_enrichment_cache_v1';
const MAX_ENTRIES = 300;

/** 基础补全事实与 52 周提交趋势 TTL：24 小时 */
export const BASE_ENRICHMENT_TTL_MS = 24 * 60 * 60 * 1000;
/** 安全公告 TTL：6 小时 */
export const SECURITY_ADVISORIES_TTL_MS = 6 * 60 * 60 * 1000;
/** GitHub HTTP 202 后台计算提交统计时的短周期重查窗口：2 分钟 */
export const COMMIT_ACTIVITY_COMPUTING_TTL_MS = 2 * 60 * 1000;

export interface CachedHealthEnrichmentEntry {
  enrichment: RepositoryHealthEnrichment;
  baseFetchedAt: number;
  advisoriesFetchedAt: number;
  commitActivityComputingAt?: number;
}

export interface EnrichmentCacheLookup {
  enrichment: RepositoryHealthEnrichment;
  baseExpired: boolean;
  advisoriesExpired: boolean;
}

const memoryCachesByProfile = new Map<string, Map<number, CachedHealthEnrichmentEntry>>();
const hydratedProfiles = new Set<string>();

export function getHealthEnrichmentCacheKey(profileId: string = ACTIVE_PROFILE_ID): string {
  return scopedKey(STORAGE_BASE_KEY, profileId);
}

function getOrCreateProfileCache(profileId: string): Map<number, CachedHealthEnrichmentEntry> {
  let cache = memoryCachesByProfile.get(profileId);
  if (!cache) {
    cache = new Map<number, CachedHealthEnrichmentEntry>();
    memoryCachesByProfile.set(profileId, cache);
  }
  return cache;
}

function hydrateOnce(profileId: string): Map<number, CachedHealthEnrichmentEntry> {
  const memoryCache = getOrCreateProfileCache(profileId);
  if (hydratedProfiles.has(profileId)) return memoryCache;
  hydratedProfiles.add(profileId);
  try {
    if (typeof localStorage === 'undefined') return memoryCache;
    const raw = localStorage.getItem(getHealthEnrichmentCacheKey(profileId));
    if (!raw) return memoryCache;
    const parsed = JSON.parse(raw) as Record<string, CachedHealthEnrichmentEntry>;
    if (!parsed || typeof parsed !== 'object') return memoryCache;
    for (const [key, entry] of Object.entries(parsed)) {
      const id = Number(key);
      if (
        Number.isFinite(id) &&
        entry &&
        typeof entry === 'object' &&
        entry.enrichment &&
        typeof entry.baseFetchedAt === 'number'
      ) {
        memoryCache.set(id, entry);
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return memoryCache;
}

function persistCache(profileId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const memoryCache = getOrCreateProfileCache(profileId);
    if (memoryCache.size > MAX_ENTRIES) {
      const sorted = Array.from(memoryCache.entries()).sort(
        (a, b) => b[1].baseFetchedAt - a[1].baseFetchedAt,
      );
      memoryCache.clear();
      for (const [id, entry] of sorted.slice(0, MAX_ENTRIES)) {
        memoryCache.set(id, entry);
      }
    }
    const serialized: Record<string, CachedHealthEnrichmentEntry> = {};
    for (const [id, entry] of memoryCache.entries()) {
      serialized[String(id)] = entry;
    }
    localStorage.setItem(getHealthEnrichmentCacheKey(profileId), JSON.stringify(serialized));
  } catch {
    // Ignore storage write errors
  }
}

export function getCachedHealthEnrichment(
  repoId: number,
  now: number = Date.now(),
  profileId: string = ACTIVE_PROFILE_ID,
): EnrichmentCacheLookup | null {
  const memoryCache = hydrateOnce(profileId);
  const entry = memoryCache.get(repoId);
  if (!entry) return null;

  const isCommitActivityComputingExpired =
    entry.enrichment.commitActivityStatus === 'computing' &&
    now - (entry.commitActivityComputingAt ?? entry.baseFetchedAt) >=
      COMMIT_ACTIVITY_COMPUTING_TTL_MS;
  const baseExpired =
    entry.baseFetchedAt <= 0 ||
    now - entry.baseFetchedAt >= BASE_ENRICHMENT_TTL_MS ||
    isCommitActivityComputingExpired;
  const advisoriesExpired =
    entry.advisoriesFetchedAt <= 0 || now - entry.advisoriesFetchedAt >= SECURITY_ADVISORIES_TTL_MS;

  return {
    enrichment: entry.enrichment,
    baseExpired,
    advisoriesExpired,
  };
}

export function setCachedHealthEnrichment(
  repoId: number,
  enrichment: RepositoryHealthEnrichment,
  now: number = Date.now(),
  options?: { baseUpdated?: boolean; advisoriesUpdated?: boolean },
  profileId: string = ACTIVE_PROFILE_ID,
): void {
  const memoryCache = hydrateOnce(profileId);
  const existing = memoryCache.get(repoId);
  const baseUpdated = options?.baseUpdated ?? true;
  const advisoriesUpdated = options?.advisoriesUpdated ?? true;

  if (!baseUpdated && !advisoriesUpdated) {
    return;
  }

  const mergedEnrichment: RepositoryHealthEnrichment = {
    ...(existing?.enrichment ?? {}),
    ...enrichment,
    fetchedAt: enrichment.fetchedAt ?? new Date(now).toISOString(),
  };

  const nextEntry: CachedHealthEnrichmentEntry = {
    enrichment: mergedEnrichment,
    baseFetchedAt: baseUpdated ? now : (existing?.baseFetchedAt ?? 0),
    advisoriesFetchedAt: advisoriesUpdated ? now : (existing?.advisoriesFetchedAt ?? 0),
    ...(mergedEnrichment.commitActivityStatus === 'computing'
      ? {
          commitActivityComputingAt: baseUpdated
            ? now
            : (existing?.commitActivityComputingAt ?? now),
        }
      : {}),
  };

  memoryCache.set(repoId, nextEntry);
  persistCache(profileId);
}

export function invalidateCachedHealthEnrichment(
  repoId: number,
  profileId: string = ACTIVE_PROFILE_ID,
): void {
  const memoryCache = hydrateOnce(profileId);
  if (memoryCache.delete(repoId)) {
    persistCache(profileId);
  }
}

export function clearHealthEnrichmentCache(profileId: string = ACTIVE_PROFILE_ID): void {
  getOrCreateProfileCache(profileId).clear();
  hydratedProfiles.add(profileId);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(getHealthEnrichmentCacheKey(profileId));
    }
  } catch {
    // Ignore storage errors
  }
}
