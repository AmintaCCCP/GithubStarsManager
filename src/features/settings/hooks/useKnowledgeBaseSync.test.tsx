import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslateFn } from '../../../i18n/useT';
import { ACTIVE_PROFILE_ID } from '../../../services/profileStorage';
import { useAppStore } from '../../../store/useAppStore';
import type { Repository } from '../../../types';
import {
  buildKnowledgeBaseAccountKey,
  loadLastKnowledgeBaseSyncSummary,
  saveKnowledgeBaseSyncPreferences,
} from '../application/knowledgeBaseSyncConfig';
import {
  selectActiveKnowledgeBaseRepositories,
  useKnowledgeBaseAutoSync,
  useKnowledgeBaseSync,
} from './useKnowledgeBaseSync';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  supported: true,
  exporters: [] as Array<{
    id: string;
    title: string;
    fileExtension: string;
    mimeType: string;
    pluginId: string;
    pluginName: string;
    permissions: string[];
  }>,
  runExporter:
    vi.fn<
      (
        exporter: { id: string },
        repositories: Repository[],
        options?: Record<string, boolean | number | string>,
      ) => Promise<{ success: boolean; result: unknown }>
    >(),
  deliverPluginExporterResult: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  canWriteDirectory: vi.fn<() => boolean>(() => true),
  getRememberedExportDirectory: vi.fn<(exporterKey: string) => Promise<string | null>>(
    async () => '/vault/a',
  ),
  selectExportDirectory: vi.fn<
    (exporterKey?: string) => Promise<{ success: boolean; canceled?: boolean }>
  >(async () => ({ success: false, canceled: true })),
  openExportDirectory: vi.fn<(targetDir: string) => Promise<boolean>>(async () => true),
  toast: vi.fn<(message: string, type?: string) => void>(),
}));

vi.mock('../../../plugins/hooks/usePluginExporters', () => ({
  usePluginExporters: () => ({
    supported: mocks.supported,
    exporters: mocks.exporters,
    runExporter: (
      exporter: (typeof mocks.exporters)[number],
      repositories: Repository[],
      options?: Record<string, boolean | number | string>,
    ) => mocks.runExporter(exporter, repositories, options),
  }),
}));

vi.mock('../../../services/electronProxy', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/electronProxy')>();
  return {
    ...actual,
    deliverPluginExporterResult: (...args: unknown[]) => mocks.deliverPluginExporterResult(...args),
    pluginExporterBridge: {
      ...actual.pluginExporterBridge,
      canWriteDirectory: () => mocks.canWriteDirectory(),
      getRememberedExportDirectory: (exporterKey: string) =>
        mocks.getRememberedExportDirectory(exporterKey),
      selectExportDirectory: (exporterKey?: string) => mocks.selectExportDirectory(exporterKey),
      openExportDirectory: (targetDir: string) => mocks.openExportDirectory(targetDir),
    },
    resolvePluginExportErrorKey: (code?: string) => `error:${code ?? 'unknown'}`,
  };
});

const USER_A = { id: 101, login: 'alice', name: 'Alice', avatar_url: '', email: null };
const USER_B = { id: 202, login: 'bob', name: 'Bob', avatar_url: '', email: null };

const obsidianMarkdown = {
  id: 'obsidian-markdown',
  title: 'Obsidian Markdown (.md)',
  fileExtension: '.md',
  mimeType: 'text/markdown',
  pluginId: 'com.githubstarsmanager.obsidian-exporter',
  pluginName: 'Obsidian Exporter',
  permissions: ['repositories:read', 'repositories:personal-read'],
};

const obsidianByCategory = {
  id: 'obsidian-by-category',
  title: 'Obsidian Vault Notes (by Category)',
  fileExtension: '.md',
  mimeType: 'text/markdown',
  pluginId: 'com.githubstarsmanager.obsidian-exporter',
  pluginName: 'Obsidian Exporter',
  permissions: ['repositories:read', 'repositories:personal-read'],
};

function makeRepository(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 1,
    name: 'project',
    full_name: 'owner/project',
    description: 'Example',
    html_url: 'https://github.com/owner/project',
    stargazers_count: 10,
    forks_count: 2,
    forks: 2,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: [],
    ...overrides,
  };
}

