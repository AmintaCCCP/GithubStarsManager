import type Database from 'better-sqlite3';
import { decrypt } from './crypto.js';
import type { ProxyConfig } from './proxyService.js';
import type { SyncSlice } from './syncRevisions.js';

export const DEFAULT_PROXY_CONFIG_CACHE_TTL_MS = 30_000;
const MAX_CONFIG_ENTRIES_PER_DB = 100;

export type CachedGitHubTokenResult =
  { status: 'ok'; token: string } | { status: 'not_configured' } | { status: 'decrypt_failed' };

export interface CachedAiConfig {
  apiKey: string;
  apiType: string;
  baseUrl: string;
  model: string;
  reasoningEffort: string | null;
}

export interface CachedWebDavConfig {
  password: string;
  username: string;
  baseUrl: string;
}

interface TimedEntry<T> {
  value: T;
  encryptionKey: string;
  expiresAt: number;
}

interface ProfileProxyCache {
  githubToken?: TimedEntry<string>;
  proxyConfig?: TimedEntry<ProxyConfig | null>;
  aiConfigs: Map<string, TimedEntry<CachedAiConfig>>;
  webdavConfigs: Map<string, TimedEntry<CachedWebDavConfig>>;
}

const cacheByDb = new WeakMap<Database.Database, ProfileProxyCache>();

function getOrCreateCache(db: Database.Database): ProfileProxyCache {
  let cache = cacheByDb.get(db);
  if (!cache) {
    cache = {
      aiConfigs: new Map(),
      webdavConfigs: new Map(),
    };
    cacheByDb.set(db, cache);
  }
  return cache;
}

function isEntryValid<T>(
  entry: TimedEntry<T> | undefined,
  encryptionKey: string,
  now: number,
): entry is TimedEntry<T> {
  return entry !== undefined && entry.encryptionKey === encryptionKey && now < entry.expiresAt;
}

function hasSyncRevisionsSlice(
  db: Database.Database,
  slice: 'settings' | 'ai' | 'webdav',
): boolean {
  try {
    const row = db.prepare('SELECT revision FROM sync_revisions WHERE slice = ?').get(slice) as
      { revision?: unknown } | undefined;
    return Boolean(row && typeof row.revision === 'number');
  } catch {
    return false;
  }
}

function setBoundedEntry<T>(
  map: Map<string, TimedEntry<T>>,
  key: string,
  entry: TimedEntry<T>,
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_CONFIG_ENTRIES_PER_DB) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, entry);
}

function normalizeReasoningEffort(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return value === 'minimal' ? 'low' : value;
}

function cloneProxyConfig(value: ProxyConfig | null): ProxyConfig | null {
  return value ? { ...value } : null;
}

export function getCachedGitHubToken(
  db: Database.Database,
  encryptionKey: string,
  ttlMs = DEFAULT_PROXY_CONFIG_CACHE_TTL_MS,
): CachedGitHubTokenResult {
  const now = Date.now();
  const existing = cacheByDb.get(db)?.githubToken;
  if (isEntryValid(existing, encryptionKey, now)) {
    return { status: 'ok', token: existing.value };
  }

  const tokenRow = db.prepare('SELECT value FROM settings WHERE key = ?').get('github_token') as
    { value: string } | undefined;
  if (!tokenRow?.value) {
    return { status: 'not_configured' };
  }

  let token: string;
  try {
    token = decrypt(tokenRow.value, encryptionKey);
  } catch {
    return { status: 'decrypt_failed' };
  }

  if (hasSyncRevisionsSlice(db, 'settings')) {
    const cache = getOrCreateCache(db);
    cache.githubToken = {
      value: token,
      encryptionKey,
      expiresAt: now + ttlMs,
    };
  }

  return { status: 'ok', token };
}

