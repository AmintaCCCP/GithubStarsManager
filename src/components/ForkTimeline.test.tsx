import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForkTimeline } from './ForkTimeline';
import { ForkBatchSyncModal } from './ForkBatchSyncModal';
import {
  FORK_SYNC_STATE_BATCH_SIZE,
  useForkTimelineActions,
} from '../features/forks/hooks/useForkTimelineActions';
import { useAppStore } from '../store/useAppStore';
import { GitHubApiService } from '../services/githubApi';
import type { ForkRepo, ForkSyncCheckResult } from '../types';
import { createEmptyRiskSignals } from '../features/forks/application/forkSyncClassification';

const makeSyncResult = (
  status: ForkSyncCheckResult['status'],
  overrides: Partial<ForkSyncCheckResult> = {},
): ForkSyncCheckResult => ({
  status,
  behindBy: status === 'behind' || status === 'diverged' ? 2 : 0,
  aheadBy: status === 'diverged' || status === 'ahead' ? 1 : 0,
  compareUrl: 'https://github.com/tamina/personal-fork/compare/upstream:main...tamina:main',
  parentFullName: 'upstream/personal-fork',
  riskSignals: createEmptyRiskSignals(),
  ...overrides,
});

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../services/githubApi', () => ({
  GitHubApiService: vi.fn(),
}));

const toastMock = vi.fn();
const confirmMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    confirm: confirmMock,
  }),
}));

const createFork = (id: number, owner: string, name: string): ForkRepo => ({
  id,
  name,
  fork: true,
  full_name: `${owner}/${name}`,
  description: `${name} description`,
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 1,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  default_branch: 'main',
  owner: {
    login: owner,
    avatar_url: `https://github.com/${owner}.png`,
  },
  source: {
    id: id + 1000,
    full_name: `upstream/${name}`,
    name,
    description: `${name} upstream`,
    html_url: `https://github.com/upstream/${name}`,
    stargazers_count: 10,
    forks_count: 2,
    updated_at: '2026-01-04T00:00:00.000Z',
    owner: {
      login: 'upstream',
      avatar_url: 'https://github.com/upstream.png',
    },
  },
});

const personalFork = createFork(1, 'tamina', 'personal-fork');
const orgFork = createFork(2, 'team-org', 'org-fork');

const mockUseAppStore = vi.mocked(useAppStore);
const MockGitHubApiService = vi.mocked(GitHubApiService);

let storeState: ReturnType<typeof createStoreState>;

const createStoreState = (overrides: Partial<ReturnType<typeof baseStoreState>> = {}) => ({
  ...baseStoreState(),
  ...overrides,
});

const baseStoreState = () => ({
  user: {
    id: 1,
    login: 'tamina',
    name: 'Tamina',
    avatar_url: 'https://github.com/tamina.png',
    email: null,
  },
  forks: [personalFork, orgFork],
  readForks: new Set<number>(),
  githubToken: 'token',
  language: 'zh' as const,
  markForkAsRead: vi.fn(),
  forkSearchQuery: '',
  forkIsRefreshing: false,
  setForkSearchQuery: vi.fn(),
  setForkIsRefreshing: vi.fn(),
  setUser: vi.fn(),
});

describe('ForkTimeline owner filtering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
    storeState.setForkIsRefreshing = vi.fn((refreshing: boolean) => {
      storeState.forkIsRefreshing = refreshing;
    });
    storeState.setUser = vi.fn((user: typeof storeState.user) => {
      storeState.user = user;
    });
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([
          {
            id: 10,
            login: 'team-org',
            avatar_url: 'https://github.com/team-org.png',
            description: null,
            html_url: 'https://github.com/team-org',
          },
        ]),
        getUserForks: vi.fn().mockResolvedValue([personalFork, orgFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([orgFork]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getRepositoryWorkflows: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi
          .fn()
          .mockResolvedValue({ hasUpdates: false, sourceUpdatedAt: null, mergeType: 'none' }),
        triggerWorkflowRun: vi.fn().mockResolvedValue(undefined),
      } as unknown as GitHubApiService;
    });
  });

  it('shows only personal-account forks by default', async () => {
    render(<ForkTimeline />);

    await screen.findByRole('combobox', { name: '拥有者:' });

    expect(screen.getByText('personal-fork')).toBeInTheDocument();
    expect(screen.queryByText('org-fork')).not.toBeInTheDocument();
  });

  it('switches to organization-owned forks without mixing personal forks', async () => {
    render(<ForkTimeline />);

    const user = userEvent.setup();
    const ownerSelector = await screen.findByRole('combobox', { name: '拥有者:' });
    await user.click(ownerSelector);
    await user.click(await screen.findByRole('option', { name: 'team-org' }));

    expect(await screen.findByText('org-fork')).toBeInTheDocument();
    expect(screen.queryByText('personal-fork')).not.toBeInTheDocument();
  });

  it('filters personal refresh results to the personal owner before caching', async () => {
    storeState.forks = [];

    render(<ForkTimeline />);

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(storeState.forks).toHaveLength(1);
    });
    expect(storeState.forks[0]).toMatchObject({
      id: personalFork.id,
      full_name: personalFork.full_name,
      owner: { login: 'tamina' },
    });
  });

  it('keeps personal forks when the cached GitHub login is stale after a rename', async () => {
    const renamedFork = createFork(3, 'twdlight', 'zsh-autocomplete');
    storeState.user = {
      ...storeState.user,
      login: 'TowardLights',
      name: 'TowardLights',
    };
    storeState.forks = [];
    const getCurrentUser = vi.fn().mockResolvedValue({
      id: 1,
      login: 'twdlight',
      name: 'Twdlight',
      avatar_url: 'https://github.com/twdlight.png',
      email: null,
    });
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([renamedFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser,
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
      } as unknown as GitHubApiService;
    });

    const { rerender } = render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(storeState.forks).toHaveLength(1);
    });
    expect(storeState.forks[0]).toMatchObject({
      full_name: 'twdlight/zsh-autocomplete',
      owner: { login: 'twdlight' },
    });
    await waitFor(() => {
      expect(getCurrentUser).toHaveBeenCalledOnce();
      expect(storeState.setUser).toHaveBeenCalledWith(
        expect.objectContaining({ login: 'twdlight' }),
      );
    });
    rerender(<ForkTimeline />);
    expect(await screen.findByText('zsh-autocomplete')).toBeInTheDocument();
  });

  it('matches personal forks case-insensitively without treating them as a rename', async () => {
    const casedFork = createFork(1, 'Tamina', 'personal-fork');
    storeState.forks = [];
    const getCurrentUser = vi.fn();
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([casedFork, orgFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser,
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(storeState.forks).toHaveLength(1);
    });
    expect(storeState.forks[0].owner.login).toBe('Tamina');
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(storeState.setUser).not.toHaveBeenCalled();
  });

  it('warns when organization owners cannot be loaded', async () => {
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockRejectedValue(new Error('missing scope')),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(
        '组织列表加载失败，请检查 GitHub token 权限。',
        'error',
      );
    });
  });

  it('keeps route-scoped owner control and refresh control in their correct regions', async () => {
    render(<ForkTimeline />);

    await screen.findByRole('combobox', { name: '拥有者:' });

    const sidebar = screen.getByRole('complementary', { name: '复刻' });
    const mainContent = document.querySelector('.workspace-content') as HTMLElement;
    expect(sidebar.querySelectorAll('[role="combobox"]')).toHaveLength(0);
    expect(within(sidebar).queryByRole('button', { name: '刷新' })).not.toBeInTheDocument();
    expect(within(mainContent).getByRole('button', { name: '刷新' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '全部复刻1' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '有更新0' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '已同步0' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '待检查1' })).toBeInTheDocument();
    expect(screen.getAllByRole('combobox', { name: '拥有者:' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: '刷新' })).toHaveLength(1);
    expect(screen.queryAllByText('仓库分类')).toHaveLength(0);
  });

  it('shows the last refresh time in the sidebar after a refresh completes', async () => {
    render(<ForkTimeline />);

    await screen.findByRole('combobox', { name: '拥有者:' });

    expect(screen.queryByText(/上次刷新:/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(storeState.forks).toHaveLength(2);
    });
    expect(await screen.findByText(/上次刷新:/)).toBeInTheDocument();
  });

  it('preserves check_failed status instead of collapsing into unchecked when the sync-status request fails', async () => {
    storeState.forks = [personalFork];
    let rejectCheck: (error: Error) => void = () => undefined;
    const checkForkSyncNeeded = vi.fn().mockReturnValue(
      new Promise((_, reject) => {
        rejectCheck = reject;
      }),
    );
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(checkForkSyncNeeded).toHaveBeenCalledOnce());

    rejectCheck(new Error('rate limited'));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith('刷新完成！', 'info');
    });
    const sidebar = screen.getByRole('complementary', { name: '复刻' });
    expect(within(sidebar).getByRole('button', { name: '检查失败1' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '待检查0' })).toBeInTheDocument();
    expect(within(sidebar).getByRole('button', { name: '已同步0' })).toBeInTheDocument();
  });

  it('keeps upstream repositories out of the fork sidebar', async () => {
    storeState.forks = Array.from({ length: 8 }, (_, index) =>
      createFork(index + 1, 'tamina', `fork-${index + 1}`),
    );

    render(<ForkTimeline />);

    const sidebar = screen.getByRole('complementary', { name: '复刻' });
    expect(within(sidebar).queryByText('上游仓库')).not.toBeInTheDocument();
    expect(within(sidebar).queryByText('upstream/fork-6')).not.toBeInTheDocument();
    expect(
      within(sidebar).queryByRole('button', { name: '显示全部 8 个' }),
    ).not.toBeInTheDocument();
  });

  it('uses the filtered empty state and clears sync filters', async () => {
    storeState.forks = [personalFork];

    render(<ForkTimeline />);

    fireEvent.click(screen.getByRole('button', { name: '有更新0' }));

    expect(await screen.findByRole('heading', { name: '无符合条件的结果' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(await screen.findByText('personal-fork')).toBeInTheDocument();
  });

  it('keeps the forks sidebar mounted when no forks are cached', async () => {
    storeState.forks = [];

    render(<ForkTimeline />);

    await screen.findByRole('combobox', { name: '拥有者:' });

    expect(document.querySelectorAll('[data-context-sidebar="forks"]')).toHaveLength(1);
    const sidebar = screen.getByRole('complementary', { name: '复刻' });
    expect(within(sidebar).queryByText('上游仓库')).not.toBeInTheDocument();
    expect(await screen.findByText('没有Fork仓库')).toBeInTheDocument();
    expect(screen.queryAllByText('仓库分类')).toHaveLength(0);
  });

  it('preserves the Workflows visible noun label on ForkCard when expanded', async () => {
    storeState.forks = [personalFork];

    render(<ForkTimeline />);

    const workflowsToggle = await screen.findByRole('button', { name: '显示工作流' });
    expect(workflowsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(workflowsToggle).toHaveTextContent('工作流');

    fireEvent.click(workflowsToggle);

    const expandedToggle = await screen.findByRole('button', { name: '隐藏工作流' });
    expect(expandedToggle).toHaveAttribute('aria-expanded', 'true');
    expect(expandedToggle).toHaveTextContent('工作流');
    expect(expandedToggle).not.toHaveTextContent('隐藏');
  });
});

describe('ForkTimeline async session and sync contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
    storeState.setForkIsRefreshing = vi.fn((refreshing: boolean) => {
      storeState.forkIsRefreshing = refreshing;
    });
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getRepositoryWorkflows: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn().mockResolvedValue({
          hasUpdates: true,
          sourceUpdatedAt: '2026-02-01T00:00:00.000Z',
          mergeType: 'fast-forward',
        }),
        triggerWorkflowRun: vi.fn().mockResolvedValue(undefined),
      } as unknown as GitHubApiService;
    });
  });

  it('does not write an old refresh response after logout and same-credential login', async () => {
    storeState.forks = [];
    let resolveForks: (forks: ForkRepo[]) => void = () => undefined;
    const pendingForks = new Promise<ForkRepo[]>((resolve) => {
      resolveForks = resolve;
    });
    const getUserForks = vi.fn().mockReturnValue(pendingForks);
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks,
        getOrganizationForks: vi.fn(),
      } as unknown as GitHubApiService;
    });

    const { rerender } = render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(getUserForks).toHaveBeenCalledOnce());

    const originalUser = storeState.user;
    storeState.githubToken = '';
    storeState.user = { ...originalUser, id: 0, login: 'signed-out' };
    rerender(<ForkTimeline />);
    storeState.githubToken = 'token';
    storeState.user = originalUser;
    rerender(<ForkTimeline />);
    resolveForks([personalFork]);

    await waitFor(() => expect(storeState.forks).toEqual([]));
    expect(storeState.setForkIsRefreshing).toHaveBeenLastCalledWith(false);
    expect(toastMock).not.toHaveBeenCalledWith('刷新完成！', expect.anything());
  });

  it('closes the upstream-sync modal and reports a localized error when branches cannot load', async () => {
    const checkForkSyncNeeded = vi.fn().mockResolvedValue(makeSyncResult('behind'));
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        getBranches: vi.fn().mockRejectedValue(new Error('network unavailable')),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(await screen.findByRole('button', { name: '刷新' }));
    fireEvent.click(await screen.findByRole('button', { name: '更新分支' }));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith('加载分支失败，请检查网络连接后重试。', 'error');
    });
    expect(screen.queryByText('同步上游代码 (Sync upstream)')).not.toBeInTheDocument();
  });

  it('persists synced upstream time and read state to avoid re-reporting the same update', async () => {
    const checkForkSyncNeeded = vi.fn().mockResolvedValue(makeSyncResult('behind'));
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn().mockResolvedValue({
          hasUpdates: true,
          sourceUpdatedAt: '2026-02-01T00:00:00.000Z',
          mergeType: 'fast-forward',
        }),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(await screen.findByRole('button', { name: '刷新' }));
    fireEvent.click(await screen.findByRole('button', { name: '更新分支' }));
    await screen.findByText('同步上游代码 (Sync upstream)');
    fireEvent.click(screen.getByRole('button', { name: '确认同步' }));

    await waitFor(() => {
      expect(storeState.forks.find((fork) => fork.id === personalFork.id)).toMatchObject({
        upstream_updated_at: '2026-02-01T00:00:00.000Z',
        has_unread: false,
      });
      expect(storeState.readForks.has(personalFork.id)).toBe(true);
    });
  });
});

