import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TooltipProvider } from './ui/tooltip';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryCard } from './RepositoryCard';
import { PluginPageHost } from './PluginPageHost';
import { useAppStore } from '../store/useAppStore';
import { useRepositoryDragStore } from '../store/useRepositoryDragStore';
import { pluginPageSession } from '../plugins/pluginPageSession';
import { pluginRegistry } from '../plugins/pluginRegistry';
import { DialogProvider } from '../hooks/useDialog';
import type { Category, Repository } from '../types';
import * as categoryUtils from '../utils/categoryUtils';
import { DEFAULT_REPOSITORY_CARD_ACTIONS } from '../types/repositoryCardActions';

const actionMocks = vi.hoisted(() => ({
  releaseSheet: {
    suspend: null as Promise<void> | null,
  },
  actions: {
    analyze: vi.fn(),
    findSimilar: vi.fn(),
    copyLink: vi.fn(),
    unstar: vi.fn(),
    toggleReleaseSubscription: vi.fn(),
    isSubscribed: true,
    isStarredSubscribed: true,
    isStarredSourceEnabled: true,
    activeReleaseSources: ['starred-release-subscription'] as Array<
      'starred-release-subscription' | 'watch-custom-release' | 'custom-release'
    >,
    externalReleaseSources: [] as Array<
      'starred-release-subscription' | 'watch-custom-release' | 'custom-release'
    >,
    isAnalyzing: false,
    isFindingSimilar: false,
    isLinkCopied: false,
    isUnstarring: false,
    isArchived: false,
    vectorSearchAvailable: true,
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../features/repositories/hooks/useRepositoryCardActions', () => ({
  useRepositoryCardActions: () => actionMocks.actions,
}));

vi.mock('./RepositoryEditModal', () => ({
  RepositoryEditModal: ({
    isOpen,
    onOutsideDismiss,
  }: {
    isOpen: boolean;
    onOutsideDismiss?: () => void;
  }) =>
    isOpen ? <div data-testid="repository-edit-modal" onPointerDown={onOutsideDismiss} /> : null,
}));

vi.mock('./ReadmeModal', () => ({
  ReadmeModal: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="readme-modal" /> : null,
}));

vi.mock('./RepositoryReleaseSheet', () => ({
  RepositoryReleaseSheet: ({
    isOpen,
    initialTab,
  }: {
    isOpen: boolean;
    initialTab?: 'overview' | 'releases';
  }) => {
    if (actionMocks.releaseSheet.suspend) throw actionMocks.releaseSheet.suspend;
    return isOpen ? (
      <div data-testid="repository-release-sheet" data-initial-tab={initialTab ?? 'overview'} />
    ) : null;
  },
}));

vi.mock('./PluginPageModal', () => ({
  PluginPageModal: ({ pageTitle, display }: { pageTitle: string; display?: string }) => (
    <div role="dialog" aria-label={pageTitle} data-display={display ?? 'fullscreen'} />
  ),
}));

const pluginClientMocks = vi.hoisted(() => ({
  list: vi.fn(),
  runAction: vi.fn(),
}));

vi.mock('../plugins/pluginClient', () => ({
  pluginClient: {
    isSupported: () => true,
    list: pluginClientMocks.list,
    runAction: pluginClientMocks.runAction,
  },
}));

const repository: Repository = {
  id: 1,
  name: 'example-repository',
  full_name: 'owner/example-repository',
  description: 'Repository description',
  html_url: 'https://github.com/owner/example-repository',
  stargazers_count: 128,
  forks_count: 3,
  forks: 3,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: ['test'],
  ai_platforms: ['web', 'cli'],
};

const storeState = {
  releaseSubscriptions: new Set<number>([1]),
  analyzingRepositoryIds: new Set<number>(),
  toggleReleaseSubscription: vi.fn(),
  githubToken: null,
  activeAIConfig: null as string | null,
  setAnalyzingRepository: vi.fn(),
  language: 'zh' as const,
  // 卡片可见字段（开发守则 §14）：默认全开，单个用例里按需改
  repositoryCardFields: {
    description: true,
    tags: true,
    language: true,
    stars: true,
    license: true,
    lastUpdated: true,
  },
  repositoryCardActions: DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item })),
  pluginCustomIcons: {} as Record<string, string>,
  updateRepository: vi.fn(),
  deleteRepository: vi.fn(),
  vectorSearchConfig: {
    enabled: true,
    workerUrl: 'https://worker.example.com',
    authToken: 'token',
    embeddingConfigId: 'embedding',
    indexMode: 'readme' as const,
    readmeMaxChars: 6000,
  },
  vectorSearchStatus: { connected: true, vectorCount: 1, dimensions: 1536 },
  embeddingConfigs: [
    {
      id: 'embedding',
      name: 'Test embedding',
      apiType: 'openai-compatible' as const,
      baseUrl: 'https://example.com/v1',
      apiKey: 'test-key',
      model: 'test-model',
      dimensions: 1536,
      isActive: true,
    },
  ],
  activeEmbeddingConfig: 'embedding',
  repositories: [repository],
  enterSimilarView: vi.fn(),
  aiConfigs: [] as Array<Record<string, unknown>>,
  localWorkspace: {
    supported: false,
    initialized: false,
    isScanning: false,
    cloningRepoFullName: null as string | null,
    lastScanAt: null as number | null,
    configModalOpen: false,
    config: {
      dirs: [] as string[],
      defaultEditor: 'auto',
      customEditorCommand: '',
      defaultTerminal: 'auto',
      cloneProtocol: 'https' as const,
    },
    repoPathMap: {} as Record<
      string,
      {
        repoFullName: string;
        path: string;
        branch: string | null;
        remoteUrl: string;
        scannedAt: number;
      }
    >,
    detectedEditors: [] as Array<Record<string, unknown>>,
    detectedTerminals: [] as Array<Record<string, unknown>>,
  },
};

const mockUseAppStore = vi.mocked(useAppStore);

const renderRepositoryCard = (
  viewMode: 'list' | 'grid',
  options: {
    onAskRepository?: (repository: Repository) => void;
    selectionMode?: boolean;
    versionEvolution?: React.ComponentProps<typeof RepositoryCard>['versionEvolution'];
  } = {},
) =>
  render(
    <DialogProvider>
      <TooltipProvider>
        <RepositoryCard
          repository={repository}
          allCategories={[]}
          viewMode={viewMode}
          {...options}
        />
      </TooltipProvider>
    </DialogProvider>,
  );

const mockPluginAction = (actionId: string, title: string) => {
  storeState.repositoryCardActions = [
    { id: `plugin:com.example.dupe:${actionId}`, visible: true },
    ...DEFAULT_REPOSITORY_CARD_ACTIONS,
  ];
  pluginClientMocks.list.mockResolvedValue({
    plugins: [
      {
        directoryName: 'repo-dupe',
        manifest: {
          manifestVersion: 1,
          id: 'com.example.dupe',
          name: 'Duplicate Plugin',
          version: '1.0.0',
          apiVersion: '1',
          permissions: [],
          contributes: {
            repositoryActions: [
              {
                id: actionId,
                title,
                placement: 'repository-card',
                icon: 'file-text',
              },
            ],
          },
        },
        enabled: true,
        status: 'active',
        grantedPermissions: [],
      },
    ],
    invalidPlugins: [],
  });
};

beforeEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.clearAllMocks();
  pluginClientMocks.list.mockResolvedValue({ plugins: [], invalidPlugins: [] });
  pluginRegistry.resetForTests();
  pluginPageSession.close();
  actionMocks.releaseSheet.suspend = null;
  useRepositoryDragStore.getState().endDrag();
  storeState.releaseSubscriptions = new Set<number>([1]);
  storeState.localWorkspace = {
    ...storeState.localWorkspace,
    supported: false,
    repoPathMap: {},
  };
  storeState.repositoryCardFields = {
    description: true,
    tags: true,
    language: true,
    stars: true,
    license: true,
    lastUpdated: true,
  };
  storeState.repositoryCardActions = DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({
    ...item,
    visible: item.id !== 'findSimilar',
  }));
  storeState.pluginCustomIcons = {};
  storeState.vectorSearchConfig.enabled = true;
  Object.assign(actionMocks.actions, {
    isSubscribed: true,
    isStarredSubscribed: true,
    isStarredSourceEnabled: true,
    activeReleaseSources: ['starred-release-subscription'],
    externalReleaseSources: [],
    isAnalyzing: false,
    isFindingSimilar: false,
    isLinkCopied: false,
    isUnstarring: false,
    isArchived: false,
    vectorSearchAvailable: true,
  });
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as typeof useAppStore);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.documentElement.style.removeProperty('font-size');
  vi.useRealTimers();
  actionMocks.releaseSheet.suspend = null;
});