const activeRepo = makeRepository({ id: 1, name: 'active', full_name: 'owner/active' });
const explicitActiveRepo = makeRepository({
  id: 2,
  name: 'explicit',
  full_name: 'owner/explicit',
  star_status: 'active',
});
const missingRemoteTombstone = makeRepository({
  id: 3,
  name: 'missing',
  full_name: 'owner/missing',
  star_status: 'missing_remote',
});
const archivedTombstone = makeRepository({
  id: 4,
  name: 'archived',
  full_name: 'owner/archived',
  star_status: 'local_archived_unstarred',
});

const savedDirResult = {
  status: 'saved-directory' as const,
  targetDir: '/vault/a',
  fileCount: 2,
  createdCount: 1,
  updatedCount: 1,
  skippedCount: 0,
  archivedCount: 1,
  movedCount: 2,
  totalBytes: 100,
};

const t = ((key: string) => key) as unknown as TranslateFn;

function resetMocks(): void {
  vi.clearAllMocks();
  mocks.supported = true;
  mocks.exporters = [obsidianMarkdown, obsidianByCategory];
  mocks.canWriteDirectory.mockReturnValue(true);
  mocks.getRememberedExportDirectory.mockReset();
  mocks.getRememberedExportDirectory.mockResolvedValue('/vault/a');
  mocks.selectExportDirectory.mockReset();
  mocks.selectExportDirectory.mockResolvedValue({ success: false, canceled: true });
  mocks.openExportDirectory.mockReset();
  mocks.openExportDirectory.mockResolvedValue(true);
  mocks.runExporter.mockReset();
  mocks.runExporter.mockResolvedValue({
    success: true,
    result: {
      content: '# Index',
      fileName: 'obsidian-stars-by-category.md',
      mimeType: 'text/markdown',
      files: [{ relativePath: 'index.md', content: '# Index' }],
    },
  });
  mocks.deliverPluginExporterResult.mockReset();
  mocks.deliverPluginExporterResult.mockResolvedValue(savedDirResult);
  mocks.toast.mockReset();
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 10; index += 1) {
    await Promise.resolve();
  }
}

