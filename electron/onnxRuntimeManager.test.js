'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { createOnnxRuntimeManager, applyModelTextPrefix } = require('./onnxRuntimeManager');

class FakeUtilityProcess extends EventEmitter {
  constructor() {
    super();
    this.messages = [];
    this.killed = false;
  }

  postMessage(msg) {
    this.messages.push(msg);
    if (msg.type === 'embed') {
      setImmediate(() => {
        this.emit('message', {
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          vectors: msg.texts.map(() => [0.5, 0.5]),
          dimensions: 2,
        });
      });
    } else if (msg.type === 'rerank') {
      setImmediate(() => {
        this.emit('message', {
          type: 'response',
          requestId: msg.requestId,
          ok: true,
          results: msg.documents
            .slice()
            .reverse()
            .map((doc, idx) => ({ id: doc.id, score: 0.9 - idx * 0.1, rank: idx + 1 })),
        });
      });
    }
  }

  kill() {
    this.killed = true;
  }
}

describe('electron/onnxRuntimeManager', () => {
  const managers = [];

  afterEach(() => {
    while (managers.length > 0) {
      managers.pop().dispose();
    }
  });

  it('applies query/document prefixes for E5 models and leaves BGE models untouched', () => {
    assert.deepEqual(applyModelTextPrefix('multilingual-e5-small', ['hello'], 'query'), [
      'query: hello',
    ]);
    assert.deepEqual(applyModelTextPrefix('multilingual-e5-small', ['repo desc'], 'document'), [
      'passage: repo desc',
    ]);
    assert.deepEqual(applyModelTextPrefix('bge-small-zh-v1.5', ['hello'], 'query'), ['hello']);
  });

  it('delegates embed and rerank to utilityProcess.fork() and supports cancellation', async () => {
    const fakeProc = new FakeUtilityProcess();
    let forkedArgs = null;

    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: {
        fork: (workerPath, args, opts) => {
          forkedArgs = { workerPath, args, opts };
          return fakeProc;
        },
      },
      isModelDownloaded: (id) => id !== 'missing-model',
    });
    managers.push(manager);

    const missingRes = await manager.embed({
      requestId: 'r0',
      modelId: 'missing-model',
      texts: ['hi'],
    });
    assert.equal(missingRes.ok, false);
    assert.match(missingRes.error, /not downloaded/);

    const embedRes = await manager.embed({
      requestId: 'r1',
      modelId: 'multilingual-e5-small',
      texts: ['vector search'],
      purpose: 'query',
    });
    assert.equal(embedRes.ok, true);
    assert.equal(embedRes.dimensions, 2);
    assert.equal(forkedArgs.opts.env.GSM_ONNX_PREFER_WASM, '1');
    assert.deepEqual(fakeProc.messages[0].texts, ['query: vector search']);

    const rerankRes = await manager.rerank({
      requestId: 'r2',
      modelId: 'ms-marco-MiniLM-L-6-v2',
      query: 'cli tool',
      documents: [
        { id: '1', text: 'doc 1' },
        { id: '2', text: 'doc 2' },
      ],
      topN: 2,
    });
    assert.equal(rerankRes.ok, true);
    assert.deepEqual(
      rerankRes.results.map((r) => r.id),
      ['2', '1'],
    );
  });
});