describe('RepositoryCard view modes', () => {
  it('follows the saved quick-action order and keeps hidden actions in the menu', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = [
      { id: 'github', visible: true },
      { id: 'ask', visible: false },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.filter(
        (item) => item.id !== 'github' && item.id !== 'ask',
      ),
    ];
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });

    const actionRow = screen.getByTestId('grid-action-row');
    expect(actionRow.firstElementChild).toHaveAttribute('aria-label', '在GitHub上查看');
    expect(screen.queryByRole('button', { name: '问答此仓库' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getByRole('menuitem', { name: '问答此仓库' })).toBeInTheDocument();
  });

  it('folds quick actions in preference order when the card is narrow', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = [
      { id: 'edit', visible: true },
      { id: 'github', visible: true },
      { id: 'analyze', visible: true },
      { id: 'ask', visible: true },
      { id: 'releases', visible: true },
      { id: 'subscribe', visible: true },
      { id: 'docs', visible: true },
    ];
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('grid-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 190 });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(
      Array.from(actionRow.children)
        .slice(0, 4)
        .map(
          (element) =>
            element.getAttribute('aria-label') ??
            element.querySelector('[aria-label]')?.getAttribute('aria-label'),
        ),
    ).toEqual(['编辑仓库信息', '在GitHub上查看', 'AI分析此仓库', '问答此仓库']);
    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent?.trim())).toEqual([
      '取消订阅 Release',
      '在 Zread 中查看',
      '复制仓库链接',
      '查找同类仓库',
      '探索活跃 Fork',
      '取消 Star',
    ]);
  });

  it('keeps list actions on the same row as edit and only folds overflow into a more-actions menu', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('list', { onAskRepository: vi.fn() });

    const lastPushed = screen.getByText(/最近提交/);
    expect(lastPushed).toBeInTheDocument();
    expect(lastPushed).not.toHaveClass('group-hover:opacity-0');
    expect(screen.getByTestId('list-action-row')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑仓库信息' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI分析此仓库' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消订阅发布' })).toBeInTheDocument();
    expect(screen.getByText('test')).toBeInTheDocument();
    expect(screen.getByText('TypeScript')).toBeInTheDocument();

    const moreActions = screen.getByRole('button', { name: '更多仓库操作' });
    await user.click(moreActions);
    expect(screen.getByRole('menuitem', { name: '查找同类仓库' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: '查找同类仓库' })).not.toBeInTheDocument(),
    );
  });

  it('only exposes similar-repository search in the menu when vector search is available', async () => {
    const originalVectorSearchAvailable = actionMocks.actions.vectorSearchAvailable;
    try {
      actionMocks.actions.vectorSearchAvailable = false;
      renderRepositoryCard('list');

      expect(screen.getByRole('button', { name: '更多仓库操作' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: '查找同类仓库' })).not.toBeInTheDocument();
      expect(screen.queryByText('查找同类')).not.toBeInTheDocument();
    } finally {
      actionMocks.actions.vectorSearchAvailable = originalVectorSearchAvailable;
    }
  });

  it('delegates the list similar-search menu action to the domain Hook', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('list');

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    await user.click(screen.getByRole('menuitem', { name: '查找同类仓库' }));

    expect(actionMocks.actions.findSimilar).toHaveBeenCalledOnce();
  });

  it('closes the list action menu from card whitespace, page whitespace, or Escape', async () => {
    const user = userEvent.setup();
    const { container } = renderRepositoryCard('list');
    const moreActions = screen.getByRole('button', { name: '更多仓库操作' });
    const card = container.firstElementChild as HTMLElement;

    await user.click(moreActions);
    expect(screen.getByRole('menuitem', { name: '查找同类仓库' })).toBeInTheDocument();
    await act(async () => {
      fireEvent.pointerDown(card);
      fireEvent.click(card);
    });
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: '查找同类仓库' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

    await user.click(moreActions);
    await act(async () => {
      fireEvent.pointerDown(document.body);
    });
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: '查找同类仓库' })).not.toBeInTheDocument(),
    );

    await user.click(moreActions);
    await act(async () => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: '查找同类仓库' })).not.toBeInTheDocument(),
    );
  });

  it('does not let the card keyboard handler intercept list menu or direct edit activation', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('list');

    const moreActions = screen.getByRole('button', { name: '更多仓库操作' });
    moreActions.focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
    expect(await screen.findByRole('menuitem', { name: '查找同类仓库' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const unsubscribe = screen.getByRole('button', { name: '取消订阅发布' });
    unsubscribe.focus();
    await user.keyboard('{Enter}');
    expect(actionMocks.actions.toggleReleaseSubscription).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

    const editAction = screen.getByRole('button', { name: '编辑仓库信息' });
    editAction.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('repository-edit-modal')).toBeInTheDocument();
  });

  it('keeps Unstar at the bottom of the grid menu and delegates it to the domain Hook', async () => {
    const user = userEvent.setup();
    storeState.aiConfigs = [
      {
        id: 'ai-1',
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test-key',
        model: 'gpt-4o-mini',
      },
    ];
    storeState.activeAIConfig = 'ai-1';
    try {
      renderRepositoryCard('grid');

      await user.click(screen.getByRole('button', { name: 'AI分析此仓库' }));
      expect(screen.queryByRole('button', { name: '取消 Star' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
      expect(screen.getAllByRole('menuitem').at(-1)).toHaveTextContent('取消 Star');
      await user.click(screen.getByRole('menuitem', { name: '取消 Star' }));

      expect(actionMocks.actions.analyze).toHaveBeenCalledOnce();
      expect(actionMocks.actions.unstar).toHaveBeenCalledOnce();
    } finally {
      storeState.aiConfigs = [];
      storeState.activeAIConfig = null;
    }
  });

  it('opens an inline AI setup popover instead of calling analyze when AI is unconfigured', async () => {
    const user = userEvent.setup();
    storeState.aiConfigs = [];
    storeState.activeAIConfig = null;
    renderRepositoryCard('grid');

    const analyzeBtn = screen.getByRole('button', { name: 'AI分析此仓库' });
    expect(analyzeBtn.querySelector('[data-testid="ai-setup-indicator"]')).toBeInTheDocument();
    await user.click(analyzeBtn);

    expect(await screen.findByText('尚未配置 AI 服务')).toBeInTheDocument();
    expect(actionMocks.actions.analyze).not.toHaveBeenCalled();
  });

  it('does not show a separator above Unstar when it is the only grid menu item', async () => {
    const user = userEvent.setup();
    actionMocks.actions.vectorSearchAvailable = false;
    renderRepositoryCard('grid');

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getAllByRole('menuitem')).toHaveLength(1);
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });

  it('shows only analyze, ask, and github inline under DEFAULT_REPOSITORY_CARD_ACTIONS', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item }));
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });

    const actionRow = screen.getByTestId('grid-action-row');
    expect(
      Array.from(actionRow.children)
        .slice(0, 3)
        .map(
          (element) =>
            element.getAttribute('aria-label') ??
            element.querySelector('[aria-label]')?.getAttribute('aria-label'),
        ),
    ).toEqual(['AI分析此仓库', '问答此仓库', '在GitHub上查看']);

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getByRole('menuitem', { name: '编辑仓库信息' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '查找同类仓库' })).toBeInTheDocument();
  });

  it('closes the grid action menu without opening README when card whitespace is clicked', async () => {
    const user = userEvent.setup();
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getByRole('menuitem', { name: '取消 Star' })).toBeInTheDocument();
    await act(async () => {
      fireEvent.pointerDown(card);
      fireEvent.click(card);
    });

    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: '取消 Star' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
  });

  it('shows the customized edit tooltip in grid mode', async () => {
    const user = userEvent.setup();
    render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{ ...repository, custom_description: 'My summary' }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    const editButton = screen.getByRole('button', { name: '已自定义，编辑仓库信息' });
    expect(editButton).toBeInTheDocument();
    expect(editButton).not.toHaveAttribute('title');
    await user.hover(editButton.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('已自定义，编辑仓库信息');
  });

  it('opens the AI analysis failure popover with retry button via click and keyboard in grid and list modes and closes with Escape', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{
              ...repository,
              analysis_failed: true,
              analysis_error: 'provider rate limit',
            }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    const failedBadge = screen.getByRole('button', { name: '查看 AI 分析错误详情' });
    expect(failedBadge).toBeInTheDocument();

    await user.hover(failedBadge);
    expect(screen.queryByText('provider rate limit')).not.toBeInTheDocument();

    failedBadge.focus();
    expect(failedBadge).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('provider rate limit')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByText('provider rate limit')).not.toBeInTheDocument();

    await user.click(failedBadge);
    expect(await screen.findByText('provider rate limit')).toBeInTheDocument();
    const retryBtn = screen.getByRole('button', { name: '重试分析' });
    await user.click(retryBtn);
    expect(actionMocks.actions.analyze).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

    // Also works in list mode
    rerender(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{
              ...repository,
              analysis_failed: true,
              analysis_error: 'provider rate limit',
            }}
            allCategories={[]}
            viewMode="list"
          />
        </TooltipProvider>
      </DialogProvider>,
    );
    await user.click(screen.getByRole('button', { name: '查看 AI 分析错误详情' }));
    expect(await screen.findByText('provider rate limit')).toBeInTheDocument();
  });

  it('falls back cleanly without crashing when analyzed_at is missing or invalid', () => {
    const { rerender } = render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{ ...repository, analysis_failed: true, analyzed_at: 'not-a-date' }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    expect(screen.getByRole('button', { name: '分析失败' })).toBeInTheDocument();

    rerender(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{ ...repository, analysis_failed: false, analyzed_at: 'not-a-date' }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    expect(screen.getByRole('button', { name: 'AI分析此仓库' })).toBeInTheDocument();
  });

  it('emits a repository-chat intent from both grid and list controls without invoking a service', async () => {
    const user = userEvent.setup();
    const onAskRepository = vi.fn();
    const { unmount } = renderRepositoryCard('grid', { onAskRepository });

    await user.click(screen.getByRole('button', { name: '问答此仓库' }));
    expect(onAskRepository).toHaveBeenCalledWith(repository);
    unmount();

    renderRepositoryCard('list', { onAskRepository });
    await user.click(screen.getByRole('button', { name: '问答此仓库' }));
    expect(onAskRepository).toHaveBeenCalledTimes(2);
  });

  it('opens the release sheet from the grid action immediately before the DeepWiki/Zread action', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid');

    const releaseButton = screen.getByRole('button', { name: '仓库详情' });
    const zreadLink = screen.getByRole('link', { name: '在Zread中查看' });
    expect(
      releaseButton.compareDocumentPosition(zreadLink) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await user.click(releaseButton);
    const sheet = await screen.findByTestId('repository-release-sheet');
    expect(sheet).toBeInTheDocument();
    expect(sheet).toHaveAttribute('data-initial-tab', 'overview');
  });

  it('opens the release sheet from the list action menu without opening README', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('list');

    await user.click(screen.getByRole('button', { name: '仓库详情' }));

    expect(screen.getByTestId('repository-release-sheet')).toHaveAttribute(
      'data-initial-tab',
      'overview',
    );
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
  });

  it('opens the details sheet directly on releases tab when clicking version evolution badge', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid', {
      versionEvolution: {
        baselineVersion: 'v1.0.0',
        latestVersion: 'v2.0.0',
        releasesSinceStarCount: 3,
        majorUpgradeDetected: true,
        baselineFromManual: false,
      },
    });

    await user.click(screen.getByTestId('version-evolution-badge'));
    const sheet = await screen.findByTestId('repository-release-sheet');
    expect(sheet).toHaveAttribute('data-initial-tab', 'releases');
  });

  it('does not open README when an outside click closes the lazy release-sheet fallback', async () => {
    const user = userEvent.setup();
    actionMocks.releaseSheet.suspend = new Promise(() => undefined);
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;

    await user.click(screen.getByRole('button', { name: '仓库详情' }));
    expect(await screen.findByText('正在加载发布版本…')).toBeInTheDocument();

    const overlay = document.querySelector('.app-dialog-overlay') as HTMLElement;
    await act(async () => {
      if (overlay) fireEvent.pointerDown(overlay);
      fireEvent.pointerDown(document.body);
      fireEvent.pointerDown(card);
      fireEvent.click(card);
    });

    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
    actionMocks.releaseSheet.suspend = null;
  });

  it('does not open README when an outside click closes the edit modal', async () => {
    const user = userEvent.setup();
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;

    await user.click(screen.getByRole('button', { name: '编辑仓库信息' }));
    const editModal = await screen.findByTestId('repository-edit-modal');

    await act(async () => {
      fireEvent.pointerDown(editModal);
      fireEvent.click(card);
    });

    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
  });

  it('retains the other quick actions in grid mode', () => {
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });

    expect(screen.getByRole('button', { name: '更多仓库操作' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI分析此仓库' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '问答此仓库' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消订阅发布' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '编辑仓库信息' })).toBeInTheDocument();

    const actionRow = screen.getByTestId('grid-action-row');
    expect(actionRow).toHaveClass('w-full', 'justify-start', 'overflow-hidden');

    const footer = screen.getByText(/最近提交/).closest('.border-t');
    expect(footer?.parentElement).toHaveClass('mt-4');
  });

  it('keeps last-pushed always visible in grid mode and places Find similar inside the overflow menu', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });

    const lastPushed = screen.getByText(/最近提交/);
    expect(lastPushed).toBeInTheDocument();
    expect(lastPushed).not.toHaveClass('invisible');
    expect(lastPushed).not.toHaveClass('group-hover:opacity-0');

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    const findSimilarItem = screen.getByRole('menuitem', { name: '查找同类仓库' });
    await user.click(findSimilarItem);
    expect(actionMocks.actions.findSimilar).toHaveBeenCalledTimes(1);
  });

  it('shows loading feedback on the trigger button and disables the menu item while finding similar repositories', async () => {
    const user = userEvent.setup();
    actionMocks.actions.isFindingSimilar = true;
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });

    const moreActionsButton = screen.getByRole('button', { name: '更多仓库操作' });
    expect(moreActionsButton).toHaveAttribute('aria-busy', 'true');

    await user.click(moreActionsButton);
    const loadingItem = screen.getByRole('menuitem', { name: '正在查找同类仓库…' });
    expect(loadingItem).toHaveAttribute('aria-disabled', 'true');
  });

  it('collapses trailing grid actions into a more-actions menu when the card is narrow', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('grid-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 190 });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(screen.queryByRole('link', { name: '在Zread中查看' })).not.toBeInTheDocument();
    const moreActions = screen.getByRole('button', { name: '更多仓库操作' });
    await user.click(moreActions);

    expect(screen.getByRole('menuitem', { name: '在 Zread 中查看' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在 GitHub 中查看' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '取消 Star' })).toBeInTheDocument();

    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 76 });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByRole('menuitem', { name: '问答此仓库' })).toBeInTheDocument();
  });

  it('fits all quick actions at the compact slot size before folding them', async () => {
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('grid-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 250 });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(screen.getByRole('link', { name: '在Zread中查看' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '在GitHub上查看' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更多仓库操作' })).toBeInTheDocument();
  });

  it('scales action slots with the root font size and re-measures when it changes', async () => {
    renderRepositoryCard('grid', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('grid-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 250 });

    document.documentElement.style.fontSize = '20px';
    await act(async () => {
      await Promise.resolve();
    });

    // 250px at a 20px root fits 6 slots, so one slot stays reserved for More.
    expect(screen.getByRole('button', { name: '仓库详情' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '在Zread中查看' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '在GitHub上查看' })).not.toBeInTheDocument();

    document.documentElement.style.fontSize = '16px';
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('link', { name: '在Zread中查看' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '在GitHub上查看' })).toBeInTheDocument();
  });

  it('collapses trailing list actions into a more-actions menu when the row is narrow', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('list', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('list-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 190 });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(screen.queryByRole('link', { name: '在Zread中查看' })).not.toBeInTheDocument();
    const moreActions = screen.getByRole('button', { name: '更多仓库操作' });
    await user.click(moreActions);

    expect(screen.getByRole('menuitem', { name: '在 Zread 中查看' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '在 GitHub 中查看' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '取消 Star' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '查找同类仓库' })).toBeInTheDocument();
  });

  it('keeps the persistent list more-actions menu visible when eight primary slots would otherwise fill the row', async () => {
    renderRepositoryCard('list', { onAskRepository: vi.fn() });
    const actionRow = screen.getByTestId('list-action-row');
    Object.defineProperty(actionRow, 'clientWidth', { configurable: true, value: 298 });

    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });

    expect(screen.getByRole('button', { name: '更多仓库操作' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消 Star' })).not.toBeInTheDocument();
  });

  it('keeps the plugin page dialog after the card menu closes', async () => {
    const user = userEvent.setup();
    pluginClientMocks.list.mockResolvedValue({
      plugins: [
        {
          directoryName: 'repo-info-card',
          manifest: {
            manifestVersion: 1,
            id: 'com.githubstarsmanager.repo-info-card',
            name: '仓库信息卡',
            version: '0.1.0',
            apiVersion: '1',
            permissions: ['repositories:read'],
            contributes: {
              repositoryActions: [
                {
                  id: 'generate-info-card',
                  title: '生成仓库信息卡',
                  placement: 'repository-card',
                  opensPage: 'info-card',
                },
              ],
              pages: [{ id: 'info-card', title: 'Repository Info Card', entry: 'ui/index.html' }],
            },
          },
          enabled: true,
          status: 'active',
          grantedPermissions: ['repositories:read'],
        },
      ],
      invalidPlugins: [],
    });
    const { unmount } = render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
          <PluginPageHost />
        </TooltipProvider>
      </DialogProvider>,
    );
    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    await user.click(await screen.findByRole('menuitem', { name: '生成仓库信息卡' }));

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(await screen.findByRole('dialog', { name: '生成仓库信息卡' })).toBeInTheDocument();

    // 弹窗挂在应用根上：卡片卸载后它仍然在。
    unmount();
    render(<PluginPageHost />);
    expect(screen.getByRole('dialog', { name: '生成仓库信息卡' })).toBeInTheDocument();
  });

  it('opens a non-fullscreen popup when the plugin action declares display:popup (V1.6)', async () => {
    const user = userEvent.setup();
    pluginClientMocks.list.mockResolvedValue({
      plugins: [
        {
          directoryName: 'repo-custom-fields',
          manifest: {
            manifestVersion: 1,
            id: 'com.githubstarsmanager.repo-custom-fields',
            name: '仓库自定义信息',
            version: '0.1.0',
            apiVersion: '1',
            permissions: ['repositories:read', 'storage', 'external:open'],
            contributes: {
              repositoryActions: [
                {
                  id: 'custom-fields',
                  title: '仓库自定义信息',
                  placement: 'repository-card',
                  opensPage: 'fields',
                  display: 'popup',
                },
              ],
              pages: [{ id: 'fields', title: 'Custom Fields', entry: 'ui/index.html' }],
            },
          },
          enabled: true,
          status: 'active',
          grantedPermissions: ['repositories:read', 'storage', 'external:open'],
        },
      ],
      invalidPlugins: [],
    });
    render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
          <PluginPageHost />
        </TooltipProvider>
      </DialogProvider>,
    );
    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    await user.click(await screen.findByRole('menuitem', { name: '仓库自定义信息' }));

    const dialog = await screen.findByRole('dialog', { name: '仓库自定义信息' });
    expect(dialog).toHaveAttribute('data-display', 'popup');
  });

  it('renders customized icon for plugin action in more actions menu', async () => {
    const user = userEvent.setup();
    storeState.pluginCustomIcons = {
      'com.githubstarsmanager.repo-info-card': 'rocket',
    };
    pluginClientMocks.list.mockResolvedValue({
      plugins: [
        {
          directoryName: 'repo-info-card',
          manifest: {
            manifestVersion: 1,
            id: 'com.githubstarsmanager.repo-info-card',
            name: '仓库信息卡',
            version: '0.1.0',
            apiVersion: '1',
            permissions: ['repositories:read'],
            contributes: {
              repositoryActions: [
                {
                  id: 'generate-info-card',
                  title: '生成仓库信息卡',
                  placement: 'repository-card',
                  opensPage: 'info-card',
                },
              ],
              pages: [{ id: 'info-card', title: 'Repository Info Card', entry: 'ui/index.html' }],
            },
          },
          enabled: true,
          status: 'active',
          grantedPermissions: ['repositories:read'],
        },
      ],
      invalidPlugins: [],
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    const menuItem = await screen.findByRole('menuitem', { name: '生成仓库信息卡' });
    expect(menuItem).toBeInTheDocument();
    expect(menuItem.querySelector('.lucide-rocket')).toBeInTheDocument();
  });

  it('renders plugin action directly on the card row when configured visible', async () => {
    const user = userEvent.setup();
    storeState.pluginCustomIcons = {
      'com.githubstarsmanager.repo-info-card': 'rocket',
    };
    storeState.repositoryCardActions = [
      { id: 'plugin:com.githubstarsmanager.repo-info-card:generate-info-card', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS,
    ];
    pluginClientMocks.list.mockResolvedValue({
      plugins: [
        {
          directoryName: 'repo-info-card',
          manifest: {
            manifestVersion: 1,
            id: 'com.githubstarsmanager.repo-info-card',
            name: '仓库信息卡',
            version: '0.1.0',
            apiVersion: '1',
            permissions: ['repositories:read'],
            contributes: {
              repositoryActions: [
                {
                  id: 'generate-info-card',
                  title: '生成仓库信息卡',
                  placement: 'repository-card',
                  opensPage: 'info-card',
                },
              ],
              pages: [{ id: 'info-card', title: 'Repository Info Card', entry: 'ui/index.html' }],
            },
          },
          enabled: true,
          status: 'active',
          grantedPermissions: ['repositories:read'],
        },
      ],
      invalidPlugins: [],
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
          <PluginPageHost />
        </TooltipProvider>
      </DialogProvider>,
    );

    const pluginButton = await screen.findByRole('button', { name: '生成仓库信息卡' });
    expect(pluginButton).toBeInTheDocument();
    expect(pluginButton.querySelector('.lucide-rocket')).toBeInTheDocument();

    await user.click(pluginButton);
    expect(await screen.findByRole('dialog', { name: '生成仓库信息卡' })).toBeInTheDocument();
  });

  it('executes worker action when plugin action has no opensPage', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const createObjectURL = vi.fn(() => 'blob:plugin-output');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const mockRunAction = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        result: { type: 'text', content: 'card markdown', suggestedAction: 'copy' },
      })
      .mockResolvedValueOnce({
        success: true,
        result: { type: 'text', content: 'card markdown', suggestedAction: 'save' },
      });
    pluginClientMocks.runAction.mockImplementation(mockRunAction);

    storeState.repositoryCardActions = [
      { id: 'plugin:com.example.worker:export-card', visible: true },
      { id: 'plugin:com.example.worker:save-card', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS,
    ];

    pluginClientMocks.list.mockResolvedValue({
      plugins: [
        {
          directoryName: 'repo-worker',
          manifest: {
            manifestVersion: 1,
            id: 'com.example.worker',
            name: 'Worker Plugin',
            version: '1.0.0',
            apiVersion: '1',
            permissions: [],
            contributes: {
              repositoryActions: [
                {
                  id: 'export-card',
                  title: '导出卡片',
                  placement: 'repository-card',
                  icon: 'file-text',
                },
                {
                  id: 'save-card',
                  title: '保存卡片',
                  placement: 'repository-card',
                  icon: 'download',
                },
              ],
            },
          },
          enabled: true,
          status: 'active',
          grantedPermissions: [],
        },
      ],
      invalidPlugins: [],
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
        </TooltipProvider>
      </DialogProvider>,
    );

    const pluginButton = await screen.findByRole('button', { name: '导出卡片' });
    expect(pluginButton).toBeInTheDocument();

    await user.click(pluginButton);
    expect(mockRunAction).toHaveBeenCalledWith({
      pluginId: 'com.example.worker',
      actionId: 'export-card',
      repositories: [repository],
    });
    expect(writeText).toHaveBeenCalledWith('card markdown');

    await user.click(screen.getByRole('button', { name: '保存卡片' }));
    expect(mockRunAction).toHaveBeenLastCalledWith({
      pluginId: 'com.example.worker',
      actionId: 'save-card',
      repositories: [repository],
    });
    expect(createObjectURL).toHaveBeenCalled();
    expect(anchorClick).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:plugin-output');
    anchorClick.mockRestore();
  });

  it('keeps plugin action submissions deduplicated across row remounts and recovers after a timeout', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const resolvers: Array<(value: unknown) => void> = [];
    pluginClientMocks.runAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    mockPluginAction('export-card', '导出卡片');

    const renderCard = (viewMode: 'list' | 'grid') => (
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard repository={repository} allCategories={[]} viewMode={viewMode} />
        </TooltipProvider>
      </DialogProvider>
    );

    const { rerender } = render(renderCard('list'));
    const pluginButton = await screen.findByRole('button', { name: '导出卡片' });
    vi.useFakeTimers();
    fireEvent.click(pluginButton);
    fireEvent.click(pluginButton);
    expect(pluginClientMocks.runAction).toHaveBeenCalledTimes(1);
    expect(pluginButton).toBeDisabled();

    // The lock lives on the card, so switching views remounts the row without resetting it.
    rerender(renderCard('grid'));
    fireEvent.click(screen.getByRole('button', { name: '导出卡片' }));
    expect(pluginClientMocks.runAction).toHaveBeenCalledTimes(1);

    // A hung IPC call must release the lock so the user can retry.
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    const retryButton = screen.getByRole('button', { name: '导出卡片' });
    expect(retryButton).toBeEnabled();
    fireEvent.click(retryButton);
    expect(pluginClientMocks.runAction).toHaveBeenCalledTimes(2);

    // The first run resolving after its timeout must not apply a late result.
    await act(async () => {
      resolvers[0]({
        success: true,
        result: { type: 'text', content: 'late', suggestedAction: 'copy' },
      });
      await Promise.resolve();
    });
    expect(writeText).not.toHaveBeenCalled();

    // The late first run must not clear the retry's lock.
    const stillRunningButton = screen.getByRole('button', { name: '导出卡片' });
    expect(stillRunningButton).toBeDisabled();
    fireEvent.click(stillRunningButton);
    expect(pluginClientMocks.runAction).toHaveBeenCalledTimes(2);
  });

  it('clears pending plugin action timers when the card unmounts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const resolvers: Array<(value: unknown) => void> = [];
    pluginClientMocks.runAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    mockPluginAction('unmount-card', '卸载卡片');

    const Harness = ({ show }: { show: boolean }) => (
      <DialogProvider>
        <TooltipProvider>
          {show ? (
            <RepositoryCard repository={repository} allCategories={[]} viewMode="list" />
          ) : null}
        </TooltipProvider>
      </DialogProvider>
    );
    const { rerender } = render(<Harness show />);
    const button = await screen.findByRole('button', { name: '卸载卡片' });
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(pluginClientMocks.runAction).toHaveBeenCalledTimes(1);

    rerender(<Harness show={false} />);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(screen.queryByText('插件操作超时')).not.toBeInTheDocument();

    await act(async () => {
      resolvers[0]({
        success: true,
        result: { type: 'text', content: 'late', suggestedAction: 'copy' },
      });
      await Promise.resolve();
    });
    expect(writeText).not.toHaveBeenCalled();
  });

  it('does not show stale clipboard success after a plugin action times out', async () => {
    let resolveClipboard: () => void = () => {};
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveClipboard = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    pluginClientMocks.runAction.mockResolvedValue({
      success: true,
      result: { type: 'text', content: 'copy me', suggestedAction: 'copy' },
    });
    mockPluginAction('copy-card', '复制卡片');

    renderRepositoryCard('list');
    const button = await screen.findByRole('button', { name: '复制卡片' });
    vi.useFakeTimers();
    fireEvent.click(button);
    await act(async () => {
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await Promise.resolve();
    });
    expect(screen.getByText('插件操作超时')).toBeInTheDocument();

    await act(async () => {
      resolveClipboard();
      await Promise.resolve();
    });
    expect(screen.queryByText('插件结果已复制')).not.toBeInTheDocument();
  });
});

