import type {
  AIConfig,
  AdoptionStatus,
  AppState,
  AssetFilter,
  Category,
  GistSyncModuleKey,
  ProxyConfig,
  Repository,
  RpcDownloadConfig,
  WebDAVConfig,
} from '../../../types';
import { isAppLanguage } from '../../../i18n/languages';

export const GIST_SYNC_SCHEMA_VERSION = '1.0';
export const GIST_SYNC_DESCRIPTION_PREFIX = '[GitHub Stars Manager · Sync]';
export const GIST_SYNC_MANIFEST_DESCRIPTION = `${GIST_SYNC_DESCRIPTION_PREFIX} 00-Manifest`;

export const GIST_SYNC_MODULE_KEYS: readonly GistSyncModuleKey[] = [
  'settings',
  'annotations',
  'aiAnalysis',
] as const;

export const GIST_SYNC_MODULE_DESCRIPTIONS: Record<GistSyncModuleKey, string> = {
  settings: `${GIST_SYNC_DESCRIPTION_PREFIX} 01-Settings & Subscriptions`,
  annotations: `${GIST_SYNC_DESCRIPTION_PREFIX} 02-Repo Annotations`,
  aiAnalysis: `${GIST_SYNC_DESCRIPTION_PREFIX} 03-AI Analysis`,
};

export const GIST_SYNC_MANIFEST_README_FILE = '00-README.md';
export const GIST_SYNC_MANIFEST_FILE = 'gsm-sync.manifest.json';

export const GIST_SYNC_MODULE_FILE_BASES: Record<GistSyncModuleKey, string> = {
  settings: 'gsm-sync.settings',
  annotations: 'gsm-sync.annotations',
  aiAnalysis: 'gsm-sync.ai-analysis',
};

export const DEFAULT_MAX_SHARD_BYTES = 700_000;
export const DEFAULT_COMPRESS_THRESHOLD_BYTES = 64_000;
const PBKDF2_ITERATIONS = 210_000;
const MASKED_SECRET = '***';

export type GistSyncEncoding = 'plain' | 'gzip' | 'encrypted';

export interface GistSyncManifestModuleEntry {
  gistId: string;
  hash: string;
  updatedAt: string;
  encoding: GistSyncEncoding;
  compressed: boolean;
  encrypted: boolean;
  files: string[];
  itemCount: number;
  byteLength: number;
}

export interface GistSyncManifest {
  schemaVersion: string;
  app: 'github-stars-manager';
  ownerLogin: string;
  updatedAt: string;
  modules: Record<GistSyncModuleKey, GistSyncManifestModuleEntry>;
}

export interface GistSyncSettingsPayload {
  schemaVersion: string;
  module: 'settings';
  exportedAt: string;
  includeKeysInBackup: boolean;
  releaseSubscriptions: number[];
  releaseSourceSettings: AppState['releaseSourceSettings'];
  readReleases: number[];
  customCategories: Category[];
  hiddenDefaultCategoryIds: string[];
  defaultCategoryOverrides: AppState['defaultCategoryOverrides'];
  categoryOrder: string[];
  assetFilters: AssetFilter[];
  subscriptionChannels: AppState['subscriptionChannels'];
  searchFilters: AppState['searchFilters'];
  aiConfigs: AIConfig[];
  activeAIConfig: string | null;
  aiCacheSettings: AppState['aiCacheSettings'];
  webdavConfigs: WebDAVConfig[];
  activeWebDAVConfig: string | null;
  proxyConfig: ProxyConfig;
  rpcDownloadConfig: RpcDownloadConfig;
  routeMode: AppState['routeMode'];
  backendApiSecret: string | null;
  themeMode: AppState['themeMode'];
  themePresetLight: AppState['themePresetLight'];
  themePresetDark: AppState['themePresetDark'];
  language: AppState['language'];
  headerMenuConfig: AppState['headerMenuConfig'];
  pluginCustomIcons: AppState['pluginCustomIcons'];
  isSidebarCollapsed: boolean;
  releaseViewMode: AppState['releaseViewMode'];
  releaseSelectedFilters: string[];
  releaseSearchQuery: string;
  releaseExpandedRepositories: number[];
}

export interface RepoAnnotationRecord {
  id: number;
  full_name: string;
  custom_category?: string | null;
  category_locked?: boolean;
  custom_notes?: string | null;
  custom_alias?: string | null;
  custom_description?: string | null;
  custom_tags?: string[];
  description_display?: 'follow' | 'ai' | 'original';
  tags_display?: 'follow' | 'ai' | 'topics';
  subscribed_to_releases?: boolean;
  adoption_status?: AdoptionStatus;
  adoption_updated_at?: string;
  starred_version?: string | null;
  adoption_note_version?: string | null;
  starred_at?: string;
  star_status?: 'active' | 'missing_remote' | 'local_archived_unstarred';
  tombstoned_at?: string | null;
  tombstone_reason?: 'remote_missing' | 'manual_unstar' | null;
  last_edited?: string;
}

export interface GistSyncAnnotationsPayload {
  schemaVersion: string;
  module: 'annotations';
  exportedAt: string;
  items: RepoAnnotationRecord[];
}

export interface RepoAiAnalysisRecord {
  id: number;
  full_name: string;
  ai_summary?: string | null;
  ai_tags?: string[];
  ai_platforms?: string[];
  analyzed_at?: string;
  analysis_failed?: boolean;
  analysis_error?: string | null;
}

export interface GistSyncAiAnalysisPayload {
  schemaVersion: string;
  module: 'aiAnalysis';
  exportedAt: string;
  items: RepoAiAnalysisRecord[];
}

export type GistSyncModulePayloadMap = {
  settings: GistSyncSettingsPayload;
  annotations: GistSyncAnnotationsPayload;
  aiAnalysis: GistSyncAiAnalysisPayload;
};

export interface GistSyncBundle {
  settings: GistSyncSettingsPayload;
  annotations: GistSyncAnnotationsPayload;
  aiAnalysis: GistSyncAiAnalysisPayload;
}

export interface GistSyncBundleSummary {
  exportedAt: string | null;
  includeKeysInBackup: boolean;
  customCategoryCount: number;
  releaseSubscriptionCount: number;
  readReleaseCount: number;
  aiConfigCount: number;
  webdavConfigCount: number;
  assetFilterCount: number;
  annotatedRepoCount: number;
  aiAnalyzedRepoCount: number;
}

export type GistSyncRestoreMode = 'merge' | 'replace';

export interface GistSyncRestoreOptions {
  keepCurrentWebDAV?: boolean;
  mode?: GistSyncRestoreMode;
}

export interface GistSyncRestoreDiff {
  localCustomCategoryCount: number;
  remoteCustomCategoryCount: number;
  localOnlyCustomCategoryCount: number;
  localReleaseSubscriptionCount: number;
  remoteReleaseSubscriptionCount: number;
  localOnlyReleaseSubscriptionCount: number;
  localAnnotatedRepoCount: number;
  remoteAnnotatedRepoCount: number;
  localOnlyAnnotatedRepoCount: number;
  localAiAnalyzedRepoCount: number;
  remoteAiAnalyzedRepoCount: number;
  localOnlyAiAnalyzedRepoCount: number;
}

export interface EncodedGistModuleFiles {
  files: Record<string, string>;
  fileNames: string[];
  encoding: GistSyncEncoding;
  compressed: boolean;
  encrypted: boolean;
  byteLength: number;
}

export interface EncodeModuleOptions {
  passphrase?: string;
  compress?: boolean;
  maxShardBytes?: number;
  compressThresholdBytes?: number;
  allowEncryptionDowngrade?: boolean;
}

export type GistSyncCodecErrorCode =
  | 'missing_shard'
  | 'invalid_format'
  | 'passphrase_required'
  | 'decryption_failed'
  | 'crypto_unavailable'
  | 'decompression_failed';

export class GistSyncCodecError extends Error {
  readonly code: GistSyncCodecErrorCode;

  constructor(code: GistSyncCodecErrorCode, message: string) {
    super(message);
    this.name = 'GistSyncCodecError';
    this.code = code;
  }
}

interface GzipEnvelope {
  format: 'gsm-sync-gzip-v1';
  data: string;
}

interface EncryptedEnvelope {
  format: 'gsm-sync-enc-v1';
  kdf: 'PBKDF2';
  iterations: number;
  salt: string;
  iv: string;
  compressed: boolean;
  ciphertext: string;
}