export function getCachedProxyConfig(
  db: Database.Database,
  encryptionKey: string,
  ttlMs = DEFAULT_PROXY_CONFIG_CACHE_TTL_MS,
): ProxyConfig | null {
  const now = Date.now();
  const existing = cacheByDb.get(db)?.proxyConfig;
  if (isEntryValid(existing, encryptionKey, now)) {
    return cloneProxyConfig(existing.value);
  }

  let resolved: ProxyConfig | null;
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('proxy_config') as
      { value: string } | undefined;
    if (!row?.value) {
      resolved = null;
    } else {
      const parsed = JSON.parse(row.value) as Record<string, unknown> | null;
      if (parsed && parsed.enabled && parsed.host && parsed.port) {
        // Decrypt password if encrypted - fail closed on decrypt error (do not cache failure)
        if (parsed.password_encrypted) {
          if (typeof parsed.password_encrypted !== 'string') {
            throw new Error('Invalid encrypted proxy password format');
          }
          parsed.password = decrypt(parsed.password_encrypted, encryptionKey);
          delete parsed.password_encrypted;
        }
        resolved = parsed as unknown as ProxyConfig;
      } else {
        resolved = null;
      }
    }
  } catch {
    return null;
  }

  if (hasSyncRevisionsSlice(db, 'settings')) {
    const cache = getOrCreateCache(db);
    cache.proxyConfig = {
      value: cloneProxyConfig(resolved),
      encryptionKey,
      expiresAt: now + ttlMs,
    };
  }

  return cloneProxyConfig(resolved);
}

export function getCachedAiConfig(
  db: Database.Database,
  configId: string,
  encryptionKey: string,
  ttlMs = DEFAULT_PROXY_CONFIG_CACHE_TTL_MS,
): CachedAiConfig | null {
  const now = Date.now();
  const existing = cacheByDb.get(db)?.aiConfigs.get(configId);
  if (isEntryValid(existing, encryptionKey, now)) {
    return { ...existing.value };
  }

  const aiConfig = db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(configId) as
    Record<string, unknown> | undefined;
  if (!aiConfig) {
    return null;
  }

  // Let decryption errors propagate without caching failure state
  const apiKey = decrypt(aiConfig.api_key_encrypted as string, encryptionKey);
  const resolved: CachedAiConfig = {
    apiKey,
    apiType: (aiConfig.api_type as string) || 'openai',
    baseUrl: aiConfig.base_url as string,
    model: aiConfig.model as string,
    reasoningEffort: normalizeReasoningEffort(aiConfig.reasoning_effort),
  };

  if (hasSyncRevisionsSlice(db, 'ai')) {
    const cache = getOrCreateCache(db);
    setBoundedEntry(cache.aiConfigs, configId, {
      value: { ...resolved },
      encryptionKey,
      expiresAt: now + ttlMs,
    });
  }

  return { ...resolved };
}

export function getCachedWebDavConfig(
  db: Database.Database,
  configId: string,
  encryptionKey: string,
  ttlMs = DEFAULT_PROXY_CONFIG_CACHE_TTL_MS,
): CachedWebDavConfig | null {
  const now = Date.now();
  const existing = cacheByDb.get(db)?.webdavConfigs.get(configId);
  if (isEntryValid(existing, encryptionKey, now)) {
    return { ...existing.value };
  }

  const webdavConfig = db.prepare('SELECT * FROM webdav_configs WHERE id = ?').get(configId) as
    Record<string, unknown> | undefined;
  if (!webdavConfig) {
    return null;
  }

  // Let decryption errors propagate without caching failure state
  const password = decrypt(webdavConfig.password_encrypted as string, encryptionKey);
  const resolved: CachedWebDavConfig = {
    password,
    username: webdavConfig.username as string,
    baseUrl: webdavConfig.url as string,
  };

  if (hasSyncRevisionsSlice(db, 'webdav')) {
    const cache = getOrCreateCache(db);
    setBoundedEntry(cache.webdavConfigs, configId, {
      value: { ...resolved },
      encryptionKey,
      expiresAt: now + ttlMs,
    });
  }

  return { ...resolved };
}

export function invalidateProxyConfigCache(
  db: Database.Database,
  slices: ReadonlyArray<SyncSlice>,
): void {
  const cache = cacheByDb.get(db);
  if (!cache) return;

  for (const slice of slices) {
    if (slice === 'settings') {
      cache.githubToken = undefined;
      cache.proxyConfig = undefined;
    } else if (slice === 'ai') {
      cache.aiConfigs.clear();
    } else if (slice === 'webdav') {
      cache.webdavConfigs.clear();
    }
  }
}

export function clearProxyConfigCache(db: Database.Database): void {
  cacheByDb.delete(db);
}
