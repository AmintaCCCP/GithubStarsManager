/**
 * 向量语义搜索服务
 *
 * 1. EmbeddingClient — 调用用户配置的 Embedding API 生成向量
 * 2. VectorSearchService — 与 Cloudflare Worker 通信（存/查/删向量）
 */

import type { EmbeddingConfig, VectorSearchConfig, Repository } from '../types';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../utils/licenseFilter';
import {
  buildUpsertVectorIndexPatch,
  resolveRepoVectorIndexState,
} from '../utils/vectorIndexState';
import { getExcludePersonalNotesFromRemoteAI } from './aiPrivacySettings';
import {
  DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
  resolveEmbeddingProvider,
  resolveVectorStorageBackend,
} from '../constants/builtinOnnxModels';
import {
  buildEmbeddingSchedulerKey,
  sharedEmbeddingScheduler,
  type EmbeddingScheduler,
  type EmbeddingTaskPriority,
} from './embeddingScheduler';
import { LocalVectorStore } from './localVectorStore';

export { LocalVectorStore };

// ============================================================
// EmbeddingClient
// ============================================================

/**
 * 单条 embedding 文本的硬上限（字符）。
 * UI 允许的最大 README 截取长度是 20000，加元数据后仍在上限内，
 * 因此正常配置的文本不会被截断；只有异常脏数据才会被削到上限，
 * 避免整批请求体过大被网关截断而返回 400 invalid_json。
 */
export const MAX_EMBEDDING_TEXT_CHARS = 20000;

/** 清除孤立代理对（Lone Surrogates）与不可见控制字符，并限制单条长度。
 *
 * 孤立代理对无法被 JSON.stringify 编码成合法的 UTF-8；部分网关会直接
 * 拒绝整个请求体（400 invalid_json）。这类字符没有语义，直接丢弃；
 * C0/C1 控制字符（换行/制表符除外）替换为空格。
 * 正常文本经此处理后保持不变。
 */
export function sanitizeEmbeddingText(text: string): string {
  if (typeof text !== 'string') return '';
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      }
      // 孤立高代理：丢弃
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue; // 孤立低代理：丢弃
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      out += ' ';
      continue;
    }
    out += text[i];
  }
  const normalized = out.replace(/\r\n/g, '\n').trim();
  if (normalized.length <= MAX_EMBEDDING_TEXT_CHARS) return normalized;
  // 按 UTF-16 单元截断可能切开有效代理对：丢弃末尾残留的高代理，
  // 避免清洗结果重新出现孤立代理。
  let truncated = normalized.slice(0, MAX_EMBEDDING_TEXT_CHARS);
  const last = truncated.charCodeAt(truncated.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) truncated = truncated.slice(0, -1);
  return truncated;
}

/** Embedding 请求错误的类型化包装：保留 HTTP 状态码，供限流退避与批次拆分使用。 */
export class EmbeddingApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'EmbeddingApiError';
  }
}

/** 429 重试次数上限。 */
export const EMBEDDING_RATE_LIMIT_MAX_RETRIES = 5;
/** 单次退避等待上限（毫秒），保证中止信号能及时生效。 */
export const EMBEDDING_RATE_LIMIT_MAX_DELAY_MS = 60_000;
/** 冷却等待的轮询粒度（毫秒），便于感知其他请求延长的冷却时间。 */
export const EMBEDDING_COOLDOWN_POLL_MS = 250;

/** 解析 Retry-After 头（秒数或 HTTP 日期）；无法解析时返回 undefined。 */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, EMBEDDING_RATE_LIMIT_MAX_DELAY_MS);
  }
  const date = Date.parse(value);
  if (Number.isFinite(date))
    return Math.min(Math.max(0, date - now), EMBEDDING_RATE_LIMIT_MAX_DELAY_MS);
  return undefined;
}

/**
 * 指数退避延迟：2s、4s、8s、16s、30s（上限 60s）。
 *
 * 与 AI 分析的限流器保持一致：本地退避加 ±25% 抖动，避免多个并发批次
 * 在同一时刻再次撞上限流；服务端 Retry-After 作为最短等待，不会被缩短。
 */
export function rateLimitDelayMs(attempt: number, retryAfterMs?: number): number {
  const exponential = Math.min(2000 * 2 ** Math.max(0, attempt), 30_000);
  const jittered = Math.round(exponential * (0.75 + Math.random() * 0.5));
  return Math.min(Math.max(jittered, retryAfterMs ?? 0), EMBEDDING_RATE_LIMIT_MAX_DELAY_MS);
}

export function isRateLimitError(err: unknown): boolean {
  if (err instanceof EmbeddingApiError) return err.status === 429;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b/.test(msg) || /rate[_ ]?limit/i.test(msg) || /too many requests/i.test(msg);
}

/**
 * 判断 embedding 错误是否属于不可恢复的环境/运行时/模型初始化故障。
 * 这类错误在后续批次上必然重复失败（例如本地 ONNX 模型未下载、原生模块加载失败、
 * 桌面端运行时不可用、Worker 崩溃退出等），应立即熔断而不是对上千个仓库重复触发。
 */
export function isFatalEmbeddingEnvironmentError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /Could not load the "sharp" module/i.test(msg) ||
    /Unable to load image processing library/i.test(msg) ||
    /Built-in ONNX runtime is only available in the desktop app/i.test(msg) ||
    /ONNX (?:rerank )?model .* is not downloaded/i.test(msg) ||
    /ONNX worker (?:error|exited unexpectedly|has no message transport)/i.test(msg) ||
    /ONNX runtime disposed/i.test(msg) ||
    /Failed to send ONNX request/i.test(msg) ||
    /onnxruntime_binding\.node/i.test(msg) ||
    /\bERR_DLOPEN_FAILED\b/.test(msg) ||
    /Cannot find module\b/i.test(msg) ||
    /\bERR_MODULE_NOT_FOUND\b/.test(msg)
  );
}

export type VectorStoreStatus = VectorizeStatus;

export interface EmbeddingProvider {
  readonly schedulerKey?: string;
  embed(texts: string[], purpose?: 'document' | 'query', signal?: AbortSignal): Promise<number[][]>;
  testConnection(): Promise<{ success: boolean; dimensions: number; error?: string }>;
}

export interface EmbeddingClientOptions {
  priority?: EmbeddingTaskPriority;
  scheduler?: EmbeddingScheduler;
}

export class EmbeddingClient implements EmbeddingProvider {
  private readonly priority: EmbeddingTaskPriority;
  private readonly scheduler: EmbeddingScheduler;
  readonly schedulerKey: string;

  constructor(
    private config: EmbeddingConfig,
    options: EmbeddingClientOptions = {},
  ) {
    this.priority = options.priority ?? 'high';
    this.scheduler = options.scheduler ?? sharedEmbeddingScheduler;
    this.schedulerKey = buildEmbeddingSchedulerKey({
      provider: 'external-api',
      apiType: config.apiType,
      baseUrl: config.baseUrl,
      model: config.model,
    });
  }

