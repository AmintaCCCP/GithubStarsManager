import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../../hooks/useDialog';
import { MigrationImportWizardModal } from './MigrationImportWizardModal';
import { buildMigrationDiffPlan } from '../../../features/migration/migrationDiffEngine';
import { useAppStore } from '../../../store/useAppStore';
import { makeT } from '../../../i18n/useT';
import type { MigrationImportHook } from '../../../features/settings/hooks/useMigrationImport';
import type { Repository } from '../../../types';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const t = makeT('en', 'settings');

const EXISTING_REPO: Repository = {
  id: 101,
  name: 'react',
  full_name: 'facebook/react',
  owner: { login: 'facebook', avatar_url: '' },
  description: 'A declarative UI library',
  html_url: 'https://github.com/facebook/react',
  stargazers_count: 220000,
  forks_count: 45000,
  forks: 45000,
  language: 'JavaScript',
  created_at: '2013-05-24T16:15:54Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  topics: ['ui'],
  ai_tags: ['frontend'],
  custom_category: '',
  custom_description: '',
};

function makeHook(overrides: Partial<MigrationImportHook> = {}): MigrationImportHook {
  return {
    importProviders: [
      {
        id: 'builtin-csv',
        name: 'CSV',
        extensions: ['.csv'],
        detect: () => 90,
        parse: () => ({
          sourceId: 'builtin-csv',
          sourceName: 'CSV',
          items: [],
          warnings: [],
          ignoredCount: 0,
        }),
      },
    ],
    recentBatches: [],
    preview: null,
    lastAppliedBatch: null,
    parseError: null,
    isParsing: false,
    isApplying: false,
    parseMigrationFile: vi.fn().mockResolvedValue(true),
    applyMigration: vi.fn().mockReturnValue(null),
    undoBatch: vi.fn().mockReturnValue(true),
    resetPreview: vi.fn(),
    exportRepositoriesAs: vi.fn().mockReturnValue(true),
    ...overrides,
  };
}

