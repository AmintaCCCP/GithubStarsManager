import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
import { GistView } from './GistView';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { useAppStore } from '../store/useAppStore';
import type { Gist, GistCategoryId, GistSearchFilters } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  getGistForAnalysis: vi.fn(),
  getGistContentPreview: vi.fn().mockReturnValue('preview'),
  analyzeGist: vi.fn(),
  searchGistsWithReranking: vi.fn(),
}));

const editorMocks = vi.hoisted(() => ({
  lastProps: null as {
    isOpen?: boolean;
    initialFolderId?: string | null;
    defaultStorageScope?: string;
  } | null,
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: dialogMocks.toast,
    confirm: dialogMocks.confirm,
  }),
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: vi.fn(),
}));

vi.mock('../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getAllGists: vi.fn().mockResolvedValue([]),
    getAllStarredGists: vi.fn().mockResolvedValue([]),
    getGistForAnalysis: dialogMocks.getGistForAnalysis,
    getGistContentPreview: dialogMocks.getGistContentPreview,
  }),
}));

vi.mock('../services/aiService', () => ({
  AIService: class {
    analyzeGist = dialogMocks.analyzeGist;
    searchGistsWithReranking = dialogMocks.searchGistsWithReranking;
  },
}));

vi.mock('./GistCard', () => ({
  GistCard: ({ gist }: { gist: Gist }) => (
    <div data-testid={`gist-card-${gist.id}`}>{gist.description}</div>
  ),
}));

vi.mock('./GistDetailModal', () => ({
  GistDetailModal: () => null,
}));

vi.mock('./GistEditorModal', () => ({
  GistEditorModal: (props: {
    isOpen: boolean;
    initialFolderId?: string | null;
    defaultStorageScope?: string;
  }) => {
    editorMocks.lastProps = props;
    return props.isOpen ? <div data-testid="gist-editor-modal">Gist editor open</div> : null;
  },
}));

const sampleGist: Gist = {
  id: 'gist-1',
  description: 'Sample gist',
  public: true,
  html_url: 'https://gist.github.com/tamina/gist-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: {
    login: 'tamina',
    avatar_url: 'https://github.com/tamina.png',
  },
  files: {
    'index.ts': {
      filename: 'index.ts',
      type: 'text/plain',
      language: 'TypeScript',
      size: 20,
      content: 'export const ok = true;',
    },
  },
};

const createStoreState = () => {
  const filters: GistSearchFilters = {
    query: '',
    sortBy: 'updated',
    sortOrder: 'desc',
    isAnalyzed: undefined,
  };
  return {
    user: {
      id: 1,
      login: 'tamina',
      name: 'Tamina',
      avatar_url: 'https://github.com/tamina.png',
      email: null,
    },
    githubToken: 'token',
    gists: [sampleGist],
    starredGists: [] as Gist[],
    gistSearchFilters: filters,
    gistSearchResults: [sampleGist],
    selectedGistCategory: 'all' as GistCategoryId,
    aiConfigs: [],
    activeAIConfig: null,
    language: 'zh' as const,
    analyzingGistIds: new Set<string>(),
    setGists: vi.fn(),
    setStarredGists: vi.fn(),
    updateGist: vi.fn(),
    deleteGist: vi.fn(),
    setGistSearchFilters: vi.fn(),
    setGistSearchResults: vi.fn(),
    setSelectedGistCategory: vi.fn(),
    setAnalyzingGist: vi.fn(),
  };
};

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);

