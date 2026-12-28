import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { formatDesktopDownloadError } from './useReleaseArtifactActions';
import zhReleases from '../locales/zh/releases.json';

const require = createRequire(import.meta.url);
const { createReleaseDownloader } = require('../../electron/releaseDownloader.js') as {
  createReleaseDownloader: (opts: Record<string, unknown>) => {
    start: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
    retry: (id: string, opts?: Record<string, unknown>) => Record<string, unknown>;
    setDownloadDir: (dir: string) => Record<string, unknown>;
    fetchChecksumManifest: (req: Record<string, unknown>) => Promise<Record<string, unknown>>;
    list: () => Array<Record<string, unknown>>;
    dispose: () => void;
  };
};

function createZhTranslator() {
  const dict = zhReleases.desktopDownloads as Record<string, string>;
  return (key: string, params?: Record<string, unknown>): string => {
    const subKey = key.startsWith('desktopDownloads.')
      ? key.slice('desktopDownloads.'.length)
      : key;
    let template = dict[subKey] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        template = template.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
      }
    }
    return template;
  };
}

describe('releaseDownloader real error objects -> formatDesktopDownloadError localization', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('localizes AUTH_REQUIRED_FOR_RETRY, directory errors, URL errors, HTTP errors, timeout, disk full, and interrupted tasks', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-err-loc-'));
    tempDirs.push(tempDir);
    const historyPath = path.join(tempDir, 'release-downloads.json');
    const regularFile = path.join(tempDir, 'not-a-dir');
    fs.writeFileSync(regularFile, 'file');

    const t = createZhTranslator();

    // Pre-seed history with a failed private task (requiresAuth) and an interrupted downloading task
    fs.writeFileSync(
      historyPath,
      JSON.stringify([
        {
          id: 'dl-priv-1',
          key: 'priv-1',
          url: 'https://github.com/owner/private/releases/download/v1.0.0/app.bin',
          fileName: 'app.bin',
          status: 'failed',
          requiresAuth: true,
          startedAt: Date.now() - 2000,
          updatedAt: Date.now() - 1000,
        },
        {
          id: 'dl-interrupted-1',
          key: 'interrupted-1',
          url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.zip',
          fileName: 'app.zip',
          status: 'downloading',
          startedAt: Date.now() - 3000,
          updatedAt: Date.now() - 2000,
        },
      ]),
    );

    const downloader = createReleaseDownloader({
      getDefaultDownloadDir: () => tempDir,
      historyPath,
      fetchImpl: async () => ({
        ok: false,
        status: 502,
        headers: new Headers(),
        body: null,
      }),
    });

    // 1. AUTH_REQUIRED_FOR_RETRY
    const retryRes = downloader.retry('dl-priv-1');
    expect(retryRes.success).toBe(false);
    expect(retryRes.errorCode).toBe('AUTH_REQUIRED_FOR_RETRY');
    const retryMsg = formatDesktopDownloadError(
      (retryRes.errorCode ?? retryRes.code) as string,
      retryRes.errorMeta as Record<string, string | number> | undefined,
      retryRes.error as string,
      t,
    );
    expect(retryMsg).toBe(zhReleases.desktopDownloads['error-auth-required']);
    expect(retryMsg).not.toBe(retryRes.error);

    // 2. Unwritable download directory
    const unwritableRes = downloader.setDownloadDir(regularFile);
    expect(unwritableRes.success).toBe(false);
    expect(unwritableRes.errorCode).toBe('DOWNLOAD_DIR_UNWRITABLE');
    const unwritableMsg = formatDesktopDownloadError(
      (unwritableRes.errorCode ?? unwritableRes.code) as string,
      unwritableRes.errorMeta as Record<string, string | number> | undefined,
      unwritableRes.error as string,
      t,
    );
    expect(unwritableMsg).toBe(zhReleases.desktopDownloads['error-dir-unwritable']);

    // 3. Invalid download directory path
    const invalidDirRes = downloader.setDownloadDir('relative/dir');
    expect(invalidDirRes.success).toBe(false);
    expect(invalidDirRes.errorCode).toBe('DOWNLOAD_DIR_INVALID');
    const invalidDirMsg = formatDesktopDownloadError(
      (invalidDirRes.errorCode ?? invalidDirRes.code) as string,
      invalidDirRes.errorMeta as Record<string, string | number> | undefined,
      invalidDirRes.error as string,
      t,
    );
    expect(invalidDirMsg).toBe(zhReleases.desktopDownloads['error-dir-invalid']);

    // 4. Invalid download URL
    const invalidUrlRes = await downloader.start({
      url: 'javascript:alert(1)',
      fileName: 'bad.bin',
      key: 'bad-url',
    });
    expect(invalidUrlRes.success).toBe(false);
    expect(invalidUrlRes.errorCode).toBe('INVALID_DOWNLOAD_URL');
    const invalidUrlMsg = formatDesktopDownloadError(
      (invalidUrlRes.errorCode ?? invalidUrlRes.code) as string,
      invalidUrlRes.errorMeta as Record<string, string | number> | undefined,
      invalidUrlRes.error as string,
      t,
    );
    expect(invalidUrlMsg).toBe(zhReleases.desktopDownloads['error-invalid-url']);

    // 5. HTTP error with status interpolation
    const manifestHttpRes = await downloader.fetchChecksumManifest({
      url: 'https://github.com/owner/repo/releases/download/v1.0.0/SHA256SUMS',
    });
    expect(manifestHttpRes.success).toBe(false);
    expect(manifestHttpRes.errorCode).toBe('HTTP_ERROR');
    const httpMsg = formatDesktopDownloadError(
      (manifestHttpRes.errorCode ?? manifestHttpRes.code) as string,
      manifestHttpRes.errorMeta as Record<string, string | number> | undefined,
      manifestHttpRes.error as string,
      t,
    );
    expect(httpMsg).toContain('502');
    expect(httpMsg).not.toBe('HTTP 502');

    // 6. Restored interrupted task
    const interruptedTask = downloader.list().find((item) => item.id === 'dl-interrupted-1');
    expect(interruptedTask?.errorCode).toBe('DOWNLOAD_INTERRUPTED');
    const interruptedMsg = formatDesktopDownloadError(
      interruptedTask?.errorCode as string,
      null,
      interruptedTask?.error as string,
      t,
    );
    expect(interruptedMsg).toBe(zhReleases.desktopDownloads['error-interrupted']);

    // 7. Timeout and Disk Full
    expect(formatDesktopDownloadError('TIMEOUT', null, 'Aborted', t)).toBe(
      zhReleases.desktopDownloads['error-network'],
    );
    expect(formatDesktopDownloadError('DISK_FULL', null, 'ENOSPC', t)).toBe(
      zhReleases.desktopDownloads['error-disk-full'],
    );

    downloader.dispose();
  });
});
