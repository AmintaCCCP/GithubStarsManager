import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverPluginExporterResult } from './electronProxy';

describe('deliverPluginExporterResult', () => {
  afterEach(() => {
    Reflect.deleteProperty(window, 'electronAPI');
  });

  it('forwards movedCount from the desktop writer to the saved-directory outcome', async () => {
    const saveExporterBundle = vi.fn().mockResolvedValue({
      success: true,
      targetDir: '/vault',
      fileCount: 3,
      createdCount: 1,
      updatedCount: 1,
      skippedCount: 0,
      archivedCount: 0,
      movedCount: 2,
      totalBytes: 120,
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { plugins: { saveExporterBundle } },
    });

    const outcome = await deliverPluginExporterResult(
      {
        content: '# Index',
        fileName: 'obsidian.zip',
        mimeType: 'application/zip',
        files: [{ relativePath: 'index.md', content: '# Index' }],
      },
      'directory',
    );

    expect(outcome).toMatchObject({ status: 'saved-directory', movedCount: 2 });
  });
});