interface ShardEnvelope {
  format: 'gsm-sync-shard-v1';
  module: GistSyncModuleKey;
  partIndex: number;
  partCount: number;
  innerFormat: 'plain-v1' | 'gzip-v1' | 'enc-v1';
  data: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRealSecret(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== MASKED_SECRET;
}

function maskSecret(value: string | null | undefined, includeKeys: boolean): string {
  if (!value) return '';
  return includeKeys ? value : MASKED_SECRET;
}

export function extractSettingsModulePayload(
  state: AppState,
  nowIso: string = new Date().toISOString(),
): GistSyncSettingsPayload {
  const includeKeys = state.includeKeysInBackup;

  return {
    schemaVersion: GIST_SYNC_SCHEMA_VERSION,
    module: 'settings',
    exportedAt: nowIso,
    includeKeysInBackup: includeKeys,
    releaseSubscriptions: Array.from(state.releaseSubscriptions).sort((a, b) => a - b),
    releaseSourceSettings: state.releaseSourceSettings,
    readReleases: Array.from(state.readReleases).sort((a, b) => a - b),
    customCategories: state.customCategories,
    hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
    defaultCategoryOverrides: state.defaultCategoryOverrides,
    categoryOrder: state.categoryOrder,
    assetFilters: state.assetFilters,
    subscriptionChannels: state.subscriptionChannels,
    searchFilters: state.searchFilters,
    aiConfigs: state.aiConfigs.map((config) => ({
      ...config,
      apiKey: maskSecret(config.apiKey, includeKeys),
    })),
    activeAIConfig: state.activeAIConfig,
    aiCacheSettings: state.aiCacheSettings,
    webdavConfigs: state.webdavConfigs.map((config) => ({
      ...config,
      password: maskSecret(config.password, includeKeys),
    })),
    activeWebDAVConfig: state.activeWebDAVConfig,
    proxyConfig: {
      ...state.proxyConfig,
      password: maskSecret(state.proxyConfig.password, includeKeys),
    },
    rpcDownloadConfig: {
      ...state.rpcDownloadConfig,
      secret: maskSecret(state.rpcDownloadConfig.secret, includeKeys),
    },
    routeMode: state.routeMode,
    backendApiSecret: state.backendApiSecret
      ? includeKeys
        ? state.backendApiSecret
        : MASKED_SECRET
      : null,
    themeMode: state.themeMode,
    themePresetLight: state.themePresetLight,
    themePresetDark: state.themePresetDark,
    language: state.language,
    headerMenuConfig: state.headerMenuConfig,
    pluginCustomIcons: state.pluginCustomIcons,
    isSidebarCollapsed: state.isSidebarCollapsed,
    releaseViewMode: state.releaseViewMode,
    releaseSelectedFilters: state.releaseSelectedFilters,
    releaseSearchQuery: state.releaseSearchQuery,
    releaseExpandedRepositories: Array.from(state.releaseExpandedRepositories).sort(
      (a, b) => a - b,
    ),
  };
}

export function extractAnnotationsModulePayload(
  repositories: readonly Repository[],
  nowIso: string = new Date().toISOString(),
): GistSyncAnnotationsPayload {
  const items: RepoAnnotationRecord[] = [];

  for (const repo of repositories) {
    const hasData =
      repo.custom_category !== undefined ||
      repo.category_locked !== undefined ||
      repo.custom_notes !== undefined ||
      repo.custom_alias !== undefined ||
      repo.custom_description !== undefined ||
      repo.custom_tags !== undefined ||
      repo.description_display !== undefined ||
      repo.tags_display !== undefined ||
      repo.subscribed_to_releases !== undefined ||
      repo.adoption_status !== undefined ||
      repo.adoption_updated_at !== undefined ||
      repo.starred_version !== undefined ||
      repo.adoption_note_version !== undefined ||
      (repo.star_status !== undefined && repo.star_status !== 'active') ||
      repo.tombstoned_at !== undefined ||
      repo.tombstone_reason !== undefined ||
      repo.last_edited !== undefined;

    if (!hasData) continue;

    const includeClears = repo.last_edited !== undefined;
    const record: RepoAnnotationRecord = {
      id: repo.id,
      full_name: repo.full_name,
    };

    if (includeClears || repo.custom_category !== undefined) {
      record.custom_category = repo.custom_category?.trim() ? repo.custom_category : null;
    }
    if (includeClears || repo.category_locked !== undefined) {
      record.category_locked = repo.category_locked === true;
    }
    if (includeClears || repo.custom_notes !== undefined) {
      record.custom_notes = repo.custom_notes?.trim() ? repo.custom_notes : null;
    }
    if (includeClears || repo.custom_alias !== undefined) {
      record.custom_alias = repo.custom_alias?.trim() ? repo.custom_alias : null;
    }
    if (includeClears || repo.custom_description !== undefined) {
      record.custom_description = repo.custom_description?.trim() ? repo.custom_description : null;
    }
    if (includeClears || repo.custom_tags !== undefined) {
      record.custom_tags = Array.isArray(repo.custom_tags) ? [...repo.custom_tags] : [];
    }
    if (includeClears || repo.description_display !== undefined) {
      record.description_display = repo.description_display ?? 'follow';
    }
    if (includeClears || repo.tags_display !== undefined) {
      record.tags_display = repo.tags_display ?? 'follow';
    }
    if (includeClears || repo.subscribed_to_releases !== undefined) {
      record.subscribed_to_releases = repo.subscribed_to_releases === true;
    }
    if (repo.adoption_status !== undefined) {
      record.adoption_status = repo.adoption_status;
    }
    if (repo.adoption_updated_at !== undefined) {
      record.adoption_updated_at = repo.adoption_updated_at;
    }
    if (repo.starred_version !== undefined) {
      record.starred_version = repo.starred_version;
    }
    if (repo.adoption_note_version !== undefined) {
      record.adoption_note_version = repo.adoption_note_version;
    }
    if (repo.starred_at !== undefined) {
      record.starred_at = repo.starred_at;
    }
    if (includeClears || repo.star_status !== undefined || repo.tombstoned_at !== undefined) {
      record.star_status = repo.star_status ?? (repo.tombstoned_at ? 'missing_remote' : 'active');
    }
    if (includeClears || repo.tombstoned_at !== undefined) {
      record.tombstoned_at = repo.tombstoned_at ?? null;
    }
    if (includeClears || repo.tombstone_reason !== undefined) {
      record.tombstone_reason = repo.tombstone_reason ?? null;
    }
    if (repo.last_edited !== undefined) {
      record.last_edited = repo.last_edited;
    }

    items.push(record);
  }

  items.sort((a, b) => a.id - b.id || a.full_name.localeCompare(b.full_name));

  return {
    schemaVersion: GIST_SYNC_SCHEMA_VERSION,
    module: 'annotations',
    exportedAt: nowIso,
    items,
  };
}

export function extractAiAnalysisModulePayload(
  repositories: readonly Repository[],
  nowIso: string = new Date().toISOString(),
): GistSyncAiAnalysisPayload {
  const items: RepoAiAnalysisRecord[] = [];

  for (const repo of repositories) {
    const hasAnalysis =
      repo.ai_summary !== undefined ||
      Array.isArray(repo.ai_tags) ||
      Array.isArray(repo.ai_platforms) ||
      repo.analyzed_at !== undefined ||
      repo.analysis_failed !== undefined ||
      repo.analysis_error !== undefined;

    if (!hasAnalysis) continue;

    const record: RepoAiAnalysisRecord = {
      id: repo.id,
      full_name: repo.full_name,
      ai_summary: repo.ai_summary?.trim() ? repo.ai_summary : null,
      ai_tags: Array.isArray(repo.ai_tags) ? [...repo.ai_tags] : [],
      ai_platforms: Array.isArray(repo.ai_platforms) ? [...repo.ai_platforms] : [],
      analysis_failed: repo.analysis_failed === true,
      analysis_error: repo.analysis_error?.trim() ? repo.analysis_error : null,
    };
    if (repo.analyzed_at !== undefined && repo.analyzed_at !== '') {
      record.analyzed_at = repo.analyzed_at;
    }

    items.push(record);
  }

  items.sort((a, b) => a.id - b.id || a.full_name.localeCompare(b.full_name));

  return {
    schemaVersion: GIST_SYNC_SCHEMA_VERSION,
    module: 'aiAnalysis',
    exportedAt: nowIso,
    items,
  };
}

export function buildGistSyncBundle(
  state: AppState,
  nowIso: string = new Date().toISOString(),
): GistSyncBundle {
  return {
    settings: extractSettingsModulePayload(state, nowIso),
    annotations: extractAnnotationsModulePayload(state.repositories, nowIso),
    aiAnalysis: extractAiAnalysisModulePayload(state.repositories, nowIso),
  };
}

export function getModuleItemCount<K extends GistSyncModuleKey>(
  moduleKey: K,
  payload: GistSyncModulePayloadMap[K],
): number {
  if (moduleKey === 'settings') {
    const settings = payload as GistSyncSettingsPayload;
    return (
      settings.customCategories.length +
      settings.releaseSubscriptions.length +
      settings.aiConfigs.length +
      settings.webdavConfigs.length +
      settings.assetFilters.length
    );
  }
  const listPayload = payload as GistSyncAnnotationsPayload | GistSyncAiAnalysisPayload;
  return listPayload.items.length;
}

export function summarizeGistSyncBundle(bundle: GistSyncBundle): GistSyncBundleSummary {
  return {
    exportedAt: bundle.settings.exportedAt || null,
    includeKeysInBackup: bundle.settings.includeKeysInBackup === true,
    customCategoryCount: bundle.settings.customCategories.length,
    releaseSubscriptionCount: bundle.settings.releaseSubscriptions.length,
    readReleaseCount: bundle.settings.readReleases.length,
    aiConfigCount: bundle.settings.aiConfigs.length,
    webdavConfigCount: bundle.settings.webdavConfigs.length,
    assetFilterCount: bundle.settings.assetFilters.length,
    annotatedRepoCount: bundle.annotations.items.length,
    aiAnalyzedRepoCount: bundle.aiAnalysis.items.length,
  };
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = value[key];
      if (v !== undefined) {
        sorted[key] = stableSortValue(v);
      }
    }
    return sorted;
  }
  return value;
}

