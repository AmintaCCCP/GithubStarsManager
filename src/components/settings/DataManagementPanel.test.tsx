import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DataManagementPanel } from './DataManagementPanel';
import { BackupPanel } from './BackupPanel';
import { DialogProvider } from '../../hooks/useDialog';
import { useAppStore } from '../../store/useAppStore';
import type { TranslateFn } from '../../i18n/useT';

vi.mock('../../services/releaseSummaryCacheStorage', () => ({
  releaseSummaryCacheStorage: {
    count: vi.fn().mockResolvedValue(0),
    subscribe: vi.fn().mockReturnValue(() => undefined),
    clearAll: vi.fn().mockResolvedValue(undefined),
  },
}));

const mockUseAppStore = vi.mocked(useAppStore);

const t: TranslateFn = ((key: string) => key) as TranslateFn;

const createBackupFile = (name = 'backup.json', type = 'application/json', content?: string) => {
  const payload =
    content ??
    JSON.stringify({
      version: '1.0',
      exportDate: '2026-01-15T10:00:00.000Z',
      appVersion: '0.9.3',
      data: {
        repositories: [{ id: 1, name: 'demo-repo' }],
      },
    });
  return new File([payload], name, { type });
};

describe('DataManagementPanel stacked Storage & Cleanup layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const state = {
      user: { login: 'octocat' },
      repositories: [],
      releases: [],
      aiConfigs: [],
      webdavConfigs: [],
      customCategories: [],
      defaultCategoryOverrides: {},
      hiddenDefaultCategoryIds: [],
      assetFilters: [],
      discoveryRepos: {},
      subscriptionRepos: {},
      releaseSubscriptions: new Set<number>(),
      releaseSourceSettings: {
        watchCustomReleaseRepos: [],
        customReleaseRepos: [],
      },
      readReleases: new Set<number>(),
      language: 'en',
      setRepositories: vi.fn(),
      setReleases: vi.fn(),
      setBackendApiSecret: vi.fn(),
    };

    mockUseAppStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);
  });

  it('renders Data Overview, Cache Cleanup, Feed & Storage, and Destructive Reset stacked without a nested TabsList', async () => {
    render(
      <DialogProvider>
        <DataManagementPanel t={t} />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('dataManagementPanel.data-overview')).toBeInTheDocument();
    });
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByText('dataManagementPanel.cache-storage-section')).toBeInTheDocument();
    expect(screen.getByText('dataManagementPanel.selective-data-deletion')).toBeInTheDocument();
    expect(screen.getByText('dataManagementPanel.danger-zone')).toBeInTheDocument();
  });
});

