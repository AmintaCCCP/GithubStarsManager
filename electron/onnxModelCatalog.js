'use strict';

const BUILTIN_EMBEDDING_MODELS = [
  {
    id: 'bge-small-zh-v1.5',
    task: 'embedding',
    hfRepoId: 'Xenova/bge-small-zh-v1.5',
    displayName: 'BGE-Small-ZH v1.5 (int8)',
    dimensions: 512,
    sizeMB: 24,
    quantization: 'int8',
    languageScope: 'zh',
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

const BUILTIN_RERANK_MODELS = [
  {
    id: 'ms-marco-MiniLM-L-6-v2',
    task: 'rerank',
    hfRepoId: 'Xenova/ms-marco-MiniLM-L-6-v2',
    displayName: 'MS-MARCO MiniLM-L6-v2 (int8)',
    sizeMB: 23,
    quantization: 'int8',
    languageScope: 'en',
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
    files: [
      { path: 'config.json' },
      { path: 'tokenizer.json' },
      { path: 'tokenizer_config.json' },
      { path: 'onnx/model_quantized.onnx' },
    ],
  },
];

const ALL_BUILTIN_ONNX_MODELS = [...BUILTIN_EMBEDDING_MODELS, ...BUILTIN_RERANK_MODELS];

function findOnnxModelPreset(modelId) {
  return ALL_BUILTIN_ONNX_MODELS.find((m) => m.id === modelId) || null;
}

module.exports = {
  BUILTIN_EMBEDDING_MODELS,
  BUILTIN_RERANK_MODELS,
  ALL_BUILTIN_ONNX_MODELS,
  findOnnxModelPreset,
};