function fallbackHashHex(input: string): string {
  // Deterministic 64-bit x 4 FNV-like fallback when crypto.subtle is unavailable (e.g., plain HTTP LAN).
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
    h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35);
    h4 = Math.imul(h4 ^ ((c << 5) ^ i), 0x27d4eb2d);
  }
  return [h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

export async function computeModuleContentHash<K extends GistSyncModuleKey>(
  payload: GistSyncModulePayloadMap[K],
  options: { forceFallback?: boolean } = {},
): Promise<string> {
  const withoutTimestamp = { ...(payload as unknown as Record<string, unknown>) };
  delete withoutTimestamp.exportedAt;
  const canonical = JSON.stringify(stableSortValue(withoutTimestamp));

  if (!options.forceFallback && typeof globalThis.crypto?.subtle?.digest === 'function') {
    const bytes = new TextEncoder().encode(canonical);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return `fnv-${fallbackHashHex(canonical)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function gzipCompress(
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (typeof CompressionStream !== 'function') {
    return null;
  }
  const stream = new CompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(data).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  let totalLength = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.byteLength;
  }
  await writePromise;
  const outBuffer = new ArrayBuffer(totalLength);
  const out = new Uint8Array(outBuffer);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function gzipDecompress(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  if (typeof DecompressionStream !== 'function') {
    throw new GistSyncCodecError(
      'decompression_failed',
      'DecompressionStream is not supported in this runtime',
    );
  }
  try {
    const stream = new DecompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(data).then(() => writer.close());
    const chunks: Uint8Array[] = [];
    const reader = stream.readable.getReader();
    let totalLength = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalLength += value.byteLength;
    }
    await writePromise;
    const outBuffer = new ArrayBuffer(totalLength);
    const out = new Uint8Array(outBuffer);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (err) {
    throw new GistSyncCodecError(
      'decompression_failed',
      err instanceof Error ? err.message : 'Failed to decompress gzip payload',
    );
  }
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  if (typeof globalThis.crypto?.subtle?.importKey !== 'function') {
    throw new GistSyncCodecError(
      'crypto_unavailable',
      'Web Crypto API is unavailable in the current context',
    );
  }
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptBytes(
  plainBytes: Uint8Array<ArrayBuffer>,
  passphrase: string,
  compressed: boolean,
): Promise<EncryptedEnvelope> {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new GistSyncCodecError(
      'crypto_unavailable',
      'Web Crypto API is unavailable in the current context',
    );
  }
  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plainBytes,
  );
  return {
    format: 'gsm-sync-enc-v1',
    kdf: 'PBKDF2',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    compressed,
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

async function decryptEnvelope(
  envelope: EncryptedEnvelope,
  passphrase: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!passphrase) {
    throw new GistSyncCodecError('passphrase_required', 'Passphrase is required to decrypt module');
  }
  try {
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    const key = await deriveAesKey(passphrase, salt, envelope.iterations || PBKDF2_ITERATIONS);
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertext,
    );
    return new Uint8Array(decrypted);
  } catch (err) {
    if (err instanceof GistSyncCodecError) throw err;
    throw new GistSyncCodecError(
      'decryption_failed',
      'Failed to decrypt module payload with the provided passphrase',
    );
  }
}

function buildShardFilename(base: string, partIndex: number): string {
  return `${base}.part-${String(partIndex).padStart(3, '0')}.json`;
}

function splitStringIntoShards(
  moduleKey: GistSyncModuleKey,
  base: string,
  serialized: string,
  innerFormat: ShardEnvelope['innerFormat'],
  maxShardBytes: number,
): { files: Record<string, string>; fileNames: string[] } {
  // Reserve headroom for shard envelope JSON overhead (~200 bytes)
  const chunkLimit = Math.max(1024, maxShardBytes - 256);
  const chunks: string[] = [];
  for (let i = 0; i < serialized.length; i += chunkLimit) {
    chunks.push(serialized.slice(i, i + chunkLimit));
  }
  const files: Record<string, string> = {};
  const fileNames: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const filename = buildShardFilename(base, i + 1);
    const shard: ShardEnvelope = {
      format: 'gsm-sync-shard-v1',
      module: moduleKey,
      partIndex: i + 1,
      partCount: chunks.length,
      innerFormat,
      data: chunks[i],
    };
    files[filename] = JSON.stringify(shard);
    fileNames.push(filename);
  }
  return { files, fileNames };
}

export async function encodeModuleFiles<K extends GistSyncModuleKey>(
  moduleKey: K,
  payload: GistSyncModulePayloadMap[K],
  options: EncodeModuleOptions = {},
): Promise<EncodedGistModuleFiles> {
  const base = GIST_SYNC_MODULE_FILE_BASES[moduleKey];
  const maxShardBytes = options.maxShardBytes ?? DEFAULT_MAX_SHARD_BYTES;
  const compressThreshold = options.compressThresholdBytes ?? DEFAULT_COMPRESS_THRESHOLD_BYTES;
  const rawJson = JSON.stringify(payload);
  const rawBytes = new TextEncoder().encode(rawJson);
  const rawByteLength = rawBytes.byteLength;
  const passphrase = options.passphrase?.trim() ?? '';

  const shouldTryCompress =
    options.compress === true ||
    (options.compress !== false &&
      (moduleKey === 'aiAnalysis' || rawByteLength >= compressThreshold));

  let payloadBytes: Uint8Array<ArrayBuffer> = rawBytes;
  let compressed = false;

  if (shouldTryCompress) {
    const gz = await gzipCompress(rawBytes);
    if (gz && gz.byteLength < rawBytes.byteLength) {
      payloadBytes = gz;
      compressed = true;
    }
  }

  let serialized: string;
  let encoding: GistSyncEncoding;
  let singleFilename: string;
  let innerFormat: ShardEnvelope['innerFormat'];

  if (passphrase) {
    const encEnvelope = await encryptBytes(payloadBytes, passphrase, compressed);
    serialized = JSON.stringify(encEnvelope);
    encoding = 'encrypted';
    singleFilename = `${base}.enc.json`;
    innerFormat = 'enc-v1';
  } else if (compressed) {
    const gzEnvelope: GzipEnvelope = {
      format: 'gsm-sync-gzip-v1',
      data: bytesToBase64(payloadBytes),
    };
    serialized = JSON.stringify(gzEnvelope);
    encoding = 'gzip';
    singleFilename = `${base}.gz.b64.json`;
    innerFormat = 'gzip-v1';
  } else {
    serialized = rawJson;
    encoding = 'plain';
    singleFilename = `${base}.json`;
    innerFormat = 'plain-v1';
  }

  const serializedBytes = new TextEncoder().encode(serialized).byteLength;
  if (serializedBytes > maxShardBytes) {
    const sharded = splitStringIntoShards(moduleKey, base, serialized, innerFormat, maxShardBytes);
    return {
      files: sharded.files,
      fileNames: sharded.fileNames,
      encoding,
      compressed,
      encrypted: encoding === 'encrypted',
      byteLength: serializedBytes,
    };
  }

  return {
    files: { [singleFilename]: serialized },
    fileNames: [singleFilename],
    encoding,
    compressed,
    encrypted: encoding === 'encrypted',
    byteLength: serializedBytes,
  };
}

export async function decodeModuleFiles<K extends GistSyncModuleKey>(
  moduleKey: K,
  fileContents: Record<string, string>,
  expectedFiles: readonly string[],
  options: { passphrase?: string } = {},
): Promise<GistSyncModulePayloadMap[K]> {
  if (!expectedFiles.length) {
    throw new GistSyncCodecError('missing_shard', `No files listed for module "${moduleKey}"`);
  }

  const orderedContents: string[] = [];
  for (const filename of expectedFiles) {
    const content = fileContents[filename];
    if (typeof content !== 'string' || !content.trim()) {
      throw new GistSyncCodecError(
        'missing_shard',
        `Missing or empty file "${filename}" for module "${moduleKey}"`,
      );
    }
    orderedContents.push(content);
  }

  let parsedEnvelope: unknown;
  if (orderedContents.length > 1) {
    const shards: ShardEnvelope[] = [];
    for (let i = 0; i < orderedContents.length; i++) {
      let item: unknown;
      try {
        item = JSON.parse(orderedContents[i]) as unknown;
      } catch {
        throw new GistSyncCodecError('invalid_format', `Invalid JSON in shard ${i + 1}`);
      }
      if (
        !isRecord(item) ||
        item.format !== 'gsm-sync-shard-v1' ||
        item.module !== moduleKey ||
        typeof item.partIndex !== 'number' ||
        typeof item.partCount !== 'number' ||
        typeof item.data !== 'string'
      ) {
        throw new GistSyncCodecError('invalid_format', `Invalid shard envelope at part ${i + 1}`);
      }
      shards.push(item as unknown as ShardEnvelope);
    }
    shards.sort((a, b) => a.partIndex - b.partIndex);
    const expectedCount = shards[0].partCount;
    if (expectedCount !== shards.length) {
      throw new GistSyncCodecError(
        'missing_shard',
        `Expected ${expectedCount} shards for module "${moduleKey}", found ${shards.length}`,
      );
    }
    for (let i = 0; i < shards.length; i++) {
      if (shards[i].partIndex !== i + 1 || shards[i].partCount !== expectedCount) {
        throw new GistSyncCodecError(
          'missing_shard',
          `Shard sequence mismatch for module "${moduleKey}" at part ${i + 1}`,
        );
      }
    }
    const joined = shards.map((s) => s.data).join('');
    try {
      parsedEnvelope = JSON.parse(joined) as unknown;
    } catch {
      throw new GistSyncCodecError('invalid_format', `Reassembled shards are not valid JSON`);
    }
  } else {
    let single: unknown;
    try {
      single = JSON.parse(orderedContents[0]) as unknown;
    } catch {
      throw new GistSyncCodecError('invalid_format', `Module "${moduleKey}" contains invalid JSON`);
    }
    if (isRecord(single) && single.format === 'gsm-sync-shard-v1') {
      if (single.partCount !== 1 || single.partIndex !== 1 || typeof single.data !== 'string') {
        throw new GistSyncCodecError(
          'missing_shard',
          `Incomplete shard set for module "${moduleKey}"`,
        );
      }
      try {
        parsedEnvelope = JSON.parse(single.data) as unknown;
      } catch {
        throw new GistSyncCodecError('invalid_format', `Shard payload is not valid JSON`);
      }
    } else {
      parsedEnvelope = single;
    }
  }

  let finalPayload: unknown = parsedEnvelope;

  if (isRecord(finalPayload) && finalPayload.format === 'gsm-sync-enc-v1') {
    const enc = finalPayload as unknown as EncryptedEnvelope;
    if (
      typeof enc.salt !== 'string' ||
      typeof enc.iv !== 'string' ||
      typeof enc.ciphertext !== 'string'
    ) {
      throw new GistSyncCodecError('invalid_format', 'Corrupted encrypted envelope');
    }
    let plainBytes = await decryptEnvelope(enc, options.passphrase?.trim() ?? '');
    if (enc.compressed) {
      plainBytes = await gzipDecompress(plainBytes);
    }
    try {
      finalPayload = JSON.parse(new TextDecoder().decode(plainBytes)) as unknown;
    } catch {
      throw new GistSyncCodecError('invalid_format', 'Decrypted payload is not valid JSON');
    }
  } else if (isRecord(finalPayload) && finalPayload.format === 'gsm-sync-gzip-v1') {
    const gz = finalPayload as unknown as GzipEnvelope;
    if (typeof gz.data !== 'string') {
      throw new GistSyncCodecError('invalid_format', 'Corrupted gzip envelope');
    }
    const decompressed = await gzipDecompress(base64ToBytes(gz.data));
    try {
      finalPayload = JSON.parse(new TextDecoder().decode(decompressed)) as unknown;
    } catch {
      throw new GistSyncCodecError('invalid_format', 'Decompressed payload is not valid JSON');
    }
  }

  const validated = validateModulePayload(moduleKey, finalPayload);
  if (!validated) {
    throw new GistSyncCodecError(
      'invalid_format',
      `Module "${moduleKey}" failed structural validation`,
    );
  }
  return validated;
}

export function validateManifestPayload(raw: unknown): GistSyncManifest | null {
  if (!isRecord(raw)) return null;
  if (raw.app !== 'github-stars-manager') return null;
  if (typeof raw.schemaVersion !== 'string' || !raw.schemaVersion.trim()) return null;
  if (typeof raw.ownerLogin !== 'string' || !raw.ownerLogin.trim()) return null;
  if (typeof raw.updatedAt !== 'string' || !raw.updatedAt.trim()) return null;
  if (!isRecord(raw.modules)) return null;

  const modules = {} as Record<GistSyncModuleKey, GistSyncManifestModuleEntry>;
  for (const key of GIST_SYNC_MODULE_KEYS) {
    const entry = raw.modules[key];
    if (!isRecord(entry)) return null;
    if (typeof entry.gistId !== 'string' || !entry.gistId.trim()) return null;
    if (typeof entry.hash !== 'string' || !entry.hash.trim()) return null;
    if (typeof entry.updatedAt !== 'string') return null;
    if (entry.encoding !== 'plain' && entry.encoding !== 'gzip' && entry.encoding !== 'encrypted') {
      return null;
    }
    if (
      !Array.isArray(entry.files) ||
      entry.files.length === 0 ||
      !entry.files.every(
        (f) => typeof f === 'string' && f.startsWith('gsm-sync.') && !f.includes('/'),
      )
    ) {
      return null;
    }
    modules[key] = {
      gistId: entry.gistId.trim(),
      hash: entry.hash.trim(),
      updatedAt: entry.updatedAt,
      encoding: entry.encoding,
      compressed: entry.compressed === true,
      encrypted: entry.encrypted === true,
      files: entry.files,
      itemCount: typeof entry.itemCount === 'number' && entry.itemCount >= 0 ? entry.itemCount : 0,
      byteLength:
        typeof entry.byteLength === 'number' && entry.byteLength >= 0 ? entry.byteLength : 0,
    };
  }

  return {
    schemaVersion: raw.schemaVersion.trim(),
    app: 'github-stars-manager',
    ownerLogin: raw.ownerLogin.trim(),
    updatedAt: raw.updatedAt,
    modules,
  };
}

export function validateModulePayload<K extends GistSyncModuleKey>(
  moduleKey: K,
  raw: unknown,
): GistSyncModulePayloadMap[K] | null {
  if (!isRecord(raw)) return null;
  if (raw.module !== moduleKey) return null;
  if (typeof raw.schemaVersion !== 'string' || !raw.schemaVersion.trim()) return null;

  if (moduleKey === 'settings') {
    if (
      !Array.isArray(raw.releaseSubscriptions) ||
      !Array.isArray(raw.readReleases) ||
      !Array.isArray(raw.customCategories) ||
      !Array.isArray(raw.aiConfigs) ||
      !Array.isArray(raw.webdavConfigs) ||
      !Array.isArray(raw.hiddenDefaultCategoryIds) ||
      !Array.isArray(raw.categoryOrder) ||
      !Array.isArray(raw.assetFilters) ||
      !Array.isArray(raw.subscriptionChannels) ||
      !isRecord(raw.releaseSourceSettings) ||
      !isRecord(raw.defaultCategoryOverrides) ||
      !isRecord(raw.searchFilters) ||
      !isRecord(raw.aiCacheSettings) ||
      !isRecord(raw.proxyConfig) ||
      !isRecord(raw.rpcDownloadConfig) ||
      !isRecord(raw.pluginCustomIcons) ||
      typeof raw.includeKeysInBackup !== 'boolean'
    ) {
      return null;
    }
    if (
      typeof raw.language !== 'string' ||
      !isAppLanguage(raw.language) ||
      typeof raw.isSidebarCollapsed !== 'boolean' ||
      typeof raw.releaseSearchQuery !== 'string' ||
      !Array.isArray(raw.releaseSelectedFilters) ||
      !Array.isArray(raw.releaseExpandedRepositories)
    ) {
      return null;
    }
    return raw as unknown as GistSyncModulePayloadMap[K];
  }

  if (!Array.isArray(raw.items)) return null;
  for (const item of raw.items) {
    if (!isRecord(item) || typeof item.id !== 'number' || typeof item.full_name !== 'string') {
      return null;
    }
  }
  return raw as unknown as GistSyncModulePayloadMap[K];
}

export function buildManifestReadme(manifest: GistSyncManifest): string {
  const lines = [
    '# GitHub Stars Manager · Secret Gist Sync',
    '',
    'This secret Gist is automatically managed by **GitHub Stars Manager** as the manifest index for multi-module cloud sync.',
    '',
    '> **Do not edit or delete files manually.** Manual changes may break sync integrity checks.',
    '',
    '## Synced Scope (Non-reproducible Data Only)',
    '',
    '- **01-Settings & Subscriptions** (`gsm-sync.settings.*`): Categories, ordering, asset filters, Release subscription relationships & read IDs, AI/WebDAV/proxy/RPC configs, and workspace preferences.',
    '- **02-Repo Annotations** (`gsm-sync.annotations.*`): Custom categories, category locks, personal notes, aliases, custom descriptions/tags, adoption status, and tombstones.',
    '- **03-AI Analysis** (`gsm-sync.ai-analysis.*`): AI summaries, AI tags, platforms, and analysis timestamps.',
    '',
    '## Excluded Reproducible Caches',
    '',
    '- Native GitHub repository metadata (stars, topics, description, owner, license)',
    '- Release bodies and attachment asset lists',
    '- Discovery and subscription channel caches',
    '',
    '## Linked Module Gists',
    '',
    `- Owner: \`@${manifest.ownerLogin}\``,
    `- Schema Version: \`${manifest.schemaVersion}\``,
    `- Last Updated: \`${manifest.updatedAt}\``,
    `- 01-Settings & Subscriptions: \`${manifest.modules.settings.gistId}\` (${manifest.modules.settings.files.join(', ')})`,
    `- 02-Repo Annotations: \`${manifest.modules.annotations.gistId}\` (${manifest.modules.annotations.files.join(', ')})`,
    `- 03-AI Analysis: \`${manifest.modules.aiAnalysis.gistId}\` (${manifest.modules.aiAnalysis.files.join(', ')})`,
    '',
  ];
  return lines.join('\n');
}

function createPlaceholderRepository(id: number, fullName: string): Repository {
  const parts = fullName.split('/');
  const ownerLogin = parts.length >= 2 ? parts[0] : '';
  const name = parts.length >= 2 ? parts.slice(1).join('/') : fullName;
  return {
    id,
    name,
    full_name: fullName,
    description: null,
    html_url: fullName.includes('/') ? `https://github.com/${fullName}` : '',
    stargazers_count: 0,
    forks_count: 0,
    forks: 0,
    language: null,
    created_at: '',
    updated_at: '',
    pushed_at: '',
    owner: {
      login: ownerLogin,
      avatar_url: '',
    },
    topics: [],
  };
}

function normalizeMergedText(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value.trim() ? value : undefined;
}

function applyAnnotationToRepo(repo: Repository, item: RepoAnnotationRecord): Repository {
  const next: Repository = { ...repo };
  delete next.custom_category;
  delete next.custom_notes;
  delete next.custom_alias;
  delete next.custom_description;
  delete next.custom_tags;
  next.category_locked = undefined;
  next.description_display = undefined;
  next.tags_display = undefined;
  next.subscribed_to_releases = undefined;
  next.adoption_status = undefined;
  next.adoption_updated_at = undefined;
  next.starred_version = undefined;
  next.adoption_note_version = undefined;
  next.star_status = undefined;
  next.tombstoned_at = undefined;
  next.tombstone_reason = undefined;
  next.last_edited = undefined;
  const customCategory = normalizeMergedText(item.custom_category);
  if (customCategory !== undefined) next.custom_category = customCategory;
  if (item.category_locked !== undefined) next.category_locked = item.category_locked;
  const customNotes = normalizeMergedText(item.custom_notes);
  if (customNotes !== undefined) next.custom_notes = customNotes;
  const customAlias = normalizeMergedText(item.custom_alias);
  if (customAlias !== undefined) next.custom_alias = customAlias;
  const customDescription = normalizeMergedText(item.custom_description);
  if (customDescription !== undefined) next.custom_description = customDescription;
  if (item.custom_tags !== undefined) next.custom_tags = [...item.custom_tags];
  if (item.description_display !== undefined) next.description_display = item.description_display;
  if (item.tags_display !== undefined) next.tags_display = item.tags_display;
  if (item.subscribed_to_releases !== undefined) {
    next.subscribed_to_releases = item.subscribed_to_releases;
  }
  if (item.adoption_status !== undefined) next.adoption_status = item.adoption_status;
  if (item.adoption_updated_at !== undefined) next.adoption_updated_at = item.adoption_updated_at;
  if (item.starred_version !== undefined) next.starred_version = item.starred_version;
  if (item.adoption_note_version !== undefined) {
    next.adoption_note_version = item.adoption_note_version;
  }
  if (item.starred_at !== undefined) next.starred_at = item.starred_at;
  if (item.star_status !== undefined) next.star_status = item.star_status;
  if (item.tombstoned_at) next.tombstoned_at = item.tombstoned_at;
  if (item.tombstone_reason) next.tombstone_reason = item.tombstone_reason;
  if (item.last_edited !== undefined) next.last_edited = item.last_edited;
  return next;
}

function applyAiAnalysisToRepo(repo: Repository, item: RepoAiAnalysisRecord): Repository {
  const next: Repository = { ...repo };
  delete next.ai_summary;
  delete next.ai_tags;
  delete next.ai_platforms;
  delete next.analyzed_at;
  delete next.analysis_failed;
  delete next.analysis_error;
  const summary = normalizeMergedText(item.ai_summary);
  if (summary !== undefined) next.ai_summary = summary;
  if (item.ai_tags !== undefined) next.ai_tags = [...item.ai_tags];
  if (item.ai_platforms !== undefined) next.ai_platforms = [...item.ai_platforms];
  if (item.analyzed_at !== undefined) next.analyzed_at = item.analyzed_at;
  if (item.analysis_failed !== undefined) next.analysis_failed = item.analysis_failed;
  const analysisError = normalizeMergedText(item.analysis_error);
  if (analysisError !== undefined) next.analysis_error = analysisError;
  return next;
}

function deduplicateStringArray(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function isIsoNewer(candidate?: string, baseline?: string): boolean {
  if (!candidate) return false;
  if (!baseline) return true;
  const candidateMs = Date.parse(candidate);
  const baselineMs = Date.parse(baseline);
  if (Number.isNaN(candidateMs)) return false;
  if (Number.isNaN(baselineMs)) return true;
  return candidateMs > baselineMs;
}

function latestIso(...values: Array<string | null | undefined>): string | undefined {
  let latest: string | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (!value) continue;
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed) || parsed <= latestMs) continue;
    latest = value;
    latestMs = parsed;
  }
  return latest;
}

