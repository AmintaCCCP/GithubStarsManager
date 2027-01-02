import type { ComponentProps } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DataBackupSubPanel } from './DataBackupSubPanel';
import { i18n } from '../../../i18n';
import type { Repository } from '../../../types';
import { ACTIVE_PROFILE_ID } from '../../../services/profileStorage';
import { buildKnowledgeBaseAccountKey } from '../../../features/settings/application/knowledgeBaseSyncConfig';

const mocks = vi.hoisted(() => ({
  exporters: [] as Array<{
    pluginId: string;
    pluginName: string;
    id: string;
    title: string;
    description?: string;
    format?: 'text' | 'multi-file';
    permissions: string[];
  }>,
  loading: false,
  supported: true,
  runExporter: vi.fn(),
  deliverPluginExporterResult: vi.fn(),
  canWriteDirectory: vi.fn(() => true),
  getRememberedExportDirectory: vi.fn(async () => null as string | null),
  selectExportDirectory: vi.fn(async () => ({ success: false, canceled: true })),
  openExportDirectory: vi.fn(),
  toast: vi.fn(),
  setCurrentView: vi.fn(),
  sampleRepos: [
    {
      id: 1,
      name: 'obsidian-stars',
      full_name: 'demo/obsidian-stars',
      description: 'Obsidian knowledge base exporter',
      html_url: 'https://github.com/demo/obsidian-stars',
      stargazers_count: 100,
      forks_count: 12,
      language: 'TypeScript',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-02T00:00:00Z',
      pushed_at: '2026-01-03T00:00:00Z',
      owner: { login: 'demo', avatar_url: '' },
      topics: ['obsidian'],
    },
  ] as Repository[],
}));

vi.mock('../../../plugins/hooks/usePluginExporters', () => ({
  usePluginExporters: () => ({
    exporters: mocks.exporters,
    loading: mocks.loading,
    supported: mocks.supported,
    runExporter: mocks.runExporter,
  }),
}));

vi.mock('../../../services/electronProxy', () => ({
  deliverPluginExporterResult: mocks.deliverPluginExporterResult,
  pluginExporterBridge: {
    canWriteDirectory: mocks.canWriteDirectory,
    getRememberedExportDirectory: mocks.getRememberedExportDirectory,
    selectExportDirectory: mocks.selectExportDirectory,
    openExportDirectory: mocks.openExportDirectory,
  },
  resolvePluginExportErrorKey: (code?: string) => {
    if (code === 'PLUGIN_EXPORT_TOO_MANY_REPOSITORIES') {
      return 'plugins:knowledgeBaseExport.error-too-many-repositories';
    }
    if (code === 'PLUGIN_EXPORT_OPEN_FAILED') {
      return 'plugins:knowledgeBaseExport.error-open-directory';
    }
    if (code === 'PLUGIN_EXPORT_OVERWRITE_BLOCKED') {
      return 'plugins:knowledgeBaseExport.error-overwrite-blocked';
    }
    return 'plugins:knowledgeBaseExport.export-failed';
  },
}));

vi.mock('../../../store/useAppStore', () => {
  const state = {
    language: 'en',
    repositories: mocks.sampleRepos,
    setCurrentView: mocks.setCurrentView,
  };
  const useAppStore = (selector: (s: typeof state) => unknown) => selector(state);
  (useAppStore as unknown as { getState: () => typeof state }).getState = () => state;
  return { useAppStore };
});

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
  }),
  useOptionalDialog: () => ({
    toast: mocks.toast,
  }),
}));

type DataBackupSubPanelProps = ComponentProps<typeof DataBackupSubPanel>;

const rawT = i18n.getFixedT('en', 'app');
const testT: DataBackupSubPanelProps['t'] = (key, params) =>
  String(rawT(key as never, params as never));

function makeProps(overrides: Partial<DataBackupSubPanelProps> = {}): DataBackupSubPanelProps {
  return {
    t: testT,
    dataStats: [],
    exportItems: [],
    selectedExportTypes: [],
    onToggleExportType: vi.fn(),
    isExporting: false,
    onExportSelected: vi.fn(),
    onImportFile: vi.fn(),
    onImportFileChange: vi.fn(),
    importPreview: { isOpen: false, data: null, fileName: '' },
    isImporting: false,
    onCloseImportPreview: vi.fn(),
    onImportMerge: vi.fn(),
    onImportReplace: vi.fn(),
    hasMaskedSecrets: () => false,
    ...overrides,
  };
}

