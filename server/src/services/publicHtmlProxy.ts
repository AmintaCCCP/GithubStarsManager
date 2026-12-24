import type { Response } from 'express';
import { logger } from './logger.js';

export const FETCH_TIMEOUT_MS = 20_000;
export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

export interface ProxyPublicHtmlOptions {
  url: string;
  logScope: string;
  upstreamLabel: string;
  targetLabel: string;
}

/**
 * Fetches a fixed-origin public HTML page with browser headers and timeout,
 * responding with `{ html }` on 2xx or HTTP 502 `UPSTREAM_ERROR` on failure.
 */
export async function proxyPublicHtml(
  res: Response,
  { url, logScope, upstreamLabel, targetLabel }: ProxyPublicHtmlOptions,
): Promise<void> {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'follow',
    });
    if (!response.ok) {
      logger.warn(logScope, `${upstreamLabel} responded ${response.status} for ${targetLabel}`);
      res
        .status(502)
        .json({ error: `${upstreamLabel} responded ${response.status}`, code: 'UPSTREAM_ERROR' });
      return;
    }
    const html = await response.text();
    res.json({ html });
  } catch (error) {
    logger.warn(logScope, `fetch failed for ${targetLabel}`, error);
    res.status(502).json({
      error: error instanceof Error ? error.message : 'fetch failed',
      code: 'UPSTREAM_ERROR',
    });
  }
}
