import { Router, type Response } from 'express';
import { getDb } from '../db/connection.js';
import { encrypt, decrypt, maskSecret } from '../services/crypto.js';
import { config } from '../config.js';
import { logger } from '../services/logger.js';
import {
  bumpSyncRevisions,
  checkSliceNotModified,
  runInTransaction,
  type SyncSlice,
} from '../services/syncRevisions.js';

const router = Router();
const DECRYPTED_CACHE_CONTROL = 'no-store, no-cache, must-revalidate';

/**
 * Sends a decrypted config JSON response without triggering Express's default
 * ETag generation or 304 freshness handling, while preserving Vary headers.
 */
function sendNoStoreJson(res: Response, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.vary('X-GSM-Profile');
  res.vary('Authorization');
  res.setHeader('Cache-Control', DECRYPTED_CACHE_CONTROL);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.removeHeader('ETag');
  res.status(200);
  res.end(payload);
}

type SecretStatus = 'ok' | 'empty' | 'decrypt_failed';
type SecretKind = 'AI API key' | 'WebDAV password' | 'GitHub token';

// 控制字符或 Latin-1 以外的码位会被 undici 拒绝，直接拒绝存储
function sanitizeUserAgent(value: unknown): string | null {
  return typeof value === 'string' && !/[^\u0020-\u007e\u00a0-\u00ff]/.test(value) ? value : null;
}

function getMaskedSecretResult(params: {
  encryptedValue: unknown;
  encryptionKey: string;
  kind: SecretKind;
  configId?: unknown;
  configName?: unknown;
}): { decryptedValue: string; status: SecretStatus } {
  const { encryptedValue, encryptionKey, kind, configId, configName } = params;

  if (!encryptedValue || typeof encryptedValue !== 'string') {
    return { decryptedValue: '', status: 'empty' };
  }

  try {
    return {
      decryptedValue: decrypt(encryptedValue, encryptionKey),
      status: 'ok',
    };
  } catch {
    logger.warn('configs.decrypt', 'Failed to decrypt stored secret', {
      kind,
      configId,
      configName,
    });
    return { decryptedValue: '', status: 'decrypt_failed' };
  }
}

// ── Helpers ──

/**
 * 为加密配置表注册 GET 查询与 bulk sync 路由
 * 消除 AI configs 和 embedding configs 之间的重复代码
 */