describe('DataBackupSubPanel knowledge-base plugin export', () => {
  const t = i18n.getFixedT('en', 'app');

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exporters = [];
    mocks.supported = true;
    mocks.canWriteDirectory.mockReturnValue(true);
  });

  it('hides the plugin export section when plugin runtime is unsupported (web mode)', () => {
    mocks.supported = false;
    render(<DataBackupSubPanel {...makeProps()} />);

    expect(screen.queryByTestId('plugin-exporters-card')).toBeNull();
    expect(screen.queryByText(t('plugins:knowledgeBaseExport.empty-title'))).toBeNull();
  });

  it('always renders the plugin export section with a marketplace CTA when no exporters are installed', () => {
    render(<DataBackupSubPanel {...makeProps()} />);

    expect(screen.getByText(t('plugins:knowledgeBaseExport.empty-title'))).toBeTruthy();
    const cta = screen.getByRole('button', {
      name: t('plugins:knowledgeBaseExport.go-to-marketplace'),
    });
    fireEvent.click(cta);
    expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
  });

  it('renders readable permission badge, writes multi-file bundle to Vault directory, and allows opening directory', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.example.obsidian',
        pluginName: 'Obsidian Exporter',
        id: 'obsidian-vault',
        title: 'Obsidian Multi-file Vault',
        description: 'Export stars as linked Markdown notes',
        format: 'multi-file',
        permissions: ['repositories:personal-read'],
      },
    ];
    mocks.runExporter.mockResolvedValue({
      success: true,
      result: { files: [{ relativePath: 'index.md', content: '# Index' }] },
    });
    mocks.deliverPluginExporterResult.mockResolvedValue({
      status: 'saved-directory',
      targetDir: '/tmp/my-vault',
      fileCount: 1,
    });
    mocks.openExportDirectory.mockResolvedValue(true);

    render(<DataBackupSubPanel {...makeProps()} />);

    // Must display localized human-readable permission label, never raw token
    expect(
      screen.getByText(t('plugins:knowledgeBaseExport.permission-personal-read')),
    ).toBeTruthy();
    expect(screen.queryByText('repositories:personal-read')).toBeNull();

    const dirBtn = screen.getByRole('button', {
      name: t('plugins:knowledgeBaseExport.write-vault-dir'),
    });
    fireEvent.click(dirBtn);

    await waitFor(() => {
      expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
        expect.objectContaining({
          files: [{ relativePath: 'index.md', content: '# Index' }],
        }),
        'directory',
      );
    });

    const openDirBtn = await screen.findByRole('button', {
      name: t('plugins:knowledgeBaseExport.open-directory'),
    });
    fireEvent.click(openDirBtn);
    await waitFor(() => {
      expect(mocks.openExportDirectory).toHaveBeenCalledWith('/tmp/my-vault');
    });
  });

  it('maps structured exporter error codes to localized error toasts', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.example.obsidian',
        pluginName: 'Obsidian Exporter',
        id: 'obsidian-vault',
        title: 'Obsidian Vault',
        format: 'multi-file',
        permissions: [],
      },
    ];
    mocks.runExporter.mockResolvedValue({
      success: false,
      error: { code: 'PLUGIN_EXPORT_TOO_MANY_REPOSITORIES', message: 'Too many' },
    });

    render(<DataBackupSubPanel {...makeProps()} />);

    fireEvent.click(
      screen.getByRole('button', { name: t('plugins:knowledgeBaseExport.export-zip') }),
    );

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        t('plugins:knowledgeBaseExport.error-too-many-repositories'),
        'error',
      );
    });
  });

  it('toasts when opening the last export directory fails', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.example.obsidian',
        pluginName: 'Obsidian Exporter',
        id: 'obsidian-vault',
        title: 'Obsidian Multi-file Vault',
        format: 'multi-file',
        permissions: [],
      },
    ];
    mocks.runExporter.mockResolvedValue({
      success: true,
      result: { files: [{ relativePath: 'index.md', content: '# Index' }] },
    });
    mocks.deliverPluginExporterResult.mockResolvedValue({
      status: 'saved-directory',
      targetDir: '/tmp/my-vault',
      fileCount: 1,
    });
    mocks.openExportDirectory.mockResolvedValue(false);

    render(<DataBackupSubPanel {...makeProps()} />);

    fireEvent.click(
      screen.getByRole('button', { name: t('plugins:knowledgeBaseExport.write-vault-dir') }),
    );
    const openDirBtn = await screen.findByRole('button', {
      name: t('plugins:knowledgeBaseExport.open-directory'),
    });
    fireEvent.click(openDirBtn);

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        t('plugins:knowledgeBaseExport.error-open-directory'),
        'error',
      );
    });
  });

  it('renders dedicated Obsidian incremental sync card with remembered Vault path when official plugin is active', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.githubstarsmanager.obsidian-exporter',
        pluginName: 'Obsidian 知识库导出器',
        id: 'obsidian-markdown',
        title: 'Obsidian Markdown',
        format: 'multi-file',
        permissions: ['repositories:read', 'repositories:personal-read'],
      },
      {
        pluginId: 'com.githubstarsmanager.obsidian-exporter',
        pluginName: 'Obsidian 知识库导出器',
        id: 'obsidian-by-category',
        title: 'Obsidian Vault Notes (by Category)',
        format: 'multi-file',
        permissions: ['repositories:read', 'repositories:personal-read'],
      },
    ];
    mocks.getRememberedExportDirectory.mockResolvedValue('/Users/dev/ObsidianVault');
    mocks.runExporter.mockResolvedValue({
      success: true,
      result: {
        content: '# Index',
        fileName: 'obsidian-vault.zip',
        mimeType: 'application/zip',
        files: [{ relativePath: 'README.md', content: '# Index' }],
      },
    });
    mocks.deliverPluginExporterResult.mockResolvedValue({
      status: 'saved-directory',
      targetDir: '/Users/dev/ObsidianVault',
      fileCount: 1,
      createdCount: 1,
      updatedCount: 0,
      skippedCount: 0,
      archivedCount: 0,
      totalBytes: 120,
    });

    render(<DataBackupSubPanel {...makeProps()} />);

    expect(screen.getByTestId('obsidian-exporter-card')).toBeTruthy();
    expect(await screen.findByText('/Users/dev/ObsidianVault')).toBeTruthy();

    fireEvent.click(screen.getByTestId('obsidian-sync-now-btn'));

    await waitFor(() => {
      expect(mocks.deliverPluginExporterResult).toHaveBeenCalledWith(
        expect.objectContaining({ files: [{ relativePath: 'README.md', content: '# Index' }] }),
        'directory',
        expect.objectContaining({
          exporterKey: `${buildKnowledgeBaseAccountKey(null, ACTIVE_PROFILE_ID)}:com.githubstarsmanager.obsidian-exporter:obsidian-by-category`,
          targetDir: '/Users/dev/ObsidianVault',
          promptForDirectory: false,
        }),
      );
    });
  });

  it('guides binding a Vault directory before enabling auto-sync and uses design system Select for unstarred policy', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.githubstarsmanager.obsidian-exporter',
        pluginName: 'Obsidian 知识库导出器',
        id: 'obsidian-by-category',
        title: 'Obsidian Vault Notes (by Category)',
        format: 'multi-file',
        permissions: ['repositories:read', 'repositories:personal-read'],
      },
    ];
    mocks.getRememberedExportDirectory.mockResolvedValue(null);

    const { container } = render(<DataBackupSubPanel {...makeProps()} />);

    // No native <select> remains
    expect(container.querySelector('select')).toBeNull();
    expect(
      screen.getByRole('combobox', {
        name: t('plugins:knowledgeBaseExport.unstarred-policy-label'),
      }),
    ).toBeInTheDocument();

    // Auto-sync switch is disabled when no directory is bound, and guidance + quick bind button appear
    const autoSyncSwitch = screen.getByRole('switch', {
      name: t('plugins:knowledgeBaseExport.auto-sync-after-stars'),
    });
    expect(autoSyncSwitch).toBeDisabled();
    expect(screen.getByTestId('obsidian-auto-sync-dir-guide')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: t('plugins:knowledgeBaseExport.bind-directory-now') }),
    ).toBeInTheDocument();
  });

  it('renders recoverable last sync error banner when sync fails and clears it after retry succeeds', async () => {
    mocks.exporters = [
      {
        pluginId: 'com.githubstarsmanager.obsidian-exporter',
        pluginName: 'Obsidian 知识库导出器',
        id: 'obsidian-by-category',
        title: 'Obsidian Vault Notes (by Category)',
        format: 'multi-file',
        permissions: ['repositories:read', 'repositories:personal-read'],
      },
    ];
    mocks.getRememberedExportDirectory.mockResolvedValue('/Users/dev/MissingVault');
    mocks.runExporter.mockResolvedValue({
      success: true,
      result: {
        content: '# Index',
        fileName: 'obsidian-vault.zip',
        mimeType: 'application/zip',
        files: [{ relativePath: 'README.md', content: '# Index' }],
      },
    });
    mocks.deliverPluginExporterResult
      .mockResolvedValueOnce({
        status: 'error',
        errorCode: 'PLUGIN_EXPORT_INVALID_DIRECTORY',
        error: 'Directory not found',
      })
      .mockResolvedValueOnce({
        status: 'saved-directory',
        targetDir: '/Users/dev/MissingVault',
        fileCount: 1,
        createdCount: 0,
        updatedCount: 1,
        movedCount: 1,
        skippedCount: 0,
        archivedCount: 0,
      });

    render(<DataBackupSubPanel {...makeProps()} />);
    await screen.findByText('/Users/dev/MissingVault');

    fireEvent.click(screen.getByTestId('obsidian-sync-now-btn'));
    const errorBanner = await screen.findByTestId('obsidian-last-sync-error');
    expect(errorBanner).toBeInTheDocument();

    // Retry from the error banner clears the error on success
    fireEvent.click(
      screen.getByRole('button', { name: t('plugins:knowledgeBaseExport.retry-sync-now') }),
    );
    await waitFor(() => {
      expect(screen.queryByTestId('obsidian-last-sync-error')).toBeNull();
    });
  });
});
