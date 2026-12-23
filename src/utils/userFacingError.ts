import { useCallback } from 'react';
import { getCurrentAppLanguage } from '../i18n/index';
import type { AppLanguage } from '../i18n/languages';
import { makeT, useT, type TranslateFn } from '../i18n/useT';

export type ErrorCategory =
  | 'network'
  | 'timeout'
  | 'auth'
  | 'rate_limit'
  | 'not_found'
  | 'plugin'
  | 'storage'
  | 'unknown';

export interface UserFacingErrorOptions {
  /** Contextual localized fallback used when the error classifies as `unknown`. */
  fallback?: string;
  /** Hints classification when an unknown error originates from a plugin surface. */
  domain?: 'default' | 'plugin';
}

const BACKEND_ERROR_CODES = new Set<string>([
  'UNAUTHORIZED',
  'AUTH_NOT_CONFIGURED',
  'GITHUB_TOKEN_NOT_CONFIGURED',
  'GITHUB_TOKEN_DECRYPT_FAILED',
  'GITHUB_PROXY_FAILED',
  'CONFIG_ID_REQUIRED',
  'AI_CONFIG_NOT_FOUND',
  'AI_PROXY_FAILED',
  'WEBDAV_CONFIG_NOT_FOUND',
  'WEBDAV_PROXY_FAILED',
  'GATEWAY_TIMEOUT',
  'BAD_GATEWAY',
  'FETCH_REPOSITORIES_FAILED',
  'REPOSITORIES_ARRAY_REQUIRED',
  'UPSERT_REPOSITORIES_FAILED',
  'NO_VALID_FIELDS',
  'REPOSITORY_NOT_FOUND',
  'UPDATE_REPOSITORY_FAILED',
  'FETCH_RELEASES_FAILED',
  'RELEASES_ARRAY_REQUIRED',
  'UPSERT_RELEASES_FAILED',
  'IS_READ_REQUIRED',
  'RELEASE_NOT_FOUND',
  'UPDATE_RELEASE_FAILED',
  'MARK_ALL_READ_FAILED',
  'FETCH_CATEGORIES_FAILED',
  'CREATE_CATEGORY_FAILED',
  'CATEGORY_NOT_FOUND',
  'UPDATE_CATEGORY_FAILED',
  'DELETE_CATEGORY_FAILED',
  'FETCH_ASSET_FILTERS_FAILED',
  'CREATE_ASSET_FILTER_FAILED',
  'ASSET_FILTER_NOT_FOUND',
  'UPDATE_ASSET_FILTER_FAILED',
  'DELETE_ASSET_FILTER_FAILED',
  'FETCH_AI_CONFIGS_FAILED',
  'CREATE_AI_CONFIG_FAILED',
  'UPDATE_AI_CONFIG_FAILED',
  'DELETE_AI_CONFIG_FAILED',
  'FETCH_WEBDAV_CONFIGS_FAILED',
  'CREATE_WEBDAV_CONFIG_FAILED',
  'UPDATE_WEBDAV_CONFIG_FAILED',
  'DELETE_WEBDAV_CONFIG_FAILED',
  'SYNC_AI_CONFIGS_FAILED',
  'SYNC_AI_CONFIGS_ALL_SKIPPED',
  'SYNC_WEBDAV_CONFIGS_FAILED',
  'SYNC_WEBDAV_CONFIGS_ALL_SKIPPED',
  'INVALID_REQUEST',
  'FETCH_SETTINGS_FAILED',
  'UPDATE_SETTINGS_FAILED',
  'EXPORT_DATA_FAILED',
  'IMPORT_DATA_FAILED',
  'INTERNAL_SERVER_ERROR',
]);