  /**
   * 批量生成 embedding 向量
   * @param purpose 'document' 用于索引, 'query' 用于搜索查询
   */
  async embed(
    texts: string[],
    purpose: 'document' | 'query' = 'document',
    signal?: AbortSignal,
  ): Promise<number[][]> {
    // 发送前清洗非法 Unicode 字符并限制单条长度，避免 400 invalid_json。
    // 正常文本清洗后保持不变，因此不会改变已索引向量的内容。
    const sanitized = texts.map((text) => sanitizeEmbeddingText(text));
    return this.scheduler.schedule(
      this.schedulerKey,
      this.priority,
      async () => {
        for (let attempt = 0; ; attempt++) {
          await this.scheduler.waitForCooldown(this.schedulerKey, signal);
          try {
            return await this.dispatch(sanitized, purpose, signal);
          } catch (err) {
            if (signal?.aborted) throw new Error('Aborted');
            if (!isRateLimitError(err) || attempt >= EMBEDDING_RATE_LIMIT_MAX_RETRIES) throw err;
            // 429：暂停同一配置键下所有调用方（共享冷却窗口）后指数退避重试。
            const delay = rateLimitDelayMs(
              attempt,
              err instanceof EmbeddingApiError ? err.retryAfterMs : undefined,
            );
            this.scheduler.reportRateLimitCooldown(this.schedulerKey, delay);
            await this.scheduler.waitForCooldown(this.schedulerKey, signal);
          }
        }
      },
      signal,
    );
  }

  private dispatch(
    texts: string[],
    purpose: 'document' | 'query',
    signal?: AbortSignal,
  ): Promise<number[][]> {
    switch (this.config.apiType) {
      case 'openai':
      case 'openai-compatible':
      case 'siliconflow':
        return this.embedOpenAICompatible(texts, signal);
      case 'ollama':
        return this.embedOllama(texts, signal);
      case 'gemini':
        return this.embedGemini(texts, purpose, signal);
      case 'cohere':
        return this.embedCohere(texts, purpose, signal);
      default:
        throw new Error(`Unsupported embedding API type: ${this.config.apiType}`);
    }
  }

  /**
   * 测试连接：发送单条文本，验证返回向量维度
   */
  async testConnection(): Promise<{ success: boolean; dimensions: number; error?: string }> {
    try {
      const vectors = await this.embed(['hello']);
      if (!vectors || vectors.length === 0 || !Array.isArray(vectors[0])) {
        return { success: false, dimensions: 0, error: 'Invalid response format' };
      }
      return { success: true, dimensions: vectors[0].length };
    } catch (error) {
      return {
        success: false,
        dimensions: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  // ----------------------------------------------------------
  // OpenAI / OpenAI-compatible
  // POST /v1/embeddings  or  custom URL
  // ----------------------------------------------------------
  private async embedOpenAICompatible(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const url =
      this.config.apiType === 'openai' || this.config.apiType === 'siliconflow'
        ? `${this.config.baseUrl.replace(/\/+$/, '')}/v1/embeddings`
        : this.config.baseUrl;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.apiKey) {
      headers['Authorization'] = `Bearer ${this.config.apiKey}`;
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: this.config.model, input: texts }),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new EmbeddingApiError(
        `Embedding API error ${response.status}: ${errText}`,
        response.status,
        parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null),
      );
    }

    const data = await response.json();
    // OpenAI 格式: { data: [{ embedding: [...], index: 0 }] }
    return data.data
      .sort((a: { index: number }, b: { index: number }) => a.index - b.index)
      .map((d: { embedding: number[] }) => d.embedding);
  }

  // ----------------------------------------------------------
  // Ollama 本地模型
  // POST /api/embed
  // ----------------------------------------------------------
  private async embedOllama(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/api/embed`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.config.model, input: texts }),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new EmbeddingApiError(
        `Ollama API error ${response.status}: ${errText}`,
        response.status,
        parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null),
      );
    }

    const data = await response.json();
    // Ollama 格式: { embeddings: [[...], [...]] }
    return data.embeddings;
  }

  // ----------------------------------------------------------
  // Google Gemini
  // POST /v1beta/models/{model}:batchEmbedContents
  // ----------------------------------------------------------
  private async embedGemini(
    texts: string[],
    purpose: 'document' | 'query' = 'document',
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const baseUrl = this.config.baseUrl.replace(/\/+$/, '');
    const url = `${baseUrl}/v1beta/models/${this.config.model}:batchEmbedContents?key=${this.config.apiKey}`;
    const taskType = purpose === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: texts.map((text) => ({
          model: `models/${this.config.model}`,
          content: { parts: [{ text }] },
          taskType,
        })),
      }),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new EmbeddingApiError(
        `Gemini API error ${response.status}: ${errText}`,
        response.status,
        parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null),
      );
    }

    const data = await response.json();
    return data.embeddings.map((e: { values: number[] }) => e.values);
  }

  // ----------------------------------------------------------
  // Cohere
  // POST /v1/embed
  // ----------------------------------------------------------
  private async embedCohere(
    texts: string[],
    purpose: 'document' | 'query' = 'document',
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/v1/embed`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify({
        model: this.config.model,
        texts,
        input_type: purpose === 'query' ? 'search_query' : 'search_document',
      }),
      signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new EmbeddingApiError(
        `Cohere API error ${response.status}: ${errText}`,
        response.status,
        parseRetryAfterMs(response.headers?.get?.('retry-after') ?? null),
      );
    }

    const data = await response.json();
    return data.embeddings;
  }
}

let onnxRequestSeq = 0;

/**
 * Built-in local ONNX embedding client (Electron utilityProcess IPC).
 * Routes through the shared EmbeddingScheduler so foreground queries preempt
 * background indexing batches cleanly.
 */
export class BuiltinOnnxEmbeddingClient implements EmbeddingProvider {
  private readonly modelId: string;
  private readonly priority: EmbeddingTaskPriority;
  private readonly scheduler: EmbeddingScheduler;
  readonly schedulerKey: string;

  constructor(modelId: string, options: EmbeddingClientOptions = {}) {
    this.modelId = modelId || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID;
    this.priority = options.priority ?? 'high';
    this.scheduler = options.scheduler ?? sharedEmbeddingScheduler;
    this.schedulerKey = buildEmbeddingSchedulerKey({
      provider: 'builtin-onnx',
      builtinModelId: this.modelId,
    });
  }

