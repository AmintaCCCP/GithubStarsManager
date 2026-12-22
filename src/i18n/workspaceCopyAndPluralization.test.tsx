import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeT } from './useT';
import { formatDate } from './format';
import { GistCard } from '../components/GistCard';
import { DiscoverySidebar } from '../components/DiscoverySidebar';
import ForkCard from '../components/ForkCard';
import { ForkBatchSyncModal } from '../components/ForkBatchSyncModal';
import type { AppLanguage } from './languages';
import type { BatchSyncRunState } from '../features/forks/hooks/useForkTimelineActions';
import type {
  DiscoveryChannel,
  DiscoveryChannelId,
  ForkRepo,
  ForkSyncCheckResult,
  Gist,
} from '../types';

const mockStoreState: { language: AppLanguage } = { language: 'en' };

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (state: typeof mockStoreState) => unknown) =>
    (selector ? selector(mockStoreState) : mockStoreState),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: vi.fn(),
    toastUndo: vi.fn(),
    confirm: vi.fn(),
  }),
  useOptionalDialog: () => ({
    toast: vi.fn(),
    toastUndo: vi.fn(),
    confirm: vi.fn(),
  }),
}));

const makeGist = (fileCount: number): Gist => {
  const files: Gist['files'] = {};
  for (let i = 1; i <= fileCount; i += 1) {
    files[`file-${i}.ts`] = {
      filename: `file-${i}.ts`,
      type: 'text/plain',
      language: 'TypeScript',
      size: 16,
      content: 'export const x = 1;',
    };
  }
  return {
    id: `gist-${fileCount}`,
    description: 'Example gist',
    public: true,
    html_url: 'https://gist.github.com/octocat/gist-1',
    created_at: '2026-01-15T12:00:00.000Z',
    updated_at: '2026-01-15T12:00:00.000Z',
    comments: 0,
    owner: {
      login: 'octocat',
      avatar_url: 'https://github.com/octocat.png',
    },
    files,
  };
};

const makeFork = (): ForkRepo => ({
  id: 101,
  name: 'demo-fork',
  full_name: 'octocat/demo-fork',
  description: 'A demo fork',
  html_url: 'https://github.com/octocat/demo-fork',
  stargazers_count: 5,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  default_branch: 'main',
  owner: {
    login: 'octocat',
    avatar_url: 'https://github.com/octocat.png',
  },
  fork: true,
  parent: {
    id: 100,
    name: 'demo-fork',
    full_name: 'upstream/demo-fork',
    html_url: 'https://github.com/upstream/demo-fork',
  },
  source: {
    id: 100,
    name: 'demo-fork',
    full_name: 'upstream/demo-fork',
    description: 'Upstream repo',
    html_url: 'https://github.com/upstream/demo-fork',
    stargazers_count: 10,
    forks_count: 2,
    updated_at: '2026-01-02T00:00:00.000Z',
    owner: {
      login: 'upstream',
      avatar_url: 'https://github.com/upstream.png',
    },
  },
});

const makeSyncResult = (removedFilesCount: number): ForkSyncCheckResult => ({
  status: 'behind',
  behindBy: 2,
  aheadBy: 0,
  riskSignals: {
    totalChangedFiles: removedFilesCount,
    removedFilesCount,
    removedFilesRatio: 1,
    highDeletionRisk: true,
    workflowFilesChanged: false,
    changedWorkflowPaths: [],
    hasActiveWorkflows: false,
    forkArchived: false,
    parentArchived: false,
    hasAnyRisk: true,
  },
});

