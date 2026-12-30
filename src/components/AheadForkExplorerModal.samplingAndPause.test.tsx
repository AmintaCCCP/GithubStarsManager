import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { TooltipProvider } from './ui/tooltip';
import { AheadForkExplorerModal } from './AheadForkExplorerModal';
import {
  filterAndSortAheadForks,
  type AheadForkItem,
  type AheadForkRepoSummary,
} from '../features/repositories/application/aheadForkExplorer';
import type { UseAheadForkExplorerResult } from '../features/repositories/hooks/useAheadForkExplorer';

const useAheadForkExplorerMock = vi.fn<() => UseAheadForkExplorerResult>();

vi.mock('../features/repositories/hooks/useAheadForkExplorer', () => ({
  useAheadForkExplorer: () => useAheadForkExplorerMock(),
}));

const makeSummary = (overrides: Partial<AheadForkRepoSummary> = {}): AheadForkRepoSummary => ({
  id: 100,
  name: 'demo',
  full_name: 'org/demo',
  html_url: 'https://github.com/org/demo',
  description: 'Base repo',
  stargazers_count: 500,
  forks: 250,
  forks_count: 250,
  language: 'TypeScript',
  default_branch: 'main',
  pushed_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  created_at: '2023-01-01T00:00:00Z',
  open_issues_count: 0,
  topics: [],
  fork: false,
  archived: false,
  owner: { login: 'org', avatar_url: 'https://example.com/a.png' },
  ...overrides,
});

const makeItem = (overrides: Partial<AheadForkItem> = {}): AheadForkItem => ({
  id: 201,
  repo: makeSummary({ id: 201, name: 'demo', full_name: 'alice/demo', stargazers_count: 20 }),
  compareStatus: 'ready',
  aheadBy: 5,
  behindBy: 1,
  totalCommits: 5,
  headSha: 'abc1234',
  baseSha: 'def5678',
  compareHtmlUrl: 'https://github.com/org/demo/compare/main...alice:main',
  baseline: null,
  commits: [],
  relay: { isRelay: false, reasons: [] },
  ...overrides,
});

