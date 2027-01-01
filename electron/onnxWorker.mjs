/**
 * Dedicated background utilityProcess / child_process worker for local ONNX
 * Embedding and Cross-Encoder Rerank inference using @huggingface/transformers.
 *
 * Keeps CPU-intensive WASM / ONNX tensor operations completely off the Electron
 * main thread and renderer UI thread.
 */
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const modelsRoot = process.env.GSM_ONNX_MODELS_ROOT || '';
const preferWasm = process.env.GSM_ONNX_PREFER_WASM !== '0';

const canceledRequests = new Set();
let transformersPromise = null;
let transformersLoader = null;
let embeddingPipeline = null;
let rerankPipeline = null;

function createSharpStub() {
  const stub = function sharpDisabledStub() {
    throw new Error('Image processing ("sharp") is disabled in the text-only local ONNX worker.');
  };
  stub.default = stub;
  return stub;
}

function normalizeWasmExecutionProviders(executionProviders) {
  if (!Array.isArray(executionProviders) || executionProviders.length === 0) {
    return ['wasm'];
  }
  const mapped = [];
  let hasWasm = false;
  for (const ep of executionProviders) {
    const name = typeof ep === 'string' ? ep : ep?.name;
    if (name === 'wasm') {
      if (!hasWasm) {
        mapped.push(ep);
        hasWasm = true;
      }
      continue;
    }
    if (name === 'cpu' || name === 'coreml' || name === 'dml' || name === 'cuda') {
      if (!hasWasm) {
        mapped.push('wasm');
        hasWasm = true;
      }
      continue;
    }
    mapped.push(ep);
  }
  return mapped.length > 0 ? mapped : ['wasm'];
}

function createOrtWebFallback(ortWeb) {
  if (ortWeb?.env?.wasm) {
    ortWeb.env.wasm.proxy = false;
    ortWeb.env.wasm.numThreads = 1;
  }
  const wrapOptions = (opts) => {
    if (!opts || typeof opts !== 'object') {
      return { executionProviders: ['wasm'] };
    }
    return {
      ...opts,
      executionProviders: normalizeWasmExecutionProviders(opts.executionProviders),
    };
  };
  const wrapped = {
    ...ortWeb,
    InferenceSession: {
      ...ortWeb.InferenceSession,
      create: (arg0, arg1, arg2, arg3) => {
        if (typeof arg1 === 'number' && typeof arg2 === 'number') {
          return ortWeb.InferenceSession.create(arg0, arg1, arg2, wrapOptions(arg3));
        }
        return ortWeb.InferenceSession.create(arg0, wrapOptions(arg1));
      },
    },
  };
  wrapped.default = wrapped;
  return wrapped;
}

/**
 * Loads @huggingface/transformers via its CommonJS Node entry while intercepting:
 * 1. `sharp`: never loaded — our worker only performs text embedding and text
 *    cross-encoder rerank, so native libvips/sharp binaries are unnecessary and
 *    break cross-arch Electron builds (e.g. darwin-arm64 built on x64 runners).
 * 2. `onnxruntime-node`: prefers the native binding when available, and falls
 *    back to `onnxruntime-web` (Node WASM) when a platform lacks a native binary
 *    (e.g. darwin-x64) or native dlopen fails.
 */