function isTombstoneStatus(status: Repository['star_status'] | undefined): boolean {
  return status === 'missing_remote' || status === 'local_archived_unstarred';
}

function mergeAnnotationIntoRepo(
  repo: Repository,
  item: RepoAnnotationRecord,
  remoteAiAnalyzedAt?: string,
): Repository {
  const next: Repository = { ...repo };
  const localNewer = isIsoNewer(repo.last_edited, item.last_edited);
  const localCategoryNewer = isIsoNewer(
    latestIso(repo.last_edited, repo.analyzed_at),
    latestIso(item.last_edited, remoteAiAnalyzedAt),
  );

  if (item.custom_category !== undefined && !localCategoryNewer) {
    const category = normalizeMergedText(item.custom_category);
    if (category === undefined) delete next.custom_category;
    else next.custom_category = category;
  }
  if (item.category_locked !== undefined && !localCategoryNewer) {
    next.category_locked = item.category_locked;
  }
  if (item.custom_notes !== undefined && !localNewer) {
    const notes = normalizeMergedText(item.custom_notes);
    if (notes === undefined) delete next.custom_notes;
    else next.custom_notes = notes;
  }
  if (item.custom_alias !== undefined && !localNewer) {
    const alias = normalizeMergedText(item.custom_alias);
    if (alias === undefined) delete next.custom_alias;
    else next.custom_alias = alias;
  }
  if (item.custom_description !== undefined && !localNewer) {
    const description = normalizeMergedText(item.custom_description);
    if (description === undefined) delete next.custom_description;
    else next.custom_description = description;
  }
  if (item.custom_tags !== undefined && !localNewer) {
    if (item.custom_tags.length === 0) {
      next.custom_tags = [];
    } else {
      next.custom_tags = deduplicateStringArray([...(next.custom_tags ?? []), ...item.custom_tags]);
    }
  }
  if (item.description_display !== undefined && !localNewer) {
    next.description_display = item.description_display;
  }
  if (item.tags_display !== undefined && !localNewer) {
    next.tags_display = item.tags_display;
  }
  if (item.subscribed_to_releases !== undefined && !localNewer) {
    next.subscribed_to_releases = item.subscribed_to_releases;
  }
  if (item.adoption_status !== undefined) {
    const localAdoptionNewer = isIsoNewer(repo.adoption_updated_at, item.adoption_updated_at);
    if (!next.adoption_status || !localAdoptionNewer) {
      next.adoption_status = item.adoption_status;
      if (item.adoption_updated_at !== undefined) {
        next.adoption_updated_at = item.adoption_updated_at;
      }
      if (item.starred_version !== undefined) {
        next.starred_version = item.starred_version;
      }
      if (item.adoption_note_version !== undefined) {
        next.adoption_note_version = item.adoption_note_version;
      }
    }
  } else {
    if (item.adoption_updated_at !== undefined && !next.adoption_updated_at) {
      next.adoption_updated_at = item.adoption_updated_at;
    }
    if (item.starred_version !== undefined && next.starred_version === undefined) {
      next.starred_version = item.starred_version;
    }
    if (item.adoption_note_version !== undefined && next.adoption_note_version === undefined) {
      next.adoption_note_version = item.adoption_note_version;
    }
  }

  const localStatus = repo.star_status ?? (repo.tombstoned_at ? 'missing_remote' : 'active');
  const remoteStatus =
    item.star_status ??
    (item.tombstoned_at === null
      ? 'active'
      : typeof item.tombstoned_at === 'string' && item.tombstoned_at.trim()
        ? 'missing_remote'
        : undefined);
  if (remoteStatus !== undefined) {
    const localTombstoned = isTombstoneStatus(localStatus);
    const remoteTombstoned = isTombstoneStatus(remoteStatus);
    const localStatusTime = localTombstoned
      ? latestIso(repo.tombstoned_at, repo.last_edited, repo.starred_at)
      : latestIso(repo.last_edited, repo.analyzed_at, repo.starred_at);
    const remoteStatusTime = remoteTombstoned
      ? latestIso(item.tombstoned_at, item.last_edited)
      : latestIso(item.last_edited, item.starred_at, remoteAiAnalyzedAt);

    let applyRemoteStatus = false;
    if (remoteTombstoned && !localTombstoned) {
      applyRemoteStatus =
        Boolean(remoteStatusTime) && isIsoNewer(remoteStatusTime, localStatusTime);
    } else if (!remoteTombstoned && localTombstoned) {
      applyRemoteStatus =
        !localStatusTime ||
        (Boolean(remoteStatusTime) && isIsoNewer(remoteStatusTime, localStatusTime));
    } else {
      applyRemoteStatus =
        !localStatusTime ||
        (Boolean(remoteStatusTime) && !isIsoNewer(localStatusTime, remoteStatusTime));
    }

    if (applyRemoteStatus) {
      if (remoteTombstoned) {
        next.star_status = remoteStatus;
        if (item.tombstoned_at !== undefined) {
          if (item.tombstoned_at) next.tombstoned_at = item.tombstoned_at;
          else delete next.tombstoned_at;
        }
        if (item.tombstone_reason !== undefined) {
          if (item.tombstone_reason) next.tombstone_reason = item.tombstone_reason;
          else delete next.tombstone_reason;
        }
      } else {
        next.star_status = 'active';
        delete next.tombstoned_at;
        delete next.tombstone_reason;
        if (item.starred_at !== undefined && isIsoNewer(item.starred_at, next.starred_at)) {
          next.starred_at = item.starred_at;
        }
      }
    }
  } else {
    if (item.tombstoned_at === null && !localNewer) delete next.tombstoned_at;
    if (item.tombstone_reason === null && !localNewer) delete next.tombstone_reason;
  }

  if (
    item.last_edited !== undefined &&
    (!next.last_edited || isIsoNewer(item.last_edited, next.last_edited))
  ) {
    next.last_edited = item.last_edited;
  }
  return next;
}