const EXACT_PLUGIN_ERROR_CODES = new Set<string>([
  'SOURCE_PATH_NOT_FOUND',
  'SOURCE_URL_INVALID',
  'SOURCE_ALREADY_EXISTS',
  'PLUGIN_ALREADY_INSTALLED',
  'MARKETPLACE_PACKAGE_TOO_LARGE',
  'MARKETPLACE_VERSION_REVOKED',
  'MARKETPLACE_VERSION_BLOCKED',
  'MARKETPLACE_PLUGIN_CHANGED',
]);

interface ErrorMetadata {
  name: string;
  code: string;
  status: number | null;
  message: string;
}

function extractErrorMetadata(error: unknown): ErrorMetadata {
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name : '';
    const code = typeof record.code === 'string' ? record.code : '';
    const rawStatus =
      typeof record.status === 'number'
        ? record.status
        : typeof record.statusCode === 'number'
          ? record.statusCode
          : null;
    const message =
      typeof record.message === 'string'
        ? record.message
        : error instanceof Error
          ? error.message
          : '';
    return { name, code, status: rawStatus, message };
  }
  if (typeof error === 'string') {
    return { name: '', code: '', status: null, message: error };
  }
  return { name: '', code: '', status: null, message: '' };
}

/**
 * Detects user-canceled / aborted requests so callers can reset to idle silently
 * without displaying an error alert.
 */
export function isAbortError(error: unknown): boolean {
  const { name, code, message } = extractErrorMetadata(error);
  if (name === 'AbortError' || code === 'ABORT_ERR' || code === 'ERR_CANCELED') return true;
  return message.trim().toLowerCase() === 'aborted';
}

export type GitHubErrorKind = 'token_invalid' | 'rate_limit' | 'permission' | 'abort' | 'other';

const BACKEND_PROXY_AUTH_CODES = new Set(['UNAUTHORIZED', 'AUTH_NOT_CONFIGURED']);

/**
 * Detects an expired or invalid GitHub token error (HTTP 401 from GitHub),
 * keeping backend API-secret errors (`UNAUTHORIZED`, `AUTH_NOT_CONFIGURED`) separate.
 */
export function isGitHubTokenInvalidError(error: unknown): boolean {
  const { code, status, message } = extractErrorMetadata(error);
  const upperCode = code.toUpperCase();
  if (BACKEND_PROXY_AUTH_CODES.has(upperCode)) return false;
  if (/backend api key|backend.*unauthorized|api_secret/i.test(message)) return false;
  if (message === 'GitHub token expired or invalid') return true;
  if (/github token (?:has )?expired|github token.*invalid/i.test(message)) return true;
  if (status === 401 && /github|bad credentials/i.test(message)) return true;
  return false;
}

/**
 * Detects GitHub API rate-limit errors (HTTP 429 or 403 rate-limit exhausted).
 */
export function isGitHubRateLimitError(error: unknown): boolean {
  const { status, message } = extractErrorMetadata(error);
  if (status === 429) return true;
  return /github api rate limit exceeded/i.test(message)
    || /github api error:\s*429\b/i.test(message)
    || (status === 403 && /rate[\s_-]*limit|secondary rate limit|abuse detection/i.test(message))
    || /rate limit exceeded/i.test(message);
}

/**
 * Classifies a GitHub API error for targeted recovery flows (cancel, token update, rate-limit).
 */
export function classifyGitHubError(error: unknown): GitHubErrorKind {
  if (isAbortError(error)) return 'abort';
  if (isGitHubTokenInvalidError(error)) return 'token_invalid';
  if (isGitHubRateLimitError(error)) return 'rate_limit';
  const { name, message } = extractErrorMetadata(error);
  if (
    name === 'GitHubTokenPermissionError'
    || /resource not accessible by personal access token/i.test(message)
  ) {
    return 'permission';
  }
  return 'other';
}

function resolvePluginCodeKey(code: string): string | null {
  if (!code) return null;
  if (code.includes('RATE_LIMITED')) return 'RATE_LIMITED';
  if (code.endsWith('TIMEOUT')) return 'TIMEOUT';
  if (EXACT_PLUGIN_ERROR_CODES.has(code)) return code;
  return null;
}