describe('RepositoryCard interactive-element click exemption (issue #353)', () => {
  it('keeps the GitHub link navigable while the drag flag is stuck', () => {
    renderRepositoryCard('grid');

    act(() => {
      useRepositoryDragStore.getState().startDrag();
    });

    // fireEvent.click 返回 false 表示事件被 preventDefault 取消
    expect(fireEvent.click(screen.getByRole('link', { name: '在GitHub上查看' }))).toBe(true);
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

    act(() => {
      useRepositoryDragStore.getState().endDrag();
    });
  });

  it('still swallows blank-area card clicks while dragging', () => {
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;

    act(() => {
      useRepositoryDragStore.getState().startDrag();
    });

    expect(fireEvent.click(card)).toBe(false);

    act(() => {
      useRepositoryDragStore.getState().endDrag();
    });
  });

  it('keeps the GitHub link navigable right after an edit-modal outside dismiss', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid');

    await user.click(screen.getByRole('button', { name: '编辑仓库信息' }));
    const editModal = await screen.findByTestId('repository-edit-modal');

    // onOutsideDismiss 记录 dismiss 时间戳后，250ms 窗口内点击链接不被吞
    // （真实弹窗由 Radix 关闭；mock 无关闭机制，不影响时间窗语义）
    await act(async () => {
      fireEvent.pointerDown(editModal);
      expect(fireEvent.click(screen.getByRole('link', { name: '在GitHub上查看' }))).toBe(true);
    });
  });
});