describe('useKnowledgeBaseSync', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetMocks();
    useAppStore.setState({
      user: USER_A,
      repositories: [activeRepo, explicitActiveRepo, missingRemoteTombstone, archivedTombstone],
      lastSync: null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('filters tombstoned repositories from the active set', () => {
    expect(
      selectActiveKnowledgeBaseRepositories([
        activeRepo,
        explicitActiveRepo,
        missingRemoteTombstone,
        archivedTombstone,
      ]),
    ).toEqual([activeRepo, explicitActiveRepo]);
  });

  it('syncs only active repositories, prefers obsidian-by-category, and scopes keys by account', async () => {
    const accountKey = buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID);
    const otherAccountKey = buildKnowledgeBaseAccountKey(USER_B, ACTIVE_PROFILE_ID);
    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));

    await waitFor(() => expect(result.current.rememberedDir).toBe('/vault/a'));
    expect(mocks.getRememberedExportDirectory).toHaveBeenCalledWith(
      `${accountKey}:com.githubstarsmanager.obsidian-exporter:obsidian-by-category`,
    );

    await act(async () => {
      await result.current.syncObsidianNow();
    });

    expect(mocks.runExporter).toHaveBeenCalledTimes(1);
    const [exporter, exportedRepositories, options] = mocks.runExporter.mock.calls[0];
    expect(exporter.id).toBe('obsidian-by-category');
    expect(exportedRepositories).toEqual([activeRepo, explicitActiveRepo]);
    expect(options).toEqual({ groupByCategory: true, useWikilinks: true });
    expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
      expect.anything(),
      'directory',
      expect.objectContaining({
        exporterKey: `${accountKey}:com.githubstarsmanager.obsidian-exporter:obsidian-by-category`,
        targetDir: '/vault/a',
        promptForDirectory: false,
      }),
    );
    expect(loadLastKnowledgeBaseSyncSummary(accountKey)?.targetDir).toBe('/vault/a');
    expect(loadLastKnowledgeBaseSyncSummary(otherAccountKey)).toBeNull();
    expect(loadLastKnowledgeBaseSyncSummary(accountKey)?.movedCount).toBe(2);
  });

  it('falls back to the first official exporter when obsidian-by-category is unavailable', async () => {
    mocks.exporters = [obsidianMarkdown];
    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));
    await waitFor(() => expect(result.current.rememberedDir).toBe('/vault/a'));
    expect(mocks.getRememberedExportDirectory).toHaveBeenCalledWith(
      expect.stringContaining(':com.githubstarsmanager.obsidian-exporter:obsidian-markdown'),
    );
    expect(result.current.obsidianExporter?.id).toBe('obsidian-markdown');
  });

  it('syncs an empty active set into a remembered vault so the final removal is archived', async () => {
    useAppStore.setState({ repositories: [missingRemoteTombstone, archivedTombstone] });
    const accountKey = buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID);
    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));
    await waitFor(() => expect(result.current.rememberedDir).toBe('/vault/a'));

    await act(async () => {
      await result.current.syncObsidianNow();
    });

    expect(mocks.runExporter).toHaveBeenCalledTimes(1);
    expect(mocks.runExporter.mock.calls[0][1]).toEqual([]);
    expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
      expect.anything(),
      'directory',
      expect.objectContaining({ targetDir: '/vault/a' }),
    );
    expect(mocks.toast).not.toHaveBeenCalledWith(
      'plugins:knowledgeBaseExport.no-repositories',
      'warning',
    );
    expect(loadLastKnowledgeBaseSyncSummary(accountKey)?.targetDir).toBe('/vault/a');
  });

  it('warns when there are no active repositories and no remembered vault directory', async () => {
    useAppStore.setState({ repositories: [missingRemoteTombstone] });
    mocks.getRememberedExportDirectory.mockResolvedValue(null);
    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));
    await waitFor(() => expect(mocks.getRememberedExportDirectory).toHaveBeenCalled());
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      await result.current.syncObsidianNow();
    });
    expect(mocks.runExporter).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      'plugins:knowledgeBaseExport.no-repositories',
      'warning',
    );

    mocks.toast.mockClear();
    await act(async () => {
      await result.current.exportObsidianZip();
    });
    expect(mocks.runExporter).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      'plugins:knowledgeBaseExport.no-repositories',
      'warning',
    );
  });

  it('exports only active repositories to ZIP', async () => {
    mocks.deliverPluginExporterResult.mockResolvedValue({
      status: 'downloaded-zip',
      fileName: 'obsidian-stars-by-category.zip',
      fileCount: 1,
    });
    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));
    await act(async () => {
      await result.current.exportObsidianZip();
    });
    expect(mocks.runExporter.mock.calls[0][1]).toEqual([activeRepo, explicitActiveRepo]);
  });

  it('reloads preferences and remembered directory when the active account changes', async () => {
    const accountKeyA = buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID);
    const accountKeyB = buildKnowledgeBaseAccountKey(USER_B, ACTIVE_PROFILE_ID);
    saveKnowledgeBaseSyncPreferences({ groupByCategory: false }, accountKeyA);
    mocks.getRememberedExportDirectory.mockImplementation(async (key: string) =>
      key.startsWith(accountKeyA) ? '/vault/a' : '/vault/b',
    );

    const { result } = renderHook(() => useKnowledgeBaseSync({ t, toast: mocks.toast }));
    await waitFor(() => expect(result.current.rememberedDir).toBe('/vault/a'));
    expect(result.current.prefs.groupByCategory).toBe(false);

    act(() => {
      useAppStore.setState({ user: USER_B });
    });

    await waitFor(() => expect(result.current.rememberedDir).toBe('/vault/b'));
    expect(result.current.prefs.groupByCategory).toBe(true);
    expect(mocks.getRememberedExportDirectory).toHaveBeenCalledWith(
      `${accountKeyB}:com.githubstarsmanager.obsidian-exporter:obsidian-by-category`,
    );
  });
});