function mergeAiAnalysisIntoRepo(repo: Repository, item: RepoAiAnalysisRecord): Repository {
  const next: Repository = { ...repo };
  const localAnalysisExists =
    repo.ai_summary !== undefined ||
    Array.isArray(repo.ai_tags) ||
    Array.isArray(repo.ai_platforms) ||
    repo.analyzed_at !== undefined ||
    repo.analysis_failed !== undefined ||
    repo.analysis_error !== undefined;
  const remoteAnalysisExists =
    item.ai_summary !== undefined ||
    Array.isArray(item.ai_tags) ||
    Array.isArray(item.ai_platforms) ||
    item.analyzed_at !== undefined ||
    item.analysis_failed !== undefined ||
    item.analysis_error !== undefined;
  if (!remoteAnalysisExists) return next;

  const localWins =
    localAnalysisExists && !repo.analysis_failed && isIsoNewer(repo.analyzed_at, item.analyzed_at);
  if (localWins) return next;

  const remoteIsFailure = item.analysis_failed === true;
  if (!remoteIsFailure) {
    if (item.ai_summary !== undefined) {
      const summary = normalizeMergedText(item.ai_summary);
      if (summary === undefined) delete next.ai_summary;
      else next.ai_summary = summary;
    }
    if (item.ai_tags !== undefined) {
      next.ai_tags = deduplicateStringArray(item.ai_tags);
    }
    if (item.ai_platforms !== undefined) {
      next.ai_platforms = deduplicateStringArray(item.ai_platforms);
    }
  }
  if (
    item.analyzed_at !== undefined &&
    (!next.analyzed_at || isIsoNewer(item.analyzed_at, next.analyzed_at))
  ) {
    next.analyzed_at = item.analyzed_at;
  }
  if (remoteIsFailure) {
    if (!repo.ai_summary?.trim()) {
      next.analysis_failed = true;
      if (item.analysis_error !== undefined) {
        const error = normalizeMergedText(item.analysis_error);
        if (error === undefined) delete next.analysis_error;
        else next.analysis_error = error;
      }
    }
  } else if (
    item.analysis_failed === false ||
    item.ai_summary !== undefined ||
    item.ai_tags !== undefined ||
    item.ai_platforms !== undefined
  ) {
    delete next.analysis_failed;
    delete next.analysis_error;
  }
  return next;
}

