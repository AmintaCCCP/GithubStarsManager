'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

function createLog() {
  return {
    embedLoads: [],
    rerankTokenizerLoads: [],
    rerankModelLoads: [],
    disposed: [],
  };
}

function createFakeTransformers(log) {
  return {
    env: {},
    pipeline: async (_task, modelId) => {
      log.embedLoads.push(modelId);
      return {
        modelId,
        dispose: () => log.disposed.push(`embed:${modelId}`),
      };
    },
    AutoTokenizer: {
      from_pretrained: async (modelId) => {
        log.rerankTokenizerLoads.push(modelId);
        return {
          modelId,
          dispose: () => log.disposed.push(`rerank-tokenizer:${modelId}`),
        };
      },
    },
    AutoModelForSequenceClassification: {
      from_pretrained: async (modelId) => {
        log.rerankModelLoads.push(modelId);
        return {
          modelId,
          dispose: () => log.disposed.push(`rerank-model:${modelId}`),
        };
      },
    },
  };
}

describe('electron/onnxWorker', () => {
  let worker = null;

  afterEach(() => {
    worker?.resetWorkerStateForTests();
  });

  it('keeps at most one embedding pipeline and evicts the previous model', async () => {
    worker = await import('./onnxWorker.mjs');
    const log = createLog();
    worker.setTransformersLoaderForTests(async () => createFakeTransformers(log));

    const first = await worker.getEmbeddingPipeline('model-a');
    assert.equal(first.modelId, 'model-a');
    assert.deepEqual(log.disposed, []);

    const second = await worker.getEmbeddingPipeline('model-b');
    assert.equal(second.modelId, 'model-b');
    assert.deepEqual(log.disposed, ['embed:model-a']);

    const secondAgain = await worker.getEmbeddingPipeline('model-b');
    assert.equal(secondAgain, second);
    assert.deepEqual(log.embedLoads, ['model-a', 'model-b']);

    worker.handleWorkerMessage({ type: 'unload', modelId: 'other-model' });
    const secondAfterOtherUnload = await worker.getEmbeddingPipeline('model-b');
    assert.equal(secondAfterOtherUnload, second);
    assert.deepEqual(log.disposed, ['embed:model-a']);
  });

  it('evicts an in-flight previous pipeline once it resolves', async () => {
    worker = await import('./onnxWorker.mjs');
    const log = createLog();
    let releaseSlow;
    const slowReady = new Promise((resolve) => {
      releaseSlow = resolve;
    });
    worker.setTransformersLoaderForTests(async () => {
      const base = createFakeTransformers(log);
      return {
        ...base,
        pipeline: async (task, modelId) => {
          if (modelId === 'slow-model') {
            await slowReady;
          }
          return base.pipeline(task, modelId);
        },
      };
    });

    const slowPromise = worker.getEmbeddingPipeline('slow-model');
    const fastPromise = worker.getEmbeddingPipeline('fast-model');
    const fast = await fastPromise;
    assert.equal(fast.modelId, 'fast-model');
    releaseSlow();
    await slowPromise;
    assert.deepEqual(log.disposed, ['embed:slow-model']);
  });

  it('keeps at most one rerank pipeline and evicts the previous model', async () => {
    worker = await import('./onnxWorker.mjs');
    const log = createLog();
    worker.setTransformersLoaderForTests(async () => createFakeTransformers(log));

    const first = await worker.getRerankPipeline('rerank-a');
    const second = await worker.getRerankPipeline('rerank-b');
    assert.equal(first.model.modelId, 'rerank-a');
    assert.equal(second.model.modelId, 'rerank-b');
    assert.deepEqual(log.disposed, ['rerank-tokenizer:rerank-a', 'rerank-model:rerank-a']);

    const secondAgain = await worker.getRerankPipeline('rerank-b');
    assert.equal(secondAgain, second);
  });

  it('unload frees the matching model task or all matching tasks when task is omitted', async () => {
    worker = await import('./onnxWorker.mjs');
    const log = createLog();
    worker.setTransformersLoaderForTests(async () => createFakeTransformers(log));

    await worker.getEmbeddingPipeline('shared-model');
    await worker.getRerankPipeline('shared-model');
    assert.deepEqual(log.disposed, []);

    worker.handleWorkerMessage({ type: 'unload', modelId: 'shared-model', task: 'embedding' });
    assert.deepEqual(log.disposed, ['embed:shared-model']);
    const rerankStillCached = await worker.getRerankPipeline('shared-model');
    assert.equal(rerankStillCached.model.modelId, 'shared-model');
    assert.equal(log.rerankModelLoads.length, 1);

    worker.handleWorkerMessage({ type: 'unload', modelId: 'shared-model' });
    assert.deepEqual(log.disposed, [
      'embed:shared-model',
      'rerank-tokenizer:shared-model',
      'rerank-model:shared-model',
    ]);

    await worker.getEmbeddingPipeline('shared-model');
    await worker.getRerankPipeline('shared-model');
    assert.equal(log.embedLoads.length, 2);
    assert.equal(log.rerankModelLoads.length, 2);
  });

  it('loads @huggingface/transformers without requiring native sharp even when sharp throws darwin-arm64 error', async () => {
    worker = await import('./onnxWorker.mjs');
    const originalLoad = Module._load;
    let sharpLoadAttempted = false;
    Module._load = function poisonedSharpLoad(request, parent, isMain) {
      if (request === 'sharp' || request.startsWith('sharp/')) {
        sharpLoadAttempted = true;
        throw new Error('Could not load the "sharp" module using the darwin-arm64 runtime');
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    try {
      const mod = worker.loadDefaultTransformers({ forceReload: true });
      assert.equal(sharpLoadAttempted, false, 'real sharp module must never be loaded');
      assert.equal(typeof mod.pipeline, 'function');
      assert.equal(typeof mod.AutoTokenizer?.from_pretrained, 'function');
      assert.equal(typeof mod.AutoModelForSequenceClassification?.from_pretrained, 'function');
      assert.ok(mod.env);

      const stub = worker.createSharpStub();
      assert.equal(stub.default, stub);
      assert.throws(() => stub(), /disabled in the text-only local ONNX worker/);
    } finally {
      Module._load = originalLoad;
    }
  });

  it('falls back to onnxruntime-web WASM when onnxruntime-node native binding fails to load', async () => {
    worker = await import('./onnxWorker.mjs');
    let nativeFailed = false;
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => {
      warnings.push(args.join(' '));
    };

    let mod;
    try {
      mod = worker.loadDefaultTransformers({
        forceReload: true,
        simulateNativeLoadFailure: () => {
          nativeFailed = true;
          throw new Error(
            "Cannot find module '../bin/napi-v6/darwin/x64/onnxruntime_binding.node'",
          );
        },
      });
    } finally {
      console.warn = originalWarn;
    }

    assert.equal(nativeFailed, true);
    assert.ok(
      warnings.some(
        (line) =>
          line.includes('onnxruntime-web') &&
          line.includes("Cannot find module '../bin/napi-v6/darwin/x64/onnxruntime_binding.node'"),
      ),
      'expected diagnostic warning containing original native load error',
    );
    assert.equal(typeof mod.pipeline, 'function');
    assert.equal(typeof mod.AutoTokenizer?.from_pretrained, 'function');
    assert.equal(typeof mod.AutoModelForSequenceClassification?.from_pretrained, 'function');

    assert.deepEqual(worker.normalizeWasmExecutionProviders(['cpu']), ['wasm']);
    assert.deepEqual(worker.normalizeWasmExecutionProviders(['coreml', 'cpu']), ['wasm']);
    assert.deepEqual(worker.normalizeWasmExecutionProviders(undefined), ['wasm']);

    const captured = [];
    const rawOrtWeb = {
      env: { wasm: { proxy: true, numThreads: 4 } },
      InferenceSession: {
        create: async (model, opts) => {
          captured.push({ model, opts });
          return { ok: true };
        },
      },
    };
    rawOrtWeb.default = rawOrtWeb;

    const wrapped = worker.createOrtWebFallback(rawOrtWeb);
    assert.equal(wrapped.env.wasm.proxy, false);
    assert.equal(wrapped.env.wasm.numThreads, 1);
    assert.equal(wrapped.default, wrapped);

    await wrapped.InferenceSession.create(new Uint8Array([1, 2, 3]), {
      executionProviders: ['cpu'],
      logSeverityLevel: 2,
    });
    assert.deepEqual(captured[0].opts, {
      executionProviders: ['wasm'],
      logSeverityLevel: 2,
    });

    await wrapped.default.InferenceSession.create(new Uint8Array([4, 5, 6]), {
      executionProviders: ['coreml', 'cpu'],
      logSeverityLevel: 3,
    });
    assert.deepEqual(captured[1].opts, {
      executionProviders: ['wasm'],
      logSeverityLevel: 3,
    });
  });

  it('electron-builder.yml excludes sharp/@img and unpacks platform-scoped onnxruntime-node and onnxruntime-web assets', () => {
    const builderPath = path.resolve(__dirname, '..', 'electron-builder.yml');
    const content = fs.readFileSync(builderPath, 'utf8');

    assert.match(content, /'!(\*\*\/)?node_modules\/sharp\/\*\*'/);
    assert.match(content, /'!(\*\*\/)?node_modules\/@img\/\*\*'/);
    assert.match(
      content,
      /asarUnpack:\s*\n(?:\s*-\s*'[^']+'\s*\n)*\s*-\s*'(\*\*\/)?node_modules\/onnxruntime-node\/bin\/\*\*'/,
    );
    assert.match(
      content,
      /asarUnpack:\s*\n(?:\s*-\s*'[^']+'\s*\n)*\s*-\s*'(\*\*\/)?node_modules\/onnxruntime-web\/dist\/\*\*'/,
    );
    assert.match(
      content,
      /mac:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/linux\/\*\*'/,
    );
    assert.match(
      content,
      /mac:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/win32\/\*\*'/,
    );
    assert.match(
      content,
      /win:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/darwin\/\*\*'/,
    );
    assert.match(
      content,
      /win:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/linux\/\*\*'/,
    );
    assert.match(
      content,
      /linux:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/darwin\/\*\*'/,
    );
    assert.match(
      content,
      /linux:\s*\n\s*files:[\s\S]*?'!\*\*\/node_modules\/onnxruntime-node\/bin\/\*\/win32\/\*\*'/,
    );
  });
});
