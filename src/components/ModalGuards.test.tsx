import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../hooks/useDialog';
import { TooltipProvider } from './ui/tooltip';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage, i18n } from '../i18n';
import { XTweetSettingsModal } from './XTweetSettingsModal';
import { TelegramSettingsModal } from './TelegramSettingsModal';
import { FilterModal } from './FilterModal';
import { ReleaseSourceSettingsModal } from './ReleaseSourceSettingsModal';
import { GistEditorModal } from './GistEditorModal';
import { ExternalDiscoveryFeedsModal } from './ExternalDiscoveryFeedsModal';
import { BulkCategorizeModal } from './BulkCategorizeModal';
import { BulkRestoreModal } from './BulkRestoreModal';
import { AddAccountModal } from './AddAccountModal';
import { CategoryEditModal } from './CategoryEditModal';
import { ReleaseSourceUnsubscribeModal } from './ReleaseSourceUnsubscribeModal';
import { WebDAVPanel } from './settings/WebDAVPanel';
import { CUSTOM_RELEASE_SOURCE_ID, STARRED_RELEASE_SOURCE_ID } from '../utils/releaseSources';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../features/discovery/hooks/useXTweetProbe', () => ({
  useXTweetProbe: () => ({
    probing: false,
    result: null,
    probe: vi.fn(),
    clearResult: vi.fn(),
  }),
}));

vi.mock('../features/discovery/hooks/useTelegramProbe', () => ({
  useTelegramProbe: () => ({
    probing: false,
    result: null,
    probe: vi.fn(),
    clearResult: vi.fn(),
  }),
}));

vi.mock('../features/releases/hooks/useWatchedSourcesSync', () => ({
  useWatchedSourcesSync: () => ({
    syncWatchedSources: vi.fn(),
    isSyncingWatchedSources: false,
  }),
}));

const webdavMockState = vi.hoisted(() => ({
  testingId: null as string | null,
  save: vi.fn(() => true),
  test: vi.fn(),
}));

vi.mock('../features/settings/hooks/useWebDAVActions', () => ({
  useWebDAVActions: () => webdavMockState,
}));

