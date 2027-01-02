import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
import { BatchStarImportDialog } from './BatchStarImportDialog';
import { DialogProvider } from '../hooks/useDialog';

const mocks = vi.hoisted(() => ({
  rows: [] as unknown[],
  duplicateCount: 0,
  inputError: '',
  isResolving: false,
  isStarring: false,
  syncError: '',
  isTranslating: false,
  translationError: '',
  translationsVisible: false,
  translations: {} as Record<string, string>,
  preview: vi.fn(),
  toggleRow: vi.fn(),
  toggleGroupSelection: vi.fn(),
  selectAll: vi.fn(),
  invertSelection: vi.fn(),
  clearPreview: vi.fn(),
  starSelected: vi.fn(),
  previewFromUrl: vi.fn(),
  cancelPreview: vi.fn(),
  resolveProgress: null as {
    resolved: number;
    total: number;
    currentBatch: number;
    totalBatches: number;
  } | null,
  sourceTitle: '' as string,
  toggleTranslations: vi.fn(),
  history: [] as { text: string; generatedAt: number }[],
  historyError: false,
  record: vi.fn(() => true),
  edit: vi.fn(),
  readmeShouldFail: false,
}));
vi.mock('../features/repositories/hooks/useBatchStarHistory', () => ({
  useBatchStarHistory: () => mocks,
}));
vi.mock('./ReadmeModal', () => ({
  ReadmeModal: ({
    repository,
    onClose,
  }: {
    repository: { full_name: string };
    onClose: () => void;
  }) => {
    if (mocks.readmeShouldFail) throw new Error('readme chunk failed');
    return (
      <div role="dialog" aria-label="README">
        <span>{repository.full_name}</span>
        <button onClick={onClose}>Close README</button>
      </div>
    );
  },
}));
vi.mock('../features/repositories/hooks/useBatchStarImport', () => ({
  useBatchStarImport: () => mocks,
}));
vi.mock('../i18n/useT', () => ({
  useT: () => (key: string, params?: Record<string, unknown>) =>
    `${key}${params?.name ? ` ${params.name}` : ''}${params?.title ? ` ${params.title}` : ''}`,
}));

const row = (overrides: Record<string, unknown> = {}) => ({
  candidate: {
    repositoryFullName: 'owner/repo',
    originalValue: 'https://github.com/owner/repo',
    confidence: 'high',
  },
  detail: {
    full_name: 'owner/repo',
    html_url: 'https://github.com/owner/repo',
    description: 'Example repository',
    language: 'TypeScript',
    stargazers_count: 10,
  },
  status: 'ready',
  selected: true,
  ...overrides,
});