/**
 * Computes side-by-side counts between the current local workspace and a remote
 * Secret Gist bundle, including how many local-only non-reproducible items would
 * be cleared if the user chooses full replacement.
 */
export function computeGistSyncRestoreDiff(
  currentState: AppState,
  bundle: GistSyncBundle,
): GistSyncRestoreDiff {
  const localCategories = currentState.customCategories ?? [];
  const remoteCategoryIds = new Set(bundle.settings.customCategories.map((c) => c.id));
  const localOnlyCustomCategoryCount = localCategories.filter(
    (c) => !remoteCategoryIds.has(c.id),
  ).length;

  const localSubSet =
    currentState.releaseSubscriptions instanceof Set
      ? currentState.releaseSubscriptions
      : new Set<number>();
  const remoteSubSet = new Set(
    bundle.settings.releaseSubscriptions.filter((id): id is number => typeof id === 'number'),
  );
  let localOnlyReleaseSubscriptionCount = 0;
  for (const id of localSubSet) {
    if (!remoteSubSet.has(id)) localOnlyReleaseSubscriptionCount += 1;
  }

  const localAnnotations = extractAnnotationsModulePayload(currentState.repositories ?? []).items;
  const remoteAnnotationKeys = new Set(
    bundle.annotations.items.map((item) => `${item.id}:${item.full_name.toLowerCase()}`),
  );
  const remoteAnnotationIds = new Set(bundle.annotations.items.map((item) => item.id));
  const localOnlyAnnotatedRepoCount = localAnnotations.filter(
    (item) =>
      !remoteAnnotationKeys.has(`${item.id}:${item.full_name.toLowerCase()}`) &&
      !remoteAnnotationIds.has(item.id),
  ).length;

  const localAi = extractAiAnalysisModulePayload(currentState.repositories ?? []).items;
  const remoteAiKeys = new Set(
    bundle.aiAnalysis.items.map((item) => `${item.id}:${item.full_name.toLowerCase()}`),
  );
  const remoteAiIds = new Set(bundle.aiAnalysis.items.map((item) => item.id));
  const localOnlyAiAnalyzedRepoCount = localAi.filter(
    (item) =>
      !remoteAiKeys.has(`${item.id}:${item.full_name.toLowerCase()}`) && !remoteAiIds.has(item.id),
  ).length;

  return {
    localCustomCategoryCount: localCategories.length,
    remoteCustomCategoryCount: bundle.settings.customCategories.length,
    localOnlyCustomCategoryCount,
    localReleaseSubscriptionCount: localSubSet.size,
    remoteReleaseSubscriptionCount: remoteSubSet.size,
    localOnlyReleaseSubscriptionCount,
    localAnnotatedRepoCount: localAnnotations.length,
    remoteAnnotatedRepoCount: bundle.annotations.items.length,
    localOnlyAnnotatedRepoCount,
    localAiAnalyzedRepoCount: localAi.length,
    remoteAiAnalyzedRepoCount: bundle.aiAnalysis.items.length,
    localOnlyAiAnalyzedRepoCount,
  };
}