function registerEncryptedConfigRoutes(opts: {
  router: ReturnType<typeof Router>;
  basePath: string; // e.g. '/api/configs/ai'
  table: string; // e.g. 'ai_configs'
  sliceName: SyncSlice; // e.g. 'ai'
  secretColumn: string; // e.g. 'api_key_encrypted'
  secretKind: SecretKind;
  label: string; // e.g. 'AI config' (for error messages)
  logPrefix: string; // e.g. 'configs.ai'
  getLogPrefix: string; // e.g. 'configs.getAI'
  fetchErrorMessage: string;
  fetchErrorCode: string;
  mapRow: (
    row: Record<string, unknown>,
    secret: { value: string; status: SecretStatus },
  ) => Record<string, unknown>;
  insertSql: string; // full INSERT statement with ? placeholders
  /** Extract ordered bind params from a config body item for INSERT */
  insertParams: (c: Record<string, unknown>, encryptedKey: string) => unknown[];
  /** If false, configs without a secret are allowed (e.g. Ollama). Default true. */
  requiresSecret?: boolean;
}): void {
  const {
    router,
    basePath,
    table,
    sliceName,
    secretColumn,
    secretKind,
    label,
    logPrefix,
    getLogPrefix,
    fetchErrorMessage,
    fetchErrorCode,
    mapRow,
    insertSql,
    insertParams,
    requiresSecret = true,
  } = opts;

  // GET / — list configs (masked by default, decrypted when ?decrypt=true)
  router.get(basePath, (req, res) => {
    try {
      const db = getDb();
      const shouldDecrypt = req.query.decrypt === 'true';
      if (!shouldDecrypt && checkSliceNotModified(req, res, db, sliceName, 'd=0')) {
        return;
      }
      const rows = db.prepare(`SELECT * FROM ${table} ORDER BY id ASC`).all() as Record<
        string,
        unknown
      >[];
      const configs = rows.map((row) => {
        const { decryptedValue, status } = getMaskedSecretResult({
          encryptedValue: row[secretColumn],
          encryptionKey: config.encryptionKey,
          kind: secretKind,
          configId: row.id,
          configName: row.name,
        });
        return mapRow(row, {
          value: shouldDecrypt ? decryptedValue : maskSecret(decryptedValue),
          status,
        });
      });
      if (shouldDecrypt) {
        sendNoStoreJson(res, configs);
        return;
      }
      res.json(configs);
    } catch (err) {
      logger.errorFromError(getLogPrefix, `GET ${basePath} error`, err);
      res.status(500).json({ error: fetchErrorMessage, code: fetchErrorCode });
    }
  });

  // PUT /bulk — replace all configs (for sync)
  router.put(`${basePath}/bulk`, (req, res) => {
    const syncResult = {
      inserted: 0,
      skipped: [] as Array<{ id: string; name: string; reason: string }>,
    };

    try {
      const db = getDb();
      const configs = req.body.configs as Array<Record<string, unknown>>;

      if (!Array.isArray(configs)) {
        res.status(400).json({ error: 'configs array required', code: 'INVALID_REQUEST' });
        return;
      }

      const bulkSync = db.transaction(() => {
        const existingKeys = new Map<string, string>();
        const existingRows = db.prepare(`SELECT id, ${secretColumn} FROM ${table}`).all() as Array<{
          id: string;
          [key: string]: string;
        }>;
        for (const row of existingRows) {
          if (row[secretColumn]) existingKeys.set(String(row.id), row[secretColumn]);
        }

        const deleteResult = db.prepare(`DELETE FROM ${table}`).run();
        const stmt = db.prepare(insertSql);

        for (const c of configs) {
          let encryptedKey: string;
          const rawKey = c.apiKey ?? c.password;
          if (rawKey && typeof rawKey === 'string' && !rawKey.startsWith('***')) {
            try {
              encryptedKey = encrypt(String(rawKey), config.encryptionKey);
            } catch (encErr) {
              logger.errorFromError(
                `${logPrefix}.encrypt`,
                `Failed to encrypt secret for ${label}`,
                encErr,
                { configId: c.id, configName: c.name },
              );
              encryptedKey = existingKeys.get(String(c.id)) ?? '';
              if (!encryptedKey) {
                syncResult.skipped.push({
                  id: String(c.id),
                  name: String(c.name ?? ''),
                  reason: 'encrypt_failed',
                });
                continue;
              }
            }
          } else if (rawKey === '') {
            // Explicit empty string = user wants to clear the secret
            encryptedKey = '';
          } else {
            // Omitted or masked = reuse existing
            encryptedKey = existingKeys.get(String(c.id)) ?? '';
          }

          if (!encryptedKey && requiresSecret) {
            syncResult.skipped.push({
              id: String(c.id),
              name: String(c.name ?? ''),
              reason:
                typeof rawKey === 'string' && rawKey.startsWith('***')
                  ? 'Secret is masked and no existing key found'
                  : 'Secret is empty',
            });
            continue;
          }

          stmt.run(...insertParams(c, encryptedKey));
          syncResult.inserted++;
        }

        // Rollback if any config was skipped (prevents partial replacement)
        if (syncResult.skipped.length > 0) {
          throw new Error('SOME_CONFIGS_SKIPPED');
        }

        if (deleteResult.changes > 0 || syncResult.inserted > 0) {
          bumpSyncRevisions(db, sliceName);
        }
      });

      bulkSync();
      res.json({ synced: syncResult.inserted, skipped: 0, errors: [] });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.errorFromError(`${logPrefix}.bulk`, `PUT ${basePath}/bulk error`, err);
      if (errMsg === 'SOME_CONFIGS_SKIPPED') {
        res.status(422).json({
          error: `Some ${label} configs were skipped — check the errors field for per-config reasons`,
          code: `SYNC_${logPrefix.toUpperCase().replace(/\./g, '_')}_PARTIAL_SKIP`,
          synced: 0,
          skipped: syncResult.skipped.length,
          errors: syncResult.skipped,
        });
      } else {
        res.status(500).json({
          error: `Failed to sync ${label} configs`,
          code: `SYNC_${logPrefix.toUpperCase().replace(/\./g, '_')}_FAILED`,
        });
      }
    }
  });
}