describe('RepositoryCard touch-drag click suppression (CodeRabbit #355)', () => {
  it('suppresses the compatibility click after a touch drag even when a compatibility mousemove fires', () => {
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;
    const handle = card.querySelector('[draggable="true"]') as HTMLElement;

    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchMove(handle, { touches: [{ clientX: 60, clientY: 60 }] });
    fireEvent.touchEnd(handle, { touches: [] });

    // 触摸后的兼容鼠标事件序列：mousemove 触发 dragStore 兜底清位，
    // 但实例级抑制标志必须仍然拦截补发的 click
    fireEvent.mouseMove(document.body);
    expect(useRepositoryDragStore.getState().isDragging).toBe(false);
    expect(fireEvent.click(card)).toBe(false);
    expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
  });

  it('keeps the GitHub link navigable after a touch drag with compatibility mouse events', () => {
    const { container } = renderRepositoryCard('grid');
    const card = container.firstElementChild as HTMLElement;
    const handle = card.querySelector('[draggable="true"]') as HTMLElement;

    fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 10 }] });
    fireEvent.touchMove(handle, { touches: [{ clientX: 60, clientY: 60 }] });
    fireEvent.touchEnd(handle, { touches: [] });
    fireEvent.mouseMove(document.body);

    expect(fireEvent.click(screen.getByRole('link', { name: '在GitHub上查看' }))).toBe(true);
  });
});

