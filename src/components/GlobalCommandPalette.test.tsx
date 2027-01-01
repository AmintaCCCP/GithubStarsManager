import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';

vi.unmock('../store/useAppStore');
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GlobalCommandPalette } from './GlobalCommandPalette';
import { useAppStore } from '../store/useAppStore';
import { DialogProvider } from '../hooks/useDialog';
import {
  INITIAL_VECTOR_INDEXING_STATE,
  vectorIndexingJobController,
} from '../hooks/vectorIndexingJobController';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
  type NavigateSettingsTabEventDetail,
} from '../hooks/useWebHashRouting';
import {
  clearPendingCommandAction,
  peekPendingCommandAction,
} from '../features/command-palette/application/pendingCommandQueue';

describe('GlobalCommandPalette', () => {
  beforeEach(() => {
    sessionStorage.clear();
    clearPendingCommandAction();
    vectorIndexingJobController._resetForTests();
    useAppStore.setState({
      currentView: 'repositories',
      themeMode: 'light',
      language: 'en',
      releaseIsRefreshing: false,
      user: {
        id: 1,
        login: 'octocat',
        avatar_url: '',
        name: 'Octocat',
        email: 'octocat@example.com',
      },
      embeddingConfigs: [],
      activeEmbeddingConfig: null,
      vectorSearchConfig: {
        enabled: false,
        embeddingConfigId: '',
        workerUrl: '',
        authToken: '',
        indexMode: 'readme',
        readmeMaxChars: 6000,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      },
      vectorIndexingState: { ...INITIAL_VECTOR_INDEXING_STATE },
      repositories: [
        {
          id: 42,
          name: 'astro',
          full_name: 'withastro/astro',
          description: 'The web framework for content-driven websites',
          html_url: 'https://github.com/withastro/astro',
          stargazers_count: 50000,
          forks: 2500,
          forks_count: 2500,
          language: 'TypeScript',
          topics: ['web'],
          created_at: '2021-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
          owner: { login: 'withastro', avatar_url: '' },
          custom_alias: 'DocsFramework',
        },
      ],
      gists: [],
      starredGists: [],
      smartViews: [],
    });
  });

  it('opens on Ctrl+K, filters by query, and switches theme via keyboard Enter', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Dark' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(useAppStore.getState().themeMode).toBe('dark');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('does not open on Ctrl+K when another blocking modal dialog is already open', () => {
    const blockingDialog = document.createElement('div');
    blockingDialog.setAttribute('role', 'dialog');
    blockingDialog.setAttribute('data-state', 'open');
    document.body.appendChild(blockingDialog);

    try {
      render(
        <DialogProvider>
          <GlobalCommandPalette />
        </DialogProvider>,
      );
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    } finally {
      blockingDialog.remove();
    }
  });

  it('works without DialogProvider and resets stale filters when jumping to a repository', async () => {
    useAppStore.setState({
      searchFilters: {
        query: 'old',
        tags: ['legacy'],
        languages: ['Rust'],
        platforms: ['linux'],
        licenses: ['MIT'],
        minStars: 500,
        sortBy: 'stars',
        sortOrder: 'desc',
      },
    });

    render(<GlobalCommandPalette />);
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'withastro/astro' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      const filters = useAppStore.getState().searchFilters;
      expect(filters.query).toBe('withastro/astro');
      expect(filters.languages).toEqual([]);
      expect(filters.tags).toEqual([]);
      expect(filters.minStars).toBeUndefined();
    });
  });

  it('focuses the borderless search input, exposes combobox ARIA attributes, and supports keyboard navigation wrap-around', async () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });

    const input = screen.getByRole('combobox');
    const listbox = screen.getByRole('listbox');
    const options = screen.getAllByRole('option');

    expect(input).toHaveAttribute('data-command-palette-input', 'true');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('tabindex', '-1');

    await waitFor(() => {
      expect(input).toHaveFocus();
    });

    // ArrowDown advances active option
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id);
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('aria-selected', 'false');

    // ArrowUp returns to first, then wraps around to last option
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const lastOption = options[options.length - 1];
    expect(input).toHaveAttribute('aria-activedescendant', lastOption.id);
    expect(lastOption).toHaveAttribute('aria-selected', 'true');
  });

  it('shows a trailing clear button when query is non-empty and refocuses input on clear', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');

    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'astro' } });
    expect(screen.getByText('50.0K')).toBeInTheDocument();
    expect(screen.getByText('DocsFramework')).toBeInTheDocument();

    const clearBtn = screen.getByRole('button', { name: 'Clear search' });
    fireEvent.click(clearBtn);

    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  });

  it('renders a helpful empty state with a clear action outside role="listbox" when no commands match', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'nonexistent-query-xyz' } });

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).not.toHaveAttribute('aria-controls');
    expect(input).not.toHaveAttribute('aria-activedescendant');

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('No matching commands or items');
    expect(status).toHaveTextContent('Try a different keyword or clear the search filter');

    const clearButtons = screen.getAllByRole('button', { name: 'Clear search' });
    expect(clearButtons.length).toBeGreaterThanOrEqual(2);
    const emptyClearButton = clearButtons[clearButtons.length - 1];
    expect(emptyClearButton.closest('[role="listbox"]')).toBeNull();
    expect(emptyClearButton.closest('[role="status"]')).toBeNull();

    fireEvent.click(emptyClearButton);
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();
    const listbox = screen.getByRole('listbox');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vectorIndexingJobController._resetForTests();
  });

  it('finds the incremental vector index command via English and Chinese keywords', () => {
    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'incremental' } });
    expect(
      screen.getByRole('option', { name: /Incremental index repository vectors/i }),
    ).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '增量索引' } });
    expect(
      screen.getByRole('option', { name: /Incremental index repository vectors/i }),
    ).toBeInTheDocument();

    act(() => {
      useAppStore.setState({ language: 'zh' });
    });
    fireEvent.change(input, { target: { value: '向量' } });
    expect(screen.getByRole('option', { name: /增量索引仓库向量/ })).toBeInTheDocument();
  });

  it('triggers incremental vector indexing across views when configured and shows completion feedback', async () => {
    useAppStore.setState({
      currentView: 'subscription',
      embeddingConfigs: [
        {
          id: 'embed-1',
          name: 'OpenAI',
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: 'text-embedding-3-small',
          dimensions: 1536,
          isActive: true,
        },
      ],
      activeEmbeddingConfig: 'embed-1',
      vectorSearchConfig: {
        enabled: true,
        embeddingConfigId: 'embed-1',
        workerUrl: 'https://vector.example.workers.dev',
        authToken: 'worker-secret',
        indexMode: 'readme',
        readmeMaxChars: 6000,
        batchSize: 16,
        embedConcurrency: 2,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      },
    });

    const startIndexSpy = vi
      .spyOn(vectorIndexingJobController, 'startIndex')
      .mockImplementation(async () => {
        useAppStore.setState({
          vectorIndexingState: {
            isIndexing: false,
            phase: null,
            phaseDone: 3,
            phaseTotal: 3,
            result: { indexed: 3, skipped: 1, errors: 0 },
          },
        });
      });

    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'incremental' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(startIndexSpy).toHaveBeenCalledTimes(1);
    });
    expect(startIndexSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        incremental: true,
        draft: expect.objectContaining({
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: 'text-embedding-3-small',
          dimensions: 1536,
          workerUrl: 'https://vector.example.workers.dev',
          authToken: 'worker-secret',
          indexMode: 'readme',
          readmeMaxChars: 6000,
          batchSize: 16,
          embedConcurrency: 2,
        }),
      }),
    );

    // Stays on current view instead of forcing navigation away from Discovery
    expect(useAppStore.getState().currentView).toBe('subscription');

    await waitFor(() => {
      expect(
        screen.getByText('Incremental indexing complete: indexed 3 repositories'),
      ).toBeInTheDocument();
    });
  });

  it('shows warning toast with one-click jump to Vector Search settings when disabled or unconfigured', async () => {
    const startIndexSpy = vi.spyOn(vectorIndexingJobController, 'startIndex');
    const navEvents: NavigateSettingsTabEventDetail[] = [];
    const onNavEvent = (event: Event) => {
      navEvents.push((event as CustomEvent<NavigateSettingsTabEventDetail>).detail);
    };
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNavEvent);

    try {
      render(
        <DialogProvider>
          <GlobalCommandPalette />
        </DialogProvider>,
      );

      // 1. Disabled state
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'incremental' } });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      expect(startIndexSpy).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          'Vector search is not enabled yet. Enable and configure it in Settings first.',
        ),
      ).toBeInTheDocument();

      const jumpButton = screen.getByRole('button', { name: 'Vector Search Settings' });
      fireEvent.click(jumpButton);

      expect(useAppStore.getState().currentView).toBe('settings');
      expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('vectorSearch');
      expect(navEvents).toEqual([{ tab: 'vectorSearch' }]);

      // 2. Enabled but incomplete config (cloudflare + external-api missing workerUrl & embedding config)
      act(() => {
        useAppStore.setState({
          currentView: 'gists',
          vectorSearchConfig: {
            ...useAppStore.getState().vectorSearchConfig,
            enabled: true,
            storageBackend: 'cloudflare',
            embeddingProvider: 'external-api',
            embeddingConfigId: '',
            workerUrl: '',
            authToken: '',
          },
        });
      });

      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'incremental' } });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      expect(startIndexSpy).not.toHaveBeenCalled();
      expect(
        await screen.findByText(
          'Vector search or embedding settings are incomplete. Please complete the configuration first.',
        ),
      ).toBeInTheDocument();
    } finally {
      window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, onNavEvent);
    }
  });

  it('prevents re-entrant vector indexing and shows a friendly notice while a job is already running', async () => {
    useAppStore.setState({
      currentView: 'repositories',
      embeddingConfigs: [
        {
          id: 'embed-1',
          name: 'Ollama',
          apiType: 'ollama',
          baseUrl: 'http://127.0.0.1:11434',
          apiKey: '',
          model: 'nomic-embed-text',
          dimensions: 768,
          isActive: true,
        },
      ],
      activeEmbeddingConfig: 'embed-1',
      vectorSearchConfig: {
        enabled: true,
        embeddingConfigId: 'embed-1',
        workerUrl: 'https://vector.example.workers.dev',
        authToken: 'worker-secret',
        indexMode: 'description',
        readmeMaxChars: 6000,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      },
      vectorIndexingState: {
        isIndexing: true,
        phase: 'embedding',
        phaseDone: 4,
        phaseTotal: 10,
        result: null,
      },
    });

    const startIndexSpy = vi.spyOn(vectorIndexingJobController, 'startIndex');

    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'incremental' } });

    const option = screen.getByRole('option', { name: /Incremental index repository vectors/i });
    expect(option).toHaveTextContent('Indexing');

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(startIndexSpy).not.toHaveBeenCalled();
    expect(
      await screen.findByText(
        'A vector indexing job is already running. Please wait for it to finish.',
      ),
    ).toBeInTheDocument();
  });

  it('catches startIndex rejection without unhandled rejection and shows error toast with settings shortcut', async () => {
    useAppStore.setState({
      currentView: 'subscription',
      embeddingConfigs: [
        {
          id: 'embed-1',
          name: 'OpenAI',
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: 'text-embedding-3-small',
          dimensions: 1536,
          isActive: true,
        },
      ],
      activeEmbeddingConfig: 'embed-1',
      vectorSearchConfig: {
        enabled: true,
        embeddingConfigId: 'embed-1',
        workerUrl: 'https://vector.example.workers.dev',
        authToken: 'worker-secret',
        indexMode: 'readme',
        readmeMaxChars: 6000,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      },
    });

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    const startIndexSpy = vi
      .spyOn(vectorIndexingJobController, 'startIndex')
      .mockRejectedValueOnce(new Error('Embedding client init failed'))
      .mockRejectedValueOnce(new Error(''));

    try {
      render(
        <DialogProvider>
          <GlobalCommandPalette />
        </DialogProvider>,
      );

      // 1. Rejection with error message
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'incremental' } });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      expect(
        await screen.findByText('Incremental vector indexing failed: Embedding client init failed'),
      ).toBeInTheDocument();

      const settingsButtons = screen.getAllByRole('button', { name: 'Vector Search Settings' });
      expect(settingsButtons.length).toBeGreaterThanOrEqual(1);
      fireEvent.click(settingsButtons[settingsButtons.length - 1]);
      expect(useAppStore.getState().currentView).toBe('settings');
      expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('vectorSearch');

      // 2. Rejection without message falls back to generic failure copy
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'incremental' } });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      expect(
        await screen.findByText(
          'Incremental vector indexing failed. Check your vector search settings.',
        ),
      ).toBeInTheDocument();

      expect(startIndexSpy).toHaveBeenCalledTimes(2);
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('suppresses failure toast when startIndex rejects after switching accounts', async () => {
    useAppStore.setState({
      currentView: 'subscription',
      embeddingConfigs: [
        {
          id: 'embed-1',
          name: 'OpenAI',
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test',
          model: 'text-embedding-3-small',
          dimensions: 1536,
          isActive: true,
        },
      ],
      activeEmbeddingConfig: 'embed-1',
      vectorSearchConfig: {
        enabled: true,
        embeddingConfigId: 'embed-1',
        workerUrl: 'https://vector.example.workers.dev',
        authToken: 'worker-secret',
        indexMode: 'readme',
        readmeMaxChars: 6000,
        searchThreshold: 0.35,
        searchTopK: 30,
        enableHyDE: true,
        enableReranking: true,
      },
    });

    const unhandledRejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);

    let rejectStartIndex: ((reason?: unknown) => void) | undefined;
    vi.spyOn(vectorIndexingJobController, 'startIndex').mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectStartIndex = reject;
        }),
    );

    try {
      render(
        <DialogProvider>
          <GlobalCommandPalette />
        </DialogProvider>,
      );

      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.change(screen.getByRole('combobox'), { target: { value: 'incremental' } });
      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      expect(
        await screen.findByText('Started incremental repository vector indexing'),
      ).toBeInTheDocument();

      // Switch to a different account before the in-flight promise rejects
      act(() => {
        useAppStore.setState({
          user: {
            id: 2,
            login: 'hubot',
            avatar_url: '',
            name: 'Hubot',
            email: 'hubot@example.com',
          },
        });
      });

      await act(async () => {
        rejectStartIndex?.(new Error('Stale account failure'));
        await Promise.resolve();
      });

      expect(
        screen.queryByText('Incremental vector indexing failed: Stale account failure'),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(
          'Incremental vector indexing failed. Check your vector search settings.',
        ),
      ).not.toBeInTheDocument();
      expect(unhandledRejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('copies Gist code body directly via Cmd/Ctrl+C and copies repo URL via inline button while preserving text selection copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    useAppStore.setState({
      repositories: [
        {
          id: 9001,
          name: 'quick-copy-repo',
          full_name: 'demo/quick-copy-repo',
          description: 'Quick copy test repository',
          html_url: 'https://github.com/demo/quick-copy-repo',
          stargazers_count: 42,
          forks_count: 3,
          forks: 3,
          language: 'TypeScript',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          pushed_at: '2026-01-03T00:00:00Z',
          owner: { login: 'demo', avatar_url: '' },
          topics: [],
        },
      ],
      gists: [
        {
          id: 'gist-copy-1',
          description: 'Debounce helper snippet',
          html_url: 'https://gist.github.com/demo/gist-copy-1',
          public: true,
          comments: 0,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          files: {
            'debounce.ts': {
              filename: 'debounce.ts',
              type: 'application/typescript',
              language: 'TypeScript',
              raw_url: 'https://gist.githubusercontent.com/demo/debounce.ts',
              size: 48,
              content: 'export const debounce = (fn: () => void) => fn();',
            },
          },
          owner: { login: 'demo', avatar_url: '' },
        },
      ],
    });

    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const combobox = screen.getByRole('combobox');

    // Search for the Gist and press Ctrl+C with no text selection
    fireEvent.change(combobox, { target: { value: 'debounce' } });
    await screen.findByText('Debounce helper snippet');

    fireEvent.keyDown(combobox, { key: 'c', ctrlKey: true });
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('export const debounce = (fn: () => void) => fn();');
    });

    // Re-open, search for repo, and click inline copy button
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const combobox2 = screen.getByRole('combobox');
    fireEvent.change(combobox2, { target: { value: 'quick-copy-repo' } });
    await screen.findByText('demo/quick-copy-repo');

    const copyBtn = screen.getByRole('button', { name: /Copy URL/i });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('https://github.com/demo/quick-copy-repo');
    });
  });

  it('finds Refresh Releases via both Chinese and English keywords and navigates + enqueues refresh-releases from any view', async () => {
    useAppStore.setState({
      currentView: 'gists',
      releaseIsRefreshing: false,
      user: {
        id: 77,
        login: 'tester',
        name: 'Tester',
        avatar_url: '',
        email: '',
      },
    });

    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    // Search with Chinese keyword
    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const combobox = screen.getByRole('combobox');
    fireEvent.change(combobox, { target: { value: '刷新 Release' } });
    expect(await screen.findByText(/Refresh Releases|刷新 Release/)).toBeInTheDocument();

    // Search with English keyword and execute
    fireEvent.change(combobox, { target: { value: 'refresh release' } });
    const option = await screen.findByText(/Refresh Releases|刷新 Release/);
    fireEvent.click(option);

    await waitFor(() => {
      expect(useAppStore.getState().currentView).toBe('releases');
      expect(peekPendingCommandAction()?.action).toBe('refresh-releases');
    });
  });

  it('shows info feedback and navigates to releases without duplicating refresh when releaseIsRefreshing is already true', async () => {
    useAppStore.setState({
      currentView: 'repositories',
      releaseIsRefreshing: true,
      user: {
        id: 77,
        login: 'tester',
        name: 'Tester',
        avatar_url: '',
        email: '',
      },
    });

    render(
      <DialogProvider>
        <GlobalCommandPalette />
      </DialogProvider>,
    );

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    const combobox = screen.getByRole('combobox');
    fireEvent.change(combobox, { target: { value: 'refresh release' } });
    const option = await screen.findByText(/Refresh Releases|刷新 Release/);
    fireEvent.click(option);

    await waitFor(() => {
      expect(useAppStore.getState().currentView).toBe('releases');
      expect(peekPendingCommandAction()).toBeNull();
      expect(
        screen.getByText(/Releases are already refreshing|Release 正在刷新中/),
      ).toBeInTheDocument();
    });
  });
});
