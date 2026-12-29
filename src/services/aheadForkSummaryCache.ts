import {
  buildAheadForkSummaryCacheKey,
  type AheadForkAISummary,
} from '../features/repositories/application/aheadForkExplorer';
import { ACTIVE_PROFILE_ID, scopedKey } from './profileStorage';

export const AHEAD_FORK_SUMMARY_CACHE_BASE_KEY = 'gsm:ahead-fork-ai-summaries-v1';
const MAX_CACHED_SUMMARIES = 200;

interface AheadForkSummaryCacheEntry {
  summary: AheadForkAISummary;
  updatedAt: number;
}

type AheadForkSummaryCacheMap = Record<string, AheadForkSummaryCacheEntry>;

function getStorageKey(profileId: string = ACTIVE_PROFILE_ID): string {
  return scopedKey(AHEAD_FORK_SUMMARY_CACHE_BASE_KEY, profileId);
}

function readCacheMap(profileId: string = ACTIVE_PROFILE_ID): AheadForkSummaryCacheMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getStorageKey(profileId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as AheadForkSummaryCacheMap;
  } catch {
    return {};
  }
}

function writeCacheMap(map: AheadForkSummaryCacheMap, profileId: string = ACTIVE_PROFILE_ID): void {
  if (typeof window === 'undefined') return;
  try {
    const entries = Object.entries(map);
    let nextMap = map;
    if (entries.length > MAX_CACHED_SUMMARIES) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      nextMap = Object.fromEntries(entries.slice(0, MAX_CACHED_SUMMARIES));
    }
    window.localStorage.setItem(getStorageKey(profileId), JSON.stringify(nextMap));
  } catch {
    // Ignore localStorage quota or security errors
  }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isValidSummary(value: unknown): value is AheadForkAISummary {
  if (!value || typeof value !== 'object') return false;
  const summary = value as Record<string, unknown>;
  return (
    typeof summary.oneLiner === 'string' &&
    typeof summary.generatedAt === 'string' &&
    isStringArray(summary.coreFeatures) &&
    isStringArray(summary.bugFixesAndCompatibility) &&
    isStringArray(summary.dependencyAndArchitecture)
  );
}

export function getCachedAheadForkSummary(
  forkHeadSha: string,
  baseSha: string,
  language: string,
  profileId: string = ACTIVE_PROFILE_ID,
): AheadForkAISummary | null {
  if (!forkHeadSha || !baseSha) return null;
  const cacheKey = buildAheadForkSummaryCacheKey(forkHeadSha, baseSha, language);
  const map = readCacheMap(profileId);
  const entry = map[cacheKey];
  if (!entry || !isValidSummary(entry.summary)) return null;
  return entry.summary;
}

export function setCachedAheadForkSummary(
  forkHeadSha: string,
  baseSha: string,
  language: string,
  summary: AheadForkAISummary,
  profileId: string = ACTIVE_PROFILE_ID,
): void {
  if (!forkHeadSha || !baseSha) return;
  const cacheKey = buildAheadForkSummaryCacheKey(forkHeadSha, baseSha, language);
  const map = readCacheMap(profileId);
  map[cacheKey] = {
    summary,
    updatedAt: Date.now(),
  };
  writeCacheMap(map, profileId);
}

export function clearAheadForkSummaryCache(profileId: string = ACTIVE_PROFILE_ID): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(getStorageKey(profileId));
  } catch {
    // ignore
  }
}