const makeExplorerState = (
  overrides: Partial<UseAheadForkExplorerResult> = {},
): UseAheadForkExplorerResult => {
  const defaultItem = makeItem();
  return {
    baseRepo: makeSummary(),
    upstreamContext: null,
    isCurrentRepoFork: false,
    perspective: 'siblings',
    setPerspective: vi.fn(),
    onlyAhead: true,
    setOnlyAhead: vi.fn(),
    sortBy: 'ahead',
    setSortBy: vi.fn(),
    forkFetchSort: 'stargazers',
    setForkFetchSort: vi.fn(),
    items: [defaultItem],
    allItemsCount: 1,
    pausedCount: 0,
    selectedForkId: defaultItem.id,
    setSelectedForkId: vi.fn(),
    selectedItem: defaultItem,
    scanStats: {
      stage: 'done',
      rawForkCount: 50,
      filteredEmptyCount: 10,
      candidateCount: 40,
      comparedCount: 40,
      errorMessage: null,
      rateLimited: false,
      rateLimitResetAt: null,
    },
    rateLimit: { remaining: 4000, limit: 5000, resetAt: null },
    baseHealth: { isArchived: false, isStale: false, monthsSincePush: 1 },
    hasGithubToken: true,
    aiConfigStatus: {
      isConfigured: true,
      activeConfig: null,
      missingReason: null,
    } as unknown as UseAheadForkExplorerResult['aiConfigStatus'],
    summariesByForkId: {},
    summarizingForkIds: new Set(),
    summaryErrorsByForkId: {},
    isBatchSummarizing: false,
    batchProgress: { current: 0, total: 0 },
    starringForkIds: new Set(),
    isForkStarred: () => false,
    refresh: vi.fn(),
    resumeRemainingCompares: vi.fn().mockResolvedValue(undefined),
    retryCompareFork: vi.fn().mockResolvedValue(undefined),
    starFork: vi.fn().mockResolvedValue(undefined),
    generateSummaryForFork: vi.fn().mockResolvedValue(undefined),
    batchSummarizeTopForks: vi.fn().mockResolvedValue(undefined),
    cancelBatchSummarize: vi.fn(),
    copyForkUrl: vi.fn().mockResolvedValue(true),
    copyGitRemoteCommand: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
};

const baseRepository = {
  id: 100,
  name: 'demo',
  full_name: 'org/demo',
  description: 'Base repo',
  html_url: 'https://github.com/org/demo',
  stargazers_count: 500,
  forks: 250,
  forks_count: 250,
  open_issues_count: 2,
  language: 'TypeScript',
  topics: [],
  created_at: '2023-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: { login: 'org', avatar_url: 'https://example.com/a.png' },
} as Repository;

describe('AheadForkExplorerModal sampling strategy & pause/resume/cancel UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders sampling strategy toggle, sampling range, and pushed+stargazers inline hint for repos with >50 forks', () => {
    const setForkFetchSort = vi.fn();
    useAheadForkExplorerMock.mockReturnValue(
      makeExplorerState({
        sortBy: 'pushed',
        forkFetchSort: 'stargazers',
        setForkFetchSort,
      }),
    );

    render(
      <TooltipProvider>
        <AheadForkExplorerModal isOpen repository={baseRepository} onClose={vi.fn()} />
      </TooltipProvider>,
    );

    expect(screen.getByTestId('ahead-fork-sampling-switcher')).toBeInTheDocument();
    expect(screen.getByTestId('ahead-fork-sampling-range')).toHaveTextContent('50');
    expect(screen.getByTestId('ahead-fork-sampling-range')).toHaveTextContent('250');
    expect(screen.getByTestId('ahead-fork-pushed-stargazers-hint')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('ahead-fork-switch-newest-hint-btn'));
    expect(setForkFetchSort).toHaveBeenCalledWith('newest');
  });

  it('renders rate-limit resume button, static paused badge without spinner when done, and single retry button', () => {
    const resumeRemainingCompares = vi.fn().mockResolvedValue(undefined);
    const retryCompareFork = vi.fn().mockResolvedValue(undefined);
    const pausedItem = makeItem({ id: 202, compareStatus: 'paused', aheadBy: 0 });
    const readyItem = makeItem({ id: 201, compareStatus: 'ready', aheadBy: 8 });

    useAheadForkExplorerMock.mockReturnValue(
      makeExplorerState({
        items: [readyItem, pausedItem],
        allItemsCount: 2,
        pausedCount: 1,
        selectedForkId: pausedItem.id,
        selectedItem: pausedItem,
        scanStats: {
          stage: 'done',
          rawForkCount: 2,
          filteredEmptyCount: 0,
          candidateCount: 2,
          comparedCount: 1,
          errorMessage: null,
          rateLimited: true,
          rateLimitResetAt: null,
        },
        resumeRemainingCompares,
        retryCompareFork,
      }),
    );

    const { container } = render(
      <TooltipProvider>
        <AheadForkExplorerModal isOpen repository={baseRepository} onClose={vi.fn()} />
      </TooltipProvider>,
    );

    const resumeBtn = screen.getByTestId('ahead-fork-resume-btn');
    expect(resumeBtn).toHaveTextContent(/(Resume remaining|继续扫描剩余)\s*\(1\)/);
    fireEvent.click(resumeBtn);
    expect(resumeRemainingCompares).toHaveBeenCalledTimes(1);

    const pausedBadge = screen.getByTestId('ahead-fork-paused-badge-202');
    expect(pausedBadge).toHaveTextContent(/Paused|已暂停/);
    expect(container.querySelectorAll('.animate-spin').length).toBe(0);

    const retryBtn = screen.getByTestId('ahead-fork-retry-compare-btn');
    fireEvent.click(retryBtn);
    expect(retryCompareFork).toHaveBeenCalledWith(pausedItem);
  });

  it('renders cancel button while batch AI summarizing and hides batch AI in vs-upstream perspective', () => {
    const cancelBatchSummarize = vi.fn();
    useAheadForkExplorerMock.mockReturnValue(
      makeExplorerState({
        isBatchSummarizing: true,
        batchProgress: { current: 2, total: 5 },
        cancelBatchSummarize,
      }),
    );

    const { rerender } = render(
      <TooltipProvider>
        <AheadForkExplorerModal isOpen repository={baseRepository} onClose={vi.fn()} />
      </TooltipProvider>,
    );

    const cancelBtn = screen.getByTestId('ahead-fork-cancel-batch-ai-btn');
    fireEvent.click(cancelBtn);
    expect(cancelBatchSummarize).toHaveBeenCalledTimes(1);

    useAheadForkExplorerMock.mockReturnValue(
      makeExplorerState({
        isCurrentRepoFork: true,
        perspective: 'vs-upstream',
        isBatchSummarizing: false,
      }),
    );

    rerender(
      <TooltipProvider>
        <AheadForkExplorerModal isOpen repository={baseRepository} onClose={vi.fn()} />
      </TooltipProvider>,
    );

    expect(screen.queryByTestId('ahead-fork-batch-ai-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ahead-fork-sampling-switcher')).not.toBeInTheDocument();
  });

  it('keeps paused and error items stably at the end when onlyAhead is enabled', () => {
    const readyAhead = makeItem({ id: 1, compareStatus: 'ready', aheadBy: 3 });
    const readyNotAhead = makeItem({ id: 2, compareStatus: 'ready', aheadBy: 0 });
    const pausedItem = makeItem({ id: 3, compareStatus: 'paused', aheadBy: 0 });
    const errorItem = makeItem({ id: 4, compareStatus: 'error', aheadBy: 0 });

    const filtered = filterAndSortAheadForks([pausedItem, readyNotAhead, errorItem, readyAhead], {
      onlyAhead: true,
      sortBy: 'ahead',
    });

    expect(filtered.map((item) => item.id)).toEqual([1, 3, 4]);
  });

  it('renders retry button for pending items when not scanning and invokes retryCompareFork', () => {
    const retryCompareFork = vi.fn().mockResolvedValue(undefined);
    const pendingItem = makeItem({ id: 203, compareStatus: 'pending', aheadBy: 0 });

    useAheadForkExplorerMock.mockReturnValue(
      makeExplorerState({
        items: [pendingItem],
        allItemsCount: 1,
        pausedCount: 0,
        selectedForkId: pendingItem.id,
        selectedItem: pendingItem,
        scanStats: {
          stage: 'done',
          rawForkCount: 1,
          filteredEmptyCount: 0,
          candidateCount: 1,
          comparedCount: 0,
          errorMessage: null,
        },
        retryCompareFork,
      }),
    );

    render(
      <TooltipProvider>
        <AheadForkExplorerModal isOpen repository={baseRepository} onClose={vi.fn()} />
      </TooltipProvider>,
    );

    expect(screen.getByTestId('ahead-fork-paused-badge-203')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ahead-fork-retry-compare-btn'));
    expect(retryCompareFork).toHaveBeenCalledWith(pendingItem);
  });
});
