/**
 * Dedicated background utilityProcess / child_process worker for local ONNX
 * Embedding and Cross-Encoder Rerank inference using @huggingface/transformers.
 *
 * Keeps CPU-intensive WASM / ONNX tensor operations completely off the Electron
 * main thread and renderer UI thread.
 */
import path from 'node:path';

const modelsRoot = process.env.GSM_ONNX_MODELS_ROOT || '';
const preferWasm = process.env.GSM_ONNX_PREFER_WASM !== '0';

const canceledRequests = new Set();
let transformersPromise = null;
const embeddingPipelines = new Map();
const rerankPipelines = new Map();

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
      const mod = await import('@huggingface/transformers');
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
    })();
  }
  return transformersPromise;
}

async function getEmbeddingPipeline(modelId) {
  let pipePromise = embeddingPipelines.get(modelId);
  if (!pipePromise) {
    pipePromise = (async () => {
      const { pipeline } = await getTransformers();
      return pipeline('feature-extraction', modelId, {
        local_files_only: true,
        dtype: 'q8',
        device: 'cpu',
      });
    })().catch((err) => {
      embeddingPipelines.delete(modelId);
      throw err;
    });
    embeddingPipelines.set(modelId, pipePromise);
  }
  return pipePromise;
}

async function getRerankPipeline(modelId) {
  let pipePromise = rerankPipelines.get(modelId);
  if (!pipePromise) {
    pipePromise = (async () => {
      const { AutoTokenizer, AutoModelForSequenceClassification } = await getTransformers();
      const tokenizer = await AutoTokenizer.from_pretrained(modelId, { local_files_only: true });
      const model = await AutoModelForSequenceClassification.from_pretrained(modelId, {
        local_files_only: true,
        dtype: 'q8',
        device: 'cpu',
      });
      return { tokenizer, model };
    })().catch((err) => {
      rerankPipelines.delete(modelId);
      throw err;
    });
    rerankPipelines.set(modelId, pipePromise);
  }
  return pipePromise;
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
  if (msg.type === 'embed') {
    void handleEmbed(msg);
    return;
  }
  if (msg.type === 'rerank') {
    void handleRerank(msg);
  }
}

if (process.parentPort) {
  process.parentPort.on('message', onMessage);
  process.parentPort.postMessage({ type: 'ready' });
} else {
  process.on('message', onMessage);
  if (typeof process.send === 'function') {
    process.send({ type: 'ready' });
  }
}
