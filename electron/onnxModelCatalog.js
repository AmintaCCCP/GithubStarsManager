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
      {
        path: 'config.json',
        sha256: 'd4193ead3a810fd694fa8a31d7fc72fbaebc0668b603e398734bf2f6538ff42f',
      },
      {
        path: 'tokenizer.json',
        sha256: '48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26',
      },
      {
        path: 'tokenizer_config.json',
        sha256: 'e6f3b96db926a37d4039995fbf5ad17de158dfb8f6343d607e4dbaad18d75f5a',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: '15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc',
      },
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
      {
        path: 'config.json',
        sha256: 'fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350',
      },
      {
        path: 'tokenizer.json',
        sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
      },
      {
        path: 'tokenizer_config.json',
        sha256: '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4',
      },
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
      {
        path: 'config.json',
        sha256: 'cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1',
      },
      {
        path: 'tokenizer.json',
        sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
      },
      {
        path: 'tokenizer_config.json',
        sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
      },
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
      {
        path: 'config.json',
        sha256: 'd827779a72d27ae68cf878a6fc2e954542663fe21ca515d9f4783fc96be2d37e',
      },
      {
        path: 'tokenizer.json',
        sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66',
      },
      {
        path: 'tokenizer_config.json',
        sha256: '0b29c7bfc889e53b36d9dd3e686dd4300f6525110eaa98c76a5dafceb2029f53',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: 'e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe',
      },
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
      {
        path: 'config.json',
        sha256: 'b6575b9d5be20d6747417c8e20c5a0db1636356e0b6d422d7244c628423c4d4c',
      },
      {
        path: 'tokenizer.json',
        sha256: '48564c5c7d3fa64d85d95e65414a542385f88b0f128fd8d4163fd7a57f2be05c',
      },
      {
        path: 'tokenizer_config.json',
        sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: 'dd98f3e67837d23210a6b7550c08cced4f61845b940ac45be3565840a10f3244',
      },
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
      {
        path: 'config.json',
        sha256: '122e922dcfed6503c8721e6fe1daf090340c3d95ca7f3aa3a72730b321a51cfd',
      },
      {
        path: 'tokenizer.json',
        sha256: '8bf8afbfd11306bd872018c53bfdf2e160a56f8edbcf49933324404791c148d3',
      },
      {
        path: 'tokenizer_config.json',
        sha256: 'b87c8703482b0300d3da30e201519aa641f6a450f5eb5bf1e624afbf70c74d80',
      },
      {
        path: 'onnx/model_quantized.onnx',
        sha256: '912fc1215c2dbff6499700534bd8d31253af01573861abbfc43afd1fab6cce5d',
      },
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
