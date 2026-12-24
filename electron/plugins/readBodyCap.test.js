'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { readBodyBytesCapped, readBodyTextCapped } = require('./readBodyCap');

function createMockStreamResponse(chunks, { contentLength, onCancel, onReadError } = {}) {
  let index = 0;
  let cancelled = false;
  let released = false;
  let getReaderCalled = false;

  const reader = {
    read: async () => {
      if (onReadError && index === onReadError.atIndex) {
        throw onReadError.error;
      }
      if (index >= chunks.length) {
        return { done: true, value: undefined };
      }
      const value = chunks[index];
      index += 1;
      return { done: false, value };
    },
    cancel: async () => {
      cancelled = true;
      if (onCancel) return onCancel();
      return undefined;
    },
    releaseLock: () => {
      released = true;
    },
  };

  const response = {
    headers: {
      get: (name) => (name.toLowerCase() === 'content-length' ? contentLength : null),
    },
    body: {
      getReader: () => {
        getReaderCalled = true;
        return reader;
      },
    },
  };

  return {
    response,
    state: () => ({ cancelled, released, getReaderCalled }),
  };
}

test('readBodyBytesCapped aborts and returns tooLargeError when content-length exceeds maxBytes', async () => {
  const controller = new AbortController();
  const { response, state } = createMockStreamResponse([Buffer.from('abc')], {
    contentLength: '100',
  });
  const customError = { code: 'TOO_LARGE', message: 'Custom too large' };

  const result = await readBodyBytesCapped(response, controller, 10, {
    tooLargeError: customError,
  });

  assert.deepEqual(result, { ok: false, error: customError });
  assert.equal(controller.signal.aborted, true);
  assert.equal(state().getReaderCalled, false);
});

test('readBodyBytesCapped concatenates streamed chunks within maxBytes and releases lock', async () => {
  const controller = new AbortController();
  const { response, state } = createMockStreamResponse([
    new Uint8Array([1, 2, 3]),
    Buffer.from([4, 5]),
  ]);

  const result = await readBodyBytesCapped(response, controller, 5);

  assert.equal(result.ok, true);
  assert.deepEqual(result.bytes, Buffer.from([1, 2, 3, 4, 5]));
  assert.equal(controller.signal.aborted, false);
  assert.equal(state().cancelled, false);
  assert.equal(state().released, true);
});

test('readBodyBytesCapped aborts, cancels, and releases lock when streamed chunks exceed maxBytes', async () => {
  const controller = new AbortController();
  const { response, state } = createMockStreamResponse(
    [Buffer.from('hello'), Buffer.from(' world')],
    {
      onCancel: async () => {
        throw new Error('cancel rejected');
      },
    },
  );
  const tooLargeError = { code: 'TOO_LARGE', message: 'Too big' };

  const result = await readBodyBytesCapped(response, controller, 8, { tooLargeError });

  assert.deepEqual(result, { ok: false, error: tooLargeError });
  assert.equal(controller.signal.aborted, true);
  assert.equal(state().cancelled, true);
  assert.equal(state().released, true);
});

test('readBodyBytesCapped propagates reader errors without swallowing them and still releases lock', async () => {
  const controller = new AbortController();
  const boom = new Error('stream failed');
  const { response, state } = createMockStreamResponse([Buffer.from('ok')], {
    onReadError: { atIndex: 0, error: boom },
  });

  await assert.rejects(() => readBodyBytesCapped(response, controller, 16), boom);
  assert.equal(state().released, true);
});

test('readBodyBytesCapped falls back to arrayBuffer when body.getReader is absent', async () => {
  const controller = new AbortController();
  const data = Uint8Array.from([10, 20, 30, 40]);
  const response = {
    arrayBuffer: async () => data.buffer,
  };

  const okResult = await readBodyBytesCapped(response, controller, 4);
  assert.equal(okResult.ok, true);
  assert.deepEqual(okResult.bytes, Buffer.from(data));

  const tooLargeError = { code: 'CUSTOM_LARGE', message: 'Over limit' };
  const errResult = await readBodyBytesCapped(response, controller, 3, { tooLargeError });
  assert.deepEqual(errResult, { ok: false, error: tooLargeError });
});

test('readBodyTextCapped decodes multi-byte UTF-8 streamed chunks and checks content-length', async () => {
  const controller = new AbortController();
  const full = Buffer.from('你好世界', 'utf8'); // 12 bytes
  // Split in the middle of a multi-byte character
  const { response, state } = createMockStreamResponse([full.subarray(0, 5), full.subarray(5)]);

  const result = await readBodyTextCapped(response, controller, 12);
  assert.deepEqual(result, { ok: true, text: '你好世界' });
  assert.equal(state().released, true);

  const overController = new AbortController();
  const { response: overResp, state: overState } = createMockStreamResponse([], {
    contentLength: '64',
  });
  const tooLargeError = { code: 'REGISTRY_TOO_LARGE', message: 'Registry too large' };
  const overResult = await readBodyTextCapped(overResp, overController, 32, { tooLargeError });
  assert.deepEqual(overResult, { ok: false, error: tooLargeError });
  assert.equal(overController.signal.aborted, true);
  assert.equal(overState().getReaderCalled, false);
});

test('readBodyTextCapped aborts, cancels, and releases lock on streamed overflow', async () => {
  const controller = new AbortController();
  const { response, state } = createMockStreamResponse([
    Buffer.from('{"a":'),
    Buffer.from('"1234567890"}'),
  ]);
  const tooLargeError = { code: 'REGISTRY_TOO_LARGE', message: 'Registry too large' };

  const result = await readBodyTextCapped(response, controller, 10, { tooLargeError });

  assert.deepEqual(result, { ok: false, error: tooLargeError });
  assert.equal(controller.signal.aborted, true);
  assert.equal(state().cancelled, true);
  assert.equal(state().released, true);
});

test('readBodyTextCapped falls back to text() for mocks without body.getReader', async () => {
  const controller = new AbortController();
  const tooLargeError = { code: 'REGISTRY_TOO_LARGE', message: 'Too large' };
  const emptyError = { code: 'REGISTRY_READ_FAILED', message: 'Empty body' };

  // Valid text within UTF-8 byte cap
  const okResult = await readBodyTextCapped({ text: async () => '{"ok":true}' }, controller, 64, {
    tooLargeError,
    emptyError,
  });
  assert.deepEqual(okResult, { ok: true, text: '{"ok":true}' });

  // Multi-byte UTF-8 text exceeding byte cap even when string.length <= maxBytes
  const multiByteOver = await readBodyTextCapped(
    { text: async () => '中文测试' }, // 4 chars, 12 UTF-8 bytes
    controller,
    8,
    { tooLargeError, emptyError },
  );
  assert.deepEqual(multiByteOver, { ok: false, error: tooLargeError });

  // Non-string response from text() returns emptyError
  const emptyResult = await readBodyTextCapped({ text: async () => undefined }, controller, 64, {
    tooLargeError,
    emptyError,
  });
  assert.deepEqual(emptyResult, { ok: false, error: emptyError });

  // Rejection from text() is not swallowed
  const readErr = new Error('text read error');
  await assert.rejects(
    () =>
      readBodyTextCapped(
        {
          text: async () => {
            throw readErr;
          },
        },
        controller,
        64,
        { tooLargeError, emptyError },
      ),
    readErr,
  );
});