function mergeUniqueStrings(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const list of [primary, secondary]) {
    if (!Array.isArray(list)) continue;
    for (const value of list) {
      if (typeof value !== 'string' || !value || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

function mergeItemsById<T extends { id: string | number }>(
  localItems: readonly unknown[] | undefined,
  remoteItems: readonly unknown[] | undefined,
): T[] {
  const merged = new Map<string | number, T>();
  for (const list of [localItems, remoteItems]) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!isRecord(raw) || (typeof raw.id !== 'string' && typeof raw.id !== 'number')) continue;
      if (typeof raw.id === 'string' && !raw.id.trim()) continue;
      merged.set(raw.id, { ...raw } as T);
    }
  }
  return Array.from(merged.values());
}

function mergeReleaseSourceSettings(
  localRaw: AppState['releaseSourceSettings'] | undefined,
  remoteRaw: AppState['releaseSourceSettings'],
): AppState['releaseSourceSettings'] {
  const local: Record<string, unknown> = isRecord(localRaw) ? localRaw : {};
  const remote: Record<string, unknown> = isRecord(remoteRaw) ? remoteRaw : {};
  const localEnabled = Array.isArray(local.enabledSourceIds)
    ? local.enabledSourceIds.filter((id): id is string => typeof id === 'string')
    : [];
  const remoteEnabled = Array.isArray(remote.enabledSourceIds)
    ? remote.enabledSourceIds.filter((id): id is string => typeof id === 'string')
    : [];

  return {
    ...local,
    ...remote,
    enabledSourceIds: mergeUniqueStrings(remoteEnabled, localEnabled),
    watchCustomReleaseRepos: mergeItemsById(
      Array.isArray(local.watchCustomReleaseRepos) ? local.watchCustomReleaseRepos : [],
      Array.isArray(remote.watchCustomReleaseRepos) ? remote.watchCustomReleaseRepos : [],
    ),
    customReleaseRepos: mergeItemsById(
      Array.isArray(local.customReleaseRepos) ? local.customReleaseRepos : [],
      Array.isArray(remote.customReleaseRepos) ? remote.customReleaseRepos : [],
    ),
  } as unknown as AppState['releaseSourceSettings'];
}

function mergeCategoryOverrides(
  local: AppState['defaultCategoryOverrides'] | undefined,
  remote: AppState['defaultCategoryOverrides'],
): AppState['defaultCategoryOverrides'] {
  const merged: AppState['defaultCategoryOverrides'] = { ...(local ?? {}) };
  for (const [categoryId, override] of Object.entries(remote ?? {})) {
    const localOverride = merged[categoryId];
    merged[categoryId] =
      isRecord(localOverride) && isRecord(override) ? { ...localOverride, ...override } : override;
  }
  return merged;
}

/**
 * Merges a validated 3-module Secret Gist sync bundle into a single atomic Zustand state patch.
 * Preserves native GitHub metadata of existing local repositories and never wipes `releases`.
 * For repositories not yet synced locally, creates minimal placeholder entries to be hydrated
 * on the next GitHub stars sync.
 *
 * - `mode: 'merge'`: preserves 100% of local-only annotations, AI analyses, custom categories,
 *   release subscriptions, and configs while deterministically merging overlapping items.
 * - `mode: 'replace'` (default): full replacement of non-reproducible data with remote snapshot.
 */
