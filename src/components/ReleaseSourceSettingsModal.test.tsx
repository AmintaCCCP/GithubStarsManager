import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReleaseSourceSettingsModal } from './ReleaseSourceSettingsModal';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../utils/releaseSources';
import type { CustomReleaseRepository, ReleaseSourceId } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

const toastMock = vi.fn();
const toastUndoMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    toastUndo: toastUndoMock,
    alert: vi.fn(),
    confirm: vi.fn(),
  }),
}));

vi.mock('../features/releases/hooks/useWatchedSourcesSync', () => ({
  useWatchedSourcesSync: () => ({
    syncWatchedSources: vi.fn(),
    isSyncingWatchedSources: false,
  }),
}));

describe('ReleaseSourceSettingsModal', () => {
  let addReleaseSourceRepository: ReturnType<typeof vi.fn>;
  let setReleaseSourceRepositories: ReturnType<typeof vi.fn>;
  let removeReleaseSourceRepository: ReturnType<typeof vi.fn>;
  let updateReleaseSourceRepository: ReturnType<typeof vi.fn>;
  let toggleReleaseSource: ReturnType<typeof vi.fn>;
  let customReleaseRepos: CustomReleaseRepository[];

  const syncStoreMock = () => {
    const state = {
      language: 'en' as const,
      githubToken: 'ghp_test',
      releaseSubscriptions: new Set<number>(),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ] as ReleaseSourceId[],
        watchCustomReleaseRepos: [] as CustomReleaseRepository[],
        customReleaseRepos,
      },
      addReleaseSourceRepository,
      setReleaseSourceRepositories,
      removeReleaseSourceRepository,
      updateReleaseSourceRepository,
      toggleReleaseSource,
    };

    vi.mocked(useAppStore).mockImplementation(((selector?: (s: typeof state) => unknown) =>
      typeof selector === 'function' ? selector(state) : state) as typeof useAppStore);
  };

  beforeEach(async () => {
    await changeAppLanguage('en');
    toastMock.mockReset();
    toastUndoMock.mockReset();
    customReleaseRepos = [
      createCustomReleaseRepository('existing/repo', CUSTOM_RELEASE_SOURCE_ID)!,
    ];
    addReleaseSourceRepository = vi.fn(
      (_sourceId: ReleaseSourceId, repo: CustomReleaseRepository) => {
        customReleaseRepos = [...customReleaseRepos, repo];
        syncStoreMock();
      },
    );
    setReleaseSourceRepositories = vi.fn(
      (_sourceId: ReleaseSourceId, repos: CustomReleaseRepository[]) => {
        customReleaseRepos = repos;
        syncStoreMock();
      },
    );
    removeReleaseSourceRepository = vi.fn();
    updateReleaseSourceRepository = vi.fn();
    toggleReleaseSource = vi.fn();
    syncStoreMock();
  });

  it('displays GitHub API Watch scope guidance in the Watch sync panel', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    expect(
      screen.getByText(/only repositories watched with "All Activity" are synced/i),
    ).toBeInTheDocument();
  });

  it('batch-imports multi-line repositories in one store update and keeps invalid lines for correction', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const textarea = screen.getByRole('textbox', {
      name: /repository name/i,
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: [
          'owner/repo-one',
          'https://github.com/owner/repo-two',
          'existing/repo',
          'invalid-entry',
        ].join('\n'),
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /add/i }));

    expect(setReleaseSourceRepositories).toHaveBeenCalledTimes(1);
    expect(addReleaseSourceRepository).not.toHaveBeenCalled();
    expect(customReleaseRepos.map((repo) => repo.full_name)).toEqual([
      'existing/repo',
      'owner/repo-one',
      'owner/repo-two',
    ]);
    expect(textarea.value).toBe('invalid-entry');
    expect(toastMock).toHaveBeenCalledWith(
      'Added 2 repositories (1 duplicate, 1 invalid).',
      'info',
    );
  });

  it('submits multi-line paste on Ctrl+Enter and clears input when all lines are valid', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const textarea = screen.getByRole('textbox', {
      name: /repository name/i,
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: {
        value: 'owner/alpha\nowner/beta',
      },
    });

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    expect(setReleaseSourceRepositories).toHaveBeenCalledTimes(1);
    expect(customReleaseRepos.map((repo) => repo.full_name)).toEqual([
      'existing/repo',
      'owner/alpha',
      'owner/beta',
    ]);
    expect(textarea.value).toBe('');
    expect(toastMock).toHaveBeenCalledWith('Added 2 repositories.', 'success');
  });

  it('preserves single-line Enter submission behavior', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const textarea = screen.getByRole('textbox', {
      name: /repository name/i,
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'owner/solo' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(addReleaseSourceRepository).toHaveBeenCalledTimes(1);
    expect(setReleaseSourceRepositories).not.toHaveBeenCalled();
    expect(customReleaseRepos.map((repo) => repo.full_name)).toEqual([
      'existing/repo',
      'owner/solo',
    ]);
    expect(textarea.value).toBe('');
    expect(toastMock).toHaveBeenCalledWith('Release source repository added.', 'success');
  });

  it('shows an inline error and focuses the textarea on invalid repository input without emitting an error toast', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const textarea = screen.getByRole('textbox', {
      name: /repository name/i,
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'not-a-valid-repo' } });
    fireEvent.click(screen.getByRole('button', { name: /add/i }));

    expect(addReleaseSourceRepository).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(textarea);
    expect(toastMock).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: 'owner/fixed' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(textarea).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('removes a custom repository immediately and exposes an Undo toast that restores it', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const removeButton = screen.getByRole('button', { name: /remove/i });
    fireEvent.click(removeButton);

    expect(removeReleaseSourceRepository).toHaveBeenCalledWith(
      CUSTOM_RELEASE_SOURCE_ID,
      'existing/repo',
    );
    expect(toastUndoMock).toHaveBeenCalledTimes(1);
    const [message, undoCallback] = toastUndoMock.mock.calls[0];
    expect(message).toContain('existing/repo');

    undoCallback();
    expect(addReleaseSourceRepository).toHaveBeenCalledWith(
      CUSTOM_RELEASE_SOURCE_ID,
      expect.objectContaining({ full_name: 'existing/repo' }),
    );
  });

  it('keeps inline Add as the sole primary button and downgrades footer Done to secondary', () => {
    render(<ReleaseSourceSettingsModal isOpen onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    const primaryButtons = dialog.querySelectorAll('button[data-ui-variant="primary"]');
    expect(primaryButtons).toHaveLength(1);
    expect(primaryButtons[0]).toBe(screen.getByRole('button', { name: /add/i }));
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute(
      'data-ui-variant',
      'secondary',
    );
  });
});