// AI config GET & bulk sync — delegated to shared factory
registerEncryptedConfigRoutes({
  router,
  basePath: '/api/configs/ai',
  table: 'ai_configs',
  sliceName: 'ai',
  secretColumn: 'api_key_encrypted',
  secretKind: 'AI API key',
  label: 'AI config',
  logPrefix: 'configs.ai',
  getLogPrefix: 'configs.getAI',
  fetchErrorMessage: 'Failed to fetch AI configs',
  fetchErrorCode: 'FETCH_AI_CONFIGS_FAILED',
  mapRow: (row, secret) => ({
    id: row.id,
    name: row.name,
    apiType: row.api_type,
    model: row.model,
    baseUrl: row.base_url,
    apiKey: secret.value,
    apiKeyStatus: secret.status,
    isActive: !!row.is_active,
    customPrompt: row.custom_prompt ?? null,
    useCustomPrompt: !!row.use_custom_prompt,
    concurrency: row.concurrency ?? 1,
    reasoningEffort: row.reasoning_effort ?? null,
    mimoPlan: row.mimo_plan ?? null,
  }),
  insertSql: `INSERT INTO ai_configs (id, name, api_type, base_url, api_key_encrypted, model, is_active, custom_prompt, use_custom_prompt, concurrency, reasoning_effort, mimo_plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  insertParams: (c, ek) => [
    c.id,
    c.name ?? '',
    c.apiType ?? 'openai',
    c.baseUrl ?? '',
    ek,
    c.model ?? '',
    c.isActive ? 1 : 0,
    c.customPrompt ?? null,
    c.useCustomPrompt ? 1 : 0,
    c.concurrency ?? 1,
    c.reasoningEffort ?? null,
    c.mimoPlan ?? null,
  ],
});

// ── WebDAV Configs ──

// GET /api/configs/webdav
router.get('/api/configs/webdav', (req, res) => {
  try {
    const db = getDb();
    const shouldDecrypt = req.query.decrypt === 'true';
    if (!shouldDecrypt && checkSliceNotModified(req, res, db, 'webdav', 'd=0')) {
      return;
    }
    const rows = db.prepare('SELECT * FROM webdav_configs ORDER BY id ASC').all() as Record<
      string,
      unknown
    >[];
    const configs = rows.map((row) => {
      const { decryptedValue, status } = getMaskedSecretResult({
        encryptedValue: row.password_encrypted,
        encryptionKey: config.encryptionKey,
        kind: 'WebDAV password',
        configId: row.id,
        configName: row.name,
      });
      return {
        id: row.id,
        name: row.name,
        url: row.url,
        username: row.username,
        password: shouldDecrypt ? decryptedValue : maskSecret(decryptedValue),
        passwordStatus: status,
        path: row.path,
        isActive: !!row.is_active,
        customUserAgent: (row.custom_user_agent as string | undefined) ?? undefined,
      };
    });
    if (shouldDecrypt) {
      sendNoStoreJson(res, configs);
      return;
    }
    res.json(configs);
  } catch (err) {
    logger.errorFromError('configs.getWebDAV', 'GET /api/configs/webdav error', err);
    res
      .status(500)
      .json({ error: 'Failed to fetch WebDAV configs', code: 'FETCH_WEBDAV_CONFIGS_FAILED' });
  }
});

// PUT /api/configs/webdav/bulk — replace all WebDAV configs (for sync)
router.put('/api/configs/webdav/bulk', (req, res) => {
  // Shared between transaction, response, and error handler
  const syncResult = {
    inserted: 0,
    skipped: [] as Array<{ id: string; name: string; reason: string }>,
  };

  try {
    const db = getDb();
    const configs = req.body.configs as Array<{
      id: string;
      name: string;
      url: string;
      username: string;
      password: string;
      path: string;
      isActive: boolean;
      customUserAgent?: string;
    }>;

    if (!Array.isArray(configs)) {
      res.status(400).json({ error: 'configs array required', code: 'INVALID_REQUEST' });
      return;
    }

    const bulkSync = db.transaction(() => {
      // Read existing passwords BEFORE delete
      const existingPwds = new Map<string, string>();
      const existingRows = db
        .prepare('SELECT id, password_encrypted FROM webdav_configs')
        .all() as Array<{ id: string; password_encrypted: string }>;
      for (const row of existingRows) {
        if (row.password_encrypted) existingPwds.set(String(row.id), row.password_encrypted);
      }

      const deleteResult = db.prepare('DELETE FROM webdav_configs').run();

      const stmt = db.prepare(`
        INSERT INTO webdav_configs (id, name, url, username, password_encrypted, path, is_active, custom_user_agent)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const c of configs) {
        let encryptedPwd: string;
        if (c.password && !c.password.startsWith('***')) {
          try {
            encryptedPwd = encrypt(String(c.password), config.encryptionKey);
          } catch (encErr) {
            logger.errorFromError(
              'configs.encryptWebDAVPwd',
              'Failed to encrypt WebDAV password for config',
              encErr,
              { configId: c.id, configName: c.name },
            );
            encryptedPwd = existingPwds.get(String(c.id)) ?? '';
            if (!encryptedPwd) {
              syncResult.skipped.push({ id: c.id, name: c.name ?? '', reason: 'encrypt_failed' });
              continue;
            }
          }
        } else {
          encryptedPwd = existingPwds.get(String(c.id)) ?? '';
        }

        if (!encryptedPwd) {
          syncResult.skipped.push({
            id: c.id,
            name: c.name ?? '',
            reason: c.password?.startsWith('***')
              ? 'Password is masked and no existing password found'
              : 'Password is empty',
          });
          continue;
        }

        stmt.run(
          c.id,
          c.name ?? '',
          c.url ?? '',
          c.username ?? '',
          encryptedPwd,
          c.path ?? '/',
          c.isActive ? 1 : 0,
          sanitizeUserAgent(c.customUserAgent),
        );
        syncResult.inserted++;
      }

      if (syncResult.skipped.length > 0) {
        logger.warn('configs.bulkWebDAV', 'Skipped WebDAV configs with missing passwords', {
          skippedCount: syncResult.skipped.length,
        });
      }

      // Safety guard: prevent committing an empty database when all configs were skipped
      if (syncResult.inserted === 0 && configs.length > 0) {
        throw new Error('ALL_CONFIGS_SKIPPED');
      }

      if (deleteResult.changes > 0 || syncResult.inserted > 0) {
        bumpSyncRevisions(db, 'webdav');
      }
    });

    bulkSync();
    res.json({
      synced: syncResult.inserted,
      skipped: syncResult.skipped.length,
      errors: syncResult.skipped,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logger.errorFromError('configs.bulkWebDAV', 'PUT /api/configs/webdav/bulk error', err);
    if (errMsg === 'ALL_CONFIGS_SKIPPED') {
      res.status(422).json({
        error: 'All WebDAV configs were skipped — check the errors field for per-config reasons',
        code: 'SYNC_WEBDAV_CONFIGS_ALL_SKIPPED',
        synced: 0,
        skipped: syncResult.skipped.length,
        errors: syncResult.skipped,
      });
    } else {
      res
        .status(500)
        .json({ error: 'Failed to sync WebDAV configs', code: 'SYNC_WEBDAV_CONFIGS_FAILED' });
    }
  }
});