export function buildGistSyncRestorePatch(
  currentState: AppState,
  bundle: GistSyncBundle,
  options: GistSyncRestoreOptions = {},
): Partial<AppState> {
  const settings = bundle.settings;
  const keepCurrentWebDAV = options.keepCurrentWebDAV ?? true;
  const mode: GistSyncRestoreMode = options.mode ?? 'replace';
  const isMergeMode = mode === 'merge';
  const backupIncludedKeys = settings.includeKeysInBackup === true;
  const patch: Partial<AppState> = {};

  // 1. Settings & Subscriptions
  const remoteReleaseSubscriptions = settings.releaseSubscriptions.filter(
    (id): id is number => typeof id === 'number',
  );
  patch.releaseSubscriptions = isMergeMode
    ? new Set([
        ...(currentState.releaseSubscriptions instanceof Set
          ? currentState.releaseSubscriptions
          : []),
        ...remoteReleaseSubscriptions,
      ])
    : new Set(remoteReleaseSubscriptions);

  if (isRecord(settings.releaseSourceSettings)) {
    patch.releaseSourceSettings = isMergeMode
      ? mergeReleaseSourceSettings(
          currentState.releaseSourceSettings,
          settings.releaseSourceSettings,
        )
      : settings.releaseSourceSettings;
  }

  const remoteReadReleases = settings.readReleases.filter(
    (id): id is number => typeof id === 'number',
  );
  patch.readReleases = isMergeMode
    ? new Set([
        ...(currentState.readReleases instanceof Set ? currentState.readReleases : []),
        ...remoteReadReleases,
      ])
    : new Set(remoteReadReleases);

  const remoteCustomCategories = settings.customCategories
    .filter(
      (item) => isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string',
    )
    .map((item) => ({ ...item, isCustom: true }));
  if (isMergeMode) {
    const mergedCategories = new Map<string, Category>();
    for (const localCat of currentState.customCategories ?? []) {
      mergedCategories.set(localCat.id, { ...localCat, isCustom: true });
    }
    for (const remoteCat of remoteCustomCategories) {
      const existing = mergedCategories.get(remoteCat.id);
      if (existing) {
        mergedCategories.set(remoteCat.id, {
          ...existing,
          ...remoteCat,
          keywords: deduplicateStringArray([
            ...(existing.keywords ?? []),
            ...(remoteCat.keywords ?? []),
          ]),
          isCustom: true,
        });
      } else {
        mergedCategories.set(remoteCat.id, remoteCat);
      }
    }
    patch.customCategories = Array.from(mergedCategories.values());
  } else {
    patch.customCategories = remoteCustomCategories;
  }

  if (Array.isArray(settings.hiddenDefaultCategoryIds)) {
    const remoteHiddenIds = settings.hiddenDefaultCategoryIds.filter(
      (id): id is string => typeof id === 'string',
    );
    patch.hiddenDefaultCategoryIds = isMergeMode
      ? mergeUniqueStrings(remoteHiddenIds, currentState.hiddenDefaultCategoryIds)
      : remoteHiddenIds;
  }
  patch.defaultCategoryOverrides = isMergeMode
    ? mergeCategoryOverrides(
        currentState.defaultCategoryOverrides,
        settings.defaultCategoryOverrides,
      )
    : settings.defaultCategoryOverrides;
  if (Array.isArray(settings.categoryOrder)) {
    const remoteOrder = settings.categoryOrder.filter((id): id is string => typeof id === 'string');
    patch.categoryOrder = isMergeMode
      ? mergeUniqueStrings(remoteOrder, currentState.categoryOrder)
      : remoteOrder;
  }
  if (Array.isArray(settings.assetFilters)) {
    patch.assetFilters = isMergeMode
      ? mergeItemsById<AssetFilter>(currentState.assetFilters, settings.assetFilters)
      : settings.assetFilters;
  }
  if (Array.isArray(settings.subscriptionChannels)) {
    patch.subscriptionChannels = isMergeMode
      ? mergeItemsById<AppState['subscriptionChannels'][number]>(
          currentState.subscriptionChannels,
          settings.subscriptionChannels,
        )
      : settings.subscriptionChannels;
  }
  if (isRecord(settings.searchFilters)) {
    patch.searchFilters = {
      ...currentState.searchFilters,
      ...settings.searchFilters,
    };
  }

  // AI Configs
  if (Array.isArray(settings.aiConfigs)) {
    const currentAiMap = new Map(currentState.aiConfigs.map((c) => [c.id, c]));
    const restoredAiConfigs: AIConfig[] = [];
    const seenAiIds = new Set<string>();
    for (const incoming of settings.aiConfigs) {
      if (!isRecord(incoming) || typeof incoming.id !== 'string' || !incoming.id) continue;
      seenAiIds.add(incoming.id);
      const existing = currentAiMap.get(incoming.id);
      const apiKey =
        backupIncludedKeys && isRealSecret(incoming.apiKey)
          ? incoming.apiKey
          : (existing?.apiKey ?? '');
      restoredAiConfigs.push({ ...incoming, apiKey });
    }
    if (isMergeMode) {
      for (const localConfig of currentState.aiConfigs) {
        if (!seenAiIds.has(localConfig.id)) {
          restoredAiConfigs.push({ ...localConfig });
        }
      }
    }
    const desiredActiveAiId =
      typeof settings.activeAIConfig === 'string' &&
      restoredAiConfigs.some((c) => c.id === settings.activeAIConfig)
        ? settings.activeAIConfig
        : (restoredAiConfigs.find((c) => c.isActive)?.id ?? null);
    patch.aiConfigs = restoredAiConfigs.map((c) => ({
      ...c,
      isActive: c.id === desiredActiveAiId,
    }));
    patch.activeAIConfig = desiredActiveAiId;
  }

  patch.aiCacheSettings = {
    ...currentState.aiCacheSettings,
    ...settings.aiCacheSettings,
  };

  // WebDAV Configs
  if (Array.isArray(settings.webdavConfigs)) {
    const currentWebdavMap = new Map(currentState.webdavConfigs.map((c) => [c.id, c]));
    const currentActiveId = currentState.activeWebDAVConfig;
    const currentActiveConfig = currentActiveId ? currentWebdavMap.get(currentActiveId) : undefined;
    const restoredWebdavConfigs: WebDAVConfig[] = [];
    const seenIds = new Set<string>();

    for (const incoming of settings.webdavConfigs) {
      if (!isRecord(incoming) || typeof incoming.id !== 'string' || !incoming.id) continue;
      seenIds.add(incoming.id);
      if (keepCurrentWebDAV && currentActiveConfig && incoming.id === currentActiveConfig.id) {
        restoredWebdavConfigs.push({ ...currentActiveConfig, isActive: true });
        continue;
      }
      const existing = currentWebdavMap.get(incoming.id);
      const password =
        backupIncludedKeys && isRealSecret(incoming.password)
          ? incoming.password
          : (existing?.password ?? '');
      restoredWebdavConfigs.push({ ...incoming, password, isActive: false });
    }

    if (keepCurrentWebDAV && currentActiveConfig && !seenIds.has(currentActiveConfig.id)) {
      seenIds.add(currentActiveConfig.id);
      restoredWebdavConfigs.unshift({ ...currentActiveConfig, isActive: true });
    }
    if (isMergeMode) {
      for (const localConfig of currentState.webdavConfigs) {
        if (!seenIds.has(localConfig.id)) {
          restoredWebdavConfigs.push({ ...localConfig, isActive: false });
        }
      }
    }

    let nextActiveWebdavId: string | null = null;
    if (keepCurrentWebDAV && currentActiveConfig) {
      nextActiveWebdavId = currentActiveConfig.id;
    } else if (
      typeof settings.activeWebDAVConfig === 'string' &&
      restoredWebdavConfigs.some((c) => c.id === settings.activeWebDAVConfig)
    ) {
      nextActiveWebdavId = settings.activeWebDAVConfig;
    }

    patch.webdavConfigs = restoredWebdavConfigs.map((c) => ({
      ...c,
      isActive: c.id === nextActiveWebdavId,
    }));
    patch.activeWebDAVConfig = nextActiveWebdavId;
  }

  // Proxy, RPC, Route mode, Backend secret
  patch.proxyConfig = {
    ...currentState.proxyConfig,
    ...settings.proxyConfig,
    password:
      backupIncludedKeys && isRealSecret(settings.proxyConfig.password)
        ? settings.proxyConfig.password
        : currentState.proxyConfig.password,
  };
  patch.rpcDownloadConfig = {
    ...currentState.rpcDownloadConfig,
    ...settings.rpcDownloadConfig,
    secret:
      backupIncludedKeys && isRealSecret(settings.rpcDownloadConfig.secret)
        ? settings.rpcDownloadConfig.secret
        : currentState.rpcDownloadConfig.secret,
  };
  if (
    settings.routeMode === 'backend' ||
    settings.routeMode === 'browser' ||
    settings.routeMode === 'auto'
  ) {
    patch.routeMode = settings.routeMode;
  }
  if (backupIncludedKeys && settings.backendApiSecret !== MASKED_SECRET) {
    patch.backendApiSecret =
      typeof settings.backendApiSecret === 'string' ? settings.backendApiSecret : null;
  }

  // UI Preferences
  if (
    settings.themeMode === 'light' ||
    settings.themeMode === 'dark' ||
    settings.themeMode === 'system'
  ) {
    patch.themeMode = settings.themeMode;
  }
  if (typeof settings.themePresetLight === 'string') {
    patch.themePresetLight = settings.themePresetLight;
  }
  if (typeof settings.themePresetDark === 'string') {
    patch.themePresetDark = settings.themePresetDark;
  }
  if (isAppLanguage(settings.language)) {
    patch.language = settings.language;
  }
  if (Array.isArray(settings.headerMenuConfig)) {
    patch.headerMenuConfig = settings.headerMenuConfig;
  }
  if (isRecord(settings.pluginCustomIcons)) {
    patch.pluginCustomIcons = isMergeMode
      ? {
          ...(currentState.pluginCustomIcons ?? {}),
          ...settings.pluginCustomIcons,
        }
      : settings.pluginCustomIcons;
  }
  if (typeof settings.isSidebarCollapsed === 'boolean') {
    patch.isSidebarCollapsed = settings.isSidebarCollapsed;
  }
  if (settings.releaseViewMode === 'timeline' || settings.releaseViewMode === 'repository') {
    patch.releaseViewMode = settings.releaseViewMode;
  }
  patch.releaseSelectedFilters = settings.releaseSelectedFilters.filter(
    (item): item is string => typeof item === 'string',
  );
  patch.releaseSearchQuery = settings.releaseSearchQuery;
  patch.releaseExpandedRepositories = new Set(
    settings.releaseExpandedRepositories.filter((id): id is number => typeof id === 'number'),
  );

  // 2. Merge Annotations & AI Analysis into repositories (preserve native metadata; create placeholders for unknown repos)
  const mergedRepos = currentState.repositories.map((repo) => ({ ...repo }));
  const indexById = new Map<number, number>();
  const indexByFullName = new Map<string, number>();

  mergedRepos.forEach((repo, idx) => {
    indexById.set(repo.id, idx);
    indexByFullName.set(repo.full_name.toLowerCase(), idx);
  });

  const resolveOrCreateIndex = (id: number, fullName: string): number => {
    const byId = indexById.get(id);
    if (byId !== undefined) return byId;
    const byName = indexByFullName.get(fullName.toLowerCase());
    if (byName !== undefined) return byName;
    const placeholder = createPlaceholderRepository(id, fullName);
    const nextIdx = mergedRepos.length;
    mergedRepos.push(placeholder);
    indexById.set(placeholder.id, nextIdx);
    indexByFullName.set(placeholder.full_name.toLowerCase(), nextIdx);
    return nextIdx;
  };

  const remoteAiAnalyzedById = new Map<number, string>();
  const remoteAiAnalyzedByFullName = new Map<string, string>();
  for (const aiItem of bundle.aiAnalysis.items) {
    if (!aiItem.analyzed_at) continue;
    remoteAiAnalyzedById.set(aiItem.id, aiItem.analyzed_at);
    remoteAiAnalyzedByFullName.set(aiItem.full_name.toLowerCase(), aiItem.analyzed_at);
  }

  for (const annotation of bundle.annotations.items) {
    const idx = resolveOrCreateIndex(annotation.id, annotation.full_name);
    mergedRepos[idx] = isMergeMode
      ? mergeAnnotationIntoRepo(
          mergedRepos[idx],
          annotation,
          remoteAiAnalyzedById.get(annotation.id) ??
            remoteAiAnalyzedByFullName.get(annotation.full_name.toLowerCase()),
        )
      : applyAnnotationToRepo(mergedRepos[idx], annotation);
  }
  if (!isMergeMode) {
    const annotationIds = new Set(
      bundle.annotations.items.map((item) => `${item.id}:${item.full_name.toLowerCase()}`),
    );
    for (let idx = 0; idx < mergedRepos.length; idx++) {
      const repo = mergedRepos[idx];
      if (!annotationIds.has(`${repo.id}:${repo.full_name.toLowerCase()}`)) {
        mergedRepos[idx] = applyAnnotationToRepo(repo, {
          id: repo.id,
          full_name: repo.full_name,
        });
      }
    }
  }

  for (const aiItem of bundle.aiAnalysis.items) {
    const idx = resolveOrCreateIndex(aiItem.id, aiItem.full_name);
    mergedRepos[idx] = isMergeMode
      ? mergeAiAnalysisIntoRepo(mergedRepos[idx], aiItem)
      : applyAiAnalysisToRepo(mergedRepos[idx], aiItem);
  }
  if (!isMergeMode) {
    const aiIds = new Set(
      bundle.aiAnalysis.items.map((item) => `${item.id}:${item.full_name.toLowerCase()}`),
    );
    for (let idx = 0; idx < mergedRepos.length; idx++) {
      const repo = mergedRepos[idx];
      if (!aiIds.has(`${repo.id}:${repo.full_name.toLowerCase()}`)) {
        mergedRepos[idx] = applyAiAnalysisToRepo(repo, {
          id: repo.id,
          full_name: repo.full_name,
        });
      }
    }
  }

  patch.repositories = mergedRepos;

  return patch;
}