describe('RepositoryCard rapid touch drags (CodeRabbit round 2)', () => {
  it('keeps suppressing the compatibility click when a second touch drag starts within 200ms', () => {
    vi.useFakeTimers();
    try {
      const { container } = renderRepositoryCard('grid');
      const card = container.firstElementChild as HTMLElement;
      const handle = card.querySelector('[draggable="true"]') as HTMLElement;

      const dragOnce = () => {
        fireEvent.touchStart(handle, { touches: [{ clientX: 10, clientY: 10 }] });
        fireEvent.touchMove(handle, { touches: [{ clientX: 60, clientY: 60 }] });
        fireEvent.touchEnd(handle, { touches: [] });
      };

      dragOnce();
      // 第二次拖拽开始时，第一次的复位定时器尚未触发
      vi.advanceTimersByTime(100);
      dragOnce();
      // 推进越过第一次定时器的原定触发点：不得提前清掉第二次的抑制标志
      vi.advanceTimersByTime(120);
      expect(fireEvent.click(card)).toBe(false);
      expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

      // 抑制窗口正常过期后恢复
      vi.advanceTimersByTime(200);
      expect(fireEvent.click(card)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honours the per-field visibility switches', () => {
    storeState.repositoryCardFields = {
      description: false,
      tags: false,
      language: false,
      stars: true,
      license: false,
      lastUpdated: false,
    };
    renderRepositoryCard('grid');

    // 关闭的字段不渲染：仓库没有语言/许可证可断言文案，这里断言描述与标签消失
    expect(screen.queryByText('Repository description')).not.toBeInTheDocument();
    expect(screen.queryByText('TypeScript')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'example-repository' })).toBeInTheDocument();
    // 仍然开着的字段照常显示
    expect(screen.getByText('128')).toBeInTheDocument();
  });

  it('keeps analysis status visible when the description is hidden', () => {
    repository.analyzed_at = '2026-01-04T00:00:00.000Z';
    storeState.repositoryCardFields.description = false;

    try {
      renderRepositoryCard('grid');
      expect(screen.queryByText('Repository description')).not.toBeInTheDocument();
      expect(screen.getByText('AI已分析')).toBeInTheDocument();
    } finally {
      delete repository.analyzed_at;
    }
  });

  it('shows customized status in list view', () => {
    repository.custom_description = 'Customized description';

    try {
      renderRepositoryCard('list');
      expect(screen.getByText('已自定义')).toBeInTheDocument();
    } finally {
      delete repository.custom_description;
    }
  });
});

