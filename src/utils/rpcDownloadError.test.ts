import { describe, expect, it } from 'vitest';
import { formatRpcDownloadError } from './rpcDownloadError';

const mockT = (key: string, params?: Record<string, string | number>) => {
  if (!params) return key;
  return `${key}:${JSON.stringify(params)}`;
};

describe('formatRpcDownloadError', () => {
  it('formats auth_failed with hint and network settings flag', () => {
    const formatted = formatRpcDownloadError(
      { errorCode: 'auth_failed', errorDetail: 'Unauthorized' },
      mockT,
    );
    expect(formatted.message).toBe('services:rpcDownloadError.auth-failed');
    expect(formatted.hint).toBe('services:rpcDownloadError.auth-failed-hint');
    expect(formatted.detail).toBe('Unauthorized');
    expect(formatted.suggestOpenNetworkSettings).toBe(true);
  });

  it('formats service_unreachable with target interpolation', () => {
    const formatted = formatRpcDownloadError(
      {
        errorCode: 'service_unreachable',
        target: 'http://127.0.0.1:6800/jsonrpc',
        errorDetail: 'ECONNREFUSED',
      },
      mockT,
    );
    expect(formatted.message).toContain('services:rpcDownloadError.service-unreachable-target');
    expect(formatted.message).toContain('127.0.0.1:6800');
    expect(formatted.suggestOpenNetworkSettings).toBe(true);
  });

  it('formats aria2_http_error with httpStatus interpolation', () => {
    const formatted = formatRpcDownloadError(
      { errorCode: 'aria2_http_error', httpStatus: 502 },
      mockT,
    );
    expect(formatted.message).toContain('services:rpcDownloadError.http-error-status');
    expect(formatted.message).toContain('502');
  });

  it('formats timeout with target interpolation', () => {
    const formatted = formatRpcDownloadError(
      { errorCode: 'timeout', target: 'http://192.168.1.10:6800/jsonrpc' },
      mockT,
    );
    expect(formatted.message).toContain('services:rpcDownloadError.timeout-target');
  });

  it('falls back to unknown when no errorCode is provided', () => {
    const formatted = formatRpcDownloadError({ error: 'raw failure' }, mockT);
    expect(formatted.message).toBe('services:rpcDownloadError.unknown');
    expect(formatted.detail).toBe('raw failure');
  });
});
