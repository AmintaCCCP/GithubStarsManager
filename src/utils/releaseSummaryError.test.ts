import { describe, expect, it } from 'vitest';
import { AIRequestError } from '../services/aiService';
import { classifyReleaseSummaryError } from './releaseSummaryError';

describe('classifyReleaseSummaryError', () => {
  it('classifies HTTP 401/403 AIRequestError as auth with AI settings shortcut', () => {
    const info = classifyReleaseSummaryError(new AIRequestError('Invalid API key', 401));
    expect(info.kind).toBe('auth');
    expect(info.status).toBe(401);
    expect(info.canOpenAISettings).toBe(true);
  });

  it('classifies HTTP 429 as rate_limit and preserves retryAfterSeconds', () => {
    const info = classifyReleaseSummaryError(new AIRequestError('Too many requests', 429, 30_000));
    expect(info.kind).toBe('rate_limit');
    expect(info.retryAfterSeconds).toBe(30);
    expect(info.canOpenAISettings).toBe(false);
  });

  it('classifies HTTP 503 as server error', () => {
    const info = classifyReleaseSummaryError(new AIRequestError('Service unavailable', 503));
    expect(info.kind).toBe('server');
    expect(info.status).toBe(503);
  });

  it('classifies timeout errors from AbortError / timed out message', () => {
    const info = classifyReleaseSummaryError(new Error('Request timed out after 30s'));
    expect(info.kind).toBe('timeout');
  });

  it('classifies network errors', () => {
    const info = classifyReleaseSummaryError(new Error('Failed to fetch: ECONNREFUSED'));
    expect(info.kind).toBe('network');
  });

  it('classifies missing AI configuration errors and enables AI settings shortcut', () => {
    const info = classifyReleaseSummaryError(new Error('No active AI config found'));
    expect(info.kind).toBe('config');
    expect(info.canOpenAISettings).toBe(true);
  });

  it('falls back to unknown for unrecognized errors', () => {
    const info = classifyReleaseSummaryError(new Error('Unexpected JSON parse failure'));
    expect(info.kind).toBe('unknown');
    expect(info.detail).toContain('Unexpected JSON parse failure');
  });
});