  async embed(
    texts: string[],
    purpose: 'document' | 'query' = 'document',
    signal?: AbortSignal,
  ): Promise<number[][]> {
    const sanitized = texts.map((text) => sanitizeEmbeddingText(text));
    return this.scheduler.schedule(
      this.schedulerKey,
      this.priority,
      async () => {
        if (signal?.aborted) throw new Error('Aborted');
        const bridge = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
        if (!bridge) {
          throw new Error('Built-in ONNX runtime is only available in the desktop app');
        }
        const requestId = `onnx_embed_${Date.now()}_${++onnxRequestSeq}`;
        const onAbort = () => {
          void bridge.cancelInference({ requestId }).catch(() => undefined);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const response = await bridge.embed({
            requestId,
            modelId: this.modelId,
            texts: sanitized,
            purpose,
          });
          if (signal?.aborted || response.aborted) {
            throw new Error('Aborted');
          }
          if (!response.ok || !Array.isArray(response.vectors)) {
            throw new Error(response.error || 'ONNX embedding inference failed');
          }
          return response.vectors;
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
      signal,
    );
  }

  async testConnection(): Promise<{ success: boolean; dimensions: number; error?: string }> {
    try {
      const vectors = await this.embed(['hello'], 'query');
      if (!vectors || vectors.length === 0 || !Array.isArray(vectors[0])) {
        return { success: false, dimensions: 0, error: 'Invalid ONNX response format' };
      }
      return { success: true, dimensions: vectors[0].length };
    } catch (error) {
      return {
        success: false,
        dimensions: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

// ============================================================
// VectorSearchService — 与 Cloudflare Worker 通信
// ============================================================

export interface VectorizeVector {
  id: string;
  values: number[];
  metadata: {
    full_name: string;
    description: string;
    language: string;
    stars: number;
    tags: string[];
    // 可选：此 PR 之前（embedding v2）索引的向量不含 license 键，重索引前以 undefined 出现。
    // indexAllRepos 写入时会填入字符串；消费方请按可选处理。
    license?: string;
    // 可选：用于远端状态恢复与跨设备对账（旧向量不含这些键，按可选处理）。
    indexed_at?: string;
    format_version?: number;
    index_identity?: string;
  };
}

export interface VectorRecordSummary {
  id: string;
  metadata?: VectorizeVector['metadata'] | null;
}

export class WorkerApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'WorkerApiError';
  }
}

export function isWorkerEndpointUnsupportedError(error: unknown): boolean {
  return (
    error instanceof WorkerApiError &&
    (error.status === 404 || error.status === 405 || error.status === 501)
  );
}

export interface VectorQueryResult {
  id: string;
  score: number;
  metadata: {
    full_name: string;
    description: string;
    language: string;
    stars: number;
    tags: string[];
    // 同上：旧向量查询返回时缺该键，按可选处理。
    license?: string;
  };
}

export interface VectorizeStatus {
  vectorCount: number;
  dimensions: number;
  indexName?: string;
  modelId?: string;
  storageBytes?: number;
  dbPath?: string;
  engine?: 'sqlite' | 'indexeddb' | 'cloudflare';
}

export interface VectorStore {
  upsert(vectors: VectorizeVector[], signal?: AbortSignal): Promise<{ upserted: number }>;
  query(
    vector: number[],
    options?: { topK?: number; threshold?: number },
    signal?: AbortSignal,
  ): Promise<VectorQueryResult[]>;
  delete(ids: string[], signal?: AbortSignal): Promise<{ deleted: number }>;
  cleanup(keepIds: string[], signal?: AbortSignal): Promise<{ deleted: number }>;
  getStatus(): Promise<VectorizeStatus>;
  getByIds?(ids: string[], signal?: AbortSignal): Promise<VectorRecordSummary[]>;
  clear?(signal?: AbortSignal): Promise<{ deleted: number }>;
}

type VectorSearchServiceConfig = Pick<VectorSearchConfig, 'workerUrl' | 'authToken'>;

export class VectorSearchService implements VectorStore {
  private workerUrl: string;
  private authToken: string;

  constructor(config: VectorSearchServiceConfig) {
    this.workerUrl = config.workerUrl.replace(/\/+$/, '');
    this.authToken = config.authToken;
  }

  private async request<T>(
    path: string,
    options: RequestInit = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const url = `${this.workerUrl}${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.authToken}`,
      ...(options.headers as Record<string, string>),
    };

    const response = await fetch(url, { ...options, headers, signal });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new WorkerApiError(`Worker error ${response.status}: ${errText}`, response.status);
    }

    const data = await response.json();
    if (data.success === false) {
      throw new Error(data.error || 'Unknown worker error');
    }
    return data as T;
  }

  /**
   * 批量 upsert 向量到 Vectorize
   */
  async upsert(vectors: VectorizeVector[], signal?: AbortSignal): Promise<{ upserted: number }> {
    return this.request<{ upserted: number }>(
      '/upsert',
      {
        method: 'POST',
        body: JSON.stringify({ vectors }),
      },
      signal,
    );
  }

  /**
   * 向量相似度查询
   */
  async query(
    vector: number[],
    options: { topK?: number; threshold?: number } = {},
    signal?: AbortSignal,
  ): Promise<VectorQueryResult[]> {
    const { topK = 20, threshold = 0.35 } = options;
    const result = await this.request<{ matches: VectorQueryResult[] }>(
      '/query',
      {
        method: 'POST',
        body: JSON.stringify({ vector, topK, threshold }),
      },
      signal,
    );
    return result.matches;
  }

  /**
   * 删除指定 ID 的向量
   */
  async delete(ids: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    return this.request<{ deleted: number }>(
      '/delete',
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      },
      signal,
    );
  }

  /**
   * 清理不在 keepIds 列表中的向量（删除已 unstar 的仓库）
   */
  async cleanup(keepIds: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    return this.request<{ deleted: number }>(
      '/cleanup',
      {
        method: 'POST',
        body: JSON.stringify({ keepIds }),
      },
      signal,
    );
  }

  /**
   * 按 ID 批量查询远端已存在的向量元数据（不返回向量值），用于脏数据恢复与对账
   */
  async getByIds(ids: string[], signal?: AbortSignal): Promise<VectorRecordSummary[]> {
    if (!ids.length) return [];
    const result = await this.request<{ records?: VectorRecordSummary[] }>(
      '/get-by-ids',
      {
        method: 'POST',
        body: JSON.stringify({ ids }),
      },
      signal,
    );
    return Array.isArray(result.records) ? result.records : [];
  }

  /**
   * 获取索引状态
   */
  async getStatus(): Promise<VectorizeStatus> {
    const status = await this.request<VectorizeStatus>('/status');
    return { ...status, engine: 'cloudflare' };
  }

  /**
   * 清空远端索引（等价于 cleanup([])）
   */
  async clear(signal?: AbortSignal): Promise<{ deleted: number }> {
    return this.cleanup([], signal);
  }

  /**
   * 测试 Worker 连通性
   */
  async testConnection(): Promise<{
    success: boolean;
    vectorCount: number;
    dimensions: number;
    error?: string;
  }> {
    try {
      const status = await this.getStatus();
      return {
        success: true,
        vectorCount: status.vectorCount,
        dimensions: status.dimensions,
      };
    } catch (error) {
      return {
        success: false,
        vectorCount: 0,
        dimensions: 0,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

export function createVectorStore(
  config: Pick<VectorSearchConfig, 'storageBackend' | 'workerUrl' | 'authToken'>,
  options?: { profileId?: string; modelId?: string },
): VectorStore {
  if (resolveVectorStorageBackend(config) === 'local') {
    return new LocalVectorStore(options);
  }
  return new VectorSearchService({
    workerUrl: config.workerUrl,
    authToken: config.authToken,
  });
}

export function createEmbeddingClient(
  vectorConfig: Pick<
    VectorSearchConfig,
    'embeddingProvider' | 'builtinModelId' | 'embeddingConfigId' | 'workerUrl'
  >,
  embeddingConfig: EmbeddingConfig | null | undefined,
  options: EmbeddingClientOptions = {},
): EmbeddingProvider | null {
  const provider = resolveEmbeddingProvider(vectorConfig);
  if (provider === 'builtin-onnx') {
    return new BuiltinOnnxEmbeddingClient(
      vectorConfig.builtinModelId || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
      options,
    );
  }
  if (!embeddingConfig) return null;
  return new EmbeddingClient(embeddingConfig, options);
}

// ============================================================
// 工具函数
// ============================================================

/**
 * 嵌入文本格式版本。
 * buildEmbeddingText 的输出格式变化时必须递增，
 * 使增量索引能检测到格式变化并强制重新索引所有向量。
 */
export const EMBEDDING_FORMAT_VERSION = 3;

/**
 * 拼接仓库文本用于 embedding
 * @param repo 仓库数据
 * @param readmeContent README 内容（可选）
 * @param maxChars README 最大字符数，默认 6000
 */
export function buildEmbeddingText(
  repo: Repository,
  readmeContent?: string,
  maxChars = 6000,
  options?: { excludePersonalNotes?: boolean },
): string {
  const parts: string[] = [];
  const excludePersonalNotes =
    options?.excludePersonalNotes ?? getExcludePersonalNotesFromRemoteAI();

  // 结构化字段标签，帮助 embedding 模型理解字段角色和权重
  if (repo.full_name) parts.push(`Repository: ${repo.full_name}`);
  if (repo.custom_alias && repo.custom_alias.trim()) {
    parts.push(`Alias: ${repo.custom_alias.trim()}`);
  }

  // 去重：description 和 ai_summary 内容重叠时，跳过较短的 description
  const description = repo.description || '';
  const aiSummary = repo.ai_summary || '';
  const customDesc = repo.custom_description || '';

  if (description && !aiSummary.includes(description)) {
    parts.push(`Description: ${description}`);
  }
  if (customDesc) parts.push(`About: ${customDesc}`);
  if (aiSummary) parts.push(`Summary: ${aiSummary}`);
  if (!excludePersonalNotes && repo.custom_notes && repo.custom_notes.trim()) {
    // Bound input before regex cleanup to prevent quadratic backtracking on pathological notes.
    const cleanedNotes = repo.custom_notes
      .slice(0, 4000)
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 800);
    if (cleanedNotes) parts.push(`Notes: ${cleanedNotes}`);
  }

  // 合并 topics 和 tags，去重
  const allTopics = [
    ...new Set([...(repo.topics || []), ...(repo.ai_tags || []), ...(repo.custom_tags || [])]),
  ];
  if (allTopics.length > 0) parts.push(`Topics: ${allTopics.join(', ')}`);

  if (repo.language) parts.push(`Language: ${repo.language}`);
  // 开源许可：先归一化，避免 raw GitHub 对象变成 "[object Object]" 污染 embedding；
  // 哨兵（无/未声明）不写入，与 null/缺失保持同一语义。
  {
    const lic = normalizeLicense(repo.license);
    if (lic !== NO_LICENSE_SENTINEL) parts.push(`License: ${lic}`);
  }

  // README 内容提供最丰富的语义信息
  if (readmeContent) {
    const cleaned = readmeContent
      .replace(/\[!\[.*?\]\(.*?\)\]\(.*?\)/g, '') // 移除链接徽章 [![...](...)](...) — 必须在图片之前
      .replace(/!\[.*?\]\(.*?\)/g, '') // 移除图片/徽章 ![...](...)
      .replace(/<[^>]+>/g, ' ') // 移除 HTML 标签
      .replace(/\n{3,}/g, '\n\n') // 压缩多余空行
      .trim();
    const truncated = cleaned.slice(0, maxChars);
    if (truncated) parts.push(`README:\n${truncated}`);
  }
  return parts.join('\n');
}

/**
 * 判断单个仓库是否需要重新向量索引（增量谓词的权威实现）。
 *
 * 以下任一成立即视为需要重索引：
 *  - 从未索引（`vector_indexed_at` 缺失）；
 *  - embedding 格式版本升级（由调用方据 `formatVersionChanged` 传入）；
 *  - 内容时间（`last_edited` 与 `analyzed_at` 中较新者）晚于上次索引时间；
 *  - license 变化（归一化后比对 `vector_indexed_license` 与 `license`）。
 *
 * 该模块与 `VectorSearchSettings.tsx` 的 `unindexedCount` / `attemptedCount` 谓词
 * 必须保持一致，故统一抽取为可选导出供复用，避免三处副本分别漂移。
 */
export function needsReindex(
  repo: Pick<
    Repository,
    | 'last_edited'
    | 'analyzed_at'
    | 'license'
    | 'vector_indexed_at'
    | 'vector_indexed_license'
    | 'vector_indexed_identity'
    | 'vector_index_states'
  >,
  formatVersionChanged: boolean,
  currentIdentity?: string,
): boolean {
  const record = resolveRepoVectorIndexState(repo, currentIdentity);
  if (!record) return true; // 从未在当前向量索引目标下索引
  if (record.formatVersion !== undefined) {
    if (record.formatVersion < EMBEDDING_FORMAT_VERSION) return true;
  } else if (formatVersionChanged) {
    return true; // 格式版本升级，需要重新索引
  }
  // 取 last_edited 与 analyzed_at 中较新者作为内容时间，更新后需要重新索引
  const contentTime =
    [repo.last_edited, repo.analyzed_at]
      .filter((t): t is string => !!t)
      .sort()
      .pop() || '';
  if (contentTime > record.indexedAt) return true;
  // license 变化（归一化后比对）：GitHub 同步可能仅更新 license 而 last_edited 不变，
  // 此时向量元数据与嵌入文本中的 License 字段会过时，故需重新索引。
  return normalizeLicense(record.license ?? null) !== normalizeLicense(repo.license ?? null);
}

/**
 * indexAllRepos 的候选选择规则（唯一实现，UI 计数与 license 标记共用）：
 * 分析过滤 → 增量模式按 needsReindex 过滤 → 同一 id 只保留首条。去重放在
 * 增量过滤之后，使未变化的重复记录不会遮蔽已更新的记录。
 */
export function selectIndexableRepos(
  repos: Repository[],
  options: {
    incremental?: boolean;
    formatVersion?: number;
    currentFormatVersion?: number;
    currentIdentity?: string;
  } = {},
): Repository[] {
  let indexable = repos.filter((r) => r.analyzed_at && !r.analysis_failed);
  if (options.incremental) {
    // 嵌入文本格式版本变化时，强制重新索引所有向量以避免混合格式
    // 缺失版本号视为 v1（旧格式），仍需触发升级
    const formatVersionChanged =
      (options.formatVersion ?? 1) < (options.currentFormatVersion ?? EMBEDDING_FORMAT_VERSION);
    indexable = indexable.filter((r) =>
      needsReindex(r, formatVersionChanged, options.currentIdentity),
    );
  }
  const seenRepoIds = new Set<number>();
  return indexable.filter((r) => {
    if (seenRepoIds.has(r.id)) return false;
    seenRepoIds.add(r.id);
    return true;
  });
}

export const REMOTE_RECONCILE_BATCH_SIZE = 100;

export interface RemoteVectorReconciliationResult {
  status:
    | 'recovered'
    | 'already-synced'
    | 'remote-empty'
    | 'dimension-mismatch'
    | 'worker-outdated'
    | 'unsupported';
  recoveredCount: number;
  checkedCount: number;
  localIndexedCount: number;
  remoteVectorCount: number;
  remoteDimensions: number;
  patches: Array<{ id: number; patch: Partial<Repository> }>;
}

/**
 * 从远端向量库（Cloudflare Worker /get-by-ids）对账并恢复缺失的本地仓库索引状态。
 *
 * 仅补回在当前 `currentIdentity` 下缺少本地记录、但远端已存在的仓库；
 * 已经拥有本地记录（例如编辑后待增量更新）的仓库保持不动，避免吞掉真实变更。
 * 若远端 Worker 尚未部署 `/get-by-ids`（404/405/501），返回 `worker-outdated`
 * 由调用方决定是否拦截付费重索引并提示用户升级 Worker。
 */
export async function reconcileRemoteVectorIndexState(
  repos: Repository[],
  vectorService: Pick<VectorStore, 'getStatus' | 'getByIds'>,
  options: {
    currentIdentity: string;
    expectedDimensions?: number;
    currentFormatVersion?: number;
    remoteStatus?: VectorizeStatus;
    batchSize?: number;
    signal?: AbortSignal;
    now?: string;
  },
): Promise<RemoteVectorReconciliationResult> {
  const {
    currentIdentity,
    expectedDimensions = 0,
    currentFormatVersion = EMBEDDING_FORMAT_VERSION,
    batchSize = REMOTE_RECONCILE_BATCH_SIZE,
    signal,
  } = options;
  const fallbackFormatVersion =
    Number.isInteger(currentFormatVersion) && currentFormatVersion >= 1
      ? currentFormatVersion
      : EMBEDDING_FORMAT_VERSION;

  const uniqueAnalyzedRepos: Repository[] = [];
  const seenIds = new Set<number>();
  for (const repo of repos) {
    if (!repo.analyzed_at || repo.analysis_failed) continue;
    if (seenIds.has(repo.id)) continue;
    seenIds.add(repo.id);
    uniqueAnalyzedRepos.push(repo);
  }

  let localIndexedCount = 0;
  const missingStateRepos: Repository[] = [];
  for (const repo of uniqueAnalyzedRepos) {
    if (resolveRepoVectorIndexState(repo, currentIdentity) !== null) {
      localIndexedCount += 1;
    } else {
      missingStateRepos.push(repo);
    }
  }

  if (signal?.aborted) throw new Error('Aborted');
  const remoteStatus = options.remoteStatus ?? (await vectorService.getStatus());
  const remoteVectorCount = remoteStatus.vectorCount ?? 0;
  const remoteDimensions = remoteStatus.dimensions ?? 0;

  if (remoteVectorCount <= 0) {
    return {
      status: 'remote-empty',
      recoveredCount: 0,
      checkedCount: 0,
      localIndexedCount,
      remoteVectorCount: 0,
      remoteDimensions,
      patches: [],
    };
  }

  if (expectedDimensions > 0 && remoteDimensions > 0 && remoteDimensions !== expectedDimensions) {
    return {
      status: 'dimension-mismatch',
      recoveredCount: 0,
      checkedCount: 0,
      localIndexedCount,
      remoteVectorCount,
      remoteDimensions,
      patches: [],
    };
  }

  if (missingStateRepos.length === 0) {
    return {
      status: 'already-synced',
      recoveredCount: 0,
      checkedCount: 0,
      localIndexedCount,
      remoteVectorCount,
      remoteDimensions,
      patches: [],
    };
  }

  if (typeof vectorService.getByIds !== 'function') {
    return {
      status: 'unsupported',
      recoveredCount: 0,
      checkedCount: 0,
      localIndexedCount,
      remoteVectorCount,
      remoteDimensions,
      patches: [],
    };
  }

  const chunkSize = Math.max(1, Math.min(200, Math.floor(batchSize)));
  const foundById = new Map<string, VectorRecordSummary>();
  let checkedCount = 0;

  for (let i = 0; i < missingStateRepos.length; i += chunkSize) {
    if (signal?.aborted) throw new Error('Aborted');
    const chunk = missingStateRepos.slice(i, i + chunkSize);
    const ids = chunk.map((repo) => String(repo.id));
    try {
      const records = await vectorService.getByIds(ids, signal);
      checkedCount += chunk.length;
      for (const record of records) {
        if (record && typeof record.id === 'string' && record.id) {
          foundById.set(record.id, record);
        }
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.message === 'Aborted')) {
        throw new Error('Aborted');
      }
      if (isWorkerEndpointUnsupportedError(error)) {
        return {
          status: 'worker-outdated',
          recoveredCount: 0,
          checkedCount,
          localIndexedCount,
          remoteVectorCount,
          remoteDimensions,
          patches: [],
        };
      }
      throw error;
    }
  }

  const now = options.now ?? new Date().toISOString();
  const patches: Array<{ id: number; patch: Partial<Repository> }> = [];
  for (const repo of missingStateRepos) {
    const remoteRecord = foundById.get(String(repo.id));
    if (!remoteRecord) continue;
    const remoteIdentity = remoteRecord.metadata?.index_identity;
    if (
      remoteIdentity !== undefined &&
      remoteIdentity !== null &&
      remoteIdentity !== currentIdentity
    ) {
      continue;
    }

    const rawRemoteIndexedAt = remoteRecord.metadata?.indexed_at;
    const remoteIndexedAt =
      typeof rawRemoteIndexedAt === 'string' &&
      rawRemoteIndexedAt.trim() &&
      Number.isFinite(Date.parse(rawRemoteIndexedAt))
        ? rawRemoteIndexedAt.trim()
        : null;
    const contentTime =
      [repo.last_edited, repo.analyzed_at]
        .filter((timestamp): timestamp is string => Boolean(timestamp))
        .sort()
        .pop() || '';
    const indexedAt = remoteIndexedAt ?? (contentTime && contentTime > now ? contentTime : now);

    const license =
      typeof remoteRecord.metadata?.license === 'string'
        ? normalizeLicense(remoteRecord.metadata.license)
        : normalizeLicense(repo.license ?? null);

    const remoteFormatVersion = remoteRecord.metadata?.format_version;
    const formatVersion =
      typeof remoteFormatVersion === 'number' &&
      Number.isInteger(remoteFormatVersion) &&
      remoteFormatVersion >= 1
        ? remoteFormatVersion
        : fallbackFormatVersion;

    patches.push({
      id: repo.id,
      patch: buildUpsertVectorIndexPatch(repo, currentIdentity, {
        indexedAt,
        license,
        formatVersion,
      }),
    });
  }

  return {
    status: patches.length > 0 ? 'recovered' : 'remote-empty',
    recoveredCount: patches.length,
    checkedCount,
    localIndexedCount,
    remoteVectorCount,
    remoteDimensions,
    patches,
  };
}

/**
 * 全量/增量重建向量索引
 * 遍历已分析仓库，分批生成 embedding 并 upsert 到 Worker
 * @param readmeFetcher 可选：获取仓库 README 内容的函数 (owner, repo) => content
 */
export interface IndexProgress {
  phase: 'readme' | 'embedding' | 'uploading';
  done: number;
  total: number;
  /** True while background indexing is yielded for an active foreground search. */
  pausedForQuery?: boolean;
}

/**
 * 判断 embedding 错误是否属于"输入过长"类（如硅基流动 20015）。
 * 这类错误的特点是：batch 中某一条超 token 限制导致整批失败，
 * 可以通过降级为逐条 embed 来隔离出真正超限的那条。
 * 只匹配明确的长度/token 关键词，避免把通用 400/配置错误误判为可重试。
 */
export function looksLikeLengthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /\b20015\b/.test(msg) ||
    /input length/i.test(msg) ||
    /maximum token/i.test(msg) ||
    /token limit/i.test(msg) ||
    /too long/i.test(msg)
  );
}

/**
 * 判断错误是否属于「可以拆分批次重试」的请求体问题。
 *
 * 典型场景：上游网关拒绝整批 body（400 invalid_json / invalid request body），
 * 往往只由一条脏数据或请求体过大引起。二分拆分后能够隔离出坏数据，
 * 保住整批其余向量。只匹配明确的 body 类关键词，避免把参数缺失等
 * 不可恢复的 400 也当成可重试。
 */
export function looksLikeSplitRetryError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /invalid_json/i.test(msg) ||
    /invalid json/i.test(msg) ||
    /\u8bf7\u6c42\u4f53\u4e0d\u662f\u6709\u6548\u7684\s*JSON/i.test(msg) ||
    /invalid request body/i.test(msg) ||
    /body (?:is )?too large/i.test(msg) ||
    /request entity too large/i.test(msg)
  );
}

