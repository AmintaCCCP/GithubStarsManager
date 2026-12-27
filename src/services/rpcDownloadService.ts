import type { RpcDownloadConfig } from '../types';
import { useAppStore } from '../store/useAppStore';
import { backend } from './backendAdapter';
import { getProfileHeader } from './profileStorage';

export type RpcErrorCode =
  | 'not_configured'
  | 'invalid_target'
  | 'invalid_url'
  | 'auth_failed'
  | 'service_unreachable'
  | 'timeout'
  | 'aria2_http_error'
  | 'aria2_rpc_error'
  | 'unknown';

export interface RpcErrorFields {
  error?: string;
  errorCode?: RpcErrorCode;
  errorDetail?: string;
  target?: string;
  httpStatus?: number;
}

export interface RpcTestResult extends RpcErrorFields {
  success: boolean;
  version?: string;
}

export interface RpcDownloadResult extends RpcErrorFields {
  success: boolean;
  gid?: string;
}

const VALID_RPC_ERROR_CODES = new Set<RpcErrorCode>([
  'not_configured',
  'invalid_target',
  'invalid_url',
  'auth_failed',
  'service_unreachable',
  'timeout',
  'aria2_http_error',
  'aria2_rpc_error',
  'unknown',
]);

function normalizeRpcErrorCode(code: unknown): RpcErrorCode | undefined {
  if (typeof code === 'string' && VALID_RPC_ERROR_CODES.has(code as RpcErrorCode)) {
    return code as RpcErrorCode;
  }
  return undefined;
}

function classifyDirectMessage(message: string | undefined, httpStatus?: number): RpcErrorCode {
  const lower = (message || '').toLowerCase();
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('unauthorized') ||
    lower.includes('invalid secret') ||
    lower.includes('auth')
  ) {
    return 'auth_failed';
  }
  if (httpStatus && httpStatus >= 400) return 'aria2_http_error';
  return 'aria2_rpc_error';
}

function classifyDirectThrownError(
  error: unknown,
  target?: string,
): {
  success: false;
  error: string;
  errorCode: RpcErrorCode;
  errorDetail?: string;
  target?: string;
} {
  const isAbort = error instanceof Error && error.name === 'AbortError';
  const message = error instanceof Error ? error.message : String(error || '');
  const lower = message.toLowerCase();
  if (isAbort || lower.includes('timeout')) {
    return {
      success: false,
      error: target ? `Connection timeout (${target})` : 'Connection timeout',
      errorCode: 'timeout',
      ...(message ? { errorDetail: message } : {}),
      ...(target ? { target } : {}),
    };
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnrefused') ||
    lower.includes('fetch failed') ||
    lower.includes('load failed')
  ) {
    return {
      success: false,
      error: 'RPC service not running',
      errorCode: 'service_unreachable',
      ...(message ? { errorDetail: message } : {}),
      ...(target ? { target } : {}),
    };
  }
  return {
    success: false,
    error: message || 'Request failed',
    errorCode: 'unknown',
    ...(message ? { errorDetail: message } : {}),
    ...(target ? { target } : {}),
  };
}

function getAuthHeaders(apiSecret?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...getProfileHeader(),
  };
  if (apiSecret) {
    headers['Authorization'] = `Bearer ${apiSecret}`;
  }
  return headers;
}

async function parseBackendFailureResponse(
  resp: Response,
  fallbackTarget?: string,
): Promise<RpcErrorFields> {
  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await resp.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  const errorCode = normalizeRpcErrorCode(payload?.errorCode);
  const error = typeof payload?.error === 'string' && payload.error ? payload.error : undefined;
  const errorDetail =
    typeof payload?.errorDetail === 'string' && payload.errorDetail
      ? payload.errorDetail
      : undefined;
  const target =
    typeof payload?.target === 'string' && payload.target ? payload.target : fallbackTarget;
  const httpStatus = typeof payload?.httpStatus === 'number' ? payload.httpStatus : resp.status;

  return {
    error: error || `Server returned ${resp.status}`,
    errorCode:
      errorCode ?? (resp.status === 401 || resp.status === 403 ? 'auth_failed' : 'unknown'),
    ...(errorDetail ? { errorDetail } : {}),
    ...(target ? { target } : {}),
    httpStatus,
  };
}

/**
 * Resolve API base URL.
 *  - Backend mode: use backend.backendUrl (proxied through Express)
 *  - Client-only mode: call aria2 directly at http://host:port
 */
async function getBaseUrl(config?: RpcDownloadConfig): Promise<string> {
  if (!backend.isAvailable) {
    await backend.init();
  }
  if (backend.backendUrl) {
    return backend.backendUrl;
  }
  if (config && config.host && config.port) {
    return `http://${config.host}:${config.port}`;
  }
  throw new Error('Backend not available and no RPC config');
}

interface DirectAria2Response {
  ok: boolean;
  httpStatus: number;
  data: Record<string, unknown> | null;
}

