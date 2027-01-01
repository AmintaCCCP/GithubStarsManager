import type { EmbeddingProviderType, VectorSearchConfig, VectorStorageBackend } from '../types';

export type BuiltinOnnxModelTask = 'embedding' | 'rerank';

export interface BuiltinOnnxModelFileSpec {
  path: string;
  /** Optional SHA-256 hex digest when pinned; falls back to LFS/ETag digest when available. */
  sha256?: string;
}

export interface BuiltinOnnxModelPreset {
  id: string;
  task: BuiltinOnnxModelTask;
  hfRepoId: string;
  displayName: string;
  dimensions?: number;
  sizeMB: number;
  quantization: 'int8';
  languageScope: 'zh' | 'en' | 'multilingual';
  recommended?: boolean;
  languagesKey: string;
  descriptionKey: string;
  /** Optional query/document prefix required by models such as E5. */
  queryPrefix?: string;
  documentPrefix?: string;
  /** Relative files inside the HF repository required for offline ONNX inference. */
  files: readonly BuiltinOnnxModelFileSpec[];
}

export const DEFAULT_BUILTIN_EMBEDDING_MODEL_ID = 'bge-small-zh-v1.5';
export const DEFAULT_BUILTIN_RERANK_MODEL_ID = 'ms-marco-MiniLM-L-6-v2';

export const BUILTIN_EMBEDDING_MODELS: readonly BuiltinOnnxModelPreset[] = [
  {
    id: 'bge-small-zh-v1.5',
    task: 'embedding',
    hfRepoId: 'Xenova/bge-small-zh-v1.5',
    displayName: 'BGE-Small-ZH v1.5 (int8)',
    dimensions: 512,
    sizeMB: 24,
    quantization: 'int8',
    languageScope: 'zh',
    recommended: true,
    languagesKey: 'model-lang-zh-en',
    descriptionKey: 'model-desc-bge-small-zh',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
  {
    id: 'bge-small-en-v1.5',
    task: 'embedding',
    hfRepoId: 'Xenova/bge-small-en-v1.5',
    displayName: 'BGE-Small-EN v1.5 (int8)',
    dimensions: 384,
    sizeMB: 33,
    quantization: 'int8',
    languageScope: 'en',
    languagesKey: 'model-lang-en',
    descriptionKey: 'model-desc-bge-small-en',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
  {
    id: 'multilingual-e5-small',
    task: 'embedding',
    hfRepoId: 'Xenova/multilingual-e5-small',
    displayName: 'Multilingual-E5-Small (int8)',
    dimensions: 384,
    sizeMB: 118,
    quantization: 'int8',
    languageScope: 'multilingual',
    languagesKey: 'model-lang-multilingual',
    descriptionKey: 'model-desc-multilingual-e5',
    queryPrefix: 'query: ',
    documentPrefix: 'passage: ',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
];

export const BUILTIN_RERANK_MODELS: readonly BuiltinOnnxModelPreset[] = [
  {
    id: 'ms-marco-MiniLM-L-6-v2',
    task: 'rerank',
    hfRepoId: 'Xenova/ms-marco-MiniLM-L-6-v2',
    displayName: 'MS-MARCO MiniLM-L6-v2 (int8)',
    sizeMB: 23,
    quantization: 'int8',
    languageScope: 'en',
    recommended: true,
    languagesKey: 'model-lang-en-fast',
    descriptionKey: 'model-desc-ms-marco-minilm',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
  {
    id: 'bge-reranker-base',
    task: 'rerank',
    hfRepoId: 'Xenova/bge-reranker-base',
    displayName: 'BGE-Reranker-Base (int8)',
    sizeMB: 280,
    quantization: 'int8',
    languageScope: 'multilingual',
    languagesKey: 'model-lang-zh-en',
    descriptionKey: 'model-desc-bge-reranker-base',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
  {
    id: 'bge-reranker-v2-m3',
    task: 'rerank',
    hfRepoId: 'onnx-community/bge-reranker-v2-m3-ONNX',
    displayName: 'BGE-Reranker-v2-M3 (int8)',
    sizeMB: 570,
    quantization: 'int8',
    languageScope: 'multilingual',
    languagesKey: 'model-lang-multilingual',
    descriptionKey: 'model-desc-bge-reranker-v2-m3',
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
];

export const BUILTIN_EMBEDDING_PRESETS = BUILTIN_EMBEDDING_MODELS;
export const BUILTIN_RERANK_PRESETS = BUILTIN_RERANK_MODELS;

export const ALL_BUILTIN_ONNX_MODELS: readonly BuiltinOnnxModelPreset[] = [
  ...BUILTIN_EMBEDDING_MODELS,
  ...BUILTIN_RERANK_MODELS,
];

export interface ModelDownloadMirrorPreset {
  id: 'huggingface' | 'hf-mirror';
  baseUrl: string;
  url: string;
  labelKey: string;
}

export const MODEL_DOWNLOAD_MIRROR_PRESETS: readonly ModelDownloadMirrorPreset[] = [
  { id: 'huggingface', baseUrl: 'https://huggingface.co', url: '', labelKey: 'mirror-huggingface' },
  {
    id: 'hf-mirror',
    baseUrl: 'https://hf-mirror.com',
    url: 'https://hf-mirror.com',
    labelKey: 'mirror-hf-mirror',
  },
];

export function getBuiltinEmbeddingModel(modelId?: string): BuiltinOnnxModelPreset {
  return BUILTIN_EMBEDDING_MODELS.find((m) => m.id === modelId) ?? BUILTIN_EMBEDDING_MODELS[0];
}

export function getBuiltinEmbeddingPreset(
  modelId?: string,
): BuiltinOnnxModelPreset & { dimensions: number } {
  const preset = getBuiltinEmbeddingModel(modelId);
  return {
    ...preset,
    dimensions: preset.dimensions ?? 512,
  };
}

export function getBuiltinRerankModel(modelId?: string): BuiltinOnnxModelPreset {
  return BUILTIN_RERANK_MODELS.find((m) => m.id === modelId) ?? BUILTIN_RERANK_MODELS[0];
}

/**
 * Resolve active vector storage backend:
 * - explicit storageBackend wins
 * - legacy configs with a non-empty workerUrl default to 'cloudflare'
 * - otherwise default to 'local'
 */
export function resolveVectorStorageBackend(
  config?: Pick<VectorSearchConfig, 'storageBackend' | 'workerUrl'> | null,
): VectorStorageBackend {
  if (config?.storageBackend === 'local' || config?.storageBackend === 'cloudflare') {
    return config.storageBackend;
  }
  if (config?.workerUrl?.trim()) {
    return 'cloudflare';
  }
  return 'local';
}

/**
 * Resolve active embedding provider:
 * - explicit embeddingProvider wins
 * - legacy configs with a bound embeddingConfigId default to 'external-api'
 * - otherwise default to 'builtin-onnx'
 */
export function resolveEmbeddingProvider(
  config?: Pick<VectorSearchConfig, 'embeddingProvider' | 'embeddingConfigId' | 'workerUrl'> | null,
): EmbeddingProviderType {
  if (
    config?.embeddingProvider === 'builtin-onnx' ||
    config?.embeddingProvider === 'external-api'
  ) {
    return config.embeddingProvider;
  }
  if (config?.embeddingConfigId?.trim() || config?.workerUrl?.trim()) {
    return 'external-api';
  }
  return 'builtin-onnx';
}
