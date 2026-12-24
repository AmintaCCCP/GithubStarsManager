import type { Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const warnMock = vi.fn();

vi.mock('../../src/services/logger.js', () => ({
  logger: {
    warn: (...args: unknown[]) => warnMock(...args),
  },
}));

const { BROWSER_UA, FETCH_TIMEOUT_MS, proxyPublicHtml } =
  await import('../../src/services/publicHtmlProxy.js');

function createMockResponse() {
  const status = vi.fn().mockReturnThis();
  const json = vi.fn().mockReturnThis();
  const res = { status, json } as unknown as Response;
  return { res, status, json };
}

describe('proxyPublicHtml', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches public HTML with browser headers and returns { html } on 200', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('<html>ok</html>', { status: 200 }));
    const { res, status, json } = createMockResponse();

    await proxyPublicHtml(res, {
      url: 'https://t.me/s/demo_channel',
      logScope: 'telegram',
      upstreamLabel: 't.me',
      targetLabel: '@demo_channel',
    });

    expect(timeoutSpy).toHaveBeenCalledWith(FETCH_TIMEOUT_MS);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://t.me/s/demo_channel',
      expect.objectContaining({
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(status).not.toHaveBeenCalled();
    expect(json).toHaveBeenCalledWith({ html: '<html>ok</html>' });
    expect(warnMock).not.toHaveBeenCalled();
  });

  it('logs a warning and responds 502 UPSTREAM_ERROR on non-2xx upstream status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('Not Found', { status: 404 }));
    const { res, status, json } = createMockResponse();

    await proxyPublicHtml(res, {
      url: 'https://x.com/octocat',
      logScope: 'xtweet',
      upstreamLabel: 'x.com',
      targetLabel: '@octocat',
    });

    expect(warnMock).toHaveBeenCalledWith('xtweet', 'x.com responded 404 for @octocat');
    expect(status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith({
      error: 'x.com responded 404',
      code: 'UPSTREAM_ERROR',
    });
  });

  it('logs a warning and responds 502 UPSTREAM_ERROR on network timeout or fetch rejection', async () => {
    const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(timeoutErr);
    const { res, status, json } = createMockResponse();

    await proxyPublicHtml(res, {
      url: 'https://t.me/s/slow_channel',
      logScope: 'telegram',
      upstreamLabel: 't.me',
      targetLabel: '@slow_channel',
    });

    expect(warnMock).toHaveBeenCalledWith('telegram', 'fetch failed for @slow_channel', timeoutErr);
    expect(status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith({
      error: 'The operation was aborted due to timeout',
      code: 'UPSTREAM_ERROR',
    });
  });

  it('falls back to generic message when a non-Error value is thrown', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue('boom');
    const { res, status, json } = createMockResponse();

    await proxyPublicHtml(res, {
      url: 'https://x.com/octocat',
      logScope: 'xtweet',
      upstreamLabel: 'x.com',
      targetLabel: '@octocat',
    });

    expect(warnMock).toHaveBeenCalledWith('xtweet', 'fetch failed for @octocat', 'boom');
    expect(status).toHaveBeenCalledWith(502);
    expect(json).toHaveBeenCalledWith({
      error: 'fetch failed',
      code: 'UPSTREAM_ERROR',
    });
  });
});
