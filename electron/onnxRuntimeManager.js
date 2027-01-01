'use strict';

const path = require('node:path');
const { fork: nodeFork } = require('node:child_process');
const { findOnnxModelPreset } = require('./onnxModelCatalog');

function applyModelTextPrefix(modelId, texts, purpose) {
  const preset = findOnnxModelPreset(modelId);
  if (!preset) return texts;
  const prefix = purpose === 'query' ? preset.queryPrefix : preset.documentPrefix;
  if (!prefix) return texts;
  return texts.map((text) => (text.startsWith(prefix) ? text : `${prefix}${text}`));
}

function createOnnxRuntimeManager(options) {
  const modelsRoot = path.resolve(options.modelsRoot);
  const workerPath = options.workerPath || path.join(__dirname, 'onnxWorker.mjs');
  const utilityProcessApi = options.utilityProcess || null;
  const preferWasm = options.preferWasm !== false;
  const isModelDownloaded =
    typeof options.isModelDownloaded === 'function' ? options.isModelDownloaded : () => true;

  let child = null;
  const pending = new Map();

  function rejectAllPending(reason) {
    for (const [reqId, entry] of pending.entries()) {
      pending.delete(reqId);
      entry.resolve({ ok: false, error: reason });
    }
  }

  function handleWorkerMessage(raw) {
    const msg = raw && typeof raw === 'object' && 'data' in raw ? raw.data : raw;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'response' && msg.requestId) {
      const entry = pending.get(msg.requestId);
      if (!entry) return;
      pending.delete(msg.requestId);
      entry.resolve(msg);
    }
  }

  function ensureWorker() {
    if (child) return child;
    const env = {
      ...process.env,
      GSM_ONNX_MODELS_ROOT: modelsRoot,
      GSM_ONNX_PREFER_WASM: preferWasm ? '1' : '0',
    };

    if (utilityProcessApi && typeof utilityProcessApi.fork === 'function') {
      const proc = utilityProcessApi.fork(workerPath, [], {
        env,
        serviceName: 'GSM ONNX Inference Worker',
      });
      proc.on('message', handleWorkerMessage);
      proc.on('exit', (code) => {
        if (child === proc) child = null;
        rejectAllPending(`ONNX worker exited unexpectedly (code ${code})`);
      });
      child = proc;
      return proc;
    }

    const proc = nodeFork(workerPath, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    proc.on('message', handleWorkerMessage);
    proc.on('exit', (code) => {
      if (child === proc) child = null;
      rejectAllPending(`ONNX worker exited unexpectedly (code ${code})`);
    });
    child = proc;
    return proc;
  }

  function sendToWorker(payload) {
    const proc = ensureWorker();
    if (typeof proc.postMessage === 'function') {
      proc.postMessage(payload);
    } else if (typeof proc.send === 'function') {
      proc.send(payload);
    }
  }

  async function embed(payload) {
    const { requestId, modelId, texts, purpose = 'document' } = payload || {};
    if (!requestId || !modelId || !Array.isArray(texts)) {
      return { ok: false, error: 'Invalid ONNX embed payload' };
    }
    if (!isModelDownloaded(modelId)) {
      return { ok: false, error: `ONNX model "${modelId}" is not downloaded` };
    }
    const preparedTexts = applyModelTextPrefix(modelId, texts, purpose);
    return new Promise((resolve) => {
      pending.set(requestId, { resolve });
      sendToWorker({
        type: 'embed',
        requestId,
        modelId,
        texts: preparedTexts,
        purpose,
      });
    });
  }

  async function rerank(payload) {
    const { requestId, modelId, query, documents, topN = 30 } = payload || {};
    if (!requestId || !modelId || typeof query !== 'string' || !Array.isArray(documents)) {
      return { ok: false, error: 'Invalid ONNX rerank payload' };
    }
    if (!isModelDownloaded(modelId)) {
      return { ok: false, error: `ONNX rerank model "${modelId}" is not downloaded` };
    }
    return new Promise((resolve) => {
      pending.set(requestId, { resolve });
      sendToWorker({
        type: 'rerank',
        requestId,
        modelId,
        query,
        documents,
        topN,
      });
    });
  }

  function cancelInference(requestId) {
    if (!requestId) return { ok: true };
    if (child) {
      sendToWorker({ type: 'cancel', requestId });
    }
    const entry = pending.get(requestId);
    if (entry) {
      pending.delete(requestId);
      entry.resolve({ ok: false, aborted: true, error: 'Aborted' });
    }
    return { ok: true };
  }

  function dispose() {
    rejectAllPending('ONNX runtime disposed');
    if (child) {
      try {
        child.kill();
      } catch {
        // Ignore kill errors
      }
      child = null;
    }
  }

  return {
    embed,
    rerank,
    cancelInference,
    dispose,
  };
}

module.exports = {
  createOnnxRuntimeManager,
  applyModelTextPrefix,
};