describe('ForkTimeline branch request ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([orgFork]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
      } as unknown as GitHubApiService;
    });
  });

  it('ignores an earlier branch-load failure after a later fork request owns the modal', async () => {
    storeState.forks = [personalFork, orgFork];
    let rejectFirstRequest: (error: Error) => void = () => undefined;
    const firstRequest = new Promise<string[]>((_, reject) => {
      rejectFirstRequest = reject;
    });
    const secondRequest = new Promise<string[]>(() => undefined);
    const getBranches = vi
      .fn()
      .mockReturnValueOnce(firstRequest)
      .mockReturnValueOnce(secondRequest);
    const checkForkSyncNeeded = vi.fn().mockResolvedValue(makeSyncResult('behind'));
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([orgFork]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        getBranches,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(await screen.findByRole('button', { name: '刷新' }));
    fireEvent.click(await screen.findByRole('button', { name: '更新分支' }));

    fireEvent.click(screen.getByText('tamina（个人）'));
    fireEvent.click(await screen.findByRole('option', { name: 'team-org' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await screen.findByText(/team-org\/org-fork/);
    const refreshButton = screen.getByRole('button', { name: '刷新' });
    expect(refreshButton).not.toBeNull();
    fireEvent.click(refreshButton);
    await waitFor(() => {
      expect(checkForkSyncNeeded).toHaveBeenCalledWith(
        'team-org',
        'org-fork',
        'main',
        'upstream/org-fork',
        expect.any(AbortSignal),
        expect.any(Object),
      );
    });
    fireEvent.click(await screen.findByRole('button', { name: '更新分支' }));

    rejectFirstRequest(new Error('stale branch request'));

    await waitFor(() => {
      expect(screen.getAllByText(/team-org\/org-fork/).length).toBeGreaterThan(0);
      expect(screen.getByText('加载分支列表中…')).toBeInTheDocument();
    });
    expect(toastMock).not.toHaveBeenCalledWith('加载分支失败，请检查网络连接后重试。', 'error');
  });
});

describe('ForkTimeline rich status taxonomy, single-fork modal, and Safe Batch Sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
    storeState.setForkIsRefreshing = vi.fn((refreshing: boolean) => {
      storeState.forkIsRefreshing = refreshing;
    });
  });

  it('distinguishes behind, diverged, identical, detached, and check_failed in sidebar and cards', async () => {
    const behindFork = createFork(10, 'tamina', 'behind-repo');
    const divergedFork = createFork(11, 'tamina', 'diverged-repo');
    const identicalFork = createFork(12, 'tamina', 'identical-repo');
    const detachedFork = createFork(13, 'tamina', 'detached-repo');
    const failedFork = createFork(14, 'tamina', 'failed-repo');
    const forks = [behindFork, divergedFork, identicalFork, detachedFork, failedFork];
    storeState.forks = forks;

    const checkForkSyncNeeded = vi.fn().mockImplementation(async (_owner: string, repo: string) => {
      if (repo === 'behind-repo') return makeSyncResult('behind', { behindBy: 4, aheadBy: 0 });
      if (repo === 'diverged-repo') return makeSyncResult('diverged', { behindBy: 3, aheadBy: 2 });
      if (repo === 'identical-repo') return makeSyncResult('identical');
      if (repo === 'detached-repo') return makeSyncResult('detached', { compareUrl: undefined });
      return makeSyncResult('check_failed', { compareUrl: undefined, errorReason: 'HTTP 403' });
    });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        getRepositoryWorkflows: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn(),
        triggerWorkflowRun: vi.fn(),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    const sidebar = screen.getByRole('complementary', { name: '复刻' });
    await waitFor(() => {
      expect(within(sidebar).getByRole('button', { name: '有更新1' })).toBeInTheDocument();
      expect(within(sidebar).getByRole('button', { name: '已分叉1' })).toBeInTheDocument();
      expect(within(sidebar).getByRole('button', { name: '已同步1' })).toBeInTheDocument();
      expect(within(sidebar).getByRole('button', { name: '无上游1' })).toBeInTheDocument();
      expect(within(sidebar).getByRole('button', { name: '检查失败1' })).toBeInTheDocument();
      expect(within(sidebar).getByRole('button', { name: '待检查0' })).toBeInTheDocument();
    });

    expect(screen.getByText('落后 4 个提交')).toBeInTheDocument();
    expect(screen.getByText('落后 3 个提交')).toBeInTheDocument();
    expect(screen.getByText('领先 2 个提交')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试检查' })).toBeInTheDocument();
  });

  it('shows commit counts, risk warnings, and compare link inside the single-fork sync modal', async () => {
    const riskyFork = createFork(20, 'tamina', 'risky-fork');
    storeState.forks = [riskyFork];

    const checkForkSyncNeeded = vi.fn().mockResolvedValue(
      makeSyncResult('diverged', {
        behindBy: 5,
        aheadBy: 2,
        compareUrl: 'https://github.com/tamina/risky-fork/compare/upstream:main...tamina:main',
        riskSignals: createEmptyRiskSignals({
          totalChangedFiles: 12,
          removedFilesCount: 10,
          removedFilesRatio: 10 / 12,
          highDeletionRisk: true,
          workflowFilesChanged: true,
          changedWorkflowPaths: ['.github/workflows/ci.yml'],
        }),
      }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([riskyFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn().mockResolvedValue({
          hasUpdates: true,
          sourceUpdatedAt: '2026-02-01T00:00:00Z',
          mergeType: 'merge',
        }),
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(checkForkSyncNeeded).toHaveBeenCalledOnce());

    fireEvent.click(await screen.findByRole('button', { name: '创建同步 PR' }));
    const dialog = await screen.findByRole('dialog');

    expect(
      within(dialog).getByText('此复刻已与上游分叉，直接合并上游可能会产生冲突。'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText('上游差异共涉及 12 个文件（其中删除 10 个）。'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/高删除风险/)).toBeInTheDocument();
    expect(within(dialog).getByText(/工作流/)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '在 GitHub 对比变更' })).toHaveAttribute(
      'href',
      'https://github.com/tamina/risky-fork/compare/upstream:main...tamina:main',
    );
  });

  it('runs Safe Batch Sync only on fast-forwardable forks, leaves risky forks unchecked by default, and supports mid-run cancellation', async () => {
    const cleanForkA = createFork(30, 'tamina', 'clean-a');
    const cleanForkB = createFork(31, 'tamina', 'clean-b');
    const riskyDeletionFork = createFork(32, 'tamina', 'risky-deletion');
    const divergedFork = createFork(33, 'tamina', 'diverged-excluded');
    const forks = [cleanForkA, cleanForkB, riskyDeletionFork, divergedFork];
    storeState.forks = forks;

    const checkForkSyncNeeded = vi.fn().mockImplementation(async (_owner: string, repo: string) => {
      if (repo === 'clean-a') return makeSyncResult('behind', { behindBy: 2, aheadBy: 0 });
      if (repo === 'clean-b') return makeSyncResult('behind', { behindBy: 3, aheadBy: 0 });
      if (repo === 'risky-deletion') {
        return makeSyncResult('behind', {
          behindBy: 1,
          aheadBy: 0,
          riskSignals: createEmptyRiskSignals({
            totalChangedFiles: 10,
            removedFilesCount: 10,
            removedFilesRatio: 1,
            highDeletionRisk: true,
          }),
        });
      }
      return makeSyncResult('diverged', { behindBy: 2, aheadBy: 1 });
    });

    let resolveFirstSync: (val: {
      hasUpdates: boolean;
      sourceUpdatedAt: string | null;
      mergeType: string;
    }) => void = () => undefined;
    const syncFork = vi.fn().mockImplementation(
      (_owner: string, repo: string, _branch: string, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          if (repo === 'clean-a') {
            resolveFirstSync = resolve;
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    const batchButton = await screen.findByRole('button', { name: '安全批量同步' });
    await waitFor(() => expect(batchButton).not.toBeDisabled());

    fireEvent.click(batchButton);
    const dialog = await screen.findByRole('dialog');

    // Diverged fork is excluded
    expect(within(dialog).queryByLabelText('tamina/diverged-excluded')).not.toBeInTheDocument();

    // Clean forks are pre-selected; risky fork is unchecked by default
    expect(within(dialog).getByRole('checkbox', { name: 'tamina/clean-a' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'tamina/clean-b' })).toBeChecked();
    expect(
      within(dialog).getByRole('checkbox', { name: 'tamina/risky-deletion' }),
    ).not.toBeChecked();

    // Start batch sync of the 2 selected clean forks
    fireEvent.click(within(dialog).getByRole('button', { name: '同步已选 (2)' }));

    await waitFor(() => expect(syncFork).toHaveBeenCalledTimes(2));
    expect(syncFork).toHaveBeenCalledWith('tamina', 'clean-a', 'main', expect.any(AbortSignal));
    expect(syncFork).toHaveBeenCalledWith('tamina', 'clean-b', 'main', expect.any(AbortSignal));

    // Cancel remaining while first fork is still syncing
    fireEvent.click(within(dialog).getByRole('button', { name: '取消剩余任务' }));

    resolveFirstSync({
      hasUpdates: true,
      sourceUpdatedAt: '2026-02-02T00:00:00Z',
      mergeType: 'fast-forward',
    });

    await waitFor(() => {
      expect(within(dialog).getByText('已更新 1')).toBeInTheDocument();
      expect(within(dialog).getByText('已取消 1')).toBeInTheDocument();
    });

    // First fork succeeded and second fork was cancelled via AbortSignal
    expect(storeState.readForks.has(cleanForkA.id)).toBe(true);
    expect(storeState.readForks.has(cleanForkB.id)).toBe(false);
  });

  it('preserves user checkbox toggles in ForkBatchSyncModal when background checks update candidates', () => {
    const forkA = createFork(40, 'tamina', 'bg-a');
    const forkB = createFork(41, 'tamina', 'bg-b');
    const baseCandidates = [
      {
        fork: forkA,
        syncResult: makeSyncResult('behind', { behindBy: 2, aheadBy: 0 }),
        preselected: true,
      },
      {
        fork: forkB,
        syncResult: makeSyncResult('behind', { behindBy: 3, aheadBy: 0 }),
        preselected: true,
      },
    ];
    const idleBatchState = {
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
        candidates={baseCandidates}
        excludedCount={0}
        batchSyncState={idleBatchState}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    const checkboxA = screen.getByRole('checkbox', { name: 'tamina/bg-a' });
    const checkboxB = screen.getByRole('checkbox', { name: 'tamina/bg-b' });
    expect(checkboxA).toBeChecked();
    expect(checkboxB).toBeChecked();

    // User unchecks fork A
    fireEvent.click(checkboxA);
    expect(checkboxA).not.toBeChecked();

    // Simulate background workflowsMap / forkSyncMap update producing a new candidates array
    // with preselected flipped for forkB (hasActiveWorkflows -> preselected: false)
    rerender(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[
          { ...baseCandidates[0] },
          {
            fork: forkB,
            syncResult: makeSyncResult('behind', {
              behindBy: 3,
              aheadBy: 0,
              riskSignals: createEmptyRiskSignals({ hasActiveWorkflows: true }),
            }),
            preselected: false,
          },
        ]}
        excludedCount={0}
        batchSyncState={idleBatchState}
        onStartBatchSync={vi.fn()}
        onCancelBatchSync={vi.fn()}
      />,
    );

    // User's manual selection on both forks must be preserved
    expect(screen.getByRole('checkbox', { name: 'tamina/bg-a' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'tamina/bg-b' })).toBeChecked();
  });

  it('guards runSafeBatchSync against concurrent runs and filters out non-safe forks', async () => {
    const safeFork = createFork(50, 'tamina', 'safe-behind');
    const divergedFork = createFork(51, 'tamina', 'unsafe-diverged');
    const forks = [safeFork, divergedFork];
    storeState.forks = forks;

    const checkForkSyncNeeded = vi
      .fn()
      .mockImplementation(async (_owner: string, repo: string) =>
        repo === 'safe-behind'
          ? makeSyncResult('behind', { behindBy: 2, aheadBy: 0 })
          : makeSyncResult('diverged', { behindBy: 2, aheadBy: 1 }),
      );

    let resolveSync!: (val: {
      hasUpdates: boolean;
      sourceUpdatedAt: string | null;
      mergeType: string;
    }) => void;
    const syncFork = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSync = resolve;
        }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    const { result } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.loadForksForOwner('tamina');
    });

    // Attempt concurrent runs and include an unsafe diverged fork ID
    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    act(() => {
      firstRun = result.current.runSafeBatchSync([safeFork.id, divergedFork.id]);
      secondRun = result.current.runSafeBatchSync([safeFork.id]);
    });

    await waitFor(() => expect(syncFork).toHaveBeenCalledTimes(1));
    expect(syncFork).toHaveBeenCalledWith('tamina', 'safe-behind', 'main', expect.any(AbortSignal));

    resolveSync({
      hasUpdates: true,
      sourceUpdatedAt: '2026-02-02T00:00:00Z',
      mergeType: 'fast-forward',
    });
    await act(async () => {
      await Promise.all([firstRun, secondRun]);
    });

    // Only the single safe fork was synced once; second concurrent call was ignored
    expect(syncFork).toHaveBeenCalledTimes(1);
  });
});

const createRestListFork = (id: number, owner: string, name: string): ForkRepo => ({
  ...createFork(id, owner, name),
  source: undefined as unknown as ForkRepo['source'],
  parent: undefined,
});

describe('ForkTimeline bounded sync worker pool and batched state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
    storeState.setForkIsRefreshing = vi.fn((refreshing: boolean) => {
      storeState.forkIsRefreshing = refreshing;
    });
    storeState.setUser = vi.fn((user: typeof storeState.user) => {
      storeState.user = user;
    });
  });

  it('caps peak concurrent checkForkSyncNeeded calls at 5 when refreshing 25 forks', async () => {
    const forkCount = 25;
    const forks = Array.from({ length: forkCount }, (_, index) =>
      createRestListFork(index + 1, 'tamina', `fork-${index + 1}`),
    );
    storeState.forks = [];

    let inFlight = 0;
    let peakInFlight = 0;
    const pendingResolvers: Array<() => void> = [];

    const checkForkSyncNeeded = vi.fn(async (_owner: string, repo: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise<void>((resolve) => {
        pendingResolvers.push(resolve);
      });
      inFlight -= 1;
      return makeSyncResult('identical', {
        parentFullName: `upstream/${repo}`,
        parentHtmlUrl: `https://github.com/upstream/${repo}`,
      });
    });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(pendingResolvers.length).toBe(5);
    });
    expect(peakInFlight).toBeLessThanOrEqual(5);
    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(5);

    while (checkForkSyncNeeded.mock.calls.length < forkCount || pendingResolvers.length > 0) {
      const next = pendingResolvers.shift();
      if (next) {
        next();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('25'), 'success');
    });
    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(forkCount);
    expect(peakInFlight).toBe(5);
  });

  it('preserves existing parent metadata on repeat refreshes and passes parentFullName to checkForkSyncNeeded', async () => {
    const cachedFork: ForkRepo = {
      ...createRestListFork(1, 'tamina', 'cached-fork'),
      parent: {
        id: 0,
        full_name: 'upstream/cached-fork',
        name: 'cached-fork',
        html_url: 'https://github.com/upstream/cached-fork',
      },
    };
    const refreshedWithoutParent = createRestListFork(1, 'tamina', 'cached-fork');
    storeState.forks = [cachedFork];

    const checkForkSyncNeeded = vi.fn().mockResolvedValue(
      makeSyncResult('behind', {
        parentFullName: 'upstream/cached-fork',
        parentHtmlUrl: undefined,
      }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([refreshedWithoutParent]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(checkForkSyncNeeded).toHaveBeenCalledWith(
        'tamina',
        'cached-fork',
        'main',
        'upstream/cached-fork',
        expect.any(AbortSignal),
        expect.any(Object),
      );
    });
    expect(storeState.forks[0].parent).toEqual(cachedFork.parent);
  });

  it('batches useAppStore.setState updates to at most ceil(F / 10) + 1 calls during a 25-fork refresh', async () => {
    const forkCount = 25;
    const forks = Array.from({ length: forkCount }, (_, index) =>
      createRestListFork(index + 1, 'tamina', `batch-fork-${index + 1}`),
    );
    storeState.forks = [];

    const checkForkSyncNeeded = vi.fn(async (_owner: string, repo: string) =>
      makeSyncResult('identical', {
        parentFullName: `upstream/${repo}`,
        parentHtmlUrl: `https://github.com/upstream/${repo}`,
      }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('25'), 'success');
    });

    const setStateMock = useAppStore.setState as ReturnType<typeof vi.fn>;
    const maxExpectedCalls = Math.ceil(forkCount / 10) + 1;
    expect(setStateMock.mock.calls.length).toBeLessThanOrEqual(maxExpectedCalls);
    expect(storeState.forks).toHaveLength(forkCount);
    expect(
      storeState.forks.every((fork) => fork.parent?.full_name === `upstream/${fork.name}`),
    ).toBe(true);
  });

  it('aborts pending checks and writes no stale results when auth session changes mid-refresh', async () => {
    const forks = Array.from({ length: 12 }, (_, index) =>
      createRestListFork(index + 1, 'tamina', `session-fork-${index + 1}`),
    );
    storeState.forks = [];

    const observedSignals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];

    const checkForkSyncNeeded = vi.fn(
      async (
        _owner: string,
        repo: string,
        _branch: string,
        _parent?: string,
        signal?: AbortSignal,
      ) => {
        if (signal) observedSignals.push(signal);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        return makeSyncResult('behind', {
          parentFullName: `upstream/${repo}`,
          parentHtmlUrl: `https://github.com/upstream/${repo}`,
        });
      },
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    const { rerender } = render(<ForkTimeline />);
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(observedSignals.length).toBe(5);
    });
    expect(observedSignals.every((signal) => !signal.aborted)).toBe(true);

    // Sign out mid-refresh
    const setStateMock = useAppStore.setState as ReturnType<typeof vi.fn>;
    const callsBeforeLogout = setStateMock.mock.calls.length;
    storeState.githubToken = '';
    storeState.user = { ...storeState.user, id: 0, login: 'signed-out' };
    rerender(<ForkTimeline />);

    expect(observedSignals.every((signal) => signal.aborted)).toBe(true);

    // Resolve all previously pending promises — stale results must be ignored
    while (resolvers.length > 0) {
      resolvers.shift()?.();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(5);
    expect(setStateMock.mock.calls.length).toBe(callsBeforeLogout);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('aborts pending checks from an earlier refresh when a second refresh starts', async () => {
    const personalForks = Array.from({ length: 8 }, (_, index) =>
      createRestListFork(index + 1, 'tamina', `p-fork-${index + 1}`),
    );
    const orgForks = [createRestListFork(101, 'team-org', 'o-fork-1')];
    storeState.forks = [];

    const firstSignals: AbortSignal[] = [];
    const firstResolvers: Array<() => void> = [];

    const checkForkSyncNeeded = vi.fn(
      async (
        owner: string,
        repo: string,
        _branch: string,
        _parent?: string,
        signal?: AbortSignal,
      ) => {
        if (owner === 'tamina') {
          if (signal) firstSignals.push(signal);
          await new Promise<void>((resolve) => {
            firstResolvers.push(resolve);
          });
          return makeSyncResult('behind', {
            parentFullName: `upstream/${repo}`,
            parentHtmlUrl: `https://github.com/upstream/${repo}`,
          });
        }
        return makeSyncResult('identical', {
          parentFullName: `upstream/${repo}`,
          parentHtmlUrl: `https://github.com/upstream/${repo}`,
        });
      },
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(personalForks),
        getOrganizationForks: vi.fn().mockResolvedValue(orgForks),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    const { result } = renderHook(() => useForkTimelineActions());

    const firstRefresh = result.current.loadForksForOwner('tamina');

    await waitFor(() => {
      expect(firstSignals.length).toBe(5);
    });
    expect(firstSignals.every((signal) => !signal.aborted)).toBe(true);

    // Start a second refresh while the first refresh's sync checks are still in flight
    const secondRefresh = result.current.loadForksForOwner('team-org');

    expect(firstSignals.every((signal) => signal.aborted)).toBe(true);

    // Resolve the aborted first refresh's in-flight promises
    while (firstResolvers.length > 0) {
      firstResolvers.shift()?.();
    }

    await Promise.all([firstRefresh, secondRefresh]);

    // Personal forks from the superseded refresh must not have received stale parent patches
    const patchedPersonalForks = storeState.forks.filter(
      (fork) => fork.owner.login === 'tamina' && fork.parent !== undefined,
    );
    expect(patchedPersonalForks).toHaveLength(0);
    // The 3 remaining queued personal forks must never have started
    const personalChecks = checkForkSyncNeeded.mock.calls.filter((call) => call[0] === 'tamina');
    expect(personalChecks).toHaveLength(5);
    // The second refresh completed and patched the org fork
    const orgForkInStore = storeState.forks.find((fork) => fork.id === 101);
    expect(orgForkInStore?.parent?.full_name).toBe('upstream/o-fork-1');
  });
});

