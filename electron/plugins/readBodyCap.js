'use strict';

const DEFAULT_TOO_LARGE_ERROR = {
  code: 'TOO_LARGE',
  message: 'Response exceeds the accepted size',
};

const DEFAULT_EMPTY_ERROR = {
  code: 'READ_FAILED',
  message: 'Response body was empty',
};

function isContentLengthOverLimit(response, maxBytes) {
  const contentLength = Number(response.headers?.get?.('content-length'));
  return Number.isFinite(contentLength) && contentLength > maxBytes;
}

/**
 * 内部共享的流式字节限额读取器。
 * - 先检查 content-length 预检，超限即中止。
 * - 若存在 response.body.getReader，则逐块累计字节并在超限时中止/取消/释放锁。
 * - 若无 getReader，返回 null 由调用方执行各自回退路径（arrayBuffer / text）。
 * - 不吞掉 reader.read() 抛出的异常，以便调用方结合 timedOut 区分超时与读取失败。
 */
async function readStreamBytesCapped(response, controller, maxBytes, tooLargeError) {
  if (isContentLengthOverLimit(response, maxBytes)) {
    controller?.abort?.();
    return { ok: false, error: { ...tooLargeError } };
  }

  if (!response.body?.getReader) {
    return null;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        controller?.abort?.();
        await Promise.resolve(reader.cancel?.()).catch(() => undefined);
        return { ok: false, error: { ...tooLargeError } };
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock?.();
  }
  return { ok: true, bytes: Buffer.concat(chunks, totalBytes) };
}

/**
 * 读取二进制响应体，流式累计字节数，超过 maxBytes 立即中止；
 * 无 response.body.getReader 时回退到 response.arrayBuffer()。
 */
async function readBodyBytesCapped(
  response,
  controller,
  maxBytes,
  { tooLargeError = DEFAULT_TOO_LARGE_ERROR } = {},
) {
  const streamed = await readStreamBytesCapped(response, controller, maxBytes, tooLargeError);
  if (streamed !== null) {
    return streamed;
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  return buffer.byteLength > maxBytes
    ? { ok: false, error: { ...tooLargeError } }
    : { ok: true, bytes: buffer };
}

/**
 * 读取 UTF-8 文本响应体，流式累计字节数，超过 maxBytes 立即中止；
 * 无 response.body.getReader 时回退到 response.text() 并校验非空与 UTF-8 字节上限。
 */
async function readBodyTextCapped(
  response,
  controller,
  maxBytes,
  { tooLargeError = DEFAULT_TOO_LARGE_ERROR, emptyError = DEFAULT_EMPTY_ERROR } = {},
) {
  const streamed = await readStreamBytesCapped(response, controller, maxBytes, tooLargeError);
  if (streamed !== null) {
    if (!streamed.ok) return streamed;
    return { ok: true, text: streamed.bytes.toString('utf8') };
  }

  const text = await response.text();
  if (typeof text !== 'string') {
    return { ok: false, error: { ...emptyError } };
  }
  return Buffer.byteLength(text, 'utf8') > maxBytes
    ? { ok: false, error: { ...tooLargeError } }
    : { ok: true, text };
}

module.exports = {
  readBodyBytesCapped,
  readBodyTextCapped,
};