describe('useKnowledgeBaseAutoSync', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetMocks();
    useAppStore.setState({ user: USER_A, repositories: [activeRepo], lastSync: null });
    saveKnowledgeBaseSyncPreferences(
      { autoSyncAfterStars: true },
      buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a pending debounce across preference changes and exports the latest repositories', async () => {
    vi.useFakeTimers();
    const accountKey = buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID);
    saveKnowledgeBaseSyncPreferences({ groupByCategory: false, useWikilinks: true }, accountKey);
    renderHook(() => useKnowledgeBaseAutoSync());

    const latestActive = makeRepository({ id: 9, name: 'latest', full_name: 'owner/latest' });
    act(() => {
      useAppStore.setState({
        repositories: [latestActive, missingRemoteTombstone],
        lastSync: '2026-03-01T00:00:00.000Z',
      });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    act(() => {
      saveKnowledgeBaseSyncPreferences({ useWikilinks: false }, accountKey);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
      await flushPromises();
    });

    expect(mocks.runExporter).toHaveBeenCalledTimes(1);
    const [exporter, exportedRepositories, options] = mocks.runExporter.mock.calls[0];
    expect(exporter.id).toBe('obsidian-by-category');
    expect(exportedRepositories).toEqual([latestActive]);
    expect(options).toEqual({ groupByCategory: false, useWikilinks: false });
    expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
      expect.anything(),
      'directory',
      expect.objectContaining({
        exporterKey: `${accountKey}:com.githubstarsmanager.obsidian-exporter:obsidian-by-category`,
        targetDir: '/vault/a',
      }),
    );
  });

  it('queues a dirty rerun while an export is in flight and drains it with latest repositories', async () => {
    vi.useFakeTimers();
    let releaseFirstExport: (() => void) | null = null;
    const firstExportGate = new Promise<void>((resolve) => {
      releaseFirstExport = resolve;
    });
    let exportCalls = 0;
    mocks.runExporter.mockImplementation(async () => {
      exportCalls += 1;
      if (exportCalls === 1) {
        await firstExportGate;
      }
      return {
        success: true,
        result: {
          content: '# Index',
          fileName: 'obsidian-stars-by-category.md',
          mimeType: 'text/markdown',
          files: [{ relativePath: 'index.md', content: '# Index' }],
        },
      };
    });

    renderHook(() => useKnowledgeBaseAutoSync());

    act(() => {
      useAppStore.setState({ repositories: [activeRepo], lastSync: 'sync-1' });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
      await flushPromises();
    });
    expect(mocks.runExporter).toHaveBeenCalledTimes(1);
    expect(mocks.runExporter.mock.calls[0][1]).toEqual([activeRepo]);

    const latestActive = makeRepository({ id: 12, name: 'fresh', full_name: 'owner/fresh' });
    act(() => {
      useAppStore.setState({
        repositories: [latestActive, missingRemoteTombstone],
        lastSync: 'sync-2',
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
      await flushPromises();
    });
    expect(mocks.runExporter).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseFirstExport?.();
      await firstExportGate;
      await vi.advanceTimersByTimeAsync(0);
      await flushPromises();
    });
    expect(mocks.runExporter).toHaveBeenCalledTimes(2);
    expect(mocks.runExporter.mock.calls[1][1]).toEqual([latestActive]);
  });

  it('auto-syncs an empty active set into a remembered vault directory', async () => {
    vi.useFakeTimers();
    const accountKey = buildKnowledgeBaseAccountKey(USER_A, ACTIVE_PROFILE_ID);
    renderHook(() => useKnowledgeBaseAutoSync());

    act(() => {
      useAppStore.setState({
        repositories: [missingRemoteTombstone, archivedTombstone],
        lastSync: 'sync-empty',
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3500);
      await flushPromises();
    });

    expect(mocks.runExporter).toHaveBeenCalledTimes(1);
    expect(mocks.runExporter.mock.calls[0][1]).toEqual([]);
    expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
      expect.anything(),
      'directory',
      expect.objectContaining({ targetDir: '/vault/a' }),
    );
    expect(loadLastKnowledgeBaseSyncSummary(accountKey)?.trigger).toBe('auto');
  });
});
