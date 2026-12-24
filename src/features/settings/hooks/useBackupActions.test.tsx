import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackupActions } from './useBackupActions';
import { useAppStore } from '../../../store/useAppStore';
import type { BackupSnapshot } from '../application/backupSnapshots';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  uploadFile: vi.fn(),
  listFileEntries: vi.fn(),
  downloadFile: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../services/webdavService', () => ({
  WebDAVService: class {
    uploadFile = mocks.uploadFile;
    listFileEntries = mocks.listFileEntries;
    downloadFile = mocks.downloadFile;
  },
}));

const activeWebDAV = {
  id: 'dav-1',
  name: 'NAS',
  url: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
  path: '/backup',
  isActive: true,
};

describe('useBackupActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    useAppStore.setState({
      repositories: [{ id: 1, name: 'initial-repo' } as never],
      releases: [],
      customCategories: [],
      hiddenDefaultCategoryIds: [],
      aiConfigs: [],
      webdavConfigs: [activeWebDAV],
      activeWebDAVConfig: 'dav-1',
      includeKeysInBackup: false,
      lastBackup: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates two distinct timestamped filenames when running two backups within the same minute', async () => {
    mocks.uploadFile.mockResolvedValue(true);
    const { result } = renderHook(() => useBackupActions());

    vi.setSystemTime(new Date('2026-12-20T09:42:10.000Z'));
    await act(async () => {
      await result.current.backup();
    });

    vi.setSystemTime(new Date('2026-12-20T09:42:45.000Z'));
    await act(async () => {
      await result.current.backup();
    });

    expect(mocks.uploadFile).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFile.mock.calls[0][0]).toBe('github-stars-backup-2026-12-20T09-42-10Z.json');
    expect(mocks.uploadFile.mock.calls[1][0]).toBe('github-stars-backup-2026-12-20T09-42-45Z.json');
  });

  it('lists remote snapshots sorted newest first without downloading or prompting confirmation', async () => {
    mocks.listFileEntries.mockResolvedValue([
      {
        filename: 'github-stars-backup-2026-12-18.json',
        lastModified: null,
        size: 409 * 1024,
      },
      {
        filename: 'github-stars-backup-2026-12-20T09-42-10Z.json',
        lastModified: '2026-12-20T09:42:10.000Z',
        size: 428 * 1024,
      },
      {
        filename: 'unrelated.json',
        lastModified: '2026-12-21T00:00:00.000Z',
        size: 100,
      },
    ]);

    const { result } = renderHook(() => useBackupActions());
    let snapshots: BackupSnapshot[] | null = null;
    await act(async () => {
      snapshots = await result.current.listSnapshots();
    });

    expect((snapshots as BackupSnapshot[] | null)?.map((item) => item.filename)).toEqual([
      'github-stars-backup-2026-12-20T09-42-10Z.json',
      'github-stars-backup-2026-12-18.json',
    ]);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it('leaves local data untouched when overwrite confirmation is canceled', async () => {
    mocks.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => useBackupActions());

    let restored = true;
    await act(async () => {
      restored = await result.current.restoreSnapshot(
        {
          filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
          timestampMs: Date.parse('2026-12-20T08:15:04Z'),
          isDateOnly: false,
          size: 421 * 1024,
        },
        'Dec 20, 2026, 8:15 AM',
      );
    });

    expect(restored).toBe(false);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.confirm.mock.calls[0][1]).toContain(
      'github-stars-backup-2026-12-20T08-15-04Z.json',
    );
    expect(mocks.downloadFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().repositories).toHaveLength(1);
  });

  it('downloads and restores the exact selected non-latest snapshot and reports item counts', async () => {
    mocks.confirm.mockResolvedValue(true);
    mocks.downloadFile.mockResolvedValue(
      JSON.stringify({
        repositories: [
          { id: 10, name: 'restored-a' },
          { id: 11, name: 'restored-b' },
        ],
        releases: [{ id: 100, tag_name: 'v1.0.0' }],
        customCategories: [{ id: 'cat-1', name: 'Tools', icon: 'Wrench', keywords: [] }],
        includeKeysInBackup: false,
      }),
    );

    const { result } = renderHook(() => useBackupActions());
    let restored = false;
    await act(async () => {
      restored = await result.current.restoreSnapshot(
        {
          filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
          timestampMs: Date.parse('2026-12-20T08:15:04Z'),
          isDateOnly: false,
          size: 421 * 1024,
        },
        'Dec 20, 2026, 8:15 AM',
      );
    });

    expect(restored).toBe(true);
    expect(mocks.downloadFile).toHaveBeenCalledWith(
      'github-stars-backup-2026-12-20T08-15-04Z.json',
    );
    expect(useAppStore.getState().repositories).toHaveLength(2);
    expect(useAppStore.getState().releases).toHaveLength(1);
    expect(useAppStore.getState().customCategories).toHaveLength(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('2'), 'success');
  });

  it('aborts restore safely if active WebDAV config switches while confirmation dialog is open', async () => {
    let resolveConfirm!: (value: boolean) => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );

    const { result } = renderHook(() => useBackupActions());
    let restorePromise!: Promise<boolean>;
    act(() => {
      restorePromise = result.current.restoreSnapshot({
        filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
        timestampMs: Date.parse('2026-12-20T08:15:04Z'),
        isDateOnly: false,
        size: 421 * 1024,
      });
    });

    expect(result.current.isRestoring).toBe(true);

    act(() => {
      useAppStore.setState({
        webdavConfigs: [activeWebDAV, { ...activeWebDAV, id: 'dav-2', name: 'Other NAS' }],
        activeWebDAVConfig: 'dav-2',
      });
    });

    let restored = true;
    await act(async () => {
      resolveConfirm(true);
      restored = await restorePromise;
    });

    expect(restored).toBe(false);
    expect(result.current.isRestoring).toBe(false);
    expect(mocks.downloadFile).not.toHaveBeenCalled();
  });

  it('guards against double-invocation of restoreSnapshot and backup while in flight', async () => {
    let resolveConfirm!: (value: boolean) => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    let resolveUpload!: (value: boolean) => void;
    mocks.uploadFile.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveUpload = resolve;
        }),
    );

    const { result } = renderHook(() => useBackupActions());
    const snapshot: BackupSnapshot = {
      filename: 'github-stars-backup-2026-12-20T08-15-04Z.json',
      timestampMs: Date.parse('2026-12-20T08:15:04Z'),
      isDateOnly: false,
      size: 100,
    };

    let r1!: Promise<boolean>;
    let r2!: Promise<boolean>;
    let b1!: Promise<void>;
    let b2!: Promise<void>;
    act(() => {
      r1 = result.current.restoreSnapshot(snapshot);
      r2 = result.current.restoreSnapshot(snapshot);
      b1 = result.current.backup();
      b2 = result.current.backup();
    });

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.uploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveConfirm(false);
      resolveUpload(true);
      await Promise.all([r1, r2, b1, b2]);
    });
  });

  it('passes structured backup payload to uploadFile without pretty-printing and preserves secret redaction', async () => {
    mocks.uploadFile.mockResolvedValue(true);
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    useAppStore.setState({
      aiConfigs: [
        {
          id: 'ai-1',
          name: 'OpenAI',
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-live-secret',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      webdavConfigs: [activeWebDAV],
      activeWebDAVConfig: 'dav-1',
      proxyConfig: {
        enabled: true,
        type: 'http',
        host: '127.0.0.1',
        port: 7890,
        username: 'proxy-user',
        password: 'proxy-password',
      },
      rpcDownloadConfig: {
        ...useAppStore.getState().rpcDownloadConfig,
        enabled: true,
        secret: 'rpc-secret-token',
      },
      backendApiSecret: 'backend-secret-token',
      includeKeysInBackup: false,
    });

    try {
      const { result } = renderHook(() => useBackupActions());
      await act(async () => {
        await result.current.backup();
      });

      expect(mocks.uploadFile).toHaveBeenCalledTimes(1);
      const uploadedPayload = mocks.uploadFile.mock.calls[0][1] as Record<string, unknown>;
      // Must not pretty-print with indentation before upload
      expect(typeof uploadedPayload).toBe('object');
      expect(stringifySpy).not.toHaveBeenCalledWith(expect.anything(), null, 2);

      // Secret redaction rules remain intact
      expect((uploadedPayload.aiConfigs as Array<{ apiKey: string }>)[0].apiKey).toBe('***');
      expect((uploadedPayload.webdavConfigs as Array<{ password: string }>)[0].password).toBe(
        '***',
      );
      expect((uploadedPayload.proxyConfig as { password: string }).password).toBe('***');
      expect((uploadedPayload.rpcDownloadConfig as { secret: string }).secret).toBe('***');
      expect(uploadedPayload.backendApiSecret).toBe('***');
    } finally {
      stringifySpy.mockRestore();
    }
  });
});