/**
 * 对文本做截断，保留下限 256 字符。
 */
export function truncateForRetry(text: string, maxChars: number): string {
  return text.slice(0, Math.max(256, Math.min(text.length, maxChars)));
}

/**
 * 批量 embed，带二分拆分重试 + 单条长度截断。
 * - 正常路径：一次 batch 调用，快。
 * - body 类错误（400 invalid_json / 请求体过大）：二分拆分批次重试，
 *   递归到单条；单条仍被拒则跳过这条脏数据（返回 null），保住同批其余向量。
 * - 长度类错误（如硅基流动 20015）：拆分到单条后按递减长度截断重试。
 * - 其他错误（auth/5xx/网络/429）：直接 rethrow，交由上层处理。
 * 返回稀疏数组：成功位置为向量，彻底失败的位置为 null。
 */
export async function embedWithFallback(
  texts: string[],
  embeddingClient: EmbeddingProvider,
  signal: AbortSignal | undefined,
  retryMaxChars: number,
): Promise<(number[] | null)[]> {
  const results: (number[] | null)[] = new Array(texts.length).fill(null);
  if (texts.length === 0) return results;

  const embedSlice = async (slice: string[]): Promise<number[][]> => {
    const vectors = await embeddingClient.embed(slice, 'document', signal);
    if (Array.isArray(vectors) && vectors.length >= slice.length) {
      return vectors.slice(0, slice.length);
    }
    throw new Error(
      `Embedding API returned ${vectors?.length ?? 0} vectors for ${slice.length} texts`,
    );
  };

  const embedSingleWithTruncation = async (original: string): Promise<number[] | null> => {
    // 截断重试阶梯：每步严格递减，保留下限 256
    const firstLimit = Math.max(256, Math.min(retryMaxChars, Math.floor(original.length / 2)));
    const secondLimit = Math.max(256, Math.floor(firstLimit / 2));
    const candidates = [
      original,
      truncateForRetry(original, firstLimit),
      truncateForRetry(original, secondLimit),
    ].filter((c, idx, arr) => idx === 0 || c.length < (arr[idx - 1]?.length ?? Infinity));
    for (const candidate of candidates) {
      if (!candidate) return null; // 空文本直接跳过
      try {
        const v = await embeddingClient.embed([candidate], 'document', signal);
        if (Array.isArray(v) && v.length === 1 && Array.isArray(v[0])) {
          return v[0];
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.message === 'Aborted')) {
          throw new Error('Aborted');
        }
        // 限流错误必须原样向上抛出，交给 EmbeddingClient 退避；不能当成截断重试
        if (isRateLimitError(err)) throw err;
        // 仍是长度错误 → 尝试更短的候选；非长度错误（5xx/network/auth）立即抛出
        if (!looksLikeLengthError(err)) {
          throw err;
        }
      }
    }
    return null;
  };

  const runRange = async (start: number, end: number): Promise<void> => {
    if (signal?.aborted) throw new Error('Aborted');
    const slice = texts.slice(start, end);
    try {
      const vectors = await embedSlice(slice);
      for (let i = 0; i < slice.length; i++) results[start + i] = vectors[i];
      return;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.message === 'Aborted')) {
        throw new Error('Aborted');
      }
      // 先按 HTTP 状态码识别限流：429 不能被长度/body 规则拆分或吞掉，
      // 否则会绕过共享冷却，继续放大限流雪崩。
      if (isRateLimitError(err)) throw err;
      const lengthError = looksLikeLengthError(err);
      const bodyError = looksLikeSplitRetryError(err);

      if (slice.length === 1) {
        if (lengthError) {
          results[start] = await embedSingleWithTruncation(slice[0]);
          return;
        }
        // 单条仍被判定为 body 非法：跳过这条脏数据，不拖垮整批
        if (bodyError) return;
        throw err;
      }
      if (!lengthError && !bodyError) throw err;

      // 二分拆分重试：只让真正有问题的那条失败
      const mid = start + Math.floor((end - start) / 2);
      await runRange(start, mid);
      await runRange(mid, end);
    }
  };

  await runRange(0, texts.length);
  return results;
}