describe('ForkTimeline loading skeletons and sync guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          storeState = {
            ...storeState,
            ...(updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          };
        } else if (updater && typeof updater === 'object') {
          storeState = { ...storeState, ...(updater as Partial<typeof storeState>) };
        }
      }),
    });
  });

  it('renders TimelineCardSkeletonList while forkIsRefreshing is true and paginatedForks is empty', async () => {
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn(),
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [], forkIsRefreshing: true });
    const { container, rerender } = render(<ForkTimeline />);

    const skeleton = container.querySelector('[data-slot="timeline-card-skeleton-list"]');
    expect(skeleton).not.toBeNull();
    expect(skeleton).toHaveAttribute('role', 'status');
    expect(screen.queryByText('没有Fork仓库')).not.toBeInTheDocument();

    storeState = createStoreState({ forks: [], forkIsRefreshing: false });
    rerender(<ForkTimeline />);

    await waitFor(() => {
      expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).toBeNull();
      expect(screen.getByText('没有Fork仓库')).toBeInTheDocument();
    });
  });

  it('renders TimelineCardSkeletonList while organizations are loading and keeps cached forks visible during refresh', async () => {
    let resolveOrgs!: (orgs: unknown[]) => void;
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveOrgs = resolve;
            }),
        ),
        getUserForks: vi.fn().mockResolvedValue([]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn(),
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [], forkIsRefreshing: false });
    const { container, rerender } = render(<ForkTimeline />);

    await waitFor(() => {
      expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).not.toBeNull();
    });
    expect(screen.queryByText('没有Fork仓库')).not.toBeInTheDocument();

    await act(async () => {
      resolveOrgs([]);
    });

    await waitFor(() => {
      expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).toBeNull();
    });

    // Cached forks remain visible during background refresh
    storeState = createStoreState({ forks: [personalFork], forkIsRefreshing: true });
    rerender(<ForkTimeline />);
    expect(container.querySelector('[data-slot="timeline-card-skeleton-list"]')).toBeNull();
    expect(screen.getByText('tamina/personal-fork')).toBeInTheDocument();
  });

  it('runs runSafeBatchSync with bounded concurrency (<= 3), >= 2.5x speedup, per-item error isolation, and batched store flushes', async () => {
    const LATENCY_MS = 20;
    const ITEM_COUNT = 30;
    const forks = Array.from({ length: ITEM_COUNT }, (_, i) =>
      createFork(100 + i, 'tamina', `batch-fork-${i + 1}`),
    );
    storeState = createStoreState({ forks });

    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValue(makeSyncResult('behind', { behindBy: 2, aheadBy: 0 }));

    let inFlight = 0;
    let peakInFlight = 0;
    const syncFork = vi.fn().mockImplementation(async (_owner: string, repo: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
        if (repo === 'batch-fork-4') throw new Error('MERGE_CONFLICT');
        if (repo === 'batch-fork-11') throw new Error('GitHub API error: 500');
        return {
          hasUpdates: true,
          sourceUpdatedAt: '2026-02-10T00:00:00Z',
          mergeType: 'fast-forward',
        };
      } finally {
        inFlight -= 1;
      }
    });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    const { result } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.loadForksForOwner('tamina');
    });

    const setStateSpy = vi.mocked(useAppStore.setState);
    setStateSpy.mockClear();

    const start = performance.now();
    await act(async () => {
      await result.current.runSafeBatchSync(forks.map((f) => f.id));
    });
    const elapsedMs = performance.now() - start;
    const serialBaselineMs = ITEM_COUNT * LATENCY_MS;

    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(elapsedMs).toBeLessThan(serialBaselineMs / 2.5);

    // 30 items with FORK_SYNC_STATE_BATCH_SIZE=10 -> 3 batched flushes (instead of 28 per-item writes)
    expect(setStateSpy.mock.calls.length).toBeLessThanOrEqual(
      Math.ceil(ITEM_COUNT / FORK_SYNC_STATE_BATCH_SIZE),
    );
    expect(setStateSpy.mock.calls.length).toBeGreaterThanOrEqual(1);

    // Per-item error classification preserved
    const byName = new Map(
      result.current.batchSyncState.items.map((item) => [item.fullName, item]),
    );
    expect(byName.get('tamina/batch-fork-4')).toMatchObject({
      status: 'conflict',
      error: '操作失败，请稍后重试。',
    });
    expect(byName.get('tamina/batch-fork-11')).toMatchObject({
      status: 'failed',
      error: '网络连接失败，请检查网络设置后重试。',
    });
    expect(
      result.current.batchSyncState.items.filter((item) => item.status === 'updated'),
    ).toHaveLength(ITEM_COUNT - 2);
    expect(storeState.readForks.size).toBe(ITEM_COUNT - 2);
  });

  it('aborts in-flight runSafeBatchSync requests via AbortSignal on cancel and stops dispatching queued forks', async () => {
    const forks = Array.from({ length: 5 }, (_, i) =>
      createFork(200 + i, 'tamina', `cancel-fork-${i + 1}`),
    );
    storeState = createStoreState({ forks });

    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValue(makeSyncResult('behind', { behindBy: 1, aheadBy: 0 }));
    const signals: Array<AbortSignal | undefined> = [];
    let resolveFirst!: (val: {
      hasUpdates: boolean;
      sourceUpdatedAt: string | null;
      mergeType: string;
    }) => void;

    const syncFork = vi.fn().mockImplementation(
      (_owner: string, repo: string, _branch: string, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          signals.push(signal);
          if (repo === 'cancel-fork-1') {
            resolveFirst = resolve;
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    const { result } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.loadForksForOwner('tamina');
    });

    let runPromise!: Promise<void>;
    act(() => {
      runPromise = result.current.runSafeBatchSync(forks.map((f) => f.id));
    });

    // Only 3 forks dispatched initially (concurrency cap)
    await waitFor(() => expect(syncFork).toHaveBeenCalledTimes(3));

    act(() => {
      result.current.cancelSafeBatchSync();
    });
    expect(signals.every((signal) => signal?.aborted)).toBe(true);

    resolveFirst({
      hasUpdates: true,
      sourceUpdatedAt: '2026-02-10T00:00:00Z',
      mergeType: 'fast-forward',
    });
    await act(async () => {
      await runPromise;
    });

    // Queued forks #4 and #5 were never dispatched
    expect(syncFork).toHaveBeenCalledTimes(3);
    expect(result.current.batchSyncState.isCancelled).toBe(true);
    expect(
      result.current.batchSyncState.items.filter((item) => item.status === 'updated'),
    ).toHaveLength(1);
    expect(
      result.current.batchSyncState.items.filter((item) => item.status === 'cancelled'),
    ).toHaveLength(4);
    expect(storeState.readForks.has(200)).toBe(true);
    expect(storeState.readForks.size).toBe(1);
  });

  it('cancels runSafeBatchSync when an external AbortError fires (e.g. rate-limit wait cancelled) and stops dispatching queued forks', async () => {
    const forks = Array.from({ length: 6 }, (_, i) =>
      createFork(300 + i, 'tamina', `rl-cancel-fork-${i + 1}`),
    );
    storeState = createStoreState({ forks });

    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValue(makeSyncResult('behind', { behindBy: 1, aheadBy: 0 }));
    const signals: Array<AbortSignal | undefined> = [];

    const syncFork = vi
      .fn()
      .mockImplementation(
        async (_owner: string, repo: string, _branch: string, signal?: AbortSignal) => {
          signals.push(signal);
          if (repo === 'rl-cancel-fork-1') {
            return {
              hasUpdates: true,
              sourceUpdatedAt: '2026-02-10T00:00:00Z',
              mergeType: 'fast-forward',
            };
          }
          if (repo === 'rl-cancel-fork-2') {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          await new Promise<void>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => {
                const abortErr = new Error('Aborted');
                abortErr.name = 'AbortError';
                reject(abortErr);
              },
              { once: true },
            );
          });
          return { hasUpdates: false, sourceUpdatedAt: null, mergeType: 'none' };
        },
      );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue(forks),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded,
        findOpenSyncPullRequest: vi.fn().mockResolvedValue(null),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    const { result } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.loadForksForOwner('tamina');
    });

    await act(async () => {
      await result.current.runSafeBatchSync(forks.map((f) => f.id));
    });

    expect(syncFork).toHaveBeenCalledTimes(3);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(result.current.batchSyncState.isCancelled).toBe(true);
    expect(
      result.current.batchSyncState.items.filter((item) => item.status === 'updated'),
    ).toHaveLength(1);
    expect(
      result.current.batchSyncState.items.filter((item) => item.status === 'cancelled'),
    ).toHaveLength(5);
    expect(storeState.readForks.has(300)).toBe(true);
    expect(storeState.readForks.size).toBe(1);
  });
});

