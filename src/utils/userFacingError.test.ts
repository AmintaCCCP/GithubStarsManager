import { describe, expect, it } from 'vitest';
import { APP_LANGUAGES } from '../i18n/languages';
import {
  classifyError,
  classifyGitHubError,
  isAbortError,
  isGitHubRateLimitError,
  isGitHubTokenInvalidError,
  toUserFacingError,
  translateBackendErrorCode,
  type ErrorCategory,
} from './userFacingError';

describe('isAbortError', () => {
  it('detects AbortError instances and abort-named objects', () => {
    const domAbort = new DOMException('The operation was aborted.', 'AbortError');
    const customAbort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const cancelledError = Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });

    expect(isAbortError(domAbort)).toBe(true);
    expect(isAbortError(customAbort)).toBe(true);
    expect(isAbortError(cancelledError)).toBe(true);
  });

  it('returns false for regular errors and non-error values', () => {
    expect(isAbortError(new Error('Network failure'))).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
  });
});

describe('classifyError', () => {
  const cases: Array<[unknown, ErrorCategory]> = [
    [new Error('Request timed out after 15000ms'), 'timeout'],
    [Object.assign(new Error('Timeout'), { status: 504 }), 'timeout'],
    [new Error('Failed to fetch'), 'network'],
    [new Error('net::ERR_CONNECTION_REFUSED'), 'network'],
    [Object.assign(new Error('Unauthorized'), { status: 401 }), 'auth'],
    [new Error('HTTP 403 Forbidden: bad credentials'), 'auth'],
    [Object.assign(new Error('Too Many Requests'), { status: 429 }), 'rate_limit'],
    [Object.assign(new Error('API rate limit exceeded'), { status: 403 }), 'rate_limit'],
    [
      Object.assign(new Error('You have exceeded a secondary rate limit'), { status: 403 }),
      'rate_limit',
    ],
    [
      Object.assign(new Error('Abuse detection mechanism triggered'), { status: 403 }),
      'rate_limit',
    ],
    [Object.assign(new Error('Forbidden'), { status: 403, code: 'RATE_LIMITED' }), 'rate_limit'],
    [Object.assign(new Error('Forbidden'), { status: 403 }), 'auth'],
    [new Error('API rate limit exceeded'), 'rate_limit'],
    [Object.assign(new Error('Internal Server Error'), { status: 500 }), 'network'],
    [Object.assign(new Error('Bad Gateway'), { status: 502 }), 'network'],
    [new Error('AI upstream failed with HTTP 500'), 'network'],
    [new Error('HTTP 504 Gateway Timeout'), 'timeout'],
    [Object.assign(new Error('Not Found'), { status: 404 }), 'not_found'],
    [{ code: 'MANIFEST_INVALID', message: 'bad manifest' }, 'plugin'],
    [new Error('QuotaExceededError: IndexedDB storage full'), 'storage'],
    [new Error('Something completely unexpected happened'), 'unknown'],
    [null, 'unknown'],
  ];

  it.each(cases)('classifies %o as %s', (input, expected) => {
    expect(classifyError(input)).toBe(expected);
  });
});

describe('translateBackendErrorCode & plugin error codes', () => {
  it('translates known backend error codes in both zh and en', () => {
    expect(translateBackendErrorCode('UNAUTHORIZED', 'en')).toBeTruthy();
    expect(translateBackendErrorCode('UNAUTHORIZED', 'zh')).toBeTruthy();
    expect(translateBackendErrorCode('UNKNOWN_BACKEND_CODE', 'en')).toBeNull();
  });

  it('translates known plugin/marketplace error codes via toUserFacingError in both zh and en', () => {
    expect(toUserFacingError({ code: 'SOURCE_LIST_TIMEOUT' }, 'en')).toContain('timed out');
    expect(toUserFacingError({ code: 'SOURCE_LIST_TIMEOUT' }, 'zh')).toContain('超时');
  });
});

