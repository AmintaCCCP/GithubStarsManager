import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DataManagementPanel } from './DataManagementPanel';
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
});