describe('ForkTimeline workflow error recovery vs empty state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: unknown) => unknown) =>
      selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: vi.fn(() => storeState),
      setState: vi.fn((updater: unknown) => {
        if (typeof updater === 'function') {
          Object.assign(
            storeState,
            (updater as (state: typeof storeState) => Partial<typeof storeState>)(storeState),
          );
        } else if (updater && typeof updater === 'object') {
          Object.assign(storeState, updater);
        }
      }),
    });
  });

  it('renders empty state when repository genuinely has no workflows', async () => {
    const user = userEvent.setup();
    const getRepositoryWorkflows = vi.fn().mockResolvedValue([]);
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn(),
        getRepositoryWorkflows,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    await user.click(screen.getByRole('button', { name: '显示工作流' }));

    await waitFor(() => {
      expect(screen.getByText('暂无工作流')).toBeInTheDocument();
    });
    expect(screen.queryByText('工作流加载失败')).not.toBeInTheDocument();
  });

  it('renders inline error with retry button on workflow load failure and recovers on retry', async () => {
    const user = userEvent.setup();
    const getRepositoryWorkflows = vi
      .fn()
      .mockRejectedValueOnce(new Error('GitHub API rate limit exceeded'))
      .mockResolvedValueOnce([
        {
          id: 901,
          name: 'CI Pipeline',
          path: '.github/workflows/ci.yml',
          state: 'active',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          url: 'https://api.github.com/repos/tamina/personal-fork/actions/workflows/901',
          html_url: 'https://github.com/tamina/personal-fork/actions/workflows/ci.yml',
        },
      ]);

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn(),
        getRepositoryWorkflows,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    await user.click(screen.getByRole('button', { name: '显示工作流' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('工作流加载失败')).toBeInTheDocument();
    });
    expect(screen.queryByText('暂无工作流')).not.toBeInTheDocument();

    const retryButton = screen.getByRole('button', { name: '重试' });
    storeState.markForkAsRead.mockClear();
    await user.click(retryButton);

    // Retry button stops propagation so clicking it does not bubble to card onClick.
    expect(storeState.markForkAsRead).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByText('CI Pipeline')).toBeInTheDocument();
    });
    expect(screen.queryByText('工作流加载失败')).not.toBeInTheDocument();
    expect(getRepositoryWorkflows).toHaveBeenCalledTimes(2);
  });

  it('retries loading workflows automatically when collapsing and re-expanding an errored card', async () => {
    const user = userEvent.setup();
    const getRepositoryWorkflows = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce([
        {
          id: 902,
          name: 'Release Build',
          path: '.github/workflows/release.yml',
          state: 'active',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-02T00:00:00Z',
          url: 'https://api.github.com/repos/tamina/personal-fork/actions/workflows/902',
          html_url: 'https://github.com/tamina/personal-fork/actions/workflows/release.yml',
        },
      ]);

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn(),
        getRepositoryWorkflows,
      } as unknown as GitHubApiService;
    });

    render(<ForkTimeline />);
    await user.click(screen.getByRole('button', { name: '显示工作流' }));

    await waitFor(() => {
      expect(screen.getByText('工作流加载失败')).toBeInTheDocument();
    });

    // Collapse then re-expand: should retry because failed result was not cached as []
    await user.click(screen.getByRole('button', { name: '隐藏工作流' }));
    await user.click(screen.getByRole('button', { name: '显示工作流' }));

    await waitFor(() => {
      expect(screen.getByText('Release Build')).toBeInTheDocument();
    });
    expect(getRepositoryWorkflows).toHaveBeenCalledTimes(2);
  });

  it('clears workflowsMap and workflowErrors when authSessionIdentity changes', async () => {
    const getRepositoryWorkflows = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'));
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([personalFork]),
        getOrganizationForks: vi.fn().mockResolvedValue([]),
        getCurrentUser: vi.fn().mockResolvedValue(storeState.user),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        getBranches: vi.fn().mockResolvedValue(['main']),
        syncFork: vi.fn(),
        getRepositoryWorkflows,
      } as unknown as GitHubApiService;
    });

    const { result, rerender } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.retryLoadWorkflows(personalFork.id);
    });
    expect(result.current.workflowErrors[personalFork.id]).toBeTruthy();

    // Switch auth session token
    storeState = createStoreState({ githubToken: 'next-token' });
    rerender();

    await waitFor(() => {
      expect(result.current.workflowErrors).toEqual({});
      expect(result.current.workflowsMap).toEqual({});
    });
  });

  it('exposes workspace-sidebar and main-content landmarks, h2 headings, and keyboard mark-as-read only on unread forks', async () => {
    const user = userEvent.setup();
    const markForkAsRead = vi.fn();
    storeState = createStoreState({
      forks: [personalFork],
      readForks: new Set<number>(),
      markForkAsRead,
    });

    const { container, rerender } = render(<ForkTimeline />);

    const sidebar = container.querySelector('aside#workspace-sidebar');
    expect(sidebar).not.toBeNull();
    expect(sidebar).toHaveAttribute('tabindex', '-1');

    const mainContent = container.querySelector('#main-content');
    expect(mainContent).not.toBeNull();
    expect(mainContent).toHaveAttribute('tabindex', '-1');

    const headings = screen.getAllByRole('heading', { level: 2 });
    expect(headings.some((h) => h.textContent?.includes('personal-fork'))).toBe(true);

    const markReadButton = screen.getByRole('button', {
      name: /personal-fork.*标记为已读/,
    });
    markReadButton.focus();
    await user.keyboard('{Enter}');
    expect(markForkAsRead).toHaveBeenCalledWith(personalFork.id);

    // When already read, no mark-as-read CardPrimaryTrigger should be rendered
    storeState = createStoreState({
      forks: [personalFork],
      readForks: new Set<number>([personalFork.id]),
      markForkAsRead,
    });
    rerender(<ForkTimeline />);
    expect(
      screen.queryByRole('button', { name: /personal-fork.*标记为已读/ }),
    ).not.toBeInTheDocument();
  });

  it('hydrates persisted fork sync snapshots, shows single-card check button for unchecked forks, and displays batch sync disabled reason', async () => {
    const user = userEvent.setup();
    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValue(makeSyncResult('behind', { behindBy: 3 }));
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    // 1. Unchecked fork shows single-card check button and unchecked batch sync disabled reason
    storeState = createStoreState({
      forks: [personalFork],
    });
    render(<ForkTimeline />);

    expect(screen.getByText(/请先刷新以检查 1 个未检测的 Fork/)).toBeInTheDocument();
    const checkBtn = screen.getByRole('button', { name: '检查同步状态' });
    await user.click(checkBtn);

    await waitFor(() => {
      expect(checkForkSyncNeeded).toHaveBeenCalledOnce();
    });

    // Persisted snapshot was written onto storeState.forks[0]
    const persistedFork = storeState.forks[0] as ForkRepo & {
      syncSnapshot?: { status: string; checkedAt: string; checkedBranch: string };
    };
    expect(persistedFork.syncSnapshot?.status).toBe('behind');
    expect(persistedFork.syncSnapshot?.checkedBranch).toBe('main');
    expect(persistedFork.syncSnapshot?.checkedAt).toBeTruthy();

    // Relative last-checked time is shown on the card
    expect(screen.getByText(/检查于/)).toBeInTheDocument();
  });

  it('isolates non-default branch sync from default-branch syncSnapshot and shows non-blocking notice', async () => {
    const user = userEvent.setup();
    const syncFork = vi.fn().mockResolvedValue({
      mergeType: 'fast-forward',
      sourceUpdatedAt: '2026-08-25T00:00:00.000Z',
    });
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main', 'dev']),
        syncFork,
      } as unknown as GitHubApiService;
    });

    const behindFork = {
      ...personalFork,
      syncSnapshot: {
        ...makeSyncResult('behind', { behindBy: 4 }),
        checkedAt: '2026-08-20T00:00:00.000Z',
        checkedBranch: 'main',
      },
    };
    storeState = createStoreState({
      forks: [behindFork],
    });

    const { result } = renderHook(() => useForkTimelineActions());
    await act(async () => {
      await result.current.handleSyncUpstream(behindFork);
    });

    // Switch target branch to non-default 'dev'
    act(() => {
      result.current.setSyncModal((prev) => ({ ...prev, branch: 'dev' }));
    });

    await act(async () => {
      await result.current.confirmSyncUpstream();
    });

    expect(syncFork).toHaveBeenCalledWith('tamina', 'personal-fork', 'dev');
    // Default-branch syncSnapshot remains 'behind' (not overwritten as identical)
    expect(result.current.forkSyncMap[personalFork.id]?.status).toBe('behind');
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('dev'), 'success');
    void user;
  });

  it('normalizes legacy snapshots without diffPreview and renders inline diffPreview in sync modal', async () => {
    const { normalizeForkSyncSnapshot } = await import('../store/slices/timelineSlice');
    const legacy = normalizeForkSyncSnapshot({
      status: 'behind',
      behindBy: 2,
      aheadBy: 0,
      checkedAt: '2026-08-20T00:00:00.000Z',
      checkedBranch: 'main',
      riskSignals: createEmptyRiskSignals(),
    });
    expect(legacy).toBeDefined();
    expect(legacy?.diffPreview).toBeUndefined();

    const user = userEvent.setup();
    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main']),
      } as unknown as GitHubApiService;
    });

    const behindForkWithPreview = {
      ...personalFork,
      syncSnapshot: {
        ...makeSyncResult('behind', {
          behindBy: 2,
          diffPreview: {
            commits: [
              {
                sha: 'abcdef1234567890',
                shortSha: 'abcdef1',
                message: 'feat: add workflow check',
                author: 'upstream-dev',
              },
            ],
            totalCommits: 2,
            commitsTruncated: true,
            files: [
              {
                filename: '.github/workflows/ci.yml',
                status: 'modified',
                additions: 10,
                deletions: 2,
                changes: 12,
                isWorkflow: true,
              },
            ],
            totalFiles: 1,
            filesTruncated: false,
          },
        }),
        checkedAt: '2026-08-20T00:00:00.000Z',
        checkedBranch: 'main',
      },
    };
    storeState = createStoreState({ forks: [behindForkWithPreview] });
    render(<ForkTimeline />);

    await user.click(screen.getByRole('button', { name: '更新分支' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('差异预览')).toBeInTheDocument();
    });
    expect(within(dialog).getByTitle('.github/workflows/ci.yml')).toBeInTheDocument();
    expect(within(dialog).getByText('工作流')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('tab', { name: '上游提交 (2)' }));
    expect(within(dialog).getByText('feat: add workflow check')).toBeInTheDocument();
  });

  it('recognizes all disabled/deleted workflow states, isolates per-workflow run lock, shows graded HTTP errors, and clears lock on session switch', async () => {
    const user = userEvent.setup();
    let resolveWfA: (() => void) | null = null;
    const triggerWorkflowRun = vi.fn().mockImplementation((_owner, _repo, path: string) => {
      if (path === '.github/workflows/ci.yml') {
        return new Promise<void>((resolve) => {
          resolveWfA = resolve;
        });
      }
      if (path === '.github/workflows/deploy.yml') {
        const err = Object.assign(new Error('GitHub API error: 422 Unprocessable Entity'), {
          status: 422,
          githubMessage: 'Workflow does not have workflow_dispatch trigger',
        });
        return Promise.reject(err);
      }
      return Promise.resolve();
    });

    const sampleWorkflows = [
      {
        id: 101,
        name: 'CI Build',
        path: '.github/workflows/ci.yml',
        state: 'active',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
      {
        id: 102,
        name: 'Deploy',
        path: '.github/workflows/deploy.yml',
        state: 'active',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
      {
        id: 103,
        name: 'Fork Disabled WF',
        path: '.github/workflows/fork.yml',
        state: 'disabled_fork',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
      {
        id: 104,
        name: 'Manual Disabled WF',
        path: '.github/workflows/manual.yml',
        state: 'disabled_manually',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
      {
        id: 105,
        name: 'Inactive Disabled WF',
        path: '.github/workflows/inactive.yml',
        state: 'disabled_inactivity',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
      {
        id: 106,
        name: 'Deleted WF',
        path: '.github/workflows/deleted.yml',
        state: 'deleted',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        url: '',
        html_url: '',
        badge_url: '',
      },
    ];

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getRepositoryWorkflows: vi.fn().mockResolvedValue(sampleWorkflows),
        triggerWorkflowRun,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [personalFork] });
    render(<ForkTimeline />);

    // Expand workflows
    await user.click(screen.getByRole('button', { name: /展开工作流|工作流/ }));
    await waitFor(() => {
      expect(screen.getByText('CI Build')).toBeInTheDocument();
    });

    // Verify all disabled/deleted badges are shown
    expect(screen.getByText('Fork 未启用')).toBeInTheDocument();
    expect(screen.getByText('已手动禁用')).toBeInTheDocument();
    expect(screen.getByText('不活跃已禁用')).toBeInTheDocument();
    expect(screen.getByText('已删除')).toBeInTheDocument();

    // Trigger Workflow A (stays pending)
    const runBtnA = screen.getByRole('button', { name: /运行.*CI Build/ });
    const runBtnB = screen.getByRole('button', { name: /运行.*Deploy/ });
    await user.click(runBtnA);

    // Only Workflow A is disabled while running; Workflow B stays clickable!
    expect(runBtnA).toBeDisabled();
    expect(runBtnB).not.toBeDisabled();

    // Trigger Workflow B -> 422 graded error in both toast and inline banner
    await user.click(runBtnB);
    await waitFor(() => {
      expect(screen.getByText(/workflow_dispatch/)).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /前往 GitHub 查看/ })).toHaveAttribute(
      'href',
      `${personalFork.html_url}/actions`,
    );

    // Resolve Workflow A
    await act(async () => {
      resolveWfA?.();
    });
    await waitFor(() => {
      expect(runBtnA).not.toBeDisabled();
    });
  });

  it('clears runningWorkflows and ignores stale trigger callbacks when authSessionIdentity changes', async () => {
    let rejectTrigger: ((err: Error) => void) | null = null;
    const triggerWorkflowRun = vi.fn().mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectTrigger = reject;
        }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        triggerWorkflowRun,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [personalFork], githubToken: 'token-a' });
    const { result, rerender } = renderHook(() => useForkTimelineActions());

    let runPromise: Promise<void> | undefined;
    act(() => {
      runPromise = result.current.handleRunWorkflow(
        personalFork.id,
        '.github/workflows/ci.yml',
        'CI',
      );
    });
    expect(result.current.runningWorkflows.has(`${personalFork.id}:.github/workflows/ci.yml`)).toBe(
      true,
    );

    // Switch token -> session changes
    storeState = createStoreState({ forks: [personalFork], githubToken: 'token-b' });
    rerender();

    expect(result.current.runningWorkflows.size).toBe(0);
    toastMock.mockClear();

    await act(async () => {
      rejectTrigger?.(Object.assign(new Error('GitHub API error: 403 Forbidden'), { status: 403 }));
      await runPromise;
    });

    // Stale error must be ignored after session switch
    expect(toastMock).not.toHaveBeenCalled();
    expect(result.current.workflowTriggerErrors[personalFork.id]).toBeUndefined();
  });
});