/**
 * Classifies an unknown error into a stable, user-facing category.
 * Raw error messages are inspected strictly for classification and are never returned.
 */
export function classifyError(error: unknown, options?: { domain?: 'default' | 'plugin' }): ErrorCategory {
  const { name, code, status, message } = extractErrorMetadata(error);
  const upperCode = code.toUpperCase();
  const lowerName = name.toLowerCase();
  const combined = `${code} ${name} ${message}`;

  const isRateLimitSignal =
    upperCode.includes('RATE_LIMIT')
    || upperCode === 'TOO_MANY_REQUESTS'
    || /rate[\s_-]*limit|too many requests|\b429\b|secondary rate limit|abuse detection/i.test(combined);

  // 1. Explicit status codes
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429 || (status === 403 && isRateLimitSignal)) return 'rate_limit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status !== null && status >= 500 && status < 600) return 'network';

  // 2. Structured codes and DOM/Storage error names
  if (upperCode === 'GATEWAY_TIMEOUT' || upperCode === 'ETIMEDOUT' || upperCode === 'ECONNABORTED' || upperCode.endsWith('TIMEOUT') || lowerName === 'timeouterror') {
    return 'timeout';
  }
  if (upperCode.includes('RATE_LIMIT') || upperCode === 'TOO_MANY_REQUESTS' || (upperCode === 'FORBIDDEN' && isRateLimitSignal)) {
    return 'rate_limit';
  }
  if (
    upperCode === 'UNAUTHORIZED'
    || upperCode === 'AUTH_NOT_CONFIGURED'
    || upperCode === 'GITHUB_TOKEN_NOT_CONFIGURED'
    || upperCode === 'GITHUB_TOKEN_DECRYPT_FAILED'
    || upperCode === 'FORBIDDEN'
  ) {
    return 'auth';
  }
  if (
    upperCode === 'REPOSITORY_NOT_FOUND'
    || upperCode === 'RELEASE_NOT_FOUND'
    || upperCode === 'CATEGORY_NOT_FOUND'
    || upperCode === 'ASSET_FILTER_NOT_FOUND'
    || upperCode === 'AI_CONFIG_NOT_FOUND'
    || upperCode === 'WEBDAV_CONFIG_NOT_FOUND'
    || upperCode === 'SOURCE_PATH_NOT_FOUND'
    || upperCode === 'ENOENT'
  ) {
    return 'not_found';
  }
  if (
    lowerName === 'quotaexceedederror'
    || lowerName === 'transactioninactiveerror'
    || lowerName === 'dataerror'
    || lowerName === 'versionerror'
    || upperCode.startsWith('STORAGE_')
    || upperCode.startsWith('IDB_')
  ) {
    return 'storage';
  }
  if (
    upperCode.startsWith('PLUGIN_')
    || upperCode.startsWith('MARKETPLACE_')
    || upperCode.startsWith('SOURCE_')
  ) {
    return 'plugin';
  }
  if (
    upperCode === 'BAD_GATEWAY'
    || upperCode === 'ERR_NETWORK'
    || upperCode === 'ECONNREFUSED'
    || upperCode === 'ECONNRESET'
    || upperCode === 'ENOTFOUND'
    || upperCode === 'EAI_AGAIN'
    || upperCode === 'DO_REQUEST_FAILED'
  ) {
    return 'network';
  }

  // 3. Message heuristics (classification only)
  if (/timed?\s*out|timeout|etimedout|econnaborted|gateway\s*timeout|deadline\s*exceeded|\b(?:408|504)\b/i.test(combined)) {
    return 'timeout';
  }
  if (/rate[\s_-]*limit|too many requests|\b429\b|secondary rate limit|abuse detection/i.test(combined)) {
    return 'rate_limit';
  }
  if (/unauthorized|forbidden|\b(?:401|403)\b|bad credentials|invalid token|token expired|api secret|invalid api key|authentication failed|permission denied/i.test(combined)) {
    return 'auth';
  }
  if (/indexeddb|localstorage|sessionstorage|quota\s*exceeded|sqlite|disk full|storage\s+(?:error|failed|unavailable)/i.test(combined)) {
    return 'storage';
  }
  if (/\b404\b|not found|does not exist|enoent/i.test(combined)) {
    return 'not_found';
  }
  if (/failed to fetch|network\s*error|networkerror|load failed|fetch failed|econnrefused|econnreset|enotfound|err_network|err_connection|err_internet|err_name_not_resolved|offline|dns|socket|bad gateway|service unavailable|temporarily unavailable|do_request_failed|upstream|\b5\d\d\b/i.test(combined)) {
    return 'network';
  }
  if (options?.domain === 'plugin' || /\bplugin\b|marketplace|manifest/i.test(combined)) {
    return 'plugin';
  }

  return 'unknown';
}

