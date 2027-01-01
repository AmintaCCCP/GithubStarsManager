'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { createOnnxRuntimeManager, applyModelTextPrefix } = require('./onnxRuntimeManager');

class FakeUtilityProcess extends EventEmitter {
  constructor({ autoRespond = true } = {}) {
    super();
    this.messages = [];
    this.killed = false;
    this.autoRespond = autoRespond;
  }

  postMessage(msg) {
    this.messages.push(msg);
    if (!this.autoRespond) return;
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

  it('cancelInference is a no-op when no pending request exists', async () => {
    const fakeProc = new FakeUtilityProcess();
    let forkCount = 0;
    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: {
        fork: () => {
          forkCount += 1;
          return fakeProc;
        },
      },
    });
    managers.push(manager);

    assert.equal(manager.cancelInference('missing-request').ok, true);
    assert.equal(forkCount, 0);

    await manager.embed({
      requestId: 'r1',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    const messageCount = fakeProc.messages.length;
    manager.cancelInference('still-missing');
    assert.equal(fakeProc.messages.length, messageCount);
  });

  it('sends cancel only for a pending request and rejects it once', async () => {
    const fakeProc = new FakeUtilityProcess({ autoRespond: false });
    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: { fork: () => fakeProc },
    });
    managers.push(manager);

    const pending = manager.embed({
      requestId: 'cancel-me',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    manager.cancelInference('cancel-me');
    const result = await pending;
    assert.equal(result.ok, false);
    assert.equal(result.aborted, true);
    const cancelMessages = fakeProc.messages.filter(
      (m) => m.type === 'cancel' && m.requestId === 'cancel-me',
    );
    assert.equal(cancelMessages.length, 1);

    manager.cancelInference('cancel-me');
    assert.equal(
      fakeProc.messages.filter((m) => m.type === 'cancel' && m.requestId === 'cancel-me').length,
      1,
    );
  });

  it('cleans pending state when sending a request to the worker throws', async () => {
    class ThrowingProcess extends FakeUtilityProcess {
      postMessage(msg) {
        this.messages.push(msg);
        if (msg.type === 'embed') {
          throw new Error('IPC channel closed');
        }
      }
    }
    const fakeProc = new ThrowingProcess();
    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: { fork: () => fakeProc },
    });
    managers.push(manager);

    const result = await manager.embed({
      requestId: 'send-fails',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /Failed to send ONNX request/);

    manager.cancelInference('send-fails');
    assert.equal(fakeProc.messages.filter((m) => m.type === 'cancel').length, 0);
  });

  it('unloadModel sends unload to the worker and rejects pending requests for that model', async () => {
    const fakeProc = new FakeUtilityProcess({ autoRespond: false });
    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: { fork: () => fakeProc },
    });
    managers.push(manager);

    const pending = manager.embed({
      requestId: 'unload-pending',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    const unloaded = manager.unloadModel('bge-small-zh-v1.5');
    assert.equal(unloaded.ok, true);
    assert.ok(
      fakeProc.messages.some((m) => m.type === 'unload' && m.modelId === 'bge-small-zh-v1.5'),
    );
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.error, /unloaded/i);
  });

  it('rejects pending requests when the child process emits an error', async () => {
    const fakeProc = new FakeUtilityProcess({ autoRespond: false });
    let forkCount = 0;
    const manager = createOnnxRuntimeManager({
      modelsRoot: '/tmp/fake-models',
      utilityProcess: {
        fork: () => {
          forkCount += 1;
          return fakeProc;
        },
      },
    });
    managers.push(manager);

    const pending = manager.embed({
      requestId: 'child-error',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    fakeProc.emit('error', new Error('worker exploded'));
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.error, /ONNX worker error: worker exploded/);

    const respawned = manager.embed({
      requestId: 'respawn',
      modelId: 'bge-small-zh-v1.5',
      texts: ['hello'],
    });
    assert.equal(forkCount, 2);
    manager.cancelInference('respawn');
    await respawned;
  });
});