describe('ForkTimeline pinned multi-branch monitoring and upstream PR tracking', () => {
  it('renders upstream PRs, filters by Has Upstream PR, and cleans a merged PR branch after confirmation', async () => {
    const user = userEvent.setup();
    confirmMock.mockResolvedValueOnce(true);

    const forkWithPr = createFork(201, 'tamina', 'pr-fork');
    const forkWithoutPr = createFork(202, 'tamina', 'plain-fork');
    const deleteBranchRef = vi.fn().mockResolvedValue({ deleted: true, alreadyMissing: false });
    const graphqlFetchViewerUpstreamPullRequests = vi.fn().mockResolvedValue({
      [forkWithPr.id]: [
        {
          number: 77,
          title: 'Add pinned branch monitor',
          state: 'MERGED',
          url: 'https://github.com/upstream/pr-fork/pull/77',
          headRefName: 'feat/pinned-branches',
          baseRefName: 'main',
          headRepoFullName: 'tamina/pr-fork',
          baseRepoFullName: 'upstream/pr-fork',
          reviewDecision: 'APPROVED',
          ciStatus: 'SUCCESS',
          updatedAt: '2026-09-01T10:00:00Z',
          mergedAt: '2026-09-01T11:00:00Z',
          headBranchExists: true,
        },
      ],
    });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([forkWithPr, forkWithoutPr]),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        graphqlFetchViewerUpstreamPullRequests,
        deleteBranchRef,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [forkWithPr, forkWithoutPr] });
    render(<ForkTimeline />);

    // Trigger refresh to load upstream PRs
    await user.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(graphqlFetchViewerUpstreamPullRequests).toHaveBeenCalled();
    });

    // Click "有上游 PR" filter in sidebar
    const prFilterBtn = screen.getByRole('button', { name: /有上游 PR/ });
    await user.click(prFilterBtn);

    expect(screen.getByText('tamina/pr-fork')).toBeInTheDocument();
    expect(screen.queryByText('tamina/plain-fork')).not.toBeInTheDocument();

    // Expand inline Upstream PR section via header badge
    await user.click(screen.getByRole('button', { name: /1 个上游 PR/ }));
    expect(screen.getByText('Add pinned branch monitor')).toBeInTheDocument();
    expect(screen.getByText('feat/pinned-branches → main')).toBeInTheDocument();

    // Click "清理分支" -> confirms -> calls deleteBranchRef -> PR row drops out (its branch is gone)
    await user.click(screen.getByRole('button', { name: '清理分支' }));

    await waitFor(() => {
      expect(deleteBranchRef).toHaveBeenCalledWith('tamina', 'pr-fork', 'feat/pinned-branches', {
        defaultBranch: 'main',
      });
    });
    expect(confirmMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByText('Add pinned branch monitor')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: '清理分支' })).not.toBeInTheDocument();
  });

  it('switches branch in sync modal, auto-checks non-default branch diff, and toggles branch pinning', async () => {
    const user = userEvent.setup();
    const fork = {
      ...createFork(210, 'tamina', 'branch-fork'),
      syncSnapshot: {
        ...makeSyncResult('behind'),
        checkedAt: '2026-09-01T10:00:00Z',
        checkedBranch: 'main',
      },
    };
    const checkForkSyncNeeded = vi.fn().mockImplementation(async (_o, _r, branch: string) =>
      makeSyncResult('behind', {
        behindBy: branch === 'dev' ? 5 : 2,
        compareUrl: `https://github.com/tamina/branch-fork/compare/upstream:${branch}...tamina:${branch}`,
      }),
    );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main', 'dev']),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [fork] });
    render(<ForkTimeline />);

    // Open sync modal
    await user.click(screen.getByRole('button', { name: '更新分支' }));
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('combobox')).toBeInTheDocument();
    });

    // Switch target branch to "dev"
    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'dev' }));

    await waitFor(() => {
      expect(checkForkSyncNeeded).toHaveBeenCalledWith(
        'tamina',
        'branch-fork',
        'dev',
        expect.anything(),
        expect.any(AbortSignal),
        expect.any(Object),
      );
    });

    // Toggle "钉选此分支参与巡检"
    const pinSwitch = within(dialog).getByRole('switch', { name: '钉选此分支参与巡检' });
    expect(pinSwitch).not.toBeChecked();
    await user.click(pinSwitch);

    expect(
      (storeState.forks[0] as ForkRepo & { trackedBranches?: string[] }).trackedBranches,
    ).toEqual(['dev']);
  });

  it('supports multi-branch (fork, branch) candidates in ForkBatchSyncModal', async () => {
    const user = userEvent.setup();
    const fork = createFork(220, 'tamina', 'multi-branch-fork');
    const onStartBatchSync = vi.fn();

    render(
      <ForkBatchSyncModal
        isOpen
        onClose={vi.fn()}
        candidates={[
          {
            fork,
            branch: 'main',
            isDefaultBranch: true,
            syncResult: makeSyncResult('behind', { behindBy: 2 }),
            preselected: true,
          },
          {
            fork,
            branch: 'dev',
            isDefaultBranch: false,
            syncResult: makeSyncResult('behind', { behindBy: 4 }),
            preselected: true,
          },
        ]}
        excludedCount={0}
        batchSyncState={{
          isRunning: false,
          isCancelled: false,
          items: [],
          completedCount: 0,
          totalCount: 0,
        }}
        onStartBatchSync={onStartBatchSync}
        onCancelBatchSync={vi.fn()}
      />,
    );

    expect(screen.getByRole('checkbox', { name: 'tamina/multi-branch-fork' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'tamina/multi-branch-fork (dev)' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: /同步已选/ }));
    expect(onStartBatchSync).toHaveBeenCalledWith([
      { forkId: fork.id, branch: 'main' },
      { forkId: fork.id, branch: 'dev' },
    ]);
  });

  it('updates sync modal immediately when retrying a failed non-default branch check', async () => {
    const user = userEvent.setup();
    const fork = {
      ...createFork(230, 'tamina', 'retry-branch-fork'),
      syncSnapshot: {
        ...makeSyncResult('behind'),
        checkedAt: '2026-09-01T10:00:00Z',
        checkedBranch: 'main',
      },
    };
    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValueOnce(
        makeSyncResult('check_failed', {
          errorReason: 'Temporary upstream timeout',
        }),
      )
      .mockResolvedValueOnce(
        makeSyncResult('behind', {
          behindBy: 3,
          aheadBy: 0,
          diffPreview: {
            commits: [
              {
                sha: 'abc1234567890',
                shortSha: 'abc1234',
                message: 'feat: upstream sync commit on dev',
              },
            ],
            totalCommits: 1,
            commitsTruncated: false,
            files: [
              {
                filename: 'src/dev.ts',
                status: 'modified',
                additions: 5,
                deletions: 1,
                changes: 6,
              },
            ],
            totalFiles: 1,
            filesTruncated: false,
          },
        }),
      );

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main', 'dev']),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [fork] });
    render(<ForkTimeline />);

    await user.click(screen.getByRole('button', { name: '更新分支' }));
    const dialog = await screen.findByRole('dialog');

    await waitFor(() => {
      expect(within(dialog).getByRole('combobox')).toBeInTheDocument();
    });

    // Switch to non-default branch "dev" -> first check fails (no diffPreview)
    await user.click(within(dialog).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'dev' }));

    await waitFor(() => {
      expect(within(dialog).getByText('检查失败')).toBeInTheDocument();
    });
    const retryBtn = await within(dialog).findByRole('button', { name: '重新检查' });
    expect(within(dialog).queryByText('feat: upstream sync commit on dev')).not.toBeInTheDocument();

    // Click Retry inside modal -> second check succeeds and replaces stale failed snapshot
    await user.click(retryBtn);

    await waitFor(() => {
      expect(within(dialog).queryByText('检查失败')).not.toBeInTheDocument();
      expect(within(dialog).getByText('有更新')).toBeInTheDocument();
      expect(within(dialog).getByText('落后 3 个提交')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: /差异预览/ })).toBeInTheDocument();
    });
    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(2);
    expect(
      (storeState.forks[0] as ForkRepo & { branchSnapshots?: Record<string, { status: string }> })
        .branchSnapshots?.dev?.status,
    ).toBe('behind');
  });

  it('discards stale findOpenSyncPullRequest response when switching away from default branch', async () => {
    const fork = {
      ...createFork(231, 'tamina', 'race-pr-fork'),
      syncSnapshot: {
        ...makeSyncResult('diverged', { behindBy: 2, aheadBy: 1 }),
        checkedAt: '2026-09-01T10:00:00Z',
        checkedBranch: 'main',
      },
    };

    let resolveDefaultPrCheck!: (
      value: {
        number: number;
        title: string;
        html_url: string;
        state: string;
      } | null,
    ) => void;

    const findOpenSyncPullRequest = vi.fn().mockImplementation(
      (_owner: string, _repo: string, _parentOwner: string, branch: string) =>
        new Promise((resolve) => {
          if (branch === 'main') {
            resolveDefaultPrCheck = resolve;
          } else {
            resolve(null);
          }
        }),
    );

    const checkForkSyncNeeded = vi
      .fn()
      .mockResolvedValue(makeSyncResult('behind', { behindBy: 1, aheadBy: 0 }));

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getBranches: vi.fn().mockResolvedValue(['main', 'dev']),
        checkForkSyncNeeded,
        findOpenSyncPullRequest,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [fork] });
    const { result } = renderHook(() => useForkTimelineActions());

    // Open modal directly on non-default branch "dev"
    await act(async () => {
      await result.current.handleSyncUpstream(fork, 'dev');
    });

    // Switch back to default branch "main" (diverged) -> starts findOpenSyncPullRequest
    act(() => {
      result.current.handleSyncModalBranchChange('main');
    });
    expect(findOpenSyncPullRequest).toHaveBeenCalledTimes(1);

    // Immediately switch away to "dev" before the default-branch PR lookup resolves
    act(() => {
      result.current.handleSyncModalBranchChange('dev');
    });

    // Resolve the stale default-branch PR lookup
    await act(async () => {
      resolveDefaultPrCheck({
        number: 99,
        title: 'Stale default branch sync PR',
        html_url: 'https://github.com/tamina/race-pr-fork/pull/99',
        state: 'open',
      });
    });

    expect(result.current.existingSyncPr).toBeNull();
  });

  it('renders Draft state badge for open draft upstream PRs in ForkCard', async () => {
    const user = userEvent.setup();
    const forkWithDraftPr = createFork(232, 'tamina', 'draft-pr-fork');
    const graphqlFetchViewerUpstreamPullRequests = vi.fn().mockResolvedValue({
      [forkWithDraftPr.id]: [
        {
          number: 88,
          title: 'WIP: Draft upstream feature',
          state: 'OPEN',
          isDraft: true,
          url: 'https://github.com/upstream/draft-pr-fork/pull/88',
          headRefName: 'feat/draft-ui',
          baseRefName: 'main',
          headRepoFullName: 'tamina/draft-pr-fork',
          baseRepoFullName: 'upstream/draft-pr-fork',
          reviewDecision: null,
          ciStatus: 'PENDING',
          updatedAt: '2026-09-02T10:00:00Z',
          mergedAt: null,
          headBranchExists: true,
        },
      ],
    });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([forkWithDraftPr]),
        checkForkSyncNeeded: vi.fn().mockResolvedValue(makeSyncResult('identical')),
        graphqlFetchViewerUpstreamPullRequests,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [forkWithDraftPr] });
    render(<ForkTimeline />);

    await user.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => {
      expect(graphqlFetchViewerUpstreamPullRequests).toHaveBeenCalled();
    });

    await user.click(screen.getByRole('button', { name: /1 个上游 PR/ }));
    expect(screen.getByText('WIP: Draft upstream feature')).toBeInTheDocument();
    expect(screen.getByText('草稿')).toBeInTheDocument();
  });

  it('mounts persistent polite LiveStatusRegions without role="status" and announces debounced filter counts', async () => {
    const forkA = createFork(301, 'tamina', 'alpha-fork');
    const forkB = createFork(302, 'tamina', 'beta-fork');
    storeState = createStoreState({ forks: [forkA, forkB] });

    const { container } = render(<ForkTimeline />);

    const liveRegions = container.querySelectorAll<HTMLElement>('[aria-live="polite"]');
    expect(liveRegions.length).toBeGreaterThanOrEqual(2);
    liveRegions.forEach((region) => {
      expect(region).not.toHaveAttribute('role');
      expect(region).toHaveClass('sr-only');
    });

    // Switching sidebar filter updates filtered count and announces after debounce
    fireEvent.click(screen.getByRole('button', { name: /检查失败/ }));

    await waitFor(
      () => {
        const combined = Array.from(liveRegions)
          .map((el) => el.textContent ?? '')
          .join(' ');
        expect(combined).toContain('0');
      },
      { timeout: 1000 },
    );
  });

  it('aggregates pinned branch behind status into unified sidebar update count when default branch is identical', async () => {
    const user = userEvent.setup();
    const forkWithPinnedBehind = {
      ...createFork(310, 'tamina', 'pinned-behind-fork'),
      trackedBranches: ['dev'],
    };

    const checkForkSyncNeeded = vi
      .fn()
      .mockImplementation((_owner: string, _repo: string, branch?: string) => {
        if (branch === 'dev') {
          return Promise.resolve(makeSyncResult('behind', { behindBy: 4 }));
        }
        return Promise.resolve(makeSyncResult('identical'));
      });

    MockGitHubApiService.mockImplementation(function () {
      return {
        getUserOrganizations: vi.fn().mockResolvedValue([]),
        getUserForks: vi.fn().mockResolvedValue([forkWithPinnedBehind]),
        checkForkSyncNeeded,
      } as unknown as GitHubApiService;
    });

    storeState = createStoreState({ forks: [forkWithPinnedBehind] });
    render(<ForkTimeline />);

    await user.click(screen.getByRole('button', { name: '刷新' }));

    await waitFor(() => {
      expect(
        checkForkSyncNeeded.mock.calls.some(
          (call) => call[0] === 'tamina' && call[1] === 'pinned-behind-fork' && call[2] === 'dev',
        ),
      ).toBe(true);
    });

    // Sidebar "有更新" filter should include this fork even though default branch is identical
    const updateFilterBtn = screen.getByRole('button', { name: /有更新/ });
    expect(updateFilterBtn.textContent).toContain('1');
    await user.click(updateFilterBtn);
    expect(screen.getByText('tamina/pinned-behind-fork')).toBeInTheDocument();
  });
});