describe('RepositoryCard display preferences (issue #565)', () => {
  const prefRepo: Repository = {
    ...repository,
    description: 'Original description text',
    ai_summary: 'AI summary text',
    ai_tags: ['ai-tag'],
    topics: ['topic-tag'],
    analyzed_at: '2026-01-04T00:00:00.000Z',
  };

  const renderPrefCard = (repo: Repository, showAISummary = true) =>
    render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard
            repository={repo}
            allCategories={[]}
            viewMode="grid"
            showAISummary={showAISummary}
          />
        </TooltipProvider>
      </DialogProvider>,
    );

  it('follows the list display switch when no per-repo preference is set', () => {
    renderPrefCard(prefRepo);
    expect(screen.getByText('AI summary text')).toBeInTheDocument();
    cleanup();
    renderPrefCard(prefRepo, false);
    expect(screen.getByText('Original description text')).toBeInTheDocument();
    expect(screen.queryByText('AI summary text')).not.toBeInTheDocument();
  });

  it('pins AI summary or original description when per-repo preference is set', () => {
    renderPrefCard({ ...prefRepo, description_display: 'original' }, true);
    expect(screen.getByText('Original description text')).toBeInTheDocument();
    expect(screen.queryByText('AI summary text')).not.toBeInTheDocument();
    cleanup();
    renderPrefCard({ ...prefRepo, description_display: 'ai' }, false);
    expect(screen.getByText('AI summary text')).toBeInTheDocument();
  });

  it('pins AI tags or Topics when per-repo tag preference is set', () => {
    renderPrefCard({ ...prefRepo, tags_display: 'topics' }, true);
    expect(screen.getByText('topic-tag')).toBeInTheDocument();
    expect(screen.queryByText('ai-tag')).not.toBeInTheDocument();
    cleanup();
    renderPrefCard({ ...prefRepo, tags_display: 'ai' }, false);
    expect(screen.getByText('ai-tag')).toBeInTheDocument();
  });

  it('re-renders when a display preference changes on the same repository object fields', () => {
    const { rerender } = renderPrefCard(prefRepo, true);
    expect(screen.getByText('AI summary text')).toBeInTheDocument();

    rerender(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard
            repository={{ ...prefRepo, description_display: 'original' }}
            allCategories={[]}
            viewMode="grid"
            showAISummary={true}
          />
        </TooltipProvider>
      </DialogProvider>,
    );
    expect(screen.getByText('Original description text')).toBeInTheDocument();
    expect(screen.queryByText('AI summary text')).not.toBeInTheDocument();
  });
});

describe('RepositoryCard release subscription presentation', () => {
  it('sets aria-pressed="false" while keeping external tracking tooltip when only tracked by watch source', () => {
    Object.assign(actionMocks.actions, {
      isSubscribed: true,
      isStarredSubscribed: false,
      activeReleaseSources: ['watch-custom-release'],
      externalReleaseSources: ['watch-custom-release'],
    });

    renderRepositoryCard('grid');

    const subscribeButton = screen.getByRole('button', {
      name: /已通过.*Watch 仓库.*追踪 Release/,
    });
    expect(subscribeButton).toHaveAttribute('aria-pressed', 'false');
    expect(subscribeButton.querySelector('svg.lucide-bell')).toBeInTheDocument();
  });

  it('shows disabled-source presentation with BellOff and aria-pressed="false" when starred source is disabled', () => {
    Object.assign(actionMocks.actions, {
      isSubscribed: false,
      isStarredSubscribed: false,
      isStarredSourceEnabled: false,
      activeReleaseSources: [],
      externalReleaseSources: [],
    });

    renderRepositoryCard('grid');

    const subscribeButton = screen.getByRole('button', {
      name: '星标订阅来源已关闭，请在 Release 来源设置中启用',
    });
    expect(subscribeButton).toHaveAttribute('aria-pressed', 'false');
    expect(subscribeButton.querySelector('svg.lucide-bell-off')).toBeInTheDocument();
  });

  it('shows external tracking with Bell and aria-pressed="false" when external sources are active and starred source is disabled', () => {
    Object.assign(actionMocks.actions, {
      isSubscribed: true,
      isStarredSubscribed: false,
      isStarredSourceEnabled: false,
      activeReleaseSources: ['watch-custom-release'],
      externalReleaseSources: ['watch-custom-release'],
    });

    renderRepositoryCard('grid');

    const subscribeButton = screen.getByRole('button', {
      name: /已通过.*Watch 仓库.*追踪 Release（星标订阅来源已关闭）/,
    });
    expect(subscribeButton).toHaveAttribute('aria-pressed', 'false');
    expect(subscribeButton.querySelector('svg.lucide-bell')).toBeInTheDocument();
  });
});