describe('toUserFacingError', () => {
  it('returns localized copy across all 11 supported languages for every category', () => {
    const sampleErrors: Record<ErrorCategory, unknown> = {
      network: new Error('Failed to fetch'),
      timeout: new Error('Request timed out'),
      auth: Object.assign(new Error('Unauthorized'), { status: 401 }),
      rate_limit: Object.assign(new Error('Too Many Requests'), { status: 429 }),
      not_found: Object.assign(new Error('Not Found'), { status: 404 }),
      plugin: { code: 'MANIFEST_INVALID', message: 'bad manifest' },
      storage: new Error('QuotaExceededError'),
      unknown: new Error('Opaque internal failure'),
    };

    for (const lang of APP_LANGUAGES) {
      for (const err of Object.values(sampleErrors)) {
        const message = toUserFacingError(err, lang.code);
        expect(message.trim().length).toBeGreaterThan(0);
        expect(message).not.toContain('Opaque internal failure');
        expect(message).not.toContain('QuotaExceededError');
        expect(message).not.toContain('MANIFEST_INVALID');
      }
    }
  });

  it('never leaks raw exception messages, tokens, stack traces, or internal codes', () => {
    const leakyError = new Error(
      'ERR_BAD_RESPONSE: Bearer ghp_secretToken1234567890 failed at /app/src/api.ts:42:10\n    at fetchRepo',
    );
    const resultEn = toUserFacingError(leakyError, 'en');
    const resultZh = toUserFacingError(leakyError, 'zh');

    for (const result of [resultEn, resultZh]) {
      expect(result).not.toContain('ERR_BAD_RESPONSE');
      expect(result).not.toContain('ghp_secretToken1234567890');
      expect(result).not.toContain('/app/src/api.ts');
      expect(result).not.toContain('fetchRepo');
    }
  });

  it('uses contextual fallback for unclassified errors while keeping specific category messages', () => {
    const fallback = 'Custom contextual fallback';
    expect(toUserFacingError(new Error('weird unknown error'), 'en', { fallback })).toBe(fallback);
    expect(toUserFacingError(new Error('Request timed out'), 'en', { fallback })).not.toBe(
      fallback,
    );
  });

  it('prefers contextual fallback over domain: plugin for unknown errors, and falls back to plugin category when no fallback is provided', () => {
    const fallback = 'Marketplace refresh failed';
    const unknownError = new Error('Opaque failure without keywords');
    const pluginCategoryMessage = toUserFacingError(
      { code: 'MANIFEST_INVALID', message: 'bad manifest' },
      'en',
    );

    expect(toUserFacingError(unknownError, 'en', { domain: 'plugin', fallback })).toBe(fallback);
    expect(toUserFacingError(unknownError, 'en', { domain: 'plugin' })).toBe(pluginCategoryMessage);
    expect(
      toUserFacingError(new Error('Failed to fetch'), 'en', { domain: 'plugin', fallback }),
    ).not.toBe(fallback);
    expect(toUserFacingError(new Error('Failed to fetch'), 'en', { domain: 'plugin' })).not.toBe(
      pluginCategoryMessage,
    );
  });

  it('classifies GitHub token-invalid and rate-limit errors while keeping backend proxy auth codes separate', () => {
    expect(isGitHubTokenInvalidError(new Error('GitHub token expired or invalid'))).toBe(true);
    expect(
      isGitHubTokenInvalidError({ status: 401, message: 'GitHub API error: 401 Bad credentials' }),
    ).toBe(true);
    expect(
      isGitHubTokenInvalidError({
        code: 'UNAUTHORIZED',
        status: 401,
        message: 'Backend Unauthorized',
      }),
    ).toBe(false);
    expect(
      isGitHubTokenInvalidError({
        code: 'AUTH_NOT_CONFIGURED',
        status: 401,
        message: 'Auth not configured',
      }),
    ).toBe(false);

    expect(isGitHubRateLimitError(new Error('GitHub API rate limit exceeded.'))).toBe(true);
    expect(isGitHubRateLimitError({ status: 429, message: 'Too many requests' })).toBe(true);
    expect(isGitHubRateLimitError({ status: 403, message: 'API rate limit exceeded' })).toBe(true);
    expect(isGitHubRateLimitError(new Error('Network error'))).toBe(false);

    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    expect(classifyGitHubError(abortErr)).toBe('abort');
    expect(classifyGitHubError(new Error('GitHub token expired or invalid'))).toBe('token_invalid');
    expect(classifyGitHubError(new Error('GitHub API rate limit exceeded.'))).toBe('rate_limit');
    expect(classifyGitHubError(new Error('Resource not accessible by personal access token'))).toBe(
      'permission',
    );
    expect(classifyGitHubError(new Error('Something else'))).toBe('other');
  });
});