describe('BackupPanel import dropzone', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    const state = {
      user: { login: 'octocat' },
      repositories: [],
      releases: [],
      aiConfigs: [],
      webdavConfigs: [],
      customCategories: [],
      defaultCategoryOverrides: {},
      hiddenDefaultCategoryIds: [],
      assetFilters: [],
      discoveryRepos: {},
      subscriptionRepos: {},
      releaseSubscriptions: new Set<number>(),
      releaseSourceSettings: {
        watchCustomReleaseRepos: [],
        customReleaseRepos: [],
      },
      readReleases: new Set<number>(),
      language: 'en',
      setRepositories: vi.fn(),
      setReleases: vi.fn(),
      setBackendApiSecret: vi.fn(),
    };

    mockUseAppStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);
  });

  const renderPanel = async () => {
    const view = render(
      <DialogProvider>
        <BackupPanel t={t} />
      </DialogProvider>,
    );
    await waitFor(() => {
      expect(
        screen.getByText('dataManagementPanel.click-to-select-or-drag-file-here'),
      ).toBeInTheDocument();
    });
    return view;
  };

  const getDropzone = () => {
    const prompt = screen.getByText('dataManagementPanel.click-to-select-or-drag-file-here');
    const dropzone = prompt.parentElement;
    if (!dropzone) {
      throw new Error('Expected import dropzone container');
    }
    return { dropzone, prompt };
  };

  it('opens the import preview dialog when a valid .json backup file is dropped', async () => {
    await renderPanel();
    const { dropzone } = getDropzone();
    const file = createBackupFile('stars-backup.json');
    const dataTransfer = { files: [file], dropEffect: 'none' };

    fireEvent.dragEnter(dropzone, { dataTransfer });
    expect(dropzone).toHaveClass('bg-accent-tint', 'border-primary');
    expect(dataTransfer.dropEffect).toBe('copy');

    fireEvent.dragOver(dropzone, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe('copy');

    fireEvent.drop(dropzone, { dataTransfer });
    expect(dropzone).not.toHaveClass('bg-accent-tint');
    expect(dropzone).toHaveClass('border-default');

    await waitFor(() => {
      expect(screen.getByText('dataManagementPanel.import-data-preview')).toBeInTheDocument();
    });
    expect(screen.getByText('stars-backup.json')).toBeInTheDocument();
  });

  it('accepts a dropped .json file even when the browser omits the MIME type', async () => {
    await renderPanel();
    const { dropzone } = getDropzone();
    const file = createBackupFile('no-mime-backup.json', '');

    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('dataManagementPanel.import-data-preview')).toBeInTheDocument();
    });
    expect(screen.getByText('no-mime-backup.json')).toBeInTheDocument();
  });

  it('shows an error and does not open the preview dialog when a non-JSON file is dropped', async () => {
    await renderPanel();
    const { dropzone } = getDropzone();
    const file = new File(['hello world'], 'notes.txt', { type: 'text/plain' });

    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    await waitFor(() => {
      expect(
        screen.getByText('dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f'),
      ).toBeInTheDocument();
    });
    const viewport = document.querySelector('ol');
    expect(viewport).not.toBeNull();
    expect(viewport?.className).toContain('z-toast');
    expect(viewport?.textContent).toContain(
      'dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f',
    );
    expect(screen.queryByText('dataManagementPanel.import-data-preview')).not.toBeInTheDocument();
  });

  it('keeps drag-active styling without flicker when dragging across nested child elements', async () => {
    await renderPanel();
    const { dropzone, prompt } = getDropzone();

    fireEvent.dragEnter(dropzone, { dataTransfer: { dropEffect: 'none' } });
    expect(dropzone).toHaveClass('bg-accent-tint', 'border-primary');

    // Entering nested child increments depth to 2, leaving parent decrements to 1
    fireEvent.dragEnter(prompt, { dataTransfer: { dropEffect: 'none' } });
    fireEvent.dragLeave(dropzone);
    expect(dropzone).toHaveClass('bg-accent-tint', 'border-primary');

    // Leaving the dropzone completely decrements depth to 0
    fireEvent.dragLeave(dropzone);
    expect(dropzone).not.toHaveClass('bg-accent-tint');
    expect(dropzone).toHaveClass('border-default');
  });

  it('clears drag-active styling and ignores drops with no files (e.g. dragged text)', async () => {
    await renderPanel();
    const { dropzone } = getDropzone();

    fireEvent.dragEnter(dropzone, { dataTransfer: { dropEffect: 'none' } });
    expect(dropzone).toHaveClass('bg-accent-tint', 'border-primary');

    fireEvent.drop(dropzone, { dataTransfer: { files: [] } });
    expect(dropzone).not.toHaveClass('bg-accent-tint');
    expect(dropzone).toHaveClass('border-default');
    expect(screen.queryByText('dataManagementPanel.import-data-preview')).not.toBeInTheDocument();
    expect(
      screen.queryByText('dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f'),
    ).not.toBeInTheDocument();
  });

  it('processes only the first file when multiple files are dropped', async () => {
    await renderPanel();
    const { dropzone } = getDropzone();
    const firstFile = createBackupFile('first-backup.json');
    const secondFile = createBackupFile('second-backup.json');

    fireEvent.drop(dropzone, { dataTransfer: { files: [firstFile, secondFile] } });

    await waitFor(() => {
      expect(screen.getByText('dataManagementPanel.import-data-preview')).toBeInTheDocument();
    });
    expect(screen.getByText('first-backup.json')).toBeInTheDocument();
    expect(screen.queryByText('second-backup.json')).not.toBeInTheDocument();
  });

  it('preserves click-to-select import via #import-file-input', async () => {
    const { container } = await renderPanel();
    const input = container.querySelector('#import-file-input') as HTMLInputElement;
    expect(input).toBeTruthy();

    const file = createBackupFile('selected-backup.json');
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText('dataManagementPanel.import-data-preview')).toBeInTheDocument();
    });
    expect(screen.getByText('selected-backup.json')).toBeInTheDocument();
    expect(input.value).toBe('');
  });

  it('does not render hardcoded Obsidian Vault sync panel when no exporter plugins are installed', async () => {
    await renderPanel();

    expect(screen.queryByTestId('vault-sync-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('obsidian-vault-sync-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plugin-exporters-card')).not.toBeInTheDocument();
  });
});