// ── Settings ──

// GET /api/settings
router.get('/api/settings', (req, res) => {
  try {
    const db = getDb();
    if (checkSliceNotModified(req, res, db, 'settings')) {
      return;
    }
    const rows = db.prepare('SELECT * FROM settings').all() as Record<string, unknown>[];
    const settings: Record<string, unknown> = {};

    for (const row of rows) {
      const key = row.key as string;
      let value = row.value as string | null;

      if (key === 'github_token' && value) {
        const { decryptedValue, status } = getMaskedSecretResult({
          encryptedValue: value,
          encryptionKey: config.encryptionKey,
          kind: 'GitHub token',
        });
        value = status === 'empty' ? '' : maskSecret(decryptedValue);
        settings.github_token_status = status;
      }

      settings[key] = value;
    }

    res.json(settings);
  } catch (err) {
    logger.errorFromError('configs.getSettings', 'GET /api/settings error', err);
    res.status(500).json({ error: 'Failed to fetch settings', code: 'FETCH_SETTINGS_FAILED' });
  }
});

// PUT /api/settings
router.put('/api/settings', (req, res) => {
  try {
    const db = getDb();
    const updates = req.body as Record<string, unknown>;

    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');

    const upsert = db.transaction(() => {
      let changes = 0;
      for (const [key, rawValue] of Object.entries(updates)) {
        let value = rawValue as string | null;

        if (key === 'github_token' && value && typeof value === 'string') {
          if (value.startsWith('***')) {
            // Skip masked values — keep existing
            continue;
          }
          value = encrypt(value, config.encryptionKey);
        }

        // better-sqlite3 interprets objects/arrays as named parameter maps,
        // causing RangeError. Serialize non-primitive values to JSON strings.
        const serialized =
          value === null || value === undefined
            ? null
            : typeof value === 'object'
              ? JSON.stringify(value)
              : value;
        const result = stmt.run(key, serialized);
        changes += result?.changes ?? 0;
      }
      if (changes > 0) {
        bumpSyncRevisions(db, 'settings');
      }
    });

    upsert();
    res.json({ updated: true });
  } catch (err) {
    logger.errorFromError('configs.updateSettings', 'PUT /api/settings error', err);
    res.status(500).json({ error: 'Failed to update settings', code: 'UPDATE_SETTINGS_FAILED' });
  }
});

