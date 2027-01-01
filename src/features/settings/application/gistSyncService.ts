import type {
  AppState,
  Gist,
  GistSyncConfig,
  GistSyncModuleKey,
  GistSyncModuleMeta,
} from '../../../types';
import {
  buildGistSyncBundle,
  buildManifestReadme,
  computeModuleContentHash,
  decodeModuleFiles,
  encodeModuleFiles,
  GIST_SYNC_MANIFEST_DESCRIPTION,
  GIST_SYNC_MANIFEST_FILE,
  GIST_SYNC_MANIFEST_README_FILE,
  GIST_SYNC_MODULE_DESCRIPTIONS,
  GIST_SYNC_MODULE_KEYS,
  GIST_SYNC_SCHEMA_VERSION,
  GistSyncCodecError,
  getModuleItemCount,
  summarizeGistSyncBundle,
  validateManifestPayload,
  type EncodeModuleOptions,
  type GistSyncBundle,
  type GistSyncBundleSummary,
  type GistSyncManifest,
  type GistSyncManifestModuleEntry,
} from './gistSyncSchema';

export interface GistSyncFileWriteInput {
  filename: string;
  content: string;
  previousFilename?: string;
  deleted?: boolean;
}

export interface GistSyncScopeCheckResult {
  status: 'granted' | 'missing' | 'unknown';
  scopes: string[] | null;
}

/**
 * Dependency-inverted subset of GitHubApiService used by Secret Gist sync.
 * Keeps the application layer decoupled from `src/services/githubApi.ts`.
 */
export interface GistSyncApiClient {
  checkGistScope?(signal?: AbortSignal): Promise<GistSyncScopeCheckResult>;
  getGist(gistId: string, existing?: Gist, signal?: AbortSignal): Promise<Gist>;
  getGistFileRaw(rawUrl: string, signal?: AbortSignal): Promise<string>;
  createGist(input: {
    description: string;
    public: boolean;
    files: Array<{ filename: string; content: string }>;
  }): Promise<Gist>;
  updateGist(
    gistId: string,
    input: {
      description?: string;
      files?: GistSyncFileWriteInput[];
    },
    existing?: Gist,
  ): Promise<Gist>;
}

export type GistSyncErrorCode =
  | 'invalid_gist_id'
  | 'missing_gist_scope'
  | 'not_found'
  | 'not_owner'
  | 'not_secret'
  | 'invalid_manifest'
  | 'corrupted_module'
  | 'missing_shard'
  | 'passphrase_required'
  | 'decryption_failed'
  | 'crypto_unavailable'
  | 'pull_required'
  | 'conflict'
  | 'unknown';

export class GistSyncError extends Error {
  readonly code: GistSyncErrorCode;
  readonly isEncryptionDowngrade?: boolean;

  constructor(
    code: GistSyncErrorCode,
    message: string,
    meta?: { isEncryptionDowngrade?: boolean },
  ) {
    super(message);
    this.name = 'GistSyncError';
    this.code = code;
    this.isEncryptionDowngrade = meta?.isEncryptionDowngrade;
  }
}

export interface GistSyncPushResult {
  config: GistSyncConfig;
  updatedModules: GistSyncModuleKey[];
  skippedModules: GistSyncModuleKey[];
  manifestUpdated: boolean;
}

export interface RemoteGistManifestMetadata {
  manifest: GistSyncManifest;
  manifestUpdatedAt: string;
  anyEncrypted: boolean;
}

export interface RemoteGistSyncInspection {
  manifest: GistSyncManifest;
  manifestUpdatedAt: string;
  bundle: GistSyncBundle;
  summary: GistSyncBundleSummary;
  nextConfig: GistSyncConfig;
}

