import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataManagementPanel } from './DataManagementPanel';
import { CacheCleanupSubPanel } from './data-management/CacheCleanupSubPanel';
import { DataBackupSubPanel } from './data-management/DataBackupSubPanel';
import { FeedStorageSubPanel } from './data-management/FeedStorageSubPanel';
import type { DataStatItem } from './data-management/types';
import { makeT } from '../../i18n/useT';

const mocks = vi.hoisted(() => ({
  openConfirmation: vi.fn(),
  handleCleanup: vi.fn(),
  handleExportSelected: vi.fn(),
}));

vi.mock('../../features/settings/hooks/useDataManagementActions', () => ({
  hasMaskedSecrets: () => false,
  useDataManagementActions: () => ({
    user: { login: 'octocat' },
    counts: {
      repositories: 12,
      releases: 4,
      aiConfigs: 1,
      webdavConfigs: 1,
      categorySettings: 2,
      assetFilters: 1,
      discoveryData: 30,
      subscriptionData: 5,
      releaseSubscriptions: 3,
      releaseSummaryCache: 2,
      searchHistory: 6,
    },
    confirmation: { type: null, isOpen: false, githubUsernameInput: '' },
    setConfirmation: vi.fn(),
    isDeleting: false,
    operationLogs: [],
    showSuccessMessage: null,
    showErrorMessage: null,
    isExporting: false,
    isImporting: false,
    importPreview: { data: null, isOpen: false, fileName: '' },
    exportItems: [{ key: 'repositories', label: 'Repositories' }],
    selectedExportTypes: ['repositories'],
    cleanupSuggestions: [
      {
        key: 'oldReleases',
        label: 'Outdated Release Records',
        description: 'Release records not updated in over 90 days',
        count: 3,
      },
    ],
    toggleExportType: vi.fn(),
    handleExportSelected: mocks.handleExportSelected,
    processImportFile: vi.fn(),
    handleImportFile: vi.fn(),
    closeImportPreview: vi.fn(),
    handleImportMerge: vi.fn(),
    handleImportReplace: vi.fn(),
    handleCleanup: mocks.handleCleanup,
    handleDelete: vi.fn(),
    openConfirmation: mocks.openConfirmation,
    closeConfirmation: vi.fn(),
  }),
}));

vi.mock('./IncludeKeysToggle', () => ({
  IncludeKeysToggle: () => <div data-testid="include-keys-toggle" />,
}));

