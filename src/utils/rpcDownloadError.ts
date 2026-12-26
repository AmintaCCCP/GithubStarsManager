import type { RpcErrorCode, RpcErrorFields } from '../services/rpcDownloadService';

export interface FormattedRpcError {
  code: RpcErrorCode;
  message: string;
  hint?: string;
  detail?: string;
  suggestOpenNetworkSettings: boolean;
}

type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

function inferCodeFromMessage(rawError?: string, httpStatus?: number): RpcErrorCode {
  const lower = (rawError || '').toLowerCase();
  if (!lower && !httpStatus) return 'unknown';
  if (
    lower.includes('not configured') ||
    lower.includes('host and port are required') ||
    lower.includes('disabled')
  ) {
    return 'not_configured';
  }
  if (lower.includes('invalid rpc host') || lower.includes('invalid rpc target')) {
    return 'invalid_target';
  }
  if (lower.includes('url is required') || lower.includes('invalid url')) {
    return 'invalid_url';
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('unauthorized') ||
    lower.includes('invalid secret') ||
    lower.includes('auth')
  ) {
    return 'auth_failed';
  }
  if (lower.includes('timeout') || lower.includes('aborted')) {
    return 'timeout';
  }
  if (
    lower.includes('rpc service not running') ||
    lower.includes('econnrefused') ||
    lower.includes('failed to fetch') ||
    lower.includes('fetch failed') ||
    lower.includes('enotfound') ||
    lower.includes('ehostunreach')
  ) {
    return 'service_unreachable';
  }
  if (httpStatus && httpStatus >= 400) {
    return 'aria2_http_error';
  }
  if (lower.includes('aria2 returned http')) {
    return 'aria2_http_error';
  }
  if (lower.includes('rpc error')) {
    return 'aria2_rpc_error';
  }
  return 'unknown';
}

/**
 * 将 RPC 测试/推送失败的结构化字段或旧版字符串映射为本地化用户提示。
 * 所有文案键均来自 `services` 命名空间的 `rpcDownloadError.*`。
 */
export function formatRpcDownloadError(
  result: RpcErrorFields | null | undefined,
  t: TranslateFn,
): FormattedRpcError {
  const code = result?.errorCode ?? inferCodeFromMessage(result?.error, result?.httpStatus);
  const target = result?.target;
  const httpStatus = result?.httpStatus;
  const rawDetail = result?.errorDetail || result?.error;

  switch (code) {
    case 'not_configured':
      return {
        code,
        message: t('services:rpcDownloadError.not-configured'),
        hint: t('services:rpcDownloadError.not-configured-hint'),
        suggestOpenNetworkSettings: true,
      };
    case 'invalid_target':
      return {
        code,
        message: t('services:rpcDownloadError.invalid-target'),
        hint: t('services:rpcDownloadError.invalid-target-hint'),
        suggestOpenNetworkSettings: true,
      };
    case 'invalid_url':
      return {
        code,
        message: t('services:rpcDownloadError.invalid-url'),
        hint: t('services:rpcDownloadError.invalid-url-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: false,
      };
    case 'auth_failed':
      return {
        code,
        message: t('services:rpcDownloadError.auth-failed'),
        hint: t('services:rpcDownloadError.auth-failed-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
    case 'service_unreachable':
      return {
        code,
        message: target
          ? t('services:rpcDownloadError.service-unreachable-target', { target })
          : t('services:rpcDownloadError.service-unreachable'),
        hint: t('services:rpcDownloadError.service-unreachable-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
    case 'timeout':
      return {
        code,
        message: target
          ? t('services:rpcDownloadError.timeout-target', { target })
          : t('services:rpcDownloadError.timeout'),
        hint: t('services:rpcDownloadError.timeout-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
    case 'aria2_http_error':
      return {
        code,
        message: httpStatus
          ? t('services:rpcDownloadError.http-error-status', { status: httpStatus })
          : t('services:rpcDownloadError.http-error'),
        hint: t('services:rpcDownloadError.http-error-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
    case 'aria2_rpc_error':
      return {
        code,
        message: t('services:rpcDownloadError.rpc-error'),
        hint: t('services:rpcDownloadError.rpc-error-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
    default:
      return {
        code: 'unknown',
        message: t('services:rpcDownloadError.unknown'),
        hint: t('services:rpcDownloadError.unknown-hint'),
        detail: rawDetail,
        suggestOpenNetworkSettings: true,
      };
  }
}