describe('Unified modal unsaved-change guards, pinned footers, and closeDisabled', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    webdavMockState.testingId = null;
    useAppStore.setState({
      language: 'en',
      xTweetFollows: [],
      xTweetAuth: null,
      telegramFollows: [],
      webdavConfigs: [],
      activeWebDAVConfig: null,
      repositories: [],
      releaseSubscriptions: new Set(),
      releaseSourceSettings: {
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [],
        customReleaseRepos: [],
      },
    });
    await changeAppLanguage('en');
  });

  it('XTweetSettingsModal: pins footer/scroll area, closes immediately when clean, and guards Done/Escape when auth is dirty', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <XTweetSettingsModal isOpen onClose={onClose} />
      </DialogProvider>,
    );

    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();

    // Clean Done closes immediately
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Dirty auth_token guards Done and Escape
    fireEvent.change(screen.getByPlaceholderText('auth_token'), {
      target: { value: 'draft-token' },
    });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByPlaceholderText('auth_token')).toHaveValue('draft-token');

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('TelegramSettingsModal & GistEditorModal render pinned scrollable body and footer', () => {
    const { unmount } = render(
      <DialogProvider>
        <TelegramSettingsModal isOpen onClose={vi.fn()} />
      </DialogProvider>,
    );
    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();
    unmount();

    render(
      <DialogProvider>
        <GistEditorModal isOpen gist={null} onClose={vi.fn()} onSubmit={vi.fn()} />
      </DialogProvider>,
    );
    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();
  });

  it('WebDAVPanel: guards dirty form Cancel/Escape and locks dismissal when testingId is active', async () => {
    const user = userEvent.setup();
    const t = i18n.getFixedT('en', 'app');

    const { rerender } = render(
      <DialogProvider>
        <WebDAVPanel t={(key, params) => t(key, params ?? {}) as string} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /Add WebDAV/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Configuration Name/i), {
      target: { value: 'Nutstore' },
    });
    const footerCancel = screen
      .getByTestId('modal-footer')
      .querySelector('button') as HTMLButtonElement;
    await user.click(footerCancel);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByLabelText(/Configuration Name/i)).toHaveValue('Nutstore');

    // Lock dismissal while testingId is active
    webdavMockState.testingId = 'cfg-1';
    rerender(
      <DialogProvider>
        <WebDAVPanel t={(key, params) => t(key, params ?? {}) as string} />
      </DialogProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('FilterModal: guards dirty Cancel and closes cleanly when unmodified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <TooltipProvider>
        <DialogProvider>
          <FilterModal isOpen onClose={onClose} onSave={vi.fn()} />
        </DialogProvider>
      </TooltipProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(/Filter Name/i), { target: { value: 'macOS ARM' } });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('ReleaseSourceSettingsModal: pins footer/scroll area and guards unsaved custom repository input', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <ReleaseSourceSettingsModal isOpen onClose={onClose} />
      </DialogProvider>,
    );

    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'owner/repo' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('ExternalDiscoveryFeedsModal: pins footer/scroll area and guards unsaved name/url draft', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <ExternalDiscoveryFeedsModal isOpen onClose={onClose} channels={[]} mode="json" />
      </DialogProvider>,
    );

    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();

    // JSON example is collapsed by default behind an accessible disclosure trigger
    const jsonToggle = screen.getByRole('button', { name: 'View JSON format example' });
    expect(jsonToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();

    // Footer Close button is secondary while Add feed remains primary
    const addFeedButton = screen.getByRole('button', { name: 'Add feed' });
    expect(addFeedButton).toHaveClass('bg-accent-solid');

    const footerClose = screen
      .getByTestId('modal-footer')
      .querySelector('button') as HTMLButtonElement;
    expect(footerClose).toHaveClass('bg-secondary');
    expect(footerClose).not.toHaveClass('bg-accent-solid');

    // Bottom overflow indicator appears when scrollHeight > clientHeight and hides at bottom
    const scrollArea = screen.getByTestId('modal-scroll-area');
    Object.defineProperty(scrollArea, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(scrollArea, 'scrollHeight', { value: 600, configurable: true });
    Object.defineProperty(scrollArea, 'scrollTop', {
      value: 0,
      writable: true,
      configurable: true,
    });
    fireEvent.scroll(scrollArea);
    expect(screen.getByTestId('modal-scroll-overflow-indicator')).toBeInTheDocument();

    scrollArea.scrollTop = 300;
    fireEvent.scroll(scrollArea);
    expect(screen.queryByTestId('modal-scroll-overflow-indicator')).not.toBeInTheDocument();

    await user.click(footerClose);
    expect(onClose).toHaveBeenCalledTimes(1);

    const inputs = screen.getAllByRole('textbox');
    fireEvent.change(inputs[0], { target: { value: 'My Feed' } });
    await user.click(footerClose);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('BulkRestoreModal: guards dirty config and locks close while restore is in flight', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    const onRestore = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    render(
      <DialogProvider>
        <BulkRestoreModal isOpen onClose={onClose} repositories={[]} onRestore={onRestore} />
      </DialogProvider>,
    );

    expect(screen.getByTestId('modal-scroll-area')).toBeInTheDocument();
    expect(screen.getByTestId('modal-footer')).toBeInTheDocument();

    // Modify one checkbox -> dirty
    const checkboxes = screen.getAllByRole('checkbox');
    await user.click(checkboxes[0]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Trigger async restore -> closeDisabled locks dismissal
    await user.click(screen.getByRole('button', { name: /Confirm Restore/i }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    deferred.resolve?.();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('AddAccountModal: guards dirty token input and locks close while submitting', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    render(
      <DialogProvider>
        <AddAccountModal open onOpenChange={onOpenChange} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    // Clean Cancel closes immediately
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    // Dirty PAT input prompts before closing
    fireEvent.change(screen.getByLabelText(/Personal Access Token/i), {
      target: { value: 'test-token-value' },
    });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Submitting locks close
    await user.click(screen.getByRole('button', { name: /Add & Switch/i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve?.();
      await Promise.resolve();
    });
  });

  it('ReleaseSourceUnsubscribeModal: locks dismissal while unsubscribe is in flight', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const deferred: { resolve: ((value: boolean) => void) | null } = { resolve: null };
    const onConfirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    render(
      <DialogProvider>
        <ReleaseSourceUnsubscribeModal
          isOpen
          onClose={onClose}
          onConfirm={onConfirm}
          entry={{
            repository: {
              id: 1,
              name: 'repo',
              full_name: 'owner/repo',
              html_url: 'https://github.com/owner/repo',
              description: null,
              language: null,
              stargazers_count: 1,
              forks: 0,
              forks_count: 0,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
              pushed_at: '2026-01-01T00:00:00Z',
              starred_at: '2026-01-01T00:00:00Z',
              topics: [],
              owner: { login: 'owner', avatar_url: '' },
            },
            sources: [STARRED_RELEASE_SOURCE_ID],
          }}
        />
      </DialogProvider>,
    );

    const confirmButton = screen.getByRole('button', { name: /Unsubscribe/i });
    await user.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    deferred.resolve?.(true);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('BulkCategorizeModal: locks dismissal while processing, recovers on error, and clears stale error on reopen', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const deferred: { reject: ((err: Error) => void) | null } = { reject: null };
    const onCategorize = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          deferred.reject = reject;
        }),
    );

    const { rerender } = render(
      <DialogProvider>
        <BulkCategorizeModal
          isOpen
          onClose={onClose}
          repositories={[]}
          onCategorize={onCategorize}
        />
      </DialogProvider>,
    );

    // Pick first available category button inside the category group
    const categoryGroup = screen.getByRole('group');
    const firstCategoryButton = categoryGroup.querySelector('button') as HTMLButtonElement;
    await user.click(firstCategoryButton);

    await user.click(screen.getByRole('button', { name: /Confirm Categorize/i }));
    expect(onCategorize).toHaveBeenCalledTimes(1);

    // Close button hidden and Escape blocked during async processing
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    // Rejecting resets processing lock and displays error alert
    await act(async () => {
      deferred.reject?.(new Error('Categorize failed'));
      await Promise.resolve();
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('Categorization failed');
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();

    // Reopening clears the previous error
    rerender(
      <DialogProvider>
        <BulkCategorizeModal
          isOpen={false}
          onClose={onClose}
          repositories={[]}
          onCategorize={onCategorize}
        />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <BulkCategorizeModal
          isOpen
          onClose={onClose}
          repositories={[]}
          onCategorize={onCategorize}
        />
      </DialogProvider>,
    );

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AddAccountModal & XTweetSettingsModal disable password autofill with autoComplete="new-password"', () => {
    const { unmount } = render(
      <DialogProvider>
        <AddAccountModal open onOpenChange={vi.fn()} onSubmit={vi.fn()} />
      </DialogProvider>,
    );
    expect(document.getElementById('add-account-pat')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    unmount();

    useAppStore.setState({
      xTweetAuth: { authToken: '  saved-auth  ', ct0: '  saved-ct0  ' },
    });
    const onClose = vi.fn();
    render(
      <DialogProvider>
        <XTweetSettingsModal isOpen onClose={onClose} />
      </DialogProvider>,
    );
    expect(document.getElementById('xtweet-auth-token')).toHaveAttribute(
      'autocomplete',
      'new-password',
    );
    expect(document.getElementById('xtweet-ct0')).toHaveAttribute('autocomplete', 'new-password');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('CategoryEditModal preserves in-progress edits when unrelated defaultCategoryOverrides change', async () => {
    const user = userEvent.setup();
    const defaultCategory = {
      id: 'ai',
      name: 'AI',
      icon: 'lucide:brain-circuit',
      keywords: ['llm'],
      isCustom: false,
    };
    const onClose = vi.fn();
    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={defaultCategory} />
      </DialogProvider>,
    );

    const nameInput = document.getElementById('category-name') as HTMLInputElement;
    await waitFor(() => {
      expect(nameInput).toHaveValue('AI/Machine Learning');
    });

    fireEvent.change(nameInput, { target: { value: 'AI Draft' } });
    expect(nameInput).toHaveValue('AI Draft');

    act(() => {
      useAppStore.setState({
        defaultCategoryOverrides: {
          tools: { name: 'Updated Elsewhere' },
        },
      });
    });

    expect(nameInput).toHaveValue('AI Draft');

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