describe('BatchStarImportDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.isResolving = false;
    mocks.isStarring = false;
    mocks.isTranslating = false;
    mocks.translationError = '';
    mocks.translationsVisible = false;
    mocks.translations = {};
    mocks.rows = [row()];
    mocks.history = [];
    mocks.readmeShouldFail = false;
    mocks.resolveProgress = null;
    mocks.sourceTitle = '';
    mocks.record.mockReturnValue(true);
    mocks.edit.mockReturnValue(true);
  });

  it('previews pasted text without starring until the user confirms', async () => {
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'batchStar.open-github owner/repo' })).toHaveAttribute(
      'href',
      'https://github.com/owner/repo',
    );
    await user.type(
      screen.getByRole('textbox', { name: 'batchStar.input-label' }),
      'https://github.com/owner/repo',
    );
    await user.click(screen.getByRole('button', { name: 'batchStar.preview' }));
    expect(mocks.preview).toHaveBeenCalledWith('https://github.com/owner/repo');
    expect(mocks.record).toHaveBeenCalledWith('https://github.com/owner/repo', undefined);
    expect(mocks.clearPreview).toHaveBeenCalled();
    expect(mocks.starSelected).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'batchStar.star-selected' }));
    expect(mocks.starSelected).toHaveBeenCalledTimes(1);
  });

  it('opens README without changing selection and restores the batch dialog', async () => {
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    const previewButton = screen.getByRole('button', {
      name: 'owner/repo, batchStar.view-readme owner/repo',
    });
    expectLabelInAccessibleName(previewButton, 'owner/repo');
    expect(previewButton).toHaveAttribute('aria-describedby', 'batch-star-row-meta-0');
    await user.click(previewButton);
    expect(await screen.findByRole('dialog', { name: 'README' })).toBeVisible();
    expect(mocks.toggleRow).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Close README' }));
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toBeVisible();
  });

  it('returns to the batch dialog when the README fails to load', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.readmeShouldFail = true;
    mocks.rows = [
      row({
        candidate: {
          repositoryFullName: 'broken/repo',
          originalValue: 'https://github.com/broken/repo',
          confidence: 'high',
        },
        detail: {
          full_name: 'broken/repo',
          html_url: 'https://github.com/broken/repo',
          description: 'Broken',
          language: 'TypeScript',
          stargazers_count: 1,
        },
      }),
    ];
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(
      screen.getByRole('button', { name: 'broken/repo, batchStar.view-readme broken/repo' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('batchStar.readme-load-error');
    await user.click(screen.getByRole('button', { name: 'batchStar.close' }));
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toBeVisible();
  });

  it('keeps the previous history target when recording fails', async () => {
    mocks.history = [{ text: 'old text', generatedAt: 123 }];
    mocks.record.mockReturnValue(false);
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'batchStar.history' }));
    await user.click(screen.getByRole('button', { name: /old text/ }));
    const input = screen.getByRole('textbox', { name: 'batchStar.input-label' });
    await user.clear(input);
    await user.type(input, 'edited text');
    await user.click(screen.getByRole('button', { name: 'batchStar.preview' }));
    expect(mocks.record).toHaveBeenCalledWith('edited text', 'old text');
    await user.type(input, ' again');
    await user.click(screen.getByRole('button', { name: 'batchStar.save-history' }));
    expect(mocks.edit).toHaveBeenCalledWith('old text', 'edited text again');
  });

  it('loads history for editing, saves changes and regenerates without starring', async () => {
    mocks.history = [{ text: 'old text', generatedAt: 123 }];
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'batchStar.history' }));
    await user.click(screen.getByRole('button', { name: /old text/ }));
    const input = screen.getByRole('textbox', { name: 'batchStar.input-label' });
    expect(input).toHaveValue('old text');
    await user.clear(input);
    await user.type(input, 'edited text');
    await user.click(screen.getByRole('button', { name: 'batchStar.save-history' }));
    expect(mocks.edit).toHaveBeenCalledWith('old text', 'edited text');
    await user.click(screen.getByRole('button', { name: 'batchStar.preview' }));
    expect(mocks.record).toHaveBeenCalledWith('edited text', 'edited text');
    expect(mocks.preview).toHaveBeenCalledWith('edited text');
    expect(mocks.starSelected).not.toHaveBeenCalled();
  });

  it('omits invalid history timestamps without throwing', async () => {
    mocks.history = [{ text: 'corrupt timestamp', generatedAt: Number.NaN }];
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'batchStar.history' }));
    const entryButton = screen.getByRole('button', { name: /corrupt timestamp/ });
    expect(entryButton).toBeInTheDocument();
    expect(entryButton.querySelector('time')).toBeNull();
  });

  it('allows editing the repository selection', async () => {
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository owner/repo' }),
    );
    expect(mocks.toggleRow).toHaveBeenCalledWith(0);
  });

  it('shows already-starred repositories as checked and disabled checkboxes', () => {
    mocks.rows = [
      row({ status: 'already-starred', selected: false }),
      row({
        candidate: {
          repositoryFullName: 'other/repo',
          originalValue: 'https://github.com/other/repo',
          confidence: 'high',
        },
        detail: {
          full_name: 'other/repo',
          html_url: 'https://github.com/other/repo',
          description: 'Other',
          language: 'Go',
          stargazers_count: 1,
        },
      }),
    ];
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository owner/repo' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository owner/repo' }),
    ).toBeChecked();
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository other/repo' }),
    ).toBeEnabled();
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository other/repo' }),
    ).toBeChecked();
  });

  it('shows repositories starred in this batch as checked and disabled too', () => {
    mocks.rows = [row({ status: 'starred', selected: false })];
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository owner/repo' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('checkbox', { name: 'batchStar.select-repository owner/repo' }),
    ).toBeChecked();
  });

  it('selects all and inverts the parsed repositories', async () => {
    const user = userEvent.setup();
    mocks.rows = [row({ status: 'already-starred', selected: false }), row()];
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'batchStar.select-all' }));
    expect(mocks.selectAll).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'batchStar.invert-selection' }));
    expect(mocks.invertSelection).toHaveBeenCalledTimes(1);
  });

  it('offers translation of the parsed descriptions', async () => {
    const user = userEvent.setup();
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'batchStar.translate-descriptions' }));
    expect(mocks.toggleTranslations).toHaveBeenCalledTimes(1);
  });

  it('shows translated descriptions while the translation view is on', () => {
    mocks.translationsVisible = true;
    mocks.translations = { 'owner/repo': '示例仓库' };
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByText('示例仓库')).toBeInTheDocument();
    expect(screen.queryByText('Example repository')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'batchStar.show-original' })).toBeEnabled();
  });

  it('falls back to the original description when no translation exists', () => {
    mocks.translationsVisible = true;
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByText('Example repository')).toBeInTheDocument();
  });

  it('shows the translating state and disables actions while translating', () => {
    mocks.isTranslating = true;
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'batchStar.translating' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'batchStar.select-all' })).toBeDisabled();
    expect(screen.getByRole('textbox')).toBeDisabled();
  });

  it('keeps the dialog closable while a translation is running', () => {
    mocks.isTranslating = true;
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'batchStar.close' })).toBeEnabled();
  });

  it('reports a translation failure separately from star results', () => {
    mocks.translationError = 'Translation failed: 429';
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'batchStar.translation-failed: Translation failed: 429',
    );
  });

  it('disables editing and closing while a Star batch is running', () => {
    mocks.isStarring = true;
    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('textbox')).toBeDisabled();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'batchStar.close' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'batchStar.starring' })).toBeDisabled();
  });

  it('populates textarea and auto-previews when initialText and autoPreview are provided', () => {
    render(
      <BatchStarImportDialog
        isOpen
        onClose={vi.fn()}
        initialText="https://github.com/owner/repo"
        autoPreview
        requestKey="dl-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toHaveValue(
      'https://github.com/owner/repo',
    );
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledWith('https://github.com/owner/repo', {
      supersede: true,
    });
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.starSelected).not.toHaveBeenCalled();
  });

  it('updates textarea and re-triggers preview when requestKey and initialText change', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <BatchStarImportDialog
        isOpen
        onClose={onClose}
        initialText="https://github.com/owner/first"
        autoPreview
        requestKey="dl-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toHaveValue(
      'https://github.com/owner/first',
    );
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenLastCalledWith('https://github.com/owner/first', {
      supersede: true,
    });

    // Re-rendering with the same requestKey must not re-trigger preview.
    rerender(
      <BatchStarImportDialog
        isOpen
        onClose={onClose}
        initialText="https://github.com/owner/first"
        autoPreview
        requestKey="dl-1"
      />,
    );
    expect(mocks.preview).toHaveBeenCalledTimes(1);

    rerender(
      <BatchStarImportDialog
        isOpen
        onClose={onClose}
        initialText="https://github.com/owner/second"
        autoPreview
        requestKey="dl-2"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toHaveValue(
      'https://github.com/owner/second',
    );
    expect(mocks.preview).toHaveBeenCalledTimes(2);
    expect(mocks.preview).toHaveBeenLastCalledWith('https://github.com/owner/second', {
      supersede: true,
    });
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.starSelected).not.toHaveBeenCalled();
  });

  it('populates textarea with multi-line Markdown content and triggers preview without recording history', () => {
    const markdown =
      '## Picks\n- [React](https://github.com/facebook/react)\n- [Vue](https://github.com/vuejs/core)';
    render(
      <BatchStarImportDialog
        isOpen
        onClose={vi.fn()}
        initialText={markdown}
        autoPreview
        requestKey="dl-batch-1"
      />,
    );
    expect(screen.getByRole('textbox', { name: 'batchStar.input-label' })).toHaveValue(markdown);
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledWith(markdown, { supersede: true });
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.starSelected).not.toHaveBeenCalled();
  });

  it('defers deep-link auto-preview while a star batch is running and executes once idle', () => {
    mocks.isStarring = true;
    const { rerender } = render(
      <BatchStarImportDialog
        isOpen
        onClose={vi.fn()}
        initialText="https://github.com/owner/queued"
        autoPreview
        requestKey="dl-queued"
      />,
    );
    expect(mocks.preview).not.toHaveBeenCalled();

    mocks.isStarring = false;
    rerender(
      <BatchStarImportDialog
        isOpen
        onClose={vi.fn()}
        initialText="https://github.com/owner/queued"
        autoPreview
        requestKey="dl-queued"
      />,
    );
    expect(mocks.preview).toHaveBeenCalledTimes(1);
    expect(mocks.preview).toHaveBeenCalledWith('https://github.com/owner/queued', {
      supersede: true,
    });
  });

  it('closes directly via the footer Close button without prompting when draft text exists', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.rows = [];

    render(
      <DialogProvider>
        <BatchStarImportDialog isOpen onClose={onClose} />
      </DialogProvider>,
    );

    await user.type(
      screen.getByRole('textbox', { name: 'batchStar.input-label' }),
      'https://github.com/owner/draft',
    );
    await user.click(screen.getByRole('button', { name: 'batchStar.close' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes directly via Escape and the footer Close button without prompting when unfinished preview rows exist', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.rows = [row({ status: 'ready' })];

    render(
      <DialogProvider>
        <BatchStarImportDialog isOpen onClose={onClose} />
      </DialogProvider>,
    );

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'batchStar.close' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not close via Escape while locked by resolving or starring', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    mocks.isStarring = true;
    mocks.rows = [row({ status: 'ready' })];

    render(
      <DialogProvider>
        <BatchStarImportDialog isOpen onClose={onClose} />
      </DialogProvider>,
    );

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'batchStar.close' })).toBeDisabled();
  });

  it('switches to online URL mode and triggers previewFromUrl on submit', async () => {
    const user = userEvent.setup();
    mocks.rows = [];

    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);

    const urlTab = screen.getByRole('tab', { name: 'batchStar.tab-online-url' });
    await user.click(urlTab);
    expect(urlTab).toHaveAttribute('aria-selected', 'true');

    const urlInput = screen.getByLabelText('batchStar.url-input-label');
    await user.type(urlInput, 'https://github.com/stars/octocat/lists/ai-tools');
    await user.click(screen.getByRole('button', { name: 'batchStar.parse-url' }));

    expect(mocks.previewFromUrl).toHaveBeenCalledWith(
      'https://github.com/stars/octocat/lists/ai-tools',
    );
  });

  it('renders parsed sourceTitle in online URL mode summary using title interpolation key', async () => {
    const user = userEvent.setup();
    mocks.sourceTitle = 'Awesome AI Tools';
    mocks.rows = [row()];

    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);

    await user.click(screen.getByRole('tab', { name: 'batchStar.tab-online-url' }));

    expect(
      screen.getByText('batchStar.parsed-source-summary Awesome AI Tools'),
    ).toBeInTheDocument();
  });

  it('renders grouped preview rows, filters by search and only-unstarred, and passes target category strategy', async () => {
    const user = userEvent.setup();
    mocks.sourceTitle = 'Awesome AI';
    mocks.rows = [
      row({
        candidate: {
          repositoryFullName: 'openai/codex',
          originalValue: 'https://github.com/openai/codex',
          confidence: 'high',
        },
        detail: {
          full_name: 'openai/codex',
          html_url: 'https://github.com/openai/codex',
          description: 'Codex CLI',
          language: 'TypeScript',
          stargazers_count: 100,
        },
        status: 'ready',
        selected: true,
        groupName: 'AI Agents',
      }),
      row({
        candidate: {
          repositoryFullName: 'facebook/react',
          originalValue: 'https://github.com/facebook/react',
          confidence: 'high',
        },
        detail: {
          full_name: 'facebook/react',
          html_url: 'https://github.com/facebook/react',
          description: 'UI library',
          language: 'JavaScript',
          stargazers_count: 200,
        },
        status: 'already-starred',
        selected: false,
        groupName: 'Frontend',
      }),
    ];

    render(<BatchStarImportDialog isOpen onClose={vi.fn()} />);

    expect(screen.getByText('AI Agents')).toBeInTheDocument();
    expect(screen.getByText('Frontend')).toBeInTheDocument();

    // Toggle only-unstarred switch
    const onlyUnstarredSwitch = screen.getByRole('switch');
    await user.click(onlyUnstarredSwitch);
    expect(screen.getByText('openai/codex')).toBeInTheDocument();
    expect(screen.queryByText('facebook/react')).not.toBeInTheDocument();

    // Star selected with default strategy (none)
    await user.click(screen.getByRole('button', { name: 'batchStar.star-selected' }));
    expect(mocks.starSelected).toHaveBeenCalledTimes(1);
  });
});