describe('workspace copy, pluralization, and locale date formatting', () => {
  beforeEach(() => {
    mockStoreState.language = 'en';
  });

  it('aligns English top navigation, Releases sidebar, and empty-state copy', () => {
    const tApp = makeT('en', 'app');
    const tReleases = makeT('en', 'releases');

    expect(tApp('header.menu-gists')).toBe('Gists');
    expect(tReleases('forkTimeline.fork')).toBe('Forks');
    expect(tReleases('releaseTimeline.unread-filter')).toBe('Unread');
    expect(tReleases('releaseTimeline.unread')).toBe('unread');
    expect(tReleases('releaseTimeline.sources-2')).not.toBe('Sources');
    expect(tReleases('releaseTimeline.sources-2')).toMatch(/No release sources yet/i);
  });

  it('pluralizes audited English counters for 0, 1, and >1', () => {
    const tApp = makeT('en', 'app');
    const tReleases = makeT('en', 'releases');
    const tGists = makeT('en', 'gists');
    const tDiscovery = makeT('en', 'discovery');
    const tRepos = makeT('en', 'repositories');

    expect(tReleases('forkTimeline.fork-count', { count: 0 })).toBe('0 forks');
    expect(tReleases('forkTimeline.fork-count', { count: 1 })).toBe('1 fork');
    expect(tReleases('forkTimeline.fork-count', { count: 3 })).toBe('3 forks');

    expect(tReleases('forkTimeline.update-count', { count: 1 })).toBe('1 update');
    expect(tReleases('forkTimeline.update-count', { count: 2 })).toBe('2 updates');

    expect(tReleases('forkCard.risk-high-deletions', { count: 1 })).toBe('1 file removed');
    expect(tReleases('forkCard.risk-high-deletions', { count: 2 })).toBe('2 files removed');

    expect(tReleases('forkBatchSync.summary-conflict', { count: 1 })).toBe('1 conflict');
    expect(tReleases('forkBatchSync.summary-conflict', { count: 2 })).toBe('2 conflicts');

    expect(tGists('gistView.gist-count', { count: 1 })).toBe('1 gist');
    expect(tGists('gistView.gist-count', { count: 2 })).toBe('2 gists');

    expect(tGists('gistCard.file-count', { count: 1 })).toBe('1 file');
    expect(tGists('gistCard.file-count', { count: 2 })).toBe('2 files');

    expect(tDiscovery('discoverySidebar.channel-count', { count: 1 })).toBe('1 item');
    expect(tDiscovery('discoverySidebar.channel-count', { count: 2 })).toBe('2 items');

    expect(tReleases('releaseTimeline.release-count', { count: 1 })).toBe('1 release');
    expect(tReleases('releaseTimeline.release-count', { count: 2 })).toBe('2 releases');

    expect(tReleases('releaseCard.download-count', { count: 1 })).toBe('1 download');
    expect(tReleases('releaseCard.download-count', { count: 2 })).toBe('2 downloads');

    expect(tApp('categorySidebar.repository-count', { count: 1 })).toBe('1 repository');
    expect(tApp('categorySidebar.repository-count', { count: 2 })).toBe('2 repositories');

    expect(tApp('repositoryEditModal.tag-count', { count: 1 })).toBe('1 tag');
    expect(tApp('repositoryEditModal.tag-count', { count: 2 })).toBe('2 tags');

    expect(tApp('repositoryEditModal.char-count', { count: 1 })).toBe('1 char');
    expect(tApp('repositoryEditModal.char-count', { count: 2 })).toBe('2 chars');

    expect(tRepos('batchStar.star-selected', { count: 1 })).toBe('Star 1 selected repository');
    expect(tRepos('batchStar.star-selected', { count: 2 })).toBe('Star 2 selected repositories');
  });

  it('renders GistCard with pluralized file count and active app language date', () => {
    const gist = makeGist(1);
    const { rerender } = render(
      <GistCard
        gist={gist}
        isMine
        onOpen={vi.fn()}
        onEdit={vi.fn()}
        onUnstarred={vi.fn()}
      />,
    );

    expect(screen.getByText('1 file')).toBeInTheDocument();
    expect(screen.getByText(formatDate(new Date(gist.updated_at), 'en'))).toBeInTheDocument();

    mockStoreState.language = 'ja';
    rerender(
      <GistCard
        gist={makeGist(2)}
        isMine
        onOpen={vi.fn()}
        onEdit={vi.fn()}
        onUnstarred={vi.fn()}
      />,
    );

    expect(screen.getByText(formatDate(new Date(gist.updated_at), 'ja'))).toBeInTheDocument();
  });

  it('renders DiscoverySidebar with singular item count and active language date', () => {
    const oldTimestamp = '2025-05-10T12:00:00.000Z';
    const channels: DiscoveryChannel[] = [{
      id: 'trending',
      name: '热门',
      nameEn: 'Trending',
      icon: 'trending',
      description: 'Trending repos',
      enabled: true,
    }];
    const counts = {
      trending: 1,
      'hot-release': 0,
      'most-popular': 0,
      topic: 0,
      'x-tweet': 0,
      telegram: 0,
      weekly: 0,
      search: 0,
      'code-search': 0,
    } as Record<DiscoveryChannelId, number>;

    const { rerender } = render(
      <DiscoverySidebar
        channels={channels}
        selectedChannel="trending"
        onChannelSelect={vi.fn()}
        onToggleChannel={vi.fn()}
        onRefreshAll={vi.fn()}
        totalCount={counts}
        isLoading={{} as Record<DiscoveryChannelId, boolean>}
        lastRefresh={{ trending: oldTimestamp } as Record<DiscoveryChannelId, string | null>}
        isAnalyzing={false}
        language="en"
      />,
    );

    expect(screen.getByText('1 item')).toBeInTheDocument();
    expect(screen.getByText(formatDate(new Date(oldTimestamp), 'en'))).toBeInTheDocument();

    rerender(
      <DiscoverySidebar
        channels={channels}
        selectedChannel="trending"
        onChannelSelect={vi.fn()}
        onToggleChannel={vi.fn()}
        onRefreshAll={vi.fn()}
        totalCount={counts}
        isLoading={{} as Record<DiscoveryChannelId, boolean>}
        lastRefresh={{ trending: oldTimestamp } as Record<DiscoveryChannelId, string | null>}
        isAnalyzing={false}
        language="de"
      />,
    );

    expect(screen.getByText(formatDate(new Date(oldTimestamp), 'de'))).toBeInTheDocument();
  });

  it('renders ForkCard and ForkBatchSyncModal with singular grammar for count = 1', () => {
    const fork = makeFork();
    const syncResult = makeSyncResult(1);

    render(
      <ForkCard
        fork={fork}
        isUnread={false}
        isWorkflowsExpanded={false}
        onToggleWorkflows={vi.fn()}
        onSyncUpstream={vi.fn()}
        onRetryCheck={vi.fn()}
        onMarkAsRead={vi.fn()}
        onRunWorkflow={vi.fn()}
        workflows={[]}
        isLoadingWorkflows={false}
        isSyncing={false}
        isRetryingCheck={false}
        isRunningWorkflow={false}
        syncResult={syncResult}
        language="en"
      />,
    );

    expect(screen.getByText('1 file removed')).toBeInTheDocument();

    const idleState: BatchSyncRunState = {
      isRunning: false,
      isCancelled: false,
      items: [],
      completedCount: 0,
      totalCount: 0,
    };

    const { rerender } = render(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[{ fork, syncResult, preselected: true }]}
        excludedCount={1}
        batchSyncState={idleState}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    expect(screen.getByText(/^1 fork was excluded/)).toBeInTheDocument();

    rerender(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[{ fork, syncResult, preselected: true }]}
        excludedCount={1}
        batchSyncState={{
          isRunning: false,
          isCancelled: false,
          completedCount: 2,
          totalCount: 2,
          items: [
            { forkId: 1, fullName: 'octocat/a', branch: 'main', status: 'conflict' },
            { forkId: 2, fullName: 'octocat/b', branch: 'main', status: 'conflict' },
          ],
        }}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    expect(screen.getByText('2 conflicts')).toBeInTheDocument();
  });
});