// ── Embedding Configs ──

// Embedding config GET & bulk sync — delegated to shared factory
registerEncryptedConfigRoutes({
  router,
  basePath: '/api/configs/embedding',
  table: 'embedding_configs',
  sliceName: 'embedding',
  secretColumn: 'api_key_encrypted',
  secretKind: 'AI API key',
  label: 'Embedding config',
  logPrefix: 'configs.embedding',
  getLogPrefix: 'configs.getEmbedding',
  fetchErrorMessage: 'Failed to fetch embedding configs',
  fetchErrorCode: 'FETCH_EMBEDDING_CONFIGS_FAILED',
  mapRow: (row, secret) => ({
    id: row.id,
    name: row.name,
    apiType: row.api_type,
    baseUrl: row.base_url,
    apiKey: secret.value,
    apiKeyStatus: secret.status,
    model: row.model,
    dimensions: row.dimensions,
    isActive: !!row.is_active,
  }),
  insertSql: `INSERT INTO embedding_configs (id, name, api_type, base_url, api_key_encrypted, model, dimensions, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  insertParams: (c, ek) => [
    c.id,
    c.name ?? '',
    c.apiType ?? 'openai',
    c.baseUrl ?? '',
    ek,
    c.model ?? '',
    c.dimensions ?? 1536,
    c.isActive ? 1 : 0,
  ],
  requiresSecret: false, // Ollama 等本地模型不需要 API Key
});

// ── Vector Search Config ──

// GET /api/configs/vector-search
router.get('/api/configs/vector-search', (req, res) => {
  try {
    const db = getDb();
    const shouldDecrypt = req.query.decrypt === 'true';
    if (!shouldDecrypt && checkSliceNotModified(req, res, db, 'vectorSearch', 'd=0')) {
      return;
    }
    const row = db.prepare('SELECT * FROM vector_search_configs WHERE id = ?').get('default') as
      Record<string, unknown> | undefined;

    if (!row) {
      const emptyConfig = {
        enabled: false,
        storageBackend: 'local',
        embeddingProvider: 'builtin-onnx',
        builtinModelId: 'bge-small-zh-v1.5',
        modelDownloadMirror: '',
        rerankEnabled: false,
        rerankModelId: 'ms-marco-MiniLM-L-6-v2',
        workerUrl: '',
        authToken: '',
        embeddingConfigId: '',
        indexMode: 'readme',
        readmeMaxChars: 6000,
        batchSize: 32,
        embedConcurrency: 3,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      };
      if (shouldDecrypt) {
        sendNoStoreJson(res, emptyConfig);
      } else {
        res.json(emptyConfig);
      }
      return;
    }

    let authToken = '';
    let authTokenStatus: SecretStatus = 'empty';
    if (row.auth_token_encrypted) {
      const result = getMaskedSecretResult({
        encryptedValue: row.auth_token_encrypted,
        encryptionKey: config.encryptionKey,
        kind: 'AI API key',
      });
      authToken = shouldDecrypt ? result.decryptedValue : maskSecret(result.decryptedValue);
      authTokenStatus = result.status;
    }

    let status = undefined;
    if (row.status_json && typeof row.status_json === 'string') {
      try {
        status = JSON.parse(row.status_json);
      } catch {
        /* ignore */
      }
    }

    const payload = {
      enabled: !!row.enabled,
      ...(row.storage_backend === 'local' || row.storage_backend === 'cloudflare'
        ? { storageBackend: row.storage_backend }
        : {}),
      ...(row.embedding_provider === 'builtin-onnx' || row.embedding_provider === 'external-api'
        ? { embeddingProvider: row.embedding_provider }
        : {}),
      ...(typeof row.builtin_model_id === 'string' ? { builtinModelId: row.builtin_model_id } : {}),
      ...(typeof row.model_download_mirror === 'string'
        ? { modelDownloadMirror: row.model_download_mirror }
        : {}),
      ...(typeof row.rerank_enabled === 'number'
        ? { rerankEnabled: row.rerank_enabled === 1 }
        : {}),
      ...(typeof row.rerank_model_id === 'string' ? { rerankModelId: row.rerank_model_id } : {}),
      workerUrl: row.worker_url ?? '',
      authToken,
      authTokenStatus,
      embeddingConfigId: row.embedding_config_id ?? '',
      indexMode: row.index_mode ?? 'readme',
      readmeMaxChars: row.readme_max_chars ?? 6000,
      ...(typeof row.batch_size === 'number' ? { batchSize: row.batch_size } : {}),
      ...(typeof row.embed_concurrency === 'number'
        ? { embedConcurrency: row.embed_concurrency }
        : {}),
      searchThreshold: typeof row.search_threshold === 'number' ? row.search_threshold : 0.35,
      searchTopK: typeof row.search_top_k === 'number' ? row.search_top_k : 30,
      enableHyDE: row.enable_hyde === 1,
      enableReranking: row.enable_reranking === 1,
      embeddingFormatVersion:
        typeof row.embedding_format_version === 'number' ? row.embedding_format_version : undefined,
      status,
      lastSyncAt: row.last_sync_at ?? null,
    };

    if (shouldDecrypt) {
      sendNoStoreJson(res, payload);
      return;
    }
    res.json(payload);
  } catch (err) {
    logger.errorFromError('configs.getVectorSearch', 'GET /api/configs/vector-search error', err);
    res.status(500).json({
      error: 'Failed to fetch vector search config',
      code: 'FETCH_VECTOR_SEARCH_CONFIG_FAILED',
    });
  }
});

// PUT /api/configs/vector-search
router.put('/api/configs/vector-search', (req, res) => {
  try {
    const db = getDb();
    const {
      enabled,
      workerUrl,
      authToken,
      embeddingConfigId,
      indexMode,
      readmeMaxChars,
      status,
      lastSyncAt,
    } = req.body as Record<string, unknown>;
    const { searchThreshold, searchTopK, enableHyDE, enableReranking, embeddingFormatVersion } =
      req.body as Record<string, unknown>;
    const existing = db
      .prepare('SELECT * FROM vector_search_configs WHERE id = ?')
      .get('default') as Record<string, unknown> | undefined;

    let encryptedToken = '';
    const hasAuthToken = Object.hasOwn(req.body, 'authToken');
    if (hasAuthToken && authToken === '') {
      // Explicit empty string = user wants to clear the token
      encryptedToken = '';
    } else if (authToken && typeof authToken === 'string' && !authToken.startsWith('***')) {
      encryptedToken = encrypt(authToken, config.encryptionKey);
    } else {
      // Omitted or masked = reuse existing
      encryptedToken = (existing?.auth_token_encrypted as string) ?? '';
    }

    const statusJson = status ? JSON.stringify(status) : null;
    const mode = indexMode === 'description' ? 'description' : 'readme';
    const maxChars =
      typeof readmeMaxChars === 'number' && readmeMaxChars > 0 ? readmeMaxChars : 6000;
    const threshold =
      typeof searchThreshold === 'number' &&
      Number.isFinite(searchThreshold) &&
      searchThreshold >= 0 &&
      searchThreshold <= 1
        ? searchThreshold
        : 0.35;
    const topK =
      typeof searchTopK === 'number' &&
      Number.isInteger(searchTopK) &&
      searchTopK >= 5 &&
      searchTopK <= 50
        ? searchTopK
        : 30;
    const hyde = enableHyDE === true ? 1 : 0;
    const reranking = enableReranking === true ? 1 : 0;
    const formatVersion =
      typeof embeddingFormatVersion === 'number' &&
      Number.isInteger(embeddingFormatVersion) &&
      embeddingFormatVersion >= 1
        ? embeddingFormatVersion
        : null;
    const storageBackend =
      req.body.storageBackend === 'local' || req.body.storageBackend === 'cloudflare'
        ? req.body.storageBackend
        : existing?.storage_backend === 'local' || existing?.storage_backend === 'cloudflare'
          ? existing.storage_backend
          : null;
    const embeddingProvider =
      req.body.embeddingProvider === 'builtin-onnx' || req.body.embeddingProvider === 'external-api'
        ? req.body.embeddingProvider
        : existing?.embedding_provider === 'builtin-onnx' ||
            existing?.embedding_provider === 'external-api'
          ? existing.embedding_provider
          : null;
    const builtinModelId =
      typeof req.body.builtinModelId === 'string' && req.body.builtinModelId.trim()
        ? req.body.builtinModelId.trim()
        : typeof existing?.builtin_model_id === 'string'
          ? existing.builtin_model_id
          : null;
    const modelDownloadMirror =
      typeof req.body.modelDownloadMirror === 'string'
        ? req.body.modelDownloadMirror
        : typeof existing?.model_download_mirror === 'string'
          ? existing.model_download_mirror
          : null;
    const rerankEnabled =
      typeof req.body.rerankEnabled === 'boolean'
        ? req.body.rerankEnabled
          ? 1
          : 0
        : typeof existing?.rerank_enabled === 'number'
          ? existing.rerank_enabled
          : null;
    const rerankModelId =
      typeof req.body.rerankModelId === 'string' && req.body.rerankModelId.trim()
        ? req.body.rerankModelId.trim()
        : typeof existing?.rerank_model_id === 'string'
          ? existing.rerank_model_id
          : null;
    const batchSize =
      typeof req.body.batchSize === 'number' &&
      Number.isInteger(req.body.batchSize) &&
      req.body.batchSize >= 1 &&
      req.body.batchSize <= 128
        ? req.body.batchSize
        : typeof existing?.batch_size === 'number'
          ? existing.batch_size
          : null;
    const embedConcurrency =
      typeof req.body.embedConcurrency === 'number' &&
      Number.isInteger(req.body.embedConcurrency) &&
      req.body.embedConcurrency >= 1 &&
      req.body.embedConcurrency <= 8
        ? req.body.embedConcurrency
        : typeof existing?.embed_concurrency === 'number'
          ? existing.embed_concurrency
          : null;

    runInTransaction(db, () => {
      const result = db
        .prepare(
          `
      INSERT OR REPLACE INTO vector_search_configs (id, enabled, worker_url, auth_token_encrypted, embedding_config_id, index_mode, readme_max_chars, search_threshold, search_top_k, enable_hyde, enable_reranking, embedding_format_version, storage_backend, embedding_provider, builtin_model_id, model_download_mirror, rerank_enabled, rerank_model_id, batch_size, embed_concurrency, status_json, last_sync_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `,
        )
        .run(
          'default',
          enabled ? 1 : 0,
          workerUrl ?? '',
          encryptedToken,
          embeddingConfigId ?? '',
          mode,
          maxChars,
          threshold,
          topK,
          hyde,
          reranking,
          formatVersion,
          storageBackend,
          embeddingProvider,
          builtinModelId,
          modelDownloadMirror,
          rerankEnabled,
          rerankModelId,
          batchSize,
          embedConcurrency,
          statusJson,
          lastSyncAt ?? null,
        );
      if (result && result.changes > 0) {
        bumpSyncRevisions(db, 'vectorSearch');
      }
    });

    res.json({ updated: true });
  } catch (err) {
    logger.errorFromError(
      'configs.updateVectorSearch',
      'PUT /api/configs/vector-search error',
      err,
    );
    res.status(500).json({
      error: 'Failed to update vector search config',
      code: 'UPDATE_VECTOR_SEARCH_CONFIG_FAILED',
    });
  }
});

export default router;