describe('DataManagementPanel modular sub-panels', () => {
  const t = makeT('en', 'app');

  it('renders Cache Cleanup, Feed & Storage, and Destructive Reset stacked without nested tabs', async () => {
    const user = userEvent.setup();
    render(<DataManagementPanel t={t} />);

    // No nested 3rd-level TabsList; Backup & Export lives in BackupPanel
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByText('Data Export & Import')).toBeNull();

    // All stacked storage & cleanup sub-panels are visible
    expect(screen.getByText('Data Overview')).toBeTruthy();
    expect(screen.getByText('Outdated Release Records')).toBeTruthy();
    expect(screen.getByText('Selective Data Deletion')).toBeTruthy();
    expect(screen.getByText('Danger Zone')).toBeTruthy();

    const deleteAllButton = screen.getByRole('button', { name: /Delete All Data/i });
    await user.click(deleteAllButton);
    expect(mocks.openConfirmation).toHaveBeenCalledWith('all');
  });

  it('does not scroll when activeSubSection is omitted', () => {
    const scrollIntoViewMock = vi.fn();
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    try {
      render(<DataManagementPanel t={t} />);

      expect(screen.getByText('Data Overview')).toBeTruthy();
      expect(scrollIntoViewMock).not.toHaveBeenCalled();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalDescriptor);
      } else {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  it('scrolls the targeted storage section into view and clears activeSubSection when provided', () => {
    const scrollIntoViewMock = vi.fn();
    const onSubSectionChange = vi.fn();
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    );
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    try {
      render(
        <DataManagementPanel
          t={t}
          activeSubSection="cache"
          onSubSectionChange={onSubSectionChange}
        />,
      );

      expect(screen.getByText('Outdated Release Records')).toBeTruthy();
      expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
      expect(onSubSectionChange).toHaveBeenCalledWith(undefined);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalDescriptor);
      } else {
        delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    }
  });

  it('renders or hides Data Overview in DataBackupSubPanel according to hideOverview', () => {
    const sampleStats: DataStatItem[] = [
      {
        key: 'repositories',
        label: 'Starred Repositories',
        description: 'Repositories desc',
        count: 42,
        icon: <span data-testid="repo-icon" />,
        category: 'core',
      },
    ];

    const baseProps = {
      t,
      dataStats: sampleStats,
      exportItems: [{ key: 'repositories', label: 'Repositories' }],
      selectedExportTypes: ['repositories'],
      onToggleExportType: vi.fn(),
      isExporting: false,
      onExportSelected: vi.fn(),
      onImportFile: vi.fn(),
      onImportFileChange: vi.fn(),
      importPreview: { data: null, isOpen: false, fileName: '' },
      isImporting: false,
      onCloseImportPreview: vi.fn(),
      onImportMerge: vi.fn(),
      onImportReplace: vi.fn(),
      hasMaskedSecrets: () => false,
    };

    const { rerender } = render(<DataBackupSubPanel {...baseProps} hideOverview={false} />);
    expect(screen.getByText('Data Overview')).toBeInTheDocument();
    expect(screen.getByText('Starred Repositories')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();

    rerender(<DataBackupSubPanel {...baseProps} hideOverview={true} dataStats={[]} />);
    expect(screen.queryByText('Data Overview')).toBeNull();
  });

  it('keeps discoveryData and releaseSummaryCache delete enabled at zero count while disabling others', async () => {
    const user = userEvent.setup();
    const onRequestDelete = vi.fn();
    const zeroStats: DataStatItem[] = [
      {
        key: 'discoveryData',
        label: 'Discovery Cache',
        description: 'Discovery cache desc',
        count: 0,
        icon: <span />,
        category: 'cache',
      },
      {
        key: 'releaseSummaryCache',
        label: 'Release Summary Cache',
        description: 'Summary cache desc',
        count: 0,
        icon: <span />,
        category: 'cache',
      },
      {
        key: 'searchHistory',
        label: 'Search History',
        description: 'Search history desc',
        count: 0,
        icon: <span />,
        category: 'cache',
      },
    ];

    const { unmount } = render(
      <CacheCleanupSubPanel
        t={t}
        cleanupSuggestions={[]}
        cacheStats={zeroStats}
        onCleanup={vi.fn()}
        onRequestDelete={onRequestDelete}
      />,
    );

    const cacheButtons = screen.getAllByRole('button', { name: /Delete/i });
    expect(cacheButtons).toHaveLength(3);
    expect(cacheButtons[0]).toBeEnabled();
    expect(cacheButtons[1]).toBeEnabled();
    expect(cacheButtons[2]).toBeDisabled();

    const cacheRow = screen.getByText('Discovery Cache').closest('[class*="px-"]');
    expect(cacheRow?.className).not.toContain('hover:bg-fill-hover');

    await user.click(cacheButtons[0]);
    await user.click(cacheButtons[1]);
    expect(onRequestDelete).toHaveBeenNthCalledWith(1, 'discoveryData');
    expect(onRequestDelete).toHaveBeenNthCalledWith(2, 'releaseSummaryCache');

    unmount();
    onRequestDelete.mockClear();

    const { container } = render(
      <FeedStorageSubPanel t={t} dataStats={zeroStats} onRequestDelete={onRequestDelete} />,
    );

    const storageButtons = within(container).getAllByRole('button', { name: /Delete/i });
    expect(storageButtons).toHaveLength(3);
    expect(storageButtons[0]).toBeEnabled();
    expect(storageButtons[1]).toBeEnabled();
    expect(storageButtons[2]).toBeDisabled();

    const hoverRow = container.querySelector('.hover\\:bg-fill-hover');
    expect(hoverRow).not.toBeNull();

    await user.click(storageButtons[0]);
    expect(onRequestDelete).toHaveBeenCalledWith('discoveryData');
  });

  it('supports Select All / Clear All and disables Export Selected when nothing is selected', async () => {
    const user = userEvent.setup();
    const onToggleExportType = vi.fn();
    const exportItems = [
      { key: 'repositories', label: 'Repositories' },
      { key: 'releases', label: 'Releases' },
    ];
    const baseProps = {
      t,
      dataStats: [],
      exportItems,
      onToggleExportType,
      isExporting: false,
      onExportSelected: vi.fn(),
      onImportFile: vi.fn(),
      onImportFileChange: vi.fn(),
      importPreview: { data: null, isOpen: false, fileName: '' },
      isImporting: false,
      onCloseImportPreview: vi.fn(),
      onImportMerge: vi.fn(),
      onImportReplace: vi.fn(),
      hasMaskedSecrets: () => false,
      hideOverview: true,
    };

    const { rerender } = render(
      <DataBackupSubPanel {...baseProps} selectedExportTypes={['repositories', 'releases']} />,
    );
    expect(screen.getByText('2 / 2 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Selected/i })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(onToggleExportType).toHaveBeenCalledWith('repositories', false);
    expect(onToggleExportType).toHaveBeenCalledWith('releases', false);

    rerender(<DataBackupSubPanel {...baseProps} selectedExportTypes={[]} />);
    expect(screen.getByText('0 / 2 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export Selected/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Select all' })).toBeInTheDocument();
  });

  it('shows all 3 grouped categories with sensitive badges, empty backup notice, inline replace confirmation, and mode-specific spinner', async () => {
    const user = userEvent.setup();
    const onImportMerge = vi.fn();
    const onImportReplace = vi.fn();
    const sampleStats: DataStatItem[] = [
      {
        key: 'repositories',
        label: 'Starred Repositories',
        description: 'Repositories desc',
        count: 15,
        icon: <span />,
        category: 'core',
      },
    ];
    const baseProps = {
      t,
      dataStats: sampleStats,
      exportItems: [{ key: 'repositories', label: 'Repositories' }],
      selectedExportTypes: ['repositories'],
      onToggleExportType: vi.fn(),
      isExporting: false,
      onExportSelected: vi.fn(),
      onImportFile: vi.fn(),
      onImportFileChange: vi.fn(),
      isImporting: false,
      importingMode: null as 'merge' | 'replace' | null,
      onCloseImportPreview: vi.fn(),
      onImportMerge,
      onImportReplace,
      hasMaskedSecrets: () => false,
      hideOverview: true,
    };

    // 1. Grouped preview with sensitive badges + inline replace confirmation
    const { rerender } = render(
      <DataBackupSubPanel
        {...baseProps}
        importPreview={{
          isOpen: true,
          fileName: 'backup.json',
          data: {
            version: '1.0',
            exportDate: '2026-08-20T00:00:00.000Z',
            appVersion: '0.9.5',
            data: {
              repositories: [],
              discoveryRepos: { trending: [{ id: 1 } as never] },
              releaseSubscriptions: [1, 2],
              searchFilters: { query: 'react' } as never,
              theme: 'dark',
              proxyConfig: { enabled: true } as never,
              rpcDownloadConfig: { enabled: true } as never,
              backendApiSecret: 'secret-token',
            },
          },
        }}
      />,
    );

    expect(screen.getByText('Core Data')).toBeInTheDocument();
    expect(screen.getByText('Subscriptions & Filters')).toBeInTheDocument();
    expect(screen.getByText('Interface & Sensitive Settings')).toBeInTheDocument();
    expect(screen.getAllByText('Sensitive')).toHaveLength(3);

    // First click on Replace opens inline confirmation without calling onImportReplace
    await user.click(screen.getByRole('button', { name: 'Replace Import' }));
    expect(onImportReplace).not.toHaveBeenCalled();
    expect(screen.getByText('Overwrite existing local data?')).toBeInTheDocument();
    expect(screen.getByText(/Starred Repositories: 15/)).toBeInTheDocument();

    // Back returns to normal footer
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByText('Overwrite existing local data?')).not.toBeInTheDocument();

    // Confirm triggers onImportReplace
    await user.click(screen.getByRole('button', { name: 'Replace Import' }));
    await user.click(screen.getByRole('button', { name: 'Confirm overwrite existing data' }));
    expect(onImportReplace).toHaveBeenCalledTimes(1);

    // 2. Mode-specific spinner: only merge button shows Importing...
    rerender(
      <DataBackupSubPanel
        {...baseProps}
        isImporting={true}
        importingMode="merge"
        importPreview={{
          isOpen: true,
          fileName: 'backup-merge.json',
          data: {
            version: '1.0',
            exportDate: '2026-08-20T00:00:00.000Z',
            appVersion: '0.9.5',
            data: { repositories: [] },
          },
        }}
      />,
    );
    expect(screen.getAllByText('Importing…')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Replace Import' })).toBeDisabled();

    // 3. Empty backup shows warning and disables Merge / Replace
    rerender(
      <DataBackupSubPanel
        {...baseProps}
        isImporting={false}
        importingMode={null}
        importPreview={{
          isOpen: true,
          fileName: 'empty.json',
          data: {
            version: '1.0',
            exportDate: '2026-08-20T00:00:00.000Z',
            appVersion: '0.9.5',
            data: {},
          },
        }}
      />,
    );
    expect(screen.getByText('This backup file contains no importable data.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge Import' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Replace Import' })).toBeDisabled();

    // 4. App-exported empty backup containing only includeKeysInBackup is still treated as empty
    rerender(
      <DataBackupSubPanel
        {...baseProps}
        isImporting={false}
        importingMode={null}
        importPreview={{
          isOpen: true,
          fileName: 'empty-exported.json',
          data: {
            version: '1.0',
            exportDate: '2026-08-20T00:00:00.000Z',
            appVersion: '0.9.5',
            data: { includeKeysInBackup: false },
          },
        }}
      />,
    );
    expect(screen.getByText('This backup file contains no importable data.')).toBeInTheDocument();
    expect(screen.queryByText('Interface & Sensitive Settings')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Merge Import' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Replace Import' })).toBeDisabled();
  });
});