/** Call aria2 JSON-RPC directly (client-only mode). */
async function callAria2Direct(
  config: RpcDownloadConfig,
  method: string,
  params: unknown[],
): Promise<DirectAria2Response> {
  const hostPart =
    config.host.includes(':') && !config.host.startsWith('[') ? `[${config.host}]` : config.host;
  const rpcUrl = `http://${hostPart}:${config.port}/jsonrpc`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: '1', method, params }),
      signal: controller.signal,
    });
    let data: Record<string, unknown> | null = null;
    try {
      data = (await resp.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }
    return { ok: resp.ok, httpStatus: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function testRpcDownload(
  config: RpcDownloadConfig,
  apiSecret?: string,
): Promise<RpcTestResult> {
  const target = config.host && config.port ? `${config.host}:${config.port}` : undefined;
  try {
    if (!config.host || !config.port) {
      return {
        success: false,
        error: 'Host and port are required',
        errorCode: 'not_configured',
      };
    }

    // Client-only mode: call aria2 directly
    if (!backend.isAvailable) {
      const params = config.secret ? [`token:${config.secret}`] : [];
      const direct = await callAria2Direct(config, 'aria2.getVersion', params);
      const rpcErr = direct.data?.error as { message?: string } | undefined;
      if (!direct.ok || rpcErr) {
        const message = rpcErr?.message || `aria2 returned HTTP ${direct.httpStatus}`;
        return {
          success: false,
          error: message,
          errorCode: classifyDirectMessage(
            rpcErr?.message,
            direct.ok ? undefined : direct.httpStatus,
          ),
          errorDetail: message,
          ...(target ? { target } : {}),
          ...(!direct.ok ? { httpStatus: direct.httpStatus } : {}),
        };
      }
      const result = direct.data?.result as Record<string, unknown> | undefined;
      return { success: true, version: result?.version as string | undefined };
    }

    // Backend mode: proxy through Express
    const base = await getBaseUrl();
    const resp = await fetch(`${base}/settings/rpc-download/test`, {
      method: 'POST',
      headers: getAuthHeaders(apiSecret),
      body: JSON.stringify({
        host: config.host,
        port: config.port,
        ...(config.secret ? { secret: config.secret } : {}),
      }),
    });
    if (!resp.ok) {
      return {
        success: false,
        ...(await parseBackendFailureResponse(resp, target)),
      };
    }
    return (await resp.json()) as RpcTestResult;
  } catch (e) {
    return classifyDirectThrownError(e, target);
  }
}

export function sanitizeRpcDownloadFilename(filename: unknown): string | undefined {
  if (typeof filename !== 'string') return undefined;
  const sanitized = filename
    // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .replace(/\.{2,}/g, '_')
    .trim();
  if (!sanitized || /^[_.\s]+$/.test(sanitized)) return undefined;
  return sanitized;
}

export async function sendToRpcDownload(
  url: string,
  filename: string,
  apiSecret?: string,
): Promise<RpcDownloadResult> {
  let target: string | undefined;
  try {
    const safeFilename = sanitizeRpcDownloadFilename(filename);
    // Client-only mode: call aria2 directly
    if (!backend.isAvailable) {
      const { rpcDownloadConfig } = useAppStore.getState();
      if (!rpcDownloadConfig.enabled || !rpcDownloadConfig.host || !rpcDownloadConfig.port) {
        return {
          success: false,
          error: 'RPC download not configured',
          errorCode: 'not_configured',
        };
      }
      target = `${rpcDownloadConfig.host}:${rpcDownloadConfig.port}`;
      if (!url || !/^https?:\/\//i.test(url)) {
        return {
          success: false,
          error: 'Invalid URL',
          errorCode: 'invalid_url',
        };
      }
      const params: unknown[] = rpcDownloadConfig.secret
        ? [`token:${rpcDownloadConfig.secret}`, [url]]
        : [[url]];
      if (safeFilename) params.push({ out: safeFilename });
      const direct = await callAria2Direct(rpcDownloadConfig, 'aria2.addUri', params);
      const rpcErr = direct.data?.error as { message?: string } | undefined;
      if (!direct.ok || rpcErr) {
        const message = rpcErr?.message || `aria2 returned HTTP ${direct.httpStatus}`;
        return {
          success: false,
          error: message,
          errorCode: classifyDirectMessage(
            rpcErr?.message,
            direct.ok ? undefined : direct.httpStatus,
          ),
          errorDetail: message,
          target,
          ...(!direct.ok ? { httpStatus: direct.httpStatus } : {}),
        };
      }
      return { success: true, gid: direct.data?.result as string };
    }

    // Backend mode: proxy through Express
    const base = await getBaseUrl();
    const resp = await fetch(`${base}/download/rpc`, {
      method: 'POST',
      headers: getAuthHeaders(apiSecret),
      body: JSON.stringify({ url, ...(safeFilename ? { filename: safeFilename } : {}) }),
    });
    if (!resp.ok) {
      return {
        success: false,
        ...(await parseBackendFailureResponse(resp)),
      };
    }
    return (await resp.json()) as RpcDownloadResult;
  } catch (e) {
    return classifyDirectThrownError(e, target);
  }
}