describe('RepositoryCard archived unstar guard', () => {
  it('disables the Unstar menu item with Radix tooltip and visible hint when archived in grid and list modes', async () => {
    const user = userEvent.setup();
    actionMocks.actions.isArchived = true;
    const { rerender } = render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{ ...repository, archived: true }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    const unstarItemGrid = screen.getByRole('menuitem', { name: '取消 Star' });
    expect(unstarItemGrid).toHaveAttribute('aria-disabled', 'true');
    expect(unstarItemGrid).toHaveAttribute('data-disabled');
    expect(unstarItemGrid).not.toHaveAttribute('title');
    expect(screen.getByText('已归档仓库无法取消 Star（GitHub 限制）')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    rerender(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={{ ...repository, archived: true }}
            allCategories={[]}
            viewMode="list"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    const unstarItemList = screen.getByRole('menuitem', { name: '取消 Star' });
    expect(unstarItemList).toHaveAttribute('aria-disabled', 'true');
    expect(unstarItemList).not.toHaveAttribute('title');
    expect(screen.getByText('已归档仓库无法取消 Star（GitHub 限制）')).toBeInTheDocument();
    expect(actionMocks.actions.unstar).not.toHaveBeenCalled();
  });

  it('re-renders memoized RepositoryCard when repository.archived changes', async () => {
    const user = userEvent.setup();
    actionMocks.actions.isArchived = false;
    const { rerender } = render(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard
            repository={{ ...repository, archived: false }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    actionMocks.actions.isArchived = true;
    rerender(
      <DialogProvider>
        <TooltipProvider>
          <RepositoryCard
            repository={{ ...repository, archived: true }}
            allCategories={[]}
            viewMode="grid"
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(screen.getByRole('menuitem', { name: '取消 Star' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText('已归档仓库无法取消 Star（GitHub 限制）')).toBeInTheDocument();
  });
});

describe('RepositoryCard footer typography', () => {
  it.each(['grid', 'list'] as const)(
    'omits leading-none on the card footer wrapper in %s mode so timestamp descenders are not clipped',
    (viewMode) => {
      const { container } = renderRepositoryCard(viewMode);

      const footer = container.querySelector('.app-repository-card-footer');
      expect(footer).not.toBeNull();
      expect(footer).toHaveClass('text-label-sm');

      const footerInner = footer?.firstElementChild as HTMLElement | null;
      expect(footerInner).not.toBeNull();
      expect(footerInner).not.toHaveClass('leading-none');

      const timestamp = footerInner?.querySelector('span.truncate');
      expect(timestamp).not.toBeNull();
    },
  );
});

describe('RepositoryCard isRepoCustomized short-circuiting', () => {
  const sampleCategories: Category[] = [
    {
      id: 'dev-tools',
      name: '开发工具',
      icon: 'Wrench',
      keywords: ['typescript', 'cli', 'test'],
    },
  ];

  const renderCardWithRepo = (repo: Repository) =>
    render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard repository={repo} allCategories={sampleCategories} viewMode="grid" />
        </TooltipProvider>
      </DialogProvider>,
    );

  it('skips getAICategory and getDefaultCategory when custom_category is undefined', () => {
    const aiSpy = vi.spyOn(categoryUtils, 'getAICategory');
    const defaultSpy = vi.spyOn(categoryUtils, 'getDefaultCategory');
    try {
      renderCardWithRepo({ ...repository, custom_category: undefined });
      expect(aiSpy).not.toHaveBeenCalled();
      expect(defaultSpy).not.toHaveBeenCalled();
    } finally {
      aiSpy.mockRestore();
      defaultSpy.mockRestore();
    }
  });

  it('skips getAICategory and getDefaultCategory when custom_category is explicitly cleared ("")', () => {
    const aiSpy = vi.spyOn(categoryUtils, 'getAICategory');
    const defaultSpy = vi.spyOn(categoryUtils, 'getDefaultCategory');
    try {
      renderCardWithRepo({ ...repository, custom_category: '' });
      expect(aiSpy).not.toHaveBeenCalled();
      expect(defaultSpy).not.toHaveBeenCalled();
    } finally {
      aiSpy.mockRestore();
      defaultSpy.mockRestore();
    }
  });

  it('skips getAICategory and getDefaultCategory when already customized via description or tags', () => {
    const aiSpy = vi.spyOn(categoryUtils, 'getAICategory');
    const defaultSpy = vi.spyOn(categoryUtils, 'getDefaultCategory');
    try {
      renderCardWithRepo({
        ...repository,
        custom_description: 'Edited description',
        custom_category: '开发工具',
      });
      expect(aiSpy).not.toHaveBeenCalled();
      expect(defaultSpy).not.toHaveBeenCalled();

      cleanup();
      renderCardWithRepo({
        ...repository,
        custom_tags: ['custom-tag'],
        custom_category: '开发工具',
      });
      expect(aiSpy).not.toHaveBeenCalled();
      expect(defaultSpy).not.toHaveBeenCalled();
    } finally {
      aiSpy.mockRestore();
      defaultSpy.mockRestore();
    }
  });

  it('skips getDefaultCategory when custom_category matches getAICategory', () => {
    const aiSpy = vi.spyOn(categoryUtils, 'getAICategory').mockReturnValue('开发工具');
    const defaultSpy = vi.spyOn(categoryUtils, 'getDefaultCategory');
    try {
      renderCardWithRepo({
        ...repository,
        ai_tags: ['cli'],
        custom_category: '开发工具',
      });
      expect(aiSpy).toHaveBeenCalledTimes(1);
      expect(defaultSpy).not.toHaveBeenCalled();
    } finally {
      aiSpy.mockRestore();
      defaultSpy.mockRestore();
    }
  });
});

describe('RepositoryCard accessible article landmark and native title button', () => {
  it('renders an article labelled by an h2 containing a native title button without nested interactive wrappers', () => {
    const { container } = renderRepositoryCard('grid');
    const article = container.firstElementChild as HTMLElement;

    expect(article.tagName).toBe('ARTICLE');
    expect(article).not.toHaveAttribute('role', 'button');
    expect(article).not.toHaveAttribute('tabindex');
    expect(article).toHaveAttribute('aria-labelledby');

    const heading = screen.getByRole('heading', { level: 2, name: 'example-repository' });
    expect(heading.id).toBe(article.getAttribute('aria-labelledby'));

    const titleButton = screen.getByRole('button', { name: 'example-repository' });
    expect(titleButton.tagName).toBe('BUTTON');
    expect(heading).toContainElement(titleButton);
    expect(titleButton.querySelector('button, a, [role="button"]')).toBeNull();
  });

  it('activates README modal via keyboard Enter and Space on the title button and toggles selection in selection mode', async () => {
    const user = userEvent.setup();
    renderRepositoryCard('grid');

    const titleButton = screen.getByRole('button', { name: 'example-repository' });
    titleButton.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('readme-modal')).toBeInTheDocument();

    cleanup();
    const onSelect = vi.fn();
    render(
      <DialogProvider>
        <TooltipProvider delayDuration={0}>
          <RepositoryCard
            repository={repository}
            allCategories={[]}
            viewMode="grid"
            selectionMode
            isSelected={false}
            onSelect={onSelect}
          />
        </TooltipProvider>
      </DialogProvider>,
    );

    const selectTitleBtn = screen.getByRole('button', { name: 'example-repository' });
    expect(selectTitleBtn).toHaveAttribute('aria-pressed', 'false');
    selectTitleBtn.focus();
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledWith(repository.id);
  });

  it('uses a native draggable button for the grid drag handle', () => {
    renderRepositoryCard('grid');

    const dragButton = screen.getByRole('button', { name: '编辑仓库分类' });
    expect(dragButton.tagName).toBe('BUTTON');
    expect(dragButton).toHaveAttribute('draggable', 'true');
  });

  it('triggers copyLink from the overflow menu under DEFAULT_REPOSITORY_CARD_ACTIONS in both grid and list views', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item }));

    for (const viewMode of ['grid', 'list'] as const) {
      actionMocks.actions.copyLink.mockClear();
      const { unmount } = renderRepositoryCard(viewMode);

      await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
      const copyItem = screen.getByRole('menuitem', { name: '复制仓库链接' });
      expect(copyItem).toBeInTheDocument();
      await user.click(copyItem);

      expect(actionMocks.actions.copyLink).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('triggers copyLink inline when pinned and reflects copied state in both grid and list views', async () => {
    const user = userEvent.setup();

    for (const viewMode of ['grid', 'list'] as const) {
      actionMocks.actions.copyLink.mockClear();
      actionMocks.actions.isLinkCopied = false;
      const { rerender, unmount } = renderRepositoryCard(viewMode);

      const copyBtn = screen.getByRole('button', { name: '复制仓库链接' });
      await user.click(copyBtn);
      expect(actionMocks.actions.copyLink).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

      actionMocks.actions.isLinkCopied = true;
      rerender(
        <DialogProvider>
          <TooltipProvider>
            <RepositoryCard
              repository={{ ...repository, updated_at: '2026-01-03T00:00:00.000Z' }}
              allCategories={[]}
              viewMode={viewMode}
            />
          </TooltipProvider>
        </DialogProvider>,
      );

      expect(screen.getByRole('button', { name: '已复制链接' })).toBeInTheDocument();
      unmount();
    }
  });

  it('renders findSimilar inline when pinned in both grid and list views and shows inline loading feedback', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = [
      { id: 'findSimilar', visible: true },
      { id: 'copyLink', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.filter(
        (item) => item.id !== 'findSimilar' && item.id !== 'copyLink',
      ),
    ];

    for (const viewMode of ['grid', 'list'] as const) {
      actionMocks.actions.findSimilar.mockClear();
      actionMocks.actions.isFindingSimilar = false;
      const { rerender, unmount } = renderRepositoryCard(viewMode);

      const findSimilarBtn = screen.getByRole('button', { name: '查找同类仓库' });
      await user.click(findSimilarBtn);
      expect(actionMocks.actions.findSimilar).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('readme-modal')).not.toBeInTheDocument();

      actionMocks.actions.isFindingSimilar = true;
      rerender(
        <DialogProvider>
          <TooltipProvider>
            <RepositoryCard
              repository={{ ...repository, updated_at: '2026-01-03T00:00:00.000Z' }}
              allCategories={[]}
              viewMode={viewMode}
            />
          </TooltipProvider>
        </DialogProvider>,
      );

      const loadingBtn = screen.getByRole('button', { name: '正在查找同类仓库…' });
      expect(loadingBtn).toBeDisabled();
      expect(loadingBtn).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: '更多仓库操作' })).not.toHaveAttribute(
        'aria-busy',
        'true',
      );
      unmount();
    }
  });

  it('respects custom order for findSimilar and copyLink in both inline row and overflow menu', async () => {
    const user = userEvent.setup();
    storeState.repositoryCardActions = [
      { id: 'copyLink', visible: true },
      { id: 'findSimilar', visible: true },
      { id: 'github', visible: true },
      { id: 'analyze', visible: false },
      { id: 'ask', visible: false },
      { id: 'subscribe', visible: false },
      { id: 'edit', visible: false },
      { id: 'releases', visible: false },
      { id: 'docs', visible: false },
    ];

    renderRepositoryCard('grid');
    const actionRow = screen.getByTestId('grid-action-row');
    expect(
      Array.from(actionRow.children)
        .slice(0, 3)
        .map(
          (element) =>
            element.getAttribute('aria-label') ??
            element.querySelector('[aria-label]')?.getAttribute('aria-label'),
        ),
    ).toEqual(['复制仓库链接', '查找同类仓库', '在GitHub上查看']);

    storeState.repositoryCardActions = [
      { id: 'github', visible: true },
      { id: 'findSimilar', visible: false },
      { id: 'copyLink', visible: false },
      { id: 'edit', visible: false },
      { id: 'analyze', visible: false },
      { id: 'ask', visible: false },
      { id: 'subscribe', visible: false },
      { id: 'releases', visible: false },
      { id: 'docs', visible: false },
    ];

    cleanup();
    renderRepositoryCard('list');
    await user.click(screen.getByRole('button', { name: '更多仓库操作' }));
    expect(
      screen
        .getAllByRole('menuitem')
        .slice(0, 3)
        .map((item) => item.textContent?.trim()),
    ).toEqual(['查找同类仓库', '复制仓库链接', '编辑仓库信息']);
  });

  it('hides findSimilar even when configured visible if vector search is unavailable', () => {
    actionMocks.actions.vectorSearchAvailable = false;
    storeState.repositoryCardActions = [
      { id: 'findSimilar', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.filter((item) => item.id !== 'findSimilar'),
    ];

    renderRepositoryCard('grid');
    expect(screen.queryByRole('button', { name: '查找同类仓库' })).not.toBeInTheDocument();
  });

  it('truncates long local workspace branch names in grid view while preserving full title and layout constraints', () => {
    const longBranch =
      'feature/refactor-local-workspace-branch-overflow-and-repository-card-layout-alignment-verification-20261228';
    const localPath = '/workspace/owner/example-repository';
    storeState.localWorkspace = {
      ...storeState.localWorkspace,
      supported: true,
      repoPathMap: {
        [repository.full_name.toLowerCase()]: {
          repoFullName: repository.full_name,
          path: localPath,
          branch: longBranch,
          remoteUrl: repository.html_url,
          scannedAt: Date.now(),
        },
      },
    };

    const { container, unmount } = renderRepositoryCard('grid');
    const card = container.querySelector('article.repository-card');
    expect(card).toHaveClass('min-w-0');

    const badge = screen.getByTestId('local-clone-badge');
    expect(badge.tagName).toBe('BUTTON');
    expect(badge).toHaveClass('max-w-full', 'min-w-0', 'overflow-hidden');
    expect(badge.parentElement).toHaveClass('min-w-0', 'flex-wrap');
    expect(badge).toHaveAttribute('title', `已克隆 · ${longBranch}\n${localPath}`);

    const icon = badge.querySelector('svg');
    expect(icon).toHaveClass('shrink-0');
    const labelSpan = badge.querySelector('span');
    expect(labelSpan).toHaveClass('min-w-0', 'truncate');
    expect(labelSpan).toHaveTextContent(`已克隆 · ${longBranch}`);

    unmount();

    renderRepositoryCard('grid', { selectionMode: true });
    const selectionBadge = screen.getByTestId('local-clone-badge');
    expect(selectionBadge.tagName).toBe('SPAN');
    expect(selectionBadge).toHaveClass('max-w-full', 'min-w-0', 'overflow-hidden');
    expect(selectionBadge).toHaveAttribute('title', `已克隆 · ${longBranch}\n${localPath}`);
    expect(selectionBadge.querySelector('span')).toHaveClass('min-w-0', 'truncate');
  });

  it('truncates long local workspace branch names in list view without squeezing actions', () => {
    const longBranch =
      'fix/extremely-long-unbroken-git-branch-name-that-previously-broke-list-row-alignment-and-squeezed-actions-20261228';
    const localPath = '/workspace/owner/example-repository';
    storeState.localWorkspace = {
      ...storeState.localWorkspace,
      supported: true,
      repoPathMap: {
        [repository.full_name.toLowerCase()]: {
          repoFullName: repository.full_name,
          path: localPath,
          branch: longBranch,
          remoteUrl: repository.html_url,
          scannedAt: Date.now(),
        },
      },
    };

    const { container, unmount } = renderRepositoryCard('list');
    const card = container.querySelector('article.repository-card--list');
    expect(card).toHaveClass('min-w-0');

    const badge = screen.getByTestId('local-clone-badge');
    expect(badge.tagName).toBe('BUTTON');
    expect(badge).toHaveClass('max-w-[12rem]', 'min-w-0', 'shrink', 'overflow-hidden');
    expect(badge).not.toHaveClass('shrink-0');
    expect(badge).toHaveAttribute('title', `已克隆 · ${longBranch}\n${localPath}`);
    expect(badge.querySelector('svg')).toHaveClass('shrink-0');
    expect(badge.querySelector('span')).toHaveClass('min-w-0', 'truncate');
    expect(screen.getByTestId('list-action-row')).toBeInTheDocument();

    unmount();

    renderRepositoryCard('list', { selectionMode: true });
    const selectionBadge = screen.getByTestId('local-clone-badge');
    expect(selectionBadge.tagName).toBe('SPAN');
    expect(selectionBadge).toHaveClass('max-w-[12rem]', 'min-w-0', 'shrink', 'overflow-hidden');
    expect(selectionBadge).not.toHaveClass('shrink-0');
    expect(selectionBadge).toHaveAttribute('title', `已克隆 · ${longBranch}\n${localPath}`);
    expect(selectionBadge.querySelector('span')).toHaveClass('min-w-0', 'truncate');
  });

  it('wraps list-view status badges and truncates long version evolution tags with full tooltip in grid and list views', () => {
    const longRepoName =
      'enterprise-distributed-observability-telemetry-orchestration-platform-monorepo';
    const longVersionEvolution = {
      baselineVersion: 'v1.12.0-alpha.20261101',
      latestVersion: 'v2.4.0-rc.1+build.4829',
      releasesSinceStarCount: 14,
      majorUpgradeDetected: true,
      baselineFromManual: true,
    };
    const fullRepo = {
      ...repository,
      name: longRepoName,
      full_name: `enterprise-org/${longRepoName}`,
      adoption_status: 'in_use' as const,
      custom_description: '自定义企业级可观测性平台描述',
      custom_notes: '核心生产环境依赖，升级前需验证指标兼容性',
      analyzed_at: '2026-06-01T00:00:00Z',
      ai_summary: 'AI 摘要',
    };
    storeState.localWorkspace = {
      ...storeState.localWorkspace,
      supported: true,
      repoPathMap: {
        [fullRepo.full_name.toLowerCase()]: {
          repoFullName: fullRepo.full_name,
          path: '/workspace/enterprise-org/observability',
          branch: 'feat/otel-collector-v2-migration',
          remoteUrl: fullRepo.html_url,
          scannedAt: Date.now(),
        },
      },
    };

    const { unmount } = render(
      <TooltipProvider>
        <RepositoryCard
          repository={fullRepo}
          allCategories={[]}
          viewMode="list"
          versionEvolution={longVersionEvolution}
        />
      </TooltipProvider>,
    );

    const statusBadges = screen.getByTestId('list-status-badges');
    expect(statusBadges).toHaveClass('min-w-0', 'flex-wrap');
    expect(screen.getByTestId('adoption-status-pill')).toBeInTheDocument();
    expect(screen.getByTestId('local-clone-badge')).toBeInTheDocument();
    expect(screen.getByTestId('list-action-row')).toHaveClass('shrink-0');

    const listVersionBadge = screen.getByTestId('version-evolution-badge');
    expect(listVersionBadge.tagName).toBe('BUTTON');
    expect(listVersionBadge).toHaveClass('max-w-[14rem]', 'min-w-0', 'shrink', 'overflow-hidden');
    expect(listVersionBadge).not.toHaveClass('shrink-0');
    expect(listVersionBadge).toHaveAttribute(
      'title',
      expect.stringContaining('v1.12.0-alpha.20261101'),
    );
    expect(listVersionBadge).toHaveAttribute(
      'title',
      expect.stringContaining('v2.4.0-rc.1+build.4829'),
    );
    expect(listVersionBadge.querySelector('span')).toHaveClass('min-w-0', 'truncate');

    unmount();

    const { unmount: unmountGrid } = render(
      <TooltipProvider>
        <RepositoryCard
          repository={fullRepo}
          allCategories={[]}
          viewMode="grid"
          versionEvolution={longVersionEvolution}
        />
      </TooltipProvider>,
    );

    const gridVersionBadge = screen.getByTestId('version-evolution-badge');
    expect(gridVersionBadge.tagName).toBe('BUTTON');
    expect(gridVersionBadge).toHaveClass('max-w-[14rem]', 'min-w-0', 'shrink', 'overflow-hidden');
    expect(gridVersionBadge).toHaveAttribute(
      'title',
      expect.stringContaining('v2.4.0-rc.1+build.4829'),
    );
    expect(gridVersionBadge.querySelector('span')).toHaveClass('min-w-0', 'truncate');

    unmountGrid();

    render(
      <TooltipProvider>
        <RepositoryCard
          repository={fullRepo}
          allCategories={[]}
          viewMode="list"
          selectionMode
          versionEvolution={longVersionEvolution}
        />
      </TooltipProvider>,
    );

    const selectionVersionBadge = screen.getByTestId('version-evolution-badge');
    expect(selectionVersionBadge.tagName).toBe('SPAN');
    expect(selectionVersionBadge).toHaveClass(
      'max-w-[14rem]',
      'min-w-0',
      'shrink',
      'overflow-hidden',
    );
    expect(selectionVersionBadge).toHaveAttribute(
      'title',
      expect.stringContaining('v2.4.0-rc.1+build.4829'),
    );
    expect(selectionVersionBadge.querySelector('span')).toHaveClass('min-w-0', 'truncate');
  });

  it('renders exploreForks action in both grid and list views and opens the Ahead Fork Explorer', async () => {
    const { getAheadForkExplorerSession, closeAheadForkExplorer } =
      await import('../features/repositories/hooks/aheadForkExplorerBus');
    closeAheadForkExplorer();

    storeState.repositoryCardActions = [
      { id: 'exploreForks', visible: true },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.filter((item) => item.id !== 'exploreForks'),
    ];

    for (const viewMode of ['grid', 'list'] as const) {
      closeAheadForkExplorer();
      const { unmount } = renderRepositoryCard(viewMode);
      const exploreBtn = screen.getByRole('button', { name: '探索活跃 Fork' });
      fireEvent.click(exploreBtn);
      expect(getAheadForkExplorerSession().isOpen).toBe(true);
      expect(getAheadForkExplorerSession().repository?.id).toBe(repository.id);
      unmount();
    }

    closeAheadForkExplorer();
  });
});