/** 默认向量嵌入并发批次数（1-8 可配，默认 3 提升大星标库建库吞吐） */
export const DEFAULT_EMBED_CONCURRENCY = 3;
/** 单次索引任务中 GraphQL README 批量拉取的最大并发上限 */
const MAX_README_BATCH_CONCURRENCY = 2;
/** REST README 降级拉取的跨 worker 全局并发上限 */
const GLOBAL_REST_README_CONCURRENCY = 5;

function createSemaphore(maxConcurrency: number) {
  const limit = Math.max(1, Math.floor(maxConcurrency));
  let active = 0;
  type QueueEntry = {
    resolve: () => void;
    reject: (error: Error) => void;
    signal?: AbortSignal;
    onAbort?: () => void;
  };
  const queue: QueueEntry[] = [];

  const release = (): void => {
    active = Math.max(0, active - 1);
    while (queue.length > 0 && active < limit) {
      const next = queue.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.reject(new Error('Aborted'));
        continue;
      }
      active += 1;
      next.resolve();
      return;
    }
  };

  const acquire = (signal?: AbortSignal, shouldStop?: () => boolean): Promise<void> => {
    if (signal?.aborted) return Promise.reject(new Error('Aborted'));
    if (shouldStop?.()) return Promise.reject(new Error('Stopped'));
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry: QueueEntry = { resolve, reject, signal };
      if (signal) {
        const onAbort = () => {
          const idx = queue.indexOf(entry);
          if (idx >= 0) queue.splice(idx, 1);
          reject(new Error('Aborted'));
        };
        entry.onAbort = onAbort;
        signal.addEventListener('abort', onAbort, { once: true });
      }
      queue.push(entry);
    });
  };

  const run = async <T>(
    fn: () => Promise<T>,
    signal?: AbortSignal,
    shouldStop?: () => boolean,
  ): Promise<T> => {
    await acquire(signal, shouldStop);
    try {
      if (signal?.aborted) throw new Error('Aborted');
      if (shouldStop?.()) throw new Error('Stopped');
      return await fn();
    } finally {
      release();
    }
  };

  const rejectWaiting = (reason: Error): void => {
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      next.reject(reason);
    }
  };

  return { run, rejectWaiting };
}