function loadDefaultTransformers(options = {}) {
  const { forceReload = false, simulateNativeLoadFailure } = options;
  const requireFromHere = createRequire(import.meta.url);
  if (forceReload) {
    try {
      const resolved = requireFromHere.resolve('@huggingface/transformers');
      delete requireFromHere.cache[resolved];
    } catch {
      // Ignore if not yet cached.
    }
  }

  const originalLoad = Module._load;
  Module._load = function patchedModuleLoad(request, parent, isMain) {
    if (request === 'sharp' || request.startsWith('sharp/')) {
      return createSharpStub();
    }
    if (request === 'onnxruntime-node') {
      try {
        if (typeof simulateNativeLoadFailure === 'function') {
          simulateNativeLoadFailure(request);
        }
        return originalLoad.call(this, request, parent, isMain);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[onnxWorker] Failed to load native onnxruntime-node, falling back to onnxruntime-web WASM: ${message}`,
        );
        const ortWeb = originalLoad.call(this, 'onnxruntime-web', parent, false);
        return createOrtWebFallback(ortWeb);
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  try {
    return requireFromHere('@huggingface/transformers');
  } finally {
    Module._load = originalLoad;
  }
}

function postMessageToParent(message) {
  if (process.parentPort && typeof process.parentPort.postMessage === 'function') {
    process.parentPort.postMessage(message);
  } else if (typeof process.send === 'function') {
    process.send(message);
  }
}

async function getTransformers() {
  if (!transformersPromise) {
    transformersPromise = (async () => {
      const mod = transformersLoader ? await transformersLoader() : loadDefaultTransformers();
      mod.env.allowRemoteModels = false;
      mod.env.allowLocalModels = true;
      if (modelsRoot) {
        mod.env.localModelPath = modelsRoot.endsWith(path.sep)
          ? modelsRoot
          : `${modelsRoot}${path.sep}`;
      }
      if (preferWasm && mod.env?.backends?.onnx?.wasm) {
        mod.env.backends.onnx.wasm.proxy = false;
      }
      return mod;
    })().catch((err) => {
      transformersPromise = null;
      throw err;
    });
  }
  return transformersPromise;
}

function disposeValue(value) {
  if (!value) return;
  try {
    const result = value.dispose?.();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // Disposal is best-effort.
  }
}

function disposeEmbeddingPipeline(pipeline) {
  if (!pipeline) return;
  if (typeof pipeline.dispose === 'function') {
    disposeValue(pipeline);
  } else {
    disposeValue(pipeline.model);
  }
}

function disposeRerankPipeline(rerank) {
  if (!rerank) return;
  disposeValue(rerank.tokenizer);
  disposeValue(rerank.model);
}

function evictCacheEntry(entry, dispose) {
  if (!entry) return;
  entry.disposed = true;
  if (entry.value) {
    dispose(entry.value);
    entry.value = null;
  }
}

function getCachedPipeline(kind, modelId, load, dispose) {
  const current = kind === 'embedding' ? embeddingPipeline : rerankPipeline;
  if (current && current.modelId === modelId) {
    return current.promise;
  }
  if (current) {
    evictCacheEntry(current, dispose);
  }

  const entry = {
    modelId,
    disposed: false,
    value: null,
    promise: null,
  };
  entry.promise = (async () => {
    const value = await load();
    if (entry.disposed) {
      dispose(value);
      return value;
    }
    entry.value = value;
    return value;
  })().catch((err) => {
    const cache = kind === 'embedding' ? embeddingPipeline : rerankPipeline;
    if (cache === entry) {
      if (kind === 'embedding') {
        embeddingPipeline = null;
      } else {
        rerankPipeline = null;
      }
    }
    throw err;
  });
  if (kind === 'embedding') {
    embeddingPipeline = entry;
  } else {
    rerankPipeline = entry;
  }
  return entry.promise;
}

async function getEmbeddingPipeline(modelId) {
  return getCachedPipeline(
    'embedding',
    modelId,
    async () => {
      const { pipeline } = await getTransformers();
      return pipeline('feature-extraction', modelId, {
        local_files_only: true,
        dtype: 'q8',
        device: 'cpu',
      });
    },
    disposeEmbeddingPipeline,
  );
}

async function getRerankPipeline(modelId) {
  return getCachedPipeline(
    'rerank',
    modelId,
    async () => {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await getTransformers();
      const tokenizer = await AutoTokenizer.from_pretrained(modelId, { local_files_only: true });
      const model = await AutoModelForSequenceClassification.from_pretrained(modelId, {
        local_files_only: true,
        dtype: 'q8',
        device: 'cpu',
      });
      return { tokenizer, model };
    },
    disposeRerankPipeline,
  );
}

function evictMatchingPipelines(task, modelId) {
  const matchesTask = task !== 'embedding' && task !== 'rerank';
  const matchesModel = (entry) => !modelId || entry?.modelId === modelId;
  if (matchesTask || task === 'embedding') {
    if (matchesModel(embeddingPipeline)) {
      evictCacheEntry(embeddingPipeline, disposeEmbeddingPipeline);
      embeddingPipeline = null;
    }
  }
  if (matchesTask || task === 'rerank') {
    if (matchesModel(rerankPipeline)) {
      evictCacheEntry(rerankPipeline, disposeRerankPipeline);
      rerankPipeline = null;
    }
  }
}

function handleUnload(msg) {
  evictMatchingPipelines(msg.task, msg.modelId);
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

async function handleEmbed(msg) {
  const { requestId, modelId, texts } = msg;
  if (canceledRequests.has(requestId)) {
    canceledRequests.delete(requestId);
    postMessageToParent({
      type: 'response',
      requestId,
      ok: false,
      aborted: true,
      error: 'Aborted',
    });
    return;
  }

  try {
    const extractor = await getEmbeddingPipeline(modelId);
    if (canceledRequests.has(requestId)) {
      canceledRequests.delete(requestId);
      postMessageToParent({
        type: 'response',
        requestId,
        ok: false,
        aborted: true,
        error: 'Aborted',
      });
      return;
    }

    const vectors = [];
    for (const text of texts) {
      if (canceledRequests.has(requestId)) {
        canceledRequests.delete(requestId);
        postMessageToParent({
          type: 'response',
          requestId,
          ok: false,
          aborted: true,
          error: 'Aborted',
        });
        return;
      }
      const output = await extractor(text, { pooling: 'mean', normalize: true });
      vectors.push(Array.from(output.data));
    }

    const dimensions = vectors[0]?.length || 0;
    postMessageToParent({
      type: 'response',
      requestId,
      ok: true,
      vectors,
      dimensions,
    });
  } catch (err) {
    postMessageToParent({
      type: 'response',
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function handleRerank(msg) {
  const { requestId, modelId, query, documents, topN = 30 } = msg;
  if (canceledRequests.has(requestId)) {
    canceledRequests.delete(requestId);
    postMessageToParent({
      type: 'response',
      requestId,
      ok: false,
      aborted: true,
      error: 'Aborted',
    });
    return;
  }

  try {
    const { tokenizer, model } = await getRerankPipeline(modelId);
    const scored = [];
    for (const doc of documents) {
      if (canceledRequests.has(requestId)) {
        canceledRequests.delete(requestId);
        postMessageToParent({
          type: 'response',
          requestId,
          ok: false,
          aborted: true,
          error: 'Aborted',
        });
        return;
      }
      const inputs = tokenizer(query, {
        text_pair: doc.text,
        padding: true,
        truncation: true,
        max_length: 512,
      });
      const { logits } = await model(inputs);
      const rawLogit = Number(logits.data[0] ?? 0);
      scored.push({
        id: String(doc.id),
        score: sigmoid(rawLogit),
      });
    }

    scored.sort((a, b) => b.score - a.score);
    const results = scored.slice(0, topN).map((item, idx) => ({
      id: item.id,
      score: item.score,
      rank: idx + 1,
    }));

    postMessageToParent({
      type: 'response',
      requestId,
      ok: true,
      results,
    });
  } catch (err) {
    postMessageToParent({
      type: 'response',
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

function onMessage(raw) {
  const msg = raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'cancel' && msg.requestId) {
    canceledRequests.add(msg.requestId);
    return;
  }
  if (msg.type === 'unload') {
    handleUnload(msg);
    return;
  }
  if (msg.type === 'embed') {
    void handleEmbed(msg);
    return;
  }
  if (msg.type === 'rerank') {
    void handleRerank(msg);
  }
}

function resetWorkerStateForTests() {
  evictMatchingPipelines();
  canceledRequests.clear();
  transformersPromise = null;
  transformersLoader = null;
}

function setTransformersLoaderForTests(loader) {
  resetWorkerStateForTests();
  transformersLoader = typeof loader === 'function' ? loader : null;
}

export {
  createOrtWebFallback,
  createSharpStub,
  getEmbeddingPipeline,
  getRerankPipeline,
  handleUnload,
  loadDefaultTransformers,
  normalizeWasmExecutionProviders,
  onMessage as handleWorkerMessage,
  resetWorkerStateForTests,
  setTransformersLoaderForTests,
};

if (process.parentPort) {
  process.parentPort.on('message', onMessage);
  process.parentPort.postMessage({ type: 'ready' });
} else if (typeof process.send === 'function') {
  process.on('message', onMessage);
  process.send({ type: 'ready' });
}
