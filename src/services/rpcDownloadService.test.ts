import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const stateHolder = {
  rpcDownloadConfig: {
    enabled: true,
    host: '192.168.1.10',
    port: 6800,
    secret: 'my-secret',
  },
};

vi.mock('../store/useAppStore', () => ({
  useAppStore: {
    getState: () => stateHolder,
  },
}));

import { backend } from './backendAdapter';
import { sanitizeRpcDownloadFilename, sendToRpcDownload } from './rpcDownloadService';

describe('rpcDownloadService filename sanitization', () => {
  beforeEach(() => {
    stateHolder.rpcDownloadConfig = {
      enabled: true,
      host: '192.168.1.10',
      port: 6800,
      secret: 'my-secret',
    };
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sanitizes path traversal, separators, and control characters into a safe single filename segment', () => {
    const traversed = sanitizeRpcDownloadFilename('../../canary-marker.txt');
    expect(traversed).toBeDefined();
    expect(traversed).not.toContain('..');
    expect(traversed).not.toContain('/');
    expect(traversed).not.toContain('\\');

    const winTraversed = sanitizeRpcDownloadFilename('..\\evil\\payload.bin');
    expect(winTraversed).toBeDefined();
    expect(winTraversed).not.toContain('..');
    expect(winTraversed).not.toContain('\\');

    expect(sanitizeRpcDownloadFilename('Source code (packages/app/v1.0.0.zip)')).toBe(
      'Source code (packages_app_v1.0.0.zip)',
    );
    expect(sanitizeRpcDownloadFilename('app\x00\r\n.zip')).toBe('app___.zip');
    expect(sanitizeRpcDownloadFilename('..')).toBeUndefined();
    expect(sanitizeRpcDownloadFilename('../..')).toBeUndefined();
    expect(sanitizeRpcDownloadFilename('.')).toBeUndefined();
    expect(sanitizeRpcDownloadFilename('   ')).toBeUndefined();
  });

  it('sends sanitized out filename without slashes or traversal in client-only aria2.addUri mode', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: '1', jsonrpc: '2.0', result: 'gid-123' }),
    } as Response);

    const res = await sendToRpcDownload(
      'https://github.com/owner/repo/releases/download/v1.0.0/app.zip',
      '../../nested/dir/app.zip',
    );

    expect(res.success).toBe(true);
    expect(res.gid).toBe('gid-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body.method).toBe('aria2.addUri');
    const out = body.params[2]?.out as string;
    expect(out).toBeTruthy();
    expect(out).not.toContain('/');
    expect(out).not.toContain('\\');
    expect(out).not.toContain('..');
  });

  it('omits out option in client-only aria2.addUri mode when filename reduces to empty', async () => {
    stateHolder.rpcDownloadConfig = {
      enabled: true,
      host: 'localhost',
      port: 6800,
      secret: '',
    };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ id: '1', jsonrpc: '2.0', result: 'gid-456' }),
    } as Response);

    const res = await sendToRpcDownload(
      'https://github.com/owner/repo/releases/download/v1.0.0/app.zip',
      '../..',
    );

    expect(res.success).toBe(true);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}'));
    expect(body.params).toEqual([
      ['https://github.com/owner/repo/releases/download/v1.0.0/app.zip'],
    ]);
  });
});