describe('MigrationImportWizardModal', () => {
  beforeEach(() => {
    useAppStore.setState({
      repositories: [EXISTING_REPO],
      customCategories: [],
    });
  });

  it('supports drag-and-drop file upload in Step 1', () => {
    const parseMigrationFile = vi.fn().mockResolvedValue(true);
    const migration = makeHook({ parseMigrationFile });

    render(
      <MigrationImportWizardModal open={true} onOpenChange={vi.fn()} t={t} migration={migration} />,
    );

    const dropzone = screen
      .getByText(t('settings:migrationImport.drag-drop-or-select-hint'))
      .closest('div')!;
    const file = new File(['full_name\nvitejs/vite\n'], 'stars.csv', { type: 'text/csv' });

    fireEvent.dragEnter(dropzone, { dataTransfer: { files: [file] } });
    fireEvent.dragOver(dropzone, { dataTransfer: { files: [file] } });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    expect(parseMigrationFile).toHaveBeenCalledWith(file, 'auto');
  });

  it('live-updates effective preview counts and disables apply when all effective changes are unchecked in Step 2', () => {
    const plan = buildMigrationDiffPlan(
      [EXISTING_REPO],
      [],
      [
        {
          fullName: 'facebook/react',
          url: 'https://github.com/facebook/react',
          tags: ['ui-lib'],
          category: 'Frontend',
        },
        {
          fullName: 'vitejs/vite',
          url: 'https://github.com/vitejs/vite',
          tags: ['bundler'],
          category: 'Build Tools',
        },
      ],
    );

    const migration = makeHook({
      preview: {
        fileName: 'stars.csv',
        provider: makeHook().importProviders[0],
        result: {
          sourceId: 'builtin-csv',
          sourceName: 'CSV',
          items: [
            {
              fullName: 'facebook/react',
              url: 'https://github.com/facebook/react',
              tags: ['ui-lib'],
            },
            { fullName: 'vitejs/vite', url: 'https://github.com/vitejs/vite', tags: ['bundler'] },
          ],
          warnings: [],
          ignoredCount: 0,
        },
        plan,
      },
    });

    render(
      <MigrationImportWizardModal open={true} onOpenChange={vi.fn()} t={t} migration={migration} />,
    );

    // Initially both facebook/react and vitejs/vite are visible and apply button is enabled
    expect(screen.getByText('facebook/react')).toBeInTheDocument();
    expect(screen.getByText('vitejs/vite')).toBeInTheDocument();
    const applyBtn = screen.getByRole('button', {
      name: t('settings:migrationImport.apply-import-button'),
    });
    expect(applyBtn).toBeEnabled();

    // Uncheck Add new repos, Merge tags, and Merge categories -> leaves 0 effective changes
    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]); // addNewRepositories
    fireEvent.click(checkboxes[1]); // mergeTags
    fireEvent.click(checkboxes[2]); // mergeCategories

    expect(applyBtn).toBeDisabled();
    expect(
      screen.getByText(t('settings:migrationImport.no-effective-changes-title')),
    ).toBeInTheDocument();
  });

  it('recomputes the live preview when repositories change after parsing', () => {
    const incomingItem = {
      fullName: 'vitejs/vite',
      url: 'https://github.com/vitejs/vite',
      tags: [],
      category: 'Build Tools',
    };
    const plan = buildMigrationDiffPlan([EXISTING_REPO], [], [incomingItem]);
    const migration = makeHook({
      preview: {
        fileName: 'stars.csv',
        provider: makeHook().importProviders[0],
        result: {
          sourceId: 'builtin-csv',
          sourceName: 'CSV',
          items: [incomingItem],
          warnings: [],
          ignoredCount: 0,
        },
        plan,
      },
    });

    render(
      <MigrationImportWizardModal open={true} onOpenChange={vi.fn()} t={t} migration={migration} />,
    );

    expect(screen.getByTestId('stat-new-repos-value')).toHaveTextContent('1');
    const applyBtn = screen.getByRole('button', {
      name: t('settings:migrationImport.apply-import-button'),
    });
    expect(applyBtn).toBeEnabled();

    act(() => {
      useAppStore.setState({
        repositories: [
          EXISTING_REPO,
          {
            ...EXISTING_REPO,
            id: 202,
            name: 'vite',
            full_name: 'vitejs/vite',
            custom_category: 'Build Tools',
            category_locked: true,
          },
        ],
      });
    });

    expect(screen.getByTestId('stat-new-repos-value')).toHaveTextContent('0');
    expect(applyBtn).toBeDisabled();
  });

  it('blocks closing via Escape, Cancel, and Close button while isParsing or isApplying is true', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const parsingMigration = makeHook({ isParsing: true });

    const { rerender } = render(
      <DialogProvider>
        <MigrationImportWizardModal
          open={true}
          onOpenChange={onOpenChange}
          t={t}
          migration={parsingMigration}
        />
      </DialogProvider>,
    );

    expect(screen.queryByRole('button', { name: t('dataManagementPanel.close') })).toBeNull();
    expect(screen.getByRole('button', { name: t('dataManagementPanel.cancel') })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(parsingMigration.resetPreview).not.toHaveBeenCalled();

    const plan = buildMigrationDiffPlan([EXISTING_REPO], [], []);
    const applyingMigration = makeHook({
      isApplying: true,
      preview: {
        fileName: 'stars.csv',
        provider: makeHook().importProviders[0],
        result: {
          sourceId: 'builtin-csv',
          sourceName: 'CSV',
          items: [],
          warnings: [],
          ignoredCount: 0,
        },
        plan,
      },
    });

    rerender(
      <DialogProvider>
        <MigrationImportWizardModal
          open={true}
          onOpenChange={onOpenChange}
          t={t}
          migration={applyingMigration}
        />
      </DialogProvider>,
    );

    expect(screen.queryByRole('button', { name: t('dataManagementPanel.close') })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(applyingMigration.resetPreview).not.toHaveBeenCalled();
    const mergeCheckboxes = screen.getAllByRole('checkbox');
    expect(mergeCheckboxes).toHaveLength(4);
    for (const checkbox of mergeCheckboxes) {
      expect(checkbox).toBeDisabled();
    }
  });

  it('requires confirmation before closing and resetting preview in Step 2', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const plan = buildMigrationDiffPlan([EXISTING_REPO], [], []);
    const migration = makeHook({
      preview: {
        fileName: 'stars.csv',
        provider: makeHook().importProviders[0],
        result: {
          sourceId: 'builtin-csv',
          sourceName: 'CSV',
          items: [],
          warnings: [],
          ignoredCount: 0,
        },
        plan,
      },
    });

    render(
      <DialogProvider>
        <MigrationImportWizardModal
          open={true}
          onOpenChange={onOpenChange}
          t={t}
          migration={migration}
        />
      </DialogProvider>,
    );

    // Escape in Step 2 prompts unsaved-changes confirmation; Keep editing does not resetPreview
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(migration.resetPreview).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(migration.resetPreview).not.toHaveBeenCalled();

    // Header close -> Discard changes resets preview and closes
    await user.click(screen.getByRole('button', { name: t('dataManagementPanel.close') }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /放弃更改|Discard changes/i }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(migration.resetPreview).toHaveBeenCalledTimes(1);
  });

  it('selects source format via design-system Select and passes provider id to parseMigrationFile', async () => {
    const user = userEvent.setup();
    const parseMigrationFile = vi.fn().mockResolvedValue(true);
    const migration = makeHook({ parseMigrationFile });

    render(
      <DialogProvider>
        <MigrationImportWizardModal
          open={true}
          onOpenChange={vi.fn()}
          t={t}
          migration={migration}
        />
      </DialogProvider>,
    );

    const providerSelect = screen.getByLabelText(t('settings:migrationImport.source-format-label'));
    await user.click(providerSelect);
    await user.click(await screen.findByRole('option', { name: /CSV/i }));

    const dropzone = screen.getByTestId('migration-file-dropzone');
    const file = new File(['full_name\nvitejs/vite\n'], 'stars.csv', { type: 'text/csv' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    expect(parseMigrationFile).toHaveBeenCalledWith(file, 'builtin-csv');
  });
});
