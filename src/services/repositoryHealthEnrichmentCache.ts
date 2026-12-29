import type { RepositoryHealthEnrichment } from '../types/health';

const STORAGE_KEY = 'gsm_repo_health_enrichment_cache_v1';
const MAX_ENTRIES = 300;

/** 基础补全事实与 52 周提交趋势 TTL：24 小时 */
export const BASE_ENRICHMENT_TTL_MS = 24 * 60 * 60 * 1000;
/** 安全公告 TTL：6 小时 */
export const SECURITY_ADVISORIES_TTL_MS = 6 * 60 * 60 * 1000;

export interface CachedHealthEnrichmentEntry {
  enrichment: RepositoryHealthEnrichment;
  baseFetchedAt: number;
  advisoriesFetchedAt: number;
}

export interface EnrichmentCacheLookup {
  enrichment: RepositoryHealthEnrichment;
  baseExpired: boolean;
  advisoriesExpired: boolean;
}

const memoryCache = new Map<number, CachedHealthEnrichmentEntry>();
let hydratedFromStorage = false;

function hydrateOnce(): void {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CachedHealthEnrichmentEntry>;
    if (!parsed || typeof parsed !== 'object') return;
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
}

function persistCache(): void {
  try {
    if (typeof localStorage === 'undefined') return;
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(serialized));
  } catch {
    // Ignore storage write errors
  }
}

export function getCachedHealthEnrichment(
  repoId: number,
  now: number = Date.now(),
): EnrichmentCacheLookup | null {
  hydrateOnce();
  const entry = memoryCache.get(repoId);
  if (!entry) return null;

  const baseExpired = now - entry.baseFetchedAt >= BASE_ENRICHMENT_TTL_MS;
  const advisoriesExpired = now - entry.advisoriesFetchedAt >= SECURITY_ADVISORIES_TTL_MS;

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
): void {
  hydrateOnce();
  const existing = memoryCache.get(repoId);
  const baseUpdated = options?.baseUpdated ?? true;
  const advisoriesUpdated = options?.advisoriesUpdated ?? true;

  const nextEntry: CachedHealthEnrichmentEntry = {
    enrichment: {
      ...(existing?.enrichment ?? {}),
      ...enrichment,
      fetchedAt: enrichment.fetchedAt ?? new Date(now).toISOString(),
    },
    baseFetchedAt: baseUpdated ? now : (existing?.baseFetchedAt ?? now),
    advisoriesFetchedAt: advisoriesUpdated ? now : (existing?.advisoriesFetchedAt ?? now),
  };

  memoryCache.set(repoId, nextEntry);
  persistCache();
}

export function invalidateCachedHealthEnrichment(repoId: number): void {
  hydrateOnce();
  if (memoryCache.delete(repoId)) {
    persistCache();
  }
}

export function clearHealthEnrichmentCache(): void {
  memoryCache.clear();
  hydratedFromStorage = true;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}