export function normalizeGistIdInput(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Support pasting full gist.github.com URLs as well as raw hex Gist IDs
  const urlMatch = trimmed.match(
    /gist\.github\.com\/(?:[^/\s]+\/)?([a-fA-F0-9]{10,64})(?:[/?#]|$)/,
  );
  if (urlMatch) {
    return urlMatch[1];
  }

  if (/^[a-fA-F0-9]{10,64}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

export type GistSyncApiOperation = 'create' | 'list' | 'read' | 'update' | 'check';

export interface ClassifyGistApiErrorContext {
  operation?: GistSyncApiOperation;
}

interface GitHubLikeApiError {
  name?: unknown;
  message?: unknown;
  status?: unknown;
  statusCode?: unknown;
  githubMessage?: unknown;
  oauthScopes?: unknown;
  acceptedOAuthScopes?: unknown;
  endpoint?: unknown;
  method?: unknown;
}

function normalizeScopeList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function extractStatusCode(err: GitHubLikeApiError | null, message: string): number | null {
  if (typeof err?.status === 'number' && Number.isFinite(err.status)) {
    return err.status;
  }
  if (typeof err?.statusCode === 'number' && Number.isFinite(err.statusCode)) {
    return err.statusCode;
  }
  const match = message.match(/\b(401|403|404|429)\b/);
  return match ? Number(match[1]) : null;
}

function normalizeEndpointPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.split('?')[0];
}

export function classifyGistApiError(
  error: unknown,
  context?: ClassifyGistApiErrorContext,
): GistSyncError {
  if (error instanceof GistSyncError) return error;
  if (error instanceof GistSyncCodecError) {
    switch (error.code) {
      case 'missing_shard':
        return new GistSyncError('missing_shard', error.message);
      case 'passphrase_required':
        return new GistSyncError('passphrase_required', error.message);
      case 'decryption_failed':
        return new GistSyncError('decryption_failed', error.message);
      case 'crypto_unavailable':
        return new GistSyncError('crypto_unavailable', error.message);
      default:
        return new GistSyncError('corrupted_module', error.message);
    }
  }

  const errObj = typeof error === 'object' && error !== null ? (error as GitHubLikeApiError) : null;
  const name = typeof errObj?.name === 'string' ? errObj.name : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  const githubMessage = typeof errObj?.githubMessage === 'string' ? errObj.githubMessage : '';
  const combinedLower = `${message} ${githubMessage}`.toLowerCase();

  const status = extractStatusCode(errObj, message);
  // Preserve rate-limit errors instead of misclassifying HTTP 403 quota exhaustion as missing gist scope.
  const isRateLimit =
    status === 429 ||
    /rate[\s_-]*limit|secondary rate limit|abuse detection|too many requests/i.test(combinedLower);
  if (isRateLimit) {
    return new GistSyncError(
      'unknown',
      githubMessage || message || 'GitHub API rate limit exceeded',
    );
  }

  const oauthScopes = normalizeScopeList(errObj?.oauthScopes);
  const acceptedOAuthScopes = normalizeScopeList(errObj?.acceptedOAuthScopes);
  const method = typeof errObj?.method === 'string' ? errObj.method.trim().toUpperCase() : null;
  const endpoint = normalizeEndpointPath(errObj?.endpoint);
  const operation = context?.operation;

  const explicitlyMissingGistScope = oauthScopes !== null && !oauthScopes.includes('gist');

  if (
    name === 'GitHubTokenPermissionError' ||
    status === 403 ||
    combinedLower.includes('resource not accessible') ||
    combinedLower.includes('forbidden') ||
    combinedLower.includes('missing gist') ||
    combinedLower.includes('gist scope') ||
    (explicitlyMissingGistScope &&
      (status === 404 ||
        combinedLower.includes('not found') ||
        (status === null && Boolean(acceptedOAuthScopes?.includes('gist')))))
  ) {
    return new GistSyncError('missing_gist_scope', message || githubMessage);
  }

  const isNotFound =
    status === 404 || combinedLower.includes('not found') || message.includes('未找到');

  if (isNotFound) {
    const isGistEndpoint =
      endpoint === null || endpoint === '/gists' || endpoint.startsWith('/gists/');
    if (!isGistEndpoint) {
      return new GistSyncError('unknown', githubMessage || message);
    }

    // Classic PATs without the `gist` scope (and some Fine-grained PATs) receive 404 on
    // collection-level endpoints like `POST /gists` or `GET /gists`, which can never mean
    // a specific Secret Gist ID does not exist.
    const isGistCollectionEndpoint = endpoint === '/gists' || endpoint === '/gists/starred';
    const isCreateOperation =
      operation === 'create' && (endpoint === null || endpoint === '/gists');
    const isListOperation =
      (operation === 'list' || operation === 'check') &&
      (endpoint === null || isGistCollectionEndpoint);
    const isCollectionRequest =
      isGistCollectionEndpoint && (method === 'POST' || method === 'GET' || !method);

    if (isCreateOperation || isListOperation || isCollectionRequest) {
      return new GistSyncError('missing_gist_scope', message || githubMessage);
    }

    return new GistSyncError('not_found', message || githubMessage);
  }

  if (combinedLower.includes('scope')) {
    return new GistSyncError('missing_gist_scope', message || githubMessage);
  }

  return new GistSyncError('unknown', message || 'Unknown Gist sync error');
}

async function ensureGistScope(client: GistSyncApiClient, signal?: AbortSignal): Promise<void> {
  if (!client.checkGistScope) return;
  const result = await client.checkGistScope(signal);
  if (result.status === 'missing') {
    throw new GistSyncError(
      'missing_gist_scope',
      'GitHub Personal Access Token is missing the required gist scope',
    );
  }
}

function assertSecretOwnedGist(gist: Gist, expectedOwnerLogin: string, label: string): void {
  const actualOwner = gist.owner?.login?.trim() ?? '';
  const expectedOwner = expectedOwnerLogin.trim();
  if (!expectedOwner) {
    throw new GistSyncError('not_owner', `${label} has no authenticated owner`);
  }
  if (!actualOwner || actualOwner.toLowerCase() !== expectedOwner.toLowerCase()) {
    throw new GistSyncError(
      'not_owner',
      `${label} belongs to "@${actualOwner || 'unknown'}", expected "@${expectedOwnerLogin}"`,
    );
  }
  if (gist.public !== false) {
    throw new GistSyncError(
      'not_secret',
      `${label} (${gist.id}) is public. Only private Secret Gists are allowed for cloud sync.`,
    );
  }
}

async function readGistFileContent(
  client: GistSyncApiClient,
  gist: Gist,
  filename: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const file = gist.files?.[filename];
  if (!file) return null;
  if (file.truncated) {
    if (!file.raw_url) {
      throw new GistSyncError(
        'corrupted_module',
        `Truncated Gist file "${filename}" is missing raw_url`,
      );
    }
    return client.getGistFileRaw(file.raw_url, signal);
  }
  if (typeof file.content === 'string') {
    return file.content;
  }
  if (file.raw_url) {
    return client.getGistFileRaw(file.raw_url, signal);
  }
  return null;
}

async function readAndValidateManifest(
  client: GistSyncApiClient,
  manifestGist: Gist,
  ownerLogin: string,
  signal?: AbortSignal,
): Promise<GistSyncManifest> {
  assertSecretOwnedGist(manifestGist, ownerLogin, 'Manifest Gist');
  const rawContent = await readGistFileContent(
    client,
    manifestGist,
    GIST_SYNC_MANIFEST_FILE,
    signal,
  );
  if (!rawContent || !rawContent.trim()) {
    throw new GistSyncError(
      'invalid_manifest',
      `Manifest Gist does not contain "${GIST_SYNC_MANIFEST_FILE}"`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent) as unknown;
  } catch {
    throw new GistSyncError('invalid_manifest', 'Manifest JSON is malformed');
  }
  const manifest = validateManifestPayload(parsed);
  if (!manifest) {
    throw new GistSyncError('invalid_manifest', 'Manifest structure is invalid');
  }
  if (manifest.ownerLogin.toLowerCase() !== ownerLogin.trim().toLowerCase()) {
    throw new GistSyncError(
      'not_owner',
      `Manifest owner "@${manifest.ownerLogin}" does not match current account "@${ownerLogin}"`,
    );
  }
  return manifest;
}

function buildUpdateFileOperations(
  existingGist: Gist,
  nextFiles: Record<string, string>,
): GistSyncFileWriteInput[] {
  const operations: GistSyncFileWriteInput[] = [];
  const nextNames = new Set(Object.keys(nextFiles));

  for (const [filename, content] of Object.entries(nextFiles)) {
    operations.push({ filename, content });
  }

  // Delete obsolete files (e.g. shrunk shards or previous encoding filenames)
  for (const existingFilename of Object.keys(existingGist.files ?? {})) {
    if (!nextNames.has(existingFilename)) {
      operations.push({
        filename: existingFilename,
        previousFilename: existingFilename,
        content: '',
        deleted: true,
      });
    }
  }

  return operations;
}

function manifestToConfig(
  manifestGistId: string,
  manifestUpdatedAt: string,
  manifest: GistSyncManifest,
  options: {
    requiresInitialPull: boolean;
    encryptionEnabled: boolean;
    lastSyncedAt: string | null;
  },
): GistSyncConfig {
  const modules = {} as Record<GistSyncModuleKey, GistSyncModuleMeta>;
  for (const key of GIST_SYNC_MODULE_KEYS) {
    const entry = manifest.modules[key];
    modules[key] = {
      gistId: entry.gistId,
      hash: entry.hash,
      updatedAt: entry.updatedAt,
      lastSyncedAt: options.lastSyncedAt ?? entry.updatedAt,
      fileNames: [...entry.files],
      encrypted: entry.encrypted,
      compressed: entry.compressed,
      itemCount: entry.itemCount,
    };
  }

  return {
    manifestGistId,
    ownerLogin: manifest.ownerLogin,
    requiresInitialPull: options.requiresInitialPull,
    encryptionEnabled: options.encryptionEnabled,
    lastSyncedAt: options.lastSyncedAt,
    lastManifestUpdatedAt: manifestUpdatedAt,
    modules,
  };
}

/**
 * Bootstraps a brand-new 1+3 Secret Gist set for the current GitHub account
 * and uploads the initial non-reproducible workspace snapshot.
 */
export async function bootstrapGistSync(
  client: GistSyncApiClient,
  state: AppState,
  ownerLogin: string,
  options: EncodeModuleOptions & { nowIso?: string } = {},
): Promise<GistSyncConfig> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const bundle = buildGistSyncBundle(state, nowIso);
  const manifestModules = {} as Record<GistSyncModuleKey, GistSyncManifestModuleEntry>;

  try {
    await ensureGistScope(client);

    for (const key of GIST_SYNC_MODULE_KEYS) {
      const payload = bundle[key];
      const hash = await computeModuleContentHash(payload);
      const encoded = await encodeModuleFiles(key, payload, options);
      const created = await client.createGist({
        description: GIST_SYNC_MODULE_DESCRIPTIONS[key],
        public: false,
        files: encoded.fileNames.map((filename) => ({
          filename,
          content: encoded.files[filename],
        })),
      });

      manifestModules[key] = {
        gistId: created.id,
        hash,
        updatedAt: created.updated_at || nowIso,
        encoding: encoded.encoding,
        compressed: encoded.compressed,
        encrypted: encoded.encrypted,
        files: encoded.fileNames,
        itemCount: getModuleItemCount(key, payload),
        byteLength: encoded.byteLength,
      };
    }

    const manifest: GistSyncManifest = {
      schemaVersion: GIST_SYNC_SCHEMA_VERSION,
      app: 'github-stars-manager',
      ownerLogin,
      updatedAt: nowIso,
      modules: manifestModules,
    };

    const readme = buildManifestReadme(manifest);
    const createdManifest = await client.createGist({
      description: GIST_SYNC_MANIFEST_DESCRIPTION,
      public: false,
      files: [
        { filename: GIST_SYNC_MANIFEST_README_FILE, content: readme },
        { filename: GIST_SYNC_MANIFEST_FILE, content: JSON.stringify(manifest, null, 2) },
      ],
    });

    return manifestToConfig(createdManifest.id, createdManifest.updated_at || nowIso, manifest, {
      requiresInitialPull: false,
      encryptionEnabled: Boolean(options.passphrase?.trim()),
      lastSyncedAt: nowIso,
    });
  } catch (error) {
    throw classifyGistApiError(error, { operation: 'create' });
  }
}

/**
 * Verifies an existing Manifest Secret Gist and all 3 linked module Secret Gists
 * belong to the signed-in GitHub user and are strictly private.
 * Returns a bound config with `requiresInitialPull: true` to prevent accidental overwrites.
 */
export async function bindExistingManifestGist(
  client: GistSyncApiClient,
  rawGistIdInput: string,
  ownerLogin: string,
  signal?: AbortSignal,
): Promise<GistSyncConfig> {
  const manifestGistId = normalizeGistIdInput(rawGistIdInput);
  if (!manifestGistId) {
    throw new GistSyncError('invalid_gist_id', 'Invalid Secret Gist ID or URL');
  }

  try {
    await ensureGistScope(client, signal);

    const manifestGist = await client.getGist(manifestGistId, undefined, signal);
    const manifest = await readAndValidateManifest(client, manifestGist, ownerLogin, signal);

    for (const key of GIST_SYNC_MODULE_KEYS) {
      const moduleEntry = manifest.modules[key];
      const moduleGist = await client.getGist(moduleEntry.gistId, undefined, signal);
      assertSecretOwnedGist(moduleGist, ownerLogin, `Module "${key}" Gist`);
    }

    const anyEncrypted = GIST_SYNC_MODULE_KEYS.some((key) => manifest.modules[key].encrypted);

    return manifestToConfig(
      manifestGist.id,
      manifestGist.updated_at || manifest.updatedAt,
      manifest,
      {
        requiresInitialPull: true,
        encryptionEnabled: anyEncrypted,
        lastSyncedAt: null,
      },
    );
  } catch (error) {
    throw classifyGistApiError(error, { operation: 'read' });
  }
}

/**
 * Incrementally pushes only changed modules in-place (PATCH) to their bound Secret Gists,
 * deleting obsolete shard/format files and updating the Manifest Gist.
 */
export async function pushGistSync(
  client: GistSyncApiClient,
  state: AppState,
  config: GistSyncConfig,
  ownerLogin: string,
  options: EncodeModuleOptions & { nowIso?: string; forceOverwrite?: boolean } = {},
): Promise<GistSyncPushResult> {
  if (!config.manifestGistId) {
    throw new GistSyncError('invalid_gist_id', 'No bound Manifest Secret Gist');
  }
  if (config.requiresInitialPull) {
    throw new GistSyncError(
      'pull_required',
      'Initial pull is required before pushing to a newly bound Secret Gist',
    );
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const passphrase = options.passphrase?.trim() ?? '';
  const wantEncrypted = Boolean(passphrase);

  let currentOperation: GistSyncApiOperation = 'read';
  try {
    const remoteManifestGist = await client.getGist(config.manifestGistId);
    const remoteManifest = await readAndValidateManifest(client, remoteManifestGist, ownerLogin);

    const remoteUpdatedAt = remoteManifestGist.updated_at || remoteManifest.updatedAt;
    if (
      !options.forceOverwrite &&
      config.lastManifestUpdatedAt &&
      remoteUpdatedAt &&
      remoteUpdatedAt !== config.lastManifestUpdatedAt
    ) {
      throw new GistSyncError(
        'conflict',
        `Remote Manifest was updated at ${remoteUpdatedAt} (local cursor: ${config.lastManifestUpdatedAt}). Pull first to avoid overwriting remote changes.`,
      );
    }

    const remoteAnyEncrypted = GIST_SYNC_MODULE_KEYS.some(
      (key) => remoteManifest.modules[key].encrypted,
    );
    if (
      (remoteAnyEncrypted || config.encryptionEnabled) &&
      !wantEncrypted &&
      !options.allowEncryptionDowngrade
    ) {
      throw new GistSyncError(
        'passphrase_required',
        'Encrypted sync cannot downgrade to plaintext without explicit confirmation',
        { isEncryptionDowngrade: true },
      );
    }

    const bundle = buildGistSyncBundle(state, nowIso);
    const updatedModules: GistSyncModuleKey[] = [];
    const skippedModules: GistSyncModuleKey[] = [];
    const nextManifestModules: Record<GistSyncModuleKey, GistSyncManifestModuleEntry> = {
      settings: { ...remoteManifest.modules.settings },
      annotations: { ...remoteManifest.modules.annotations },
      aiAnalysis: { ...remoteManifest.modules.aiAnalysis },
    };

    for (const key of GIST_SYNC_MODULE_KEYS) {
      const payload = bundle[key];
      const nextHash = await computeModuleContentHash(payload);
      const remoteEntry = remoteManifest.modules[key];
      const localMeta = config.modules[key];

      const hashUnchanged =
        remoteEntry.hash === nextHash && (localMeta.hash === null || localMeta.hash === nextHash);
      const encryptionUnchanged = remoteEntry.encrypted === wantEncrypted;

      if (hashUnchanged && encryptionUnchanged) {
        skippedModules.push(key);
        continue;
      }

      const existingModuleGist = await client.getGist(remoteEntry.gistId);
      assertSecretOwnedGist(existingModuleGist, ownerLogin, `Module "${key}" Gist`);
      if (
        !options.forceOverwrite &&
        remoteEntry.updatedAt &&
        existingModuleGist.updated_at &&
        existingModuleGist.updated_at !== remoteEntry.updatedAt
      ) {
        throw new GistSyncError(
          'conflict',
          `Module "${key}" Gist was updated at ${existingModuleGist.updated_at} (manifest recorded ${remoteEntry.updatedAt}). Pull first to avoid overwriting remote changes.`,
        );
      }

      const encoded = await encodeModuleFiles(key, payload, options);
      const fileOps = buildUpdateFileOperations(existingModuleGist, encoded.files);
      currentOperation = 'update';
      const updatedGist = await client.updateGist(
        remoteEntry.gistId,
        {
          description: GIST_SYNC_MODULE_DESCRIPTIONS[key],
          files: fileOps,
        },
        existingModuleGist,
      );
      currentOperation = 'read';

      nextManifestModules[key] = {
        gistId: remoteEntry.gistId,
        hash: nextHash,
        updatedAt: updatedGist.updated_at || nowIso,
        encoding: encoded.encoding,
        compressed: encoded.compressed,
        encrypted: encoded.encrypted,
        files: encoded.fileNames,
        itemCount: getModuleItemCount(key, payload),
        byteLength: encoded.byteLength,
      };
      updatedModules.push(key);
    }

    let manifestUpdated = false;
    let finalManifestUpdatedAt = remoteUpdatedAt;
    const nextManifest: GistSyncManifest = {
      schemaVersion: GIST_SYNC_SCHEMA_VERSION,
      app: 'github-stars-manager',
      ownerLogin,
      updatedAt: updatedModules.length > 0 ? nowIso : remoteManifest.updatedAt,
      modules: nextManifestModules,
    };

    if (updatedModules.length > 0) {
      const nextManifestFiles: Record<string, string> = {
        [GIST_SYNC_MANIFEST_README_FILE]: buildManifestReadme(nextManifest),
        [GIST_SYNC_MANIFEST_FILE]: JSON.stringify(nextManifest, null, 2),
      };
      const manifestOps = buildUpdateFileOperations(remoteManifestGist, nextManifestFiles);
      currentOperation = 'update';
      const updatedManifestGist = await client.updateGist(
        config.manifestGistId,
        {
          description: GIST_SYNC_MANIFEST_DESCRIPTION,
          files: manifestOps,
        },
        remoteManifestGist,
      );
      currentOperation = 'read';
      finalManifestUpdatedAt = updatedManifestGist.updated_at || nowIso;
      manifestUpdated = true;
    }

    const nextConfig = manifestToConfig(
      config.manifestGistId,
      finalManifestUpdatedAt,
      nextManifest,
      {
        requiresInitialPull: false,
        encryptionEnabled: wantEncrypted,
        lastSyncedAt: nowIso,
      },
    );

    return {
      config: nextConfig,
      updatedModules,
      skippedModules,
      manifestUpdated,
    };
  } catch (error) {
    throw classifyGistApiError(error, { operation: currentOperation });
  }
}

/**
 * Reads only the bound Manifest Secret Gist metadata (timestamps, module item counts,
 * and encryption flags) without decrypting module payloads.
 */
export async function inspectRemoteGistManifest(
  client: GistSyncApiClient,
  config: GistSyncConfig,
  ownerLogin: string,
  signal?: AbortSignal,
): Promise<RemoteGistManifestMetadata> {
  if (!config.manifestGistId) {
    throw new GistSyncError('invalid_gist_id', 'No bound Manifest Secret Gist');
  }

  try {
    const manifestGist = await client.getGist(config.manifestGistId, undefined, signal);
    const manifest = await readAndValidateManifest(client, manifestGist, ownerLogin, signal);
    const manifestUpdatedAt = manifestGist.updated_at || manifest.updatedAt;
    const anyEncrypted = GIST_SYNC_MODULE_KEYS.some((key) => manifest.modules[key].encrypted);
    return {
      manifest,
      manifestUpdatedAt,
      anyEncrypted,
    };
  } catch (error) {
    throw classifyGistApiError(error, { operation: 'read' });
  }
}

/**
 * Downloads, verifies, and decodes all 3 module Secret Gists referenced by the bound Manifest.
 * Automatically falls back to `getGistFileRaw` when any file has `truncated: true`.
 * Atomic: throws on any validation, ownership, privacy, shard, or decryption error without
 * mutating local state.
 */
export async function inspectRemoteGistSync(
  client: GistSyncApiClient,
  config: GistSyncConfig,
  ownerLogin: string,
  options: { passphrase?: string; signal?: AbortSignal; nowIso?: string } = {},
): Promise<RemoteGistSyncInspection> {
  if (!config.manifestGistId) {
    throw new GistSyncError('invalid_gist_id', 'No bound Manifest Secret Gist');
  }

  const nowIso = options.nowIso ?? new Date().toISOString();

  try {
    const manifestGist = await client.getGist(config.manifestGistId, undefined, options.signal);
    const manifest = await readAndValidateManifest(
      client,
      manifestGist,
      ownerLogin,
      options.signal,
    );

    const decodedModules: Partial<GistSyncBundle> = {};

    for (const key of GIST_SYNC_MODULE_KEYS) {
      const entry = manifest.modules[key];
      const moduleGist = await client.getGist(entry.gistId, undefined, options.signal);
      assertSecretOwnedGist(moduleGist, ownerLogin, `Module "${key}" Gist`);

      const fileContents: Record<string, string> = {};
      for (const filename of entry.files) {
        const content = await readGistFileContent(client, moduleGist, filename, options.signal);
        if (content === null) {
          throw new GistSyncError(
            'missing_shard',
            `Expected file "${filename}" is missing in module "${key}" Gist`,
          );
        }
        fileContents[filename] = content;
      }

      const decoded = await decodeModuleFiles(key, fileContents, entry.files, {
        passphrase: options.passphrase,
      });
      const expectsFallbackHash = entry.hash.startsWith('fnv-');
      const canVerifySha256 = typeof globalThis.crypto?.subtle?.digest === 'function';
      if (expectsFallbackHash || canVerifySha256) {
        const decodedHash = await computeModuleContentHash(decoded, {
          forceFallback: expectsFallbackHash,
        });
        if (decodedHash !== entry.hash) {
          throw new GistSyncError(
            'corrupted_module',
            `Module "${key}" content hash mismatch (expected ${entry.hash}, got ${decodedHash})`,
          );
        }
      }
      // shortcut: insecure LAN pages may lack WebCrypto and cannot verify SHA-256 writes from another client.

      if (key === 'settings') {
        decodedModules.settings = decoded as GistSyncBundle['settings'];
      } else if (key === 'annotations') {
        decodedModules.annotations = decoded as GistSyncBundle['annotations'];
      } else {
        decodedModules.aiAnalysis = decoded as GistSyncBundle['aiAnalysis'];
      }
    }

    const bundle = decodedModules as GistSyncBundle;
    const summary = summarizeGistSyncBundle(bundle);
    const manifestUpdatedAt = manifestGist.updated_at || manifest.updatedAt;
    const anyEncrypted = GIST_SYNC_MODULE_KEYS.some((key) => manifest.modules[key].encrypted);

    const nextConfig = manifestToConfig(config.manifestGistId, manifestUpdatedAt, manifest, {
      requiresInitialPull: false,
      encryptionEnabled: anyEncrypted,
      lastSyncedAt: nowIso,
    });

    return {
      manifest,
      manifestUpdatedAt,
      bundle,
      summary,
      nextConfig,
    };
  } catch (error) {
    throw classifyGistApiError(error, { operation: 'read' });
  }
}