function translateCategory(t: TranslateFn, category: ErrorCategory): string {
  switch (category) {
    case 'network':
      return t('userFacing.network');
    case 'timeout':
      return t('userFacing.timeout');
    case 'auth':
      return t('userFacing.auth');
    case 'rate_limit':
      return t('userFacing.rate_limit');
    case 'not_found':
      return t('userFacing.not_found');
    case 'plugin':
      return t('userFacing.plugin');
    case 'storage':
      return t('userFacing.storage');
    default:
      return t('userFacing.unknown');
  }
}

/**
 * Translates a known backend error code via the `errors` i18next namespace.
 * Returns `null` when the code is unrecognized.
 */
export function translateBackendErrorCode(
  code: string | undefined,
  language: AppLanguage = getCurrentAppLanguage(),
): string | null {
  if (!code || !BACKEND_ERROR_CODES.has(code)) return null;
  const t = makeT(language, 'errors');
  return t(`backend.${code}`);
}

/**
 * Translates a known plugin / marketplace error code via the `errors` i18next namespace.
 * Returns `null` when the error has no mapped plugin code.
 */
export function translatePluginError(
  error: unknown,
  language: AppLanguage = getCurrentAppLanguage(),
): string | null {
  const { code } = extractErrorMetadata(error);
  const pluginKey = resolvePluginCodeKey(code);
  if (!pluginKey) return null;
  const t = makeT(language, 'errors');
  return t(`plugin.${pluginKey}`);
}

function resolveWithTranslator(
  t: TranslateFn,
  error: unknown,
  options?: UserFacingErrorOptions,
): string {
  const { code } = extractErrorMetadata(error);
  if (code) {
    if (BACKEND_ERROR_CODES.has(code)) {
      return t(`backend.${code}`);
    }
    const pluginKey = resolvePluginCodeKey(code);
    if (pluginKey) {
      return t(`plugin.${pluginKey}`);
    }
  }

  const category = classifyError(error);
  if (category === 'unknown') {
    if (options?.fallback) {
      return options.fallback;
    }
    if (options?.domain === 'plugin') {
      return translateCategory(t, 'plugin');
    }
  }
  return translateCategory(t, category);
}

/**
 * Converts any unknown error into a localized, plain-language user-facing message.
 * Never returns raw `err.message`, stack traces, internal error codes, or tokens.
 */
export function toUserFacingError(
  error: unknown,
  language: AppLanguage = getCurrentAppLanguage(),
  options?: UserFacingErrorOptions,
): string {
  const t = makeT(language, 'errors');
  return resolveWithTranslator(t, error, options);
}

/**
 * React hook returning a memoized error-to-localized-message mapper bound to the
 * active zustand language via `useT('errors')`.
 */
export function useUserFacingError(): (error: unknown, options?: UserFacingErrorOptions) => string {
  const t = useT('errors');
  return useCallback(
    (error: unknown, options?: UserFacingErrorOptions) => resolveWithTranslator(t, error, options),
    [t],
  );
}
