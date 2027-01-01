'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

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
});