describe('GistView sort dropdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof storeState }).getState = () =>
      storeState;
  });

  it('renders a left-aligned, unified sort dropdown trigger inside the gist toolbar', () => {
    render(<GistView />);

    const trigger = screen.getByRole('button', { name: '按更新时间, Gist 排序方式' });
    expectLabelInAccessibleName(trigger, '按更新时间');
    expect(trigger).toHaveClass(
      'h-control',
      'w-40',
      'justify-between!',
      'text-left!',
      'rounded-md',
      'border',
      'border-default',
      'bg-sunken',
      'hover:border-alpha-strong',
      'font-medium',
    );
    expect(trigger.closest('.app-page-toolbar')).not.toBeNull();

    const label = trigger.querySelector('span');
    expect(label).not.toBeNull();
    expect(label).toHaveTextContent('按更新时间');
    expect(label).toHaveClass('text-left');
    expect(trigger.querySelector('svg')).toHaveClass('text-tertiary');
  });

  it('highlights the active option and updates sortBy when selecting another sort option', async () => {
    const user = userEvent.setup();
    render(<GistView />);

    const trigger = screen.getByRole('button', { name: '按更新时间, Gist 排序方式' });
    await user.click(trigger);

    const activeItem = await screen.findByRole('menuitemradio', { name: '按更新时间' });
    expect(activeItem).toHaveAttribute('aria-checked', 'true');
    expect(activeItem).toHaveClass('bg-fill-selected', 'text-foreground', 'font-medium');

    const nameItem = screen.getByRole('menuitemradio', { name: '按名称' });
    expect(nameItem).toHaveAttribute('aria-checked', 'false');
    await user.click(nameItem);

    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ sortBy: 'name' });
  });

  it('displays clickable Sync Gists and Create New Gist buttons when there are zero gists and no active filters', async () => {
    const user = userEvent.setup();
    storeState.gists = [];
    storeState.starredGists = [];
    storeState.gistSearchResults = [];

    render(<GistView />);

    const syncButton = screen.getByRole('button', { name: '同步 Gist' });
    const createButton = screen.getByRole('button', { name: '新建 Gist' });

    expect(syncButton).toBeInTheDocument();
    expect(createButton).toBeInTheDocument();

    await user.click(createButton);
    expect(screen.getByTestId('gist-editor-modal')).toBeInTheDocument();
  });

  it('shows Clear all filters instead of first-run sync actions when filters hide all gists', async () => {
    const user = userEvent.setup();
    storeState.gistSearchFilters = {
      ...storeState.gistSearchFilters,
      query: 'nonexistent',
    };
    storeState.gistSearchResults = [];

    render(<GistView />);

    expect(screen.queryByRole('button', { name: '同步 Gist' })).not.toBeInTheDocument();
    const clearButton = screen.getByRole('button', { name: '清除全部筛选' });
    await user.click(clearButton);
    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({
      query: '',
      isAnalyzed: undefined,
    });
  });

  it('opens and closes the Gist scope help popover via keyboard and close button without group-hover', async () => {
    const user = userEvent.setup();
    const { container } = render(<GistView />);

    expect(container.querySelector('.gist-access-help-popover')).not.toBeInTheDocument();

    const helpButton = screen.getByRole('button', { name: '访问 Gist 需要 gist 权限' });
    helpButton.focus();
    expect(helpButton).toHaveFocus();

    await user.keyboard('{Enter}');
    expect(await screen.findByText(/若私有 gist 未拉取到/)).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByText(/若私有 gist 未拉取到/)).not.toBeInTheDocument();

    await user.keyboard(' ');
    expect(await screen.findByText(/若私有 gist 未拉取到/)).toBeInTheDocument();

    const closeButton = screen.getByRole('button', { name: '关闭' });
    await user.click(closeButton);
    expect(screen.queryByText(/若私有 gist 未拉取到/)).not.toBeInTheDocument();
  });

  it('supports / and Escape search shortcuts (leaving Ctrl+K for command palette)', () => {
    render(<GistView />);

    const input = screen.getByRole('textbox') as HTMLInputElement;

    fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'snippet' } });
    expect(input.value).toBe('snippet');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).not.toBe(input);

    fireEvent.keyDown(document, { key: '/' });
    expect(document.activeElement).toBe(input);
  });

  it('renders inline progress bar, percentage, keep-tab-open hint, and Stop button while batch AI analysis is running', async () => {
    const user = userEvent.setup();
    const secondGist: Gist = { ...sampleGist, id: 'gist-2', description: 'Second gist' };
    storeState.language = 'en' as unknown as 'zh';
    storeState.gists = [sampleGist, secondGist];
    storeState.gistSearchResults = [sampleGist, secondGist];
    storeState.aiConfigs = [
      {
        id: 'ai-1',
        name: 'OpenAI',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
    ] as unknown as never[];
    storeState.activeAIConfig = 'ai-1' as unknown as null;

    dialogMocks.confirm.mockResolvedValue(true);
    dialogMocks.getGistForAnalysis.mockImplementation(
      async (_id: string, existing: Gist) => existing,
    );
    dialogMocks.analyzeGist.mockResolvedValueOnce('Summary 1').mockImplementationOnce(
      (_detail: Gist, _preview: string, signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    render(<GistView />);

    const analyzeButton = screen.getByRole('button', { name: 'AI analyze' });
    await user.click(analyzeButton);

    expect(await screen.findByText('1/2 · 50%')).toBeInTheDocument();
    expect(
      screen.getByText('Runs in foreground — keep this tab open and awake'),
    ).toBeInTheDocument();
    const progressBar = screen.getByRole('progressbar');
    expect(progressBar).toHaveAttribute('aria-valuenow', '1');
    expect(progressBar).toHaveAttribute('aria-valuemax', '2');
    expect(analyzeButton).toBeDisabled();

    const stopButton = screen.getByRole('button', { name: 'Stop' });
    await user.click(stopButton);

    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(dialogMocks.toast).toHaveBeenCalledWith(
      'AI analysis stopped: 1 succeeded, 0 failed, 1 remaining',
      'warning',
    );
  });

  it('stops spinning the AI analyze icon and shows paused status when batch AI analysis is paused', async () => {
    const user = userEvent.setup();
    const secondGist: Gist = { ...sampleGist, id: 'gist-2', description: 'Second gist' };
    storeState.language = 'en' as unknown as 'zh';
    storeState.gists = [sampleGist, secondGist];
    storeState.gistSearchResults = [sampleGist, secondGist];
    storeState.aiConfigs = [
      {
        id: 'ai-1',
        name: 'OpenAI',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
    ] as unknown as never[];
    storeState.activeAIConfig = 'ai-1' as unknown as null;

    dialogMocks.confirm.mockResolvedValue(true);
    dialogMocks.getGistForAnalysis.mockImplementation(
      async (_id: string, existing: Gist) => existing,
    );
    dialogMocks.analyzeGist.mockResolvedValueOnce('Summary 1').mockImplementationOnce(
      (_detail: Gist, _preview: string, signal?: AbortSignal) =>
        new Promise<string>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    render(<GistView />);

    const analyzeButton = screen.getByRole('button', { name: 'AI analyze' });
    await user.click(analyzeButton);
    expect(await screen.findByText('1/2 · 50%')).toBeInTheDocument();
    expect(analyzeButton.querySelector('.animate-spin')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Pause' }));

    expect(analyzeButton.querySelector('.animate-spin')).toBeNull();
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.queryByText(/Runs in foreground/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('renders gist-count once in the page header and places search-applied in header meta', () => {
    const { container, rerender } = render(<GistView />);

    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    expect(screen.getAllByText('1 个 Gist')).toHaveLength(1);
    expect(header).toHaveTextContent('1 个 Gist');

    const sidebarFoot = container.querySelector('.context-sidebar-foot');
    expect(sidebarFoot).not.toBeNull();
    expect(sidebarFoot).not.toHaveTextContent('1 个 Gist');
    expect(sidebarFoot).toHaveTextContent('0 个已分析');

    storeState.gistSearchFilters = {
      ...storeState.gistSearchFilters,
      query: 'nonexistent',
    };
    storeState.gistSearchResults = [];
    rerender(<GistView />);

    expect(screen.getAllByText('0 个 Gist')).toHaveLength(1);
    expect(header).toHaveTextContent('0 个 Gist');
    expect(header).toHaveTextContent('已应用搜索');
  });

  it('uses uppercase Gist consistently across zh sidebar scope, analysis status, and search placeholder', () => {
    render(<GistView />);

    expect(screen.getAllByRole('button', { name: /全部 Gist/ })).toHaveLength(2);
    expect(screen.getByRole('button', { name: /星标 Gist/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /我的 Gist/ })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('搜索 Gist、文件名、摘要…')).toBeInTheDocument();
  });
});

describe('SelectTrigger alignment', () => {
  it('applies left alignment classes so Radix Select buttons do not inherit UA centered text', () => {
    render(
      <Select defaultValue="updated">
        <SelectTrigger aria-label="Sort">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="updated">Updated</SelectItem>
        </SelectContent>
      </Select>,
    );

    const trigger = screen.getByRole('combobox', { name: 'Sort' });
    expect(trigger).toHaveClass('justify-between', 'text-left', '[&>span]:text-left');
  });
});

describe('GistView loading skeletons and sync guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorMocks.lastProps = null;
    storeState = createStoreState();
    storeState.language = 'en' as unknown as 'zh';
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
  });

  it('renders TimelineCardSkeletonList instead of empty state while refreshing empty gist list', async () => {
    const user = userEvent.setup();
    storeState.gists = [];
    storeState.gistSearchResults = [];

    let resolveGists!: (value: Gist[]) => void;
    const githubApiFactory = await import('../services/githubApiFactory');
    const spy = vi.spyOn(githubApiFactory, 'createGitHubApiService').mockReturnValue({
      getAllGists: vi.fn(
        () =>
          new Promise<Gist[]>((resolve) => {
            resolveGists = resolve;
          }),
      ),
      getAllStarredGists: vi.fn().mockResolvedValue([]),
      getGistForAnalysis: dialogMocks.getGistForAnalysis,
      getGistContentPreview: dialogMocks.getGistContentPreview,
    } as unknown as ReturnType<typeof githubApiFactory.createGitHubApiService>);

    const { container } = render(<GistView />);

    expect(
      screen.getByText('No gists yet. Sync to fetch data, or create a new gist.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Sync Gists' }));

    expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).not.toBeNull();
    expect(
      screen.queryByText('No gists yet. Sync to fetch data, or create a new gist.'),
    ).not.toBeInTheDocument();

    resolveGists([]);
    await screen.findByText('No gists yet. Sync to fetch data, or create a new gist.');
    expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).toBeNull();
    spy.mockRestore();
  });

  it('keeps cached gists visible during background refresh', async () => {
    const user = userEvent.setup();
    let resolveGists!: (value: Gist[]) => void;
    const githubApiFactory = await import('../services/githubApiFactory');
    const spy = vi.spyOn(githubApiFactory, 'createGitHubApiService').mockReturnValue({
      getAllGists: vi.fn(
        () =>
          new Promise<Gist[]>((resolve) => {
            resolveGists = resolve;
          }),
      ),
      getAllStarredGists: vi.fn().mockResolvedValue([]),
      getGistForAnalysis: dialogMocks.getGistForAnalysis,
      getGistContentPreview: dialogMocks.getGistContentPreview,
    } as unknown as ReturnType<typeof githubApiFactory.createGitHubApiService>);

    const { container } = render(<GistView />);

    await user.click(screen.getByRole('button', { name: 'Sync' }));

    expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).toBeNull();
    expect(container.querySelector('.app-gist-list')).not.toBeNull();

    resolveGists([sampleGist]);
    await screen.findByTestId('gist-card-gist-1');
    spy.mockRestore();
  });

  it('renders a single compact sidebar title without redundant app-side-eyebrow', () => {
    const { container } = render(<GistView />);

    const sidebarHead = container.querySelector(
      '[data-context-sidebar="gists"] .context-sidebar-head',
    );
    expect(sidebarHead).not.toBeNull();
    expect(sidebarHead).toHaveClass('min-h-[44px]!', 'px-4!', 'pt-3!', 'pb-1.5!');
    expect(sidebarHead?.querySelector('.app-side-eyebrow')).toBeNull();

    const heading = sidebarHead?.querySelector('h2.app-side-title');
    expect(heading).toHaveTextContent('Gist library');
    expect(
      sidebarHead?.querySelector('button[aria-label="Gist access requires the gist scope"]'),
    ).not.toBeNull();
  });

  it('debounces gist text search by 300ms, respects IME composition, and submits immediately on Enter', () => {
    vi.useFakeTimers();
    try {
      render(<GistView />);
      const input = screen.getByRole('textbox') as HTMLInputElement;

      // IME composition pauses debounced filtering
      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: 'zhongwen' } });
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(storeState.setGistSearchFilters).not.toHaveBeenCalled();

      // Ending composition arms 300ms debounce
      fireEvent.compositionEnd(input);
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(storeState.setGistSearchFilters).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: 'zhongwen' });

      storeState.setGistSearchFilters.mockClear();

      // Pressing Enter submits immediately without waiting 300ms
      fireEvent.change(input, { target: { value: 'docker' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: 'docker' });

      storeState.setGistSearchFilters.mockClear();

      // Clearing input resets query immediately
      fireEvent.change(input, { target: { value: '' } });
      expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: '' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('wraps unconfigured Gist AI Search with AISetupPopover and indicator dot even on empty query', async () => {
    const user = userEvent.setup();
    storeState.aiConfigs = [];
    storeState.activeAIConfig = null;

    render(<GistView />);

    const aiSearchButton = screen.getByRole('button', { name: 'AI search' });
    expect(aiSearchButton).not.toBeDisabled();
    expect(aiSearchButton.querySelector('[data-testid="ai-setup-indicator"]')).not.toBeNull();

    await user.click(aiSearchButton);
    expect(await screen.findByText('AI provider not configured')).toBeInTheDocument();
  });

  it('exposes aria-expanded/aria-controls without w-full on collapsible sidebar headers and keeps tag pin buttons keyboard-visible', async () => {
    const user = userEvent.setup();
    storeState.language = 'zh';
    const taggedGist: Gist = {
      ...sampleGist,
      id: 'gist-tagged',
      description: 'Utility helpers #utils #snippet',
    };
    storeState.gists = [taggedGist];
    storeState.gistSearchResults = [taggedGist];

    const { container } = render(<GistView />);

    const tagsHeader = screen.getByRole('button', { name: '标签' });
    expect(tagsHeader).toHaveAttribute('aria-expanded', 'true');
    expect(tagsHeader).toHaveAttribute('aria-controls', 'gist-sidebar-tags-list');
    expect(tagsHeader).not.toHaveClass('w-full');
    expect(tagsHeader).toHaveClass('focus-visible:ring-2');
    expect(container.querySelector('#gist-sidebar-tags-list')).not.toBeNull();

    await user.click(tagsHeader);
    expect(tagsHeader).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('#gist-sidebar-tags-list')).toBeNull();

    await user.click(tagsHeader);
    expect(tagsHeader).toHaveAttribute('aria-expanded', 'true');

    const languagesHeader = screen.getByRole('button', { name: '编程语言' });
    expect(languagesHeader).toHaveAttribute('aria-expanded', 'true');
    expect(languagesHeader).toHaveAttribute('aria-controls', 'gist-sidebar-languages-list');
    expect(languagesHeader).not.toHaveClass('w-full');
    expect(languagesHeader).toHaveClass('focus-visible:ring-2');

    await user.click(languagesHeader);
    expect(languagesHeader).toHaveAttribute('aria-expanded', 'false');

    const pinButtons = screen.getAllByRole('button', { name: '置顶标签' });
    expect(pinButtons.length).toBeGreaterThanOrEqual(2);
    for (const pinButton of pinButtons) {
      expect(pinButton).toHaveClass(
        'group-focus-within/tag:opacity-100',
        'focus-visible:opacity-100',
        'focus-visible:ring-2',
      );
    }

    await user.click(pinButtons[0]);
    expect(screen.getByRole('button', { name: '取消置顶' })).toBeInTheDocument();
  });

  it('switches AI search button inline to Cancel search while pending and aborts cleanly on click or category switch', async () => {
    const user = userEvent.setup();
    storeState.aiConfigs = [
      {
        id: 'ai-1',
        name: 'OpenAI',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
    ] as unknown as never[];
    storeState.activeAIConfig = 'ai-1' as unknown as null;

    let capturedSignal: AbortSignal | undefined;
    let resolveRerank!: (value: Gist[]) => void;
    dialogMocks.searchGistsWithReranking.mockImplementation(
      (_gists: Gist[], _query: string, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise<Gist[]>((resolve, reject) => {
          resolveRerank = resolve;
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      },
    );

    render(<GistView />);

    const input = screen.getByRole('textbox');
    await user.type(input, 'typescript');

    const aiSearchButton = screen.getByRole('button', { name: 'AI search' });
    await user.click(aiSearchButton);

    const cancelButton = await screen.findByRole('button', { name: 'Cancel search' });
    expect(cancelButton).not.toBeDisabled();
    expect(capturedSignal?.aborted).toBe(false);

    await user.click(cancelButton);
    expect(capturedSignal?.aborted).toBe(true);
    expect(await screen.findByRole('button', { name: 'AI search' })).toBeInTheDocument();
    expect(dialogMocks.toast).not.toHaveBeenCalled();

    // Start a second AI search and switch category while in-flight
    let secondSignal: AbortSignal | undefined;
    dialogMocks.searchGistsWithReranking.mockImplementationOnce(
      (_gists: Gist[], _query: string, signal?: AbortSignal) => {
        secondSignal = signal;
        return new Promise<Gist[]>((resolve) => {
          resolveRerank = resolve;
        });
      },
    );

    await user.click(screen.getByRole('button', { name: 'AI search' }));
    await screen.findByRole('button', { name: 'Cancel search' });
    expect(secondSignal?.aborted).toBe(false);

    await user.click(screen.getByRole('button', { name: /My gists/ }));
    expect(secondSignal?.aborted).toBe(true);
    expect(storeState.setSelectedGistCategory).toHaveBeenCalledWith('mine');

    // Late resolution from the cancelled request must not activate AI search badge
    await act(async () => {
      resolveRerank([sampleGist]);
      await Promise.resolve();
    });
    expect(screen.queryByText('AI search applied')).not.toBeInTheDocument();
    expect(dialogMocks.toast).not.toHaveBeenCalled();
  });

  it('renders local snippets scope and nested folder tree and filters snippets recursively by folder', async () => {
    const user = userEvent.setup();
    const localSnippet: Gist = {
      ...sampleGist,
      id: 'local-snippet-1',
      description: 'Local K8s Rollout',
      html_url: '',
      storageScope: 'local',
      folderId: 'f-k8s',
    };
    const nextState = {
      ...createStoreState(),
      localSnippets: [localSnippet],
      gistSearchResults: [sampleGist, localSnippet],
      gistFolders: [
        {
          id: 'f-ops',
          name: 'DevOps',
          parentId: null,
          sortOrder: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'f-k8s',
          name: 'Kubernetes',
          parentId: 'f-ops',
          sortOrder: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      snippetFolderMap: {
        'local-snippet-1': 'f-k8s',
      },
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof nextState) => unknown) =>
      selector ? selector(nextState) : nextState) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof nextState }).getState = () => nextState;

    render(<GistView />);

    // Both remote and local snippets appear under "all"
    expect(screen.getByTestId('gist-card-gist-1')).toBeInTheDocument();
    expect(screen.getByTestId('gist-card-local-snippet-1')).toBeInTheDocument();

    // Folder tree renders parent and nested child
    expect(screen.getByRole('button', { name: /DevOps/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Kubernetes/ })).toBeInTheDocument();

    // Clicking parent folder filters recursively to include child folder snippet
    await user.click(screen.getByRole('button', { name: /DevOps/ }));
    expect(nextState.setGistSearchResults).toHaveBeenLastCalledWith([localSnippet]);
  });

  it('shows local snippet creation as primary CTA and Configure GitHub Token as secondary when unauthenticated', () => {
    const offlineState = {
      ...createStoreState(),
      githubToken: null,
      gists: [],
      starredGists: [],
      localSnippets: [],
      gistSearchResults: [],
      selectedGistCategory: 'all' as const,
      language: 'zh' as const,
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof offlineState) => unknown) =>
      selector ? selector(offlineState) : offlineState) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof offlineState }).getState = () =>
      offlineState;

    render(<GistView />);

    expect(screen.getByRole('button', { name: '新建本地片段' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '配置 GitHub Token' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '同步 Gist' })).not.toBeInTheDocument();
  });

  it('hides cloud sync and token buttons on empty local snippets category even when authenticated', () => {
    const localEmptyState = {
      ...createStoreState(),
      githubToken: 'ghp_test',
      gists: [],
      starredGists: [],
      localSnippets: [],
      gistSearchResults: [],
      selectedGistCategory: 'local' as const,
      language: 'zh' as const,
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof localEmptyState) => unknown) =>
      selector ? selector(localEmptyState) : localEmptyState) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof localEmptyState }).getState = () =>
      localEmptyState;

    render(<GistView />);

    expect(screen.getByRole('button', { name: '新建本地片段' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '同步 Gist' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '配置 GitHub Token' })).not.toBeInTheDocument();
  });

  it('renders empty-folder creation CTA when selecting an empty named folder and returns to all folders on secondary click', async () => {
    const user = userEvent.setup();
    const folderState = {
      ...createStoreState(),
      githubToken: null,
      gists: [],
      starredGists: [],
      localSnippets: [],
      gistSearchResults: [],
      selectedGistCategory: 'local' as const,
      language: 'zh' as const,
      gistFolders: [
        {
          id: 'f-shell',
          name: 'Shell 脚本',
          parentId: null,
          sortOrder: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof folderState) => unknown) =>
      selector ? selector(folderState) : folderState) as unknown as typeof useAppStore);
    (mockUseAppStore as unknown as { getState: () => typeof folderState }).getState = () =>
      folderState;

    render(<GistView />);

    await user.click(screen.getByRole('button', { name: /Shell 脚本/ }));

    expect(screen.getByText('文件夹「Shell 脚本」暂无代码片段')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '在此文件夹新建片段' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回全部目录' })).toBeInTheDocument();
    expect(screen.queryByText('没有符合当前筛选条件的 Gist。')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '在此文件夹新建片段' }));
    expect(screen.getByTestId('gist-editor-modal')).toBeInTheDocument();
    expect(editorMocks.lastProps).toMatchObject({
      isOpen: true,
      initialFolderId: 'f-shell',
      defaultStorageScope: 'local',
    });

    await user.click(screen.getByRole('button', { name: '返回全部目录' }));
    expect(screen.getByRole('button', { name: '新建本地片段' })).toBeInTheDocument();
  });
});
