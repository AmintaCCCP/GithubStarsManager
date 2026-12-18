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
    exportItems: [
      { key: 'repositories', label: 'Repositories' },
    ],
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

  it('renders Backup & Export by default and switches between Cache Cleanup, Feed & Storage, and Destructive Reset', async () => {
    const user = userEvent.setup();
    render(<DataManagementPanel t={t} />);

    // Default sub-panel: Backup & Export
    expect(screen.getByText('Data Export & Import')).toBeTruthy();
    expect(screen.queryByText('Danger Zone')).toBeNull();

    // Switch to Cache Cleanup
    await user.click(screen.getByRole('tab', { name: /Cache Cleanup/i }));
    expect(screen.getByText('Outdated Release Records')).toBeTruthy();

    // Switch to Feed & Storage
    await user.click(screen.getByRole('tab', { name: /Feed & Storage/i }));
    expect(screen.getByText('Selective Data Deletion')).toBeTruthy();

    // Switch to Destructive Reset
    await user.click(screen.getByRole('tab', { name: /Destructive Reset/i }));
    expect(screen.getByText('Danger Zone')).toBeTruthy();

    const deleteAllButton = screen.getByRole('button', { name: /Delete All Data/i });
    await user.click(deleteAllButton);
    expect(mocks.openConfirmation).toHaveBeenCalledWith('all');
  });

  it('respects controlled activeSubSection prop for deep-linking from settings search', () => {
    render(<DataManagementPanel t={t} activeSubSection="cache" />);

    expect(screen.getByText('Outdated Release Records')).toBeTruthy();
    expect(screen.queryByText('Data Export & Import')).toBeNull();
  });
});