export async function indexAllRepos(
  repos: Repository[],
  embeddingClient: EmbeddingProvider,
  vectorService: VectorStore,
  options: {
    batchSize?: number;
    onProgress?: (progress: IndexProgress) => void;
    signal?: AbortSignal;
    readmeFetcher?: (owner: string, repo: string, signal?: AbortSignal) => Promise<string>;
    readmeBatchFetcher?: (
      fullNames: string[],
      signal?: AbortSignal,
    ) => Promise<Map<string, string>>;
    indexMode?: 'description' | 'readme';
    readmeMaxChars?: number;
    incremental?: boolean;
    onRepoIndexed?: (repoId: number) => void;
    /** 同时进行的 batch 数量，默认 3（合法范围 1-8） */
    embedConcurrency?: number;
    /** 当前存储的格式版本号 */
    formatVersion?: number;
    /** 最新格式版本号（EMBEDDING_FORMAT_VERSION） */
    currentFormatVersion?: number;
    /** 当前向量索引身份（存储后端 + embedding 模型/维度） */
    currentIdentity?: string;
    /** 可选调度器实例（默认使用全局共享调度器） */
    scheduler?: EmbeddingScheduler;
  } = {},
): Promise<{
  indexed: number;
  skipped: number;
  errors: number;
  error?: string;
  indexedRepoIds: number[];
}> {
  const {
    batchSize = 32,
    onProgress,
    signal,
    readmeFetcher,
    readmeBatchFetcher,
    indexMode = 'readme',
    readmeMaxChars = 6000,
    incremental,
    onRepoIndexed,
  } = options;

  if (!Number.isInteger(batchSize) || batchSize <= 0) {
    throw new Error('batchSize must be a positive integer');
  }
  const embedConcurrency =
    Number.isInteger(options.embedConcurrency) && (options.embedConcurrency ?? 0) > 0
      ? Math.min(options.embedConcurrency as number, 8)
      : DEFAULT_EMBED_CONCURRENCY;

  const indexable = selectIndexableRepos(repos, {
    incremental,
    formatVersion: options.formatVersion,
    currentFormatVersion: options.currentFormatVersion,
    currentIdentity: options.currentIdentity,
  });
  let indexed = 0;
  let errors = 0;
  let lastError = '';
  const indexedRepoIds: number[] = [];

  // 仅在 readme 模式下按批流式获取 README，避免整库预抓取和全量 readmeCache 常驻内存
  const shouldFetchReadme = indexMode === 'readme' && Boolean(readmeBatchFetcher || readmeFetcher);
  let fetchedReadmes = 0;
  let uploadStarted = false;
  // 限流或致命初始化错误熔断：立即停止发送剩余批次，避免 429 雪崩或对上千个仓库重复触发相同初始化故障。
  let stopRequested = false;
  let stopReason: 'rate-limit' | 'fatal' | null = null;
  // 有界 README 并发信号量：最多允许 Math.min(2, embedConcurrency) 个批次同时拉取 GraphQL README
  const readmeBatchSemaphore = createSemaphore(
    Math.min(MAX_README_BATCH_CONCURRENCY, embedConcurrency),
  );
  // REST 降级跨 worker 共享并发池（全局上限 5），防止多 worker 同时降级时并发放大
  const restReadmeSemaphore = createSemaphore(GLOBAL_REST_README_CONCURRENCY);

  const isAbortReason = (err: unknown): boolean =>
    Boolean(signal?.aborted) ||
    (err instanceof Error && (err.name === 'AbortError' || err.message === 'Aborted'));

  const isStoppedReason = (err: unknown): boolean =>
    err instanceof Error && err.message === 'Stopped';

  const fetchBatchReadmes = async (batch: Repository[]): Promise<Map<string, string>> => {
    if (!shouldFetchReadme || batch.length === 0) {
      return new Map();
    }
    if (signal?.aborted) throw new Error('Aborted');
    if (stopRequested) throw new Error('Stopped');

    if (readmeBatchFetcher) {
      try {
        const fetched = await readmeBatchSemaphore.run(
          () =>
            readmeBatchFetcher(
              batch.map((repo) => repo.full_name),
              signal,
            ),
          signal,
          () => stopRequested,
        );
        if (signal?.aborted) throw new Error('Aborted');
        if (stopRequested) throw new Error('Stopped');
        return fetched;
      } catch (err) {
        if (isAbortReason(err)) throw new Error('Aborted');
        if (isStoppedReason(err)) throw err;
        if (!readmeFetcher) {
          return new Map();
        }
      }
    }

    const batchReadmes = new Map<string, string>();
    if (!readmeFetcher) return batchReadmes;

    let cursor = 0;
    const workers = Array.from(
      { length: Math.min(GLOBAL_REST_README_CONCURRENCY, batch.length) },
      async () => {
        while (cursor < batch.length) {
          if (signal?.aborted) throw new Error('Aborted');
          if (stopRequested) throw new Error('Stopped');
          const repo = batch[cursor++];
          const [owner, name] = repo.full_name.split('/');
          try {
            const readme = await restReadmeSemaphore.run(
              () => readmeFetcher(owner, name, signal),
              signal,
              () => stopRequested,
            );
            if (signal?.aborted) throw new Error('Aborted');
            if (readme) {
              batchReadmes.set(repo.full_name, readme);
            }
          } catch (err) {
            if (isAbortReason(err)) throw new Error('Aborted');
            if (isStoppedReason(err)) throw err;
          }
        }
      },
    );
    await Promise.all(workers);
    return batchReadmes;
  };

  const totalBatches = Math.ceil(indexable.length / batchSize);
  let completedBatches = 0;
  let attemptedRepos = 0;

  const runBatch = async (start: number): Promise<void> => {
    const batch = indexable.slice(start, start + batchSize);
    let texts: string[];
    if (shouldFetchReadme) {
      let batchReadmes: Map<string, string>;
      try {
        batchReadmes = await fetchBatchReadmes(batch);
      } catch (err) {
        if (isStoppedReason(err)) {
          attemptedRepos -= batch.length;
          return;
        }
        throw err;
      }
      if (signal?.aborted) throw new Error('Aborted');
      if (stopRequested) {
        attemptedRepos -= batch.length;
        return;
      }
      fetchedReadmes = Math.min(fetchedReadmes + batch.length, indexable.length);
      if (!uploadStarted) {
        onProgress?.({ phase: 'readme', done: fetchedReadmes, total: indexable.length });
      }
      texts = batch.map((repo) =>
        buildEmbeddingText(repo, batchReadmes.get(repo.full_name), readmeMaxChars),
      );
    } else {
      texts = batch.map((repo) => buildEmbeddingText(repo, undefined, readmeMaxChars));
    }

    try {
      // 1. 调用 Embedding API 生成向量（带二分拆分重试 + 单条失败隔离 + 截断重试）
      //    长度类 / body 类错误会拆分批次，避免一条脏数据拖垮整批
      const vectors = await embedWithFallback(texts, embeddingClient, signal, readmeMaxChars);

      // 2. 组装成功项的 Vectorize 格式（跳过 null 的失败项）
      const vectorizeVectors: VectorizeVector[] = [];
      let batchErrors = 0;
      for (let j = 0; j < batch.length; j++) {
        const vec = vectors[j];
        if (vec && Array.isArray(vec)) {
          vectorizeVectors.push({
            id: String(batch[j].id),
            values: vec,
            metadata: {
              full_name: batch[j].full_name,
              description: batch[j].description || '',
              language: batch[j].language || '',
              stars: batch[j].stargazers_count || 0,
              tags: batch[j].ai_tags || [],
              // 历史/导入数据 license 可能是 GitHub 对象或数字；统一经 normalizeLicense
              // 降为 SPDX id / 哨兵，避免把 "[object Object]" 写入向量元数据。
              license: normalizeLicense(batch[j].license),
              indexed_at: new Date().toISOString(),
              format_version: EMBEDDING_FORMAT_VERSION,
              ...(options.currentIdentity ? { index_identity: options.currentIdentity } : {}),
            },
          });
        } else {
          batchErrors++;
        }
      }

      // 3. upsert 到 Worker（仅当有成功向量时）
      //    Vectorize upsert 是原子的，但用返回的 upserted 数量计数更严谨
      if (vectorizeVectors.length > 0) {
        uploadStarted = true;
        onProgress?.({ phase: 'uploading', done: completedBatches + 1, total: totalBatches });
        const upsertResult = await vectorService.upsert(vectorizeVectors, signal);
        const upsertedCount =
          typeof upsertResult?.upserted === 'number'
            ? Math.min(upsertResult.upserted, vectorizeVectors.length)
            : vectorizeVectors.length;
        indexed += upsertedCount;
        // 仅标记确认 upserted 的 repo（按顺序）
        for (let j = 0; j < upsertedCount; j++) {
          const repoId = parseInt(vectorizeVectors[j].id, 10);
          indexedRepoIds.push(repoId);
          onRepoIndexed?.(repoId);
        }
        // 若 worker 返回的 upserted 少于发送数，差额计入 errors
        const notUpserted = vectorizeVectors.length - upsertedCount;
        if (notUpserted > 0) {
          batchErrors += notUpserted;
        }
      }
      if (batchErrors > 0) {
        errors += batchErrors;
        lastError = `${batchErrors} text(s) failed embedding (likely over token limit or invalid text)`;
      }
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.message === 'Aborted')) {
        throw new Error('Aborted');
      }
      lastError = err instanceof Error ? err.message : String(err);
      console.error(`Batch ${start}-${start + batch.length} failed:`, err);
      errors += batch.length;
      if (isRateLimitError(err) || isFatalEmbeddingEnvironmentError(err)) {
        // 限流重试耗尽或遇到不可恢复的环境/模型初始化故障：暂停队列并唤醒正在等待 README 信号量的批次
        stopRequested = true;
        if (!stopReason) {
          stopReason = isRateLimitError(err) ? 'rate-limit' : 'fatal';
        }
        const stopErr = new Error('Stopped');
        readmeBatchSemaphore.rejectWaiting(stopErr);
        restReadmeSemaphore.rejectWaiting(stopErr);
      }
    } finally {
      completedBatches++;
      uploadStarted = true;
      onProgress?.({ phase: 'embedding', done: completedBatches, total: totalBatches });
    }
  };

  if (shouldFetchReadme && indexable.length > 0) {
    onProgress?.({ phase: 'readme', done: 0, total: indexable.length });
  }

  // 固定数量 worker 从同一个游标取批次：串行（concurrency=1）时与旧版完全一致
  const scheduler = options.scheduler ?? sharedEmbeddingScheduler;
  const schedulerKey = embeddingClient.schedulerKey;
  let nextStart = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      if (signal?.aborted) throw new Error('Aborted');
      if (stopRequested) return;
      if (schedulerKey) {
        await scheduler.waitIfPreempted(schedulerKey, signal, (paused) => {
          onProgress?.({
            phase: 'embedding',
            done: completedBatches,
            total: totalBatches,
            pausedForQuery: paused,
          });
        });
      }
      if (signal?.aborted) throw new Error('Aborted');
      if (stopRequested) return;
      const start = nextStart;
      if (start >= indexable.length) return;
      nextStart += batchSize;
      attemptedRepos += Math.min(batchSize, indexable.length - start);
      await runBatch(start);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(embedConcurrency, totalBatches) }, () => worker()),
  );

  if (stopRequested && attemptedRepos < indexable.length) {
    // 未发送的批次也计为失败，让 UI 最终（增量模式）重新尝试这些仓库
    const unattempted = indexable.length - attemptedRepos;
    errors += unattempted;
    const reasonText =
      stopReason === 'fatal'
        ? `indexing stopped due to initialization error; ${unattempted} repo(s) not sent`
        : `indexing paused by rate limit; ${unattempted} repo(s) not sent`;
    lastError = lastError ? `${lastError} — ${reasonText}` : reasonText;
  }

  return {
    indexed,
    skipped: repos.length - indexable.length,
    errors,
    error: lastError || undefined,
    indexedRepoIds,
  };
}
