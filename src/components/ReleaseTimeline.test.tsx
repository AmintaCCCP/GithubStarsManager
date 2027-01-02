import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { create } from 'zustand';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReleaseTimeline } from './ReleaseTimeline';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';
import {
  saveRepoReleaseRule,
  updateRepoMonitorHealthBatch,
} from '../services/releaseMonitorStorage';
import {
  resetLocalAppBackupCacheForTests,
  resetLocalAppScanCacheForTests,
} from '../features/releases/hooks/useLocalAppUpdater';
import { useAppStore } from '../store/useAppStore';
import { forceSyncToBackend } from '../services/autoSync';
import { GitHubApiService } from '../services/githubApi';
import {
  buildCommandSessionIdentity,
  clearPendingCommandAction,
  enqueuePendingCommandAction,
  peekPendingCommandAction,
} from '../features/command-palette/application/pendingCommandQueue';
import { defaultReleaseSourceSettings } from '../types';
import type {
  AssetFilter,
  CustomReleaseRepository,
  Release,
  ReleaseSourceId,
  Repository,
} from '../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
  normalizeRepoKey,
} from '../utils/releaseSources';
import * as assetCompatibility from '../utils/assetCompatibility';

const {
  markAllReleasesOnBackend,
  updateReleasesReadStatusOnBackend,
  releaseCardRenderCounts,
  analyzeReleaseSummary,
} = vi.hoisted(() => ({
  markAllReleasesOnBackend: vi.fn(),
  updateReleasesReadStatusOnBackend: vi.fn(),
  analyzeReleaseSummary: vi.fn(),
  releaseCardRenderCounts: {
    byReleaseId: new Map<number, number>(),
    allDownloadLinksByReleaseId: new Map<number, unknown[] | undefined>(),
    reset() {
      this.byReleaseId.clear();
      this.allDownloadLinksByReleaseId.clear();
    },
  },
}));

vi.mock('../services/aiService', () => ({
  AIService: class {
    analyzeReleaseSummary = analyzeReleaseSummary;
  },
}));

vi.mock('./ReleaseCard', async () => {
  const actual = await vi.importActual<typeof import('./ReleaseCard')>('./ReleaseCard');
  const ActualReleaseCard = actual.default;
  const TrackedReleaseCard = React.memo((props: Parameters<typeof ActualReleaseCard>[0]) => {
    releaseCardRenderCounts.byReleaseId.set(
      props.release.id,
      (releaseCardRenderCounts.byReleaseId.get(props.release.id) ?? 0) + 1,
    );
    releaseCardRenderCounts.allDownloadLinksByReleaseId.set(
      props.release.id,
      props.allDownloadLinks,
    );
    return <ActualReleaseCard {...props} />;
  });
  TrackedReleaseCard.displayName = 'TrackedReleaseCard';
  return { default: TrackedReleaseCard };
});
const deviceState = vi.hoisted(() => ({
  current: {
    platform: null as 'windows' | 'macos' | 'linux' | 'android' | null,
    architecture: undefined as 'x64' | 'arm64' | 'x86' | 'arm' | undefined,
    architectureSource: 'none' as 'ua-ch' | 'platform-string' | 'webgl' | 'none',
    architectureSettled: true,
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../services/githubApi', () => ({
  GitHubApiService: vi.fn(),
}));

vi.mock('../services/backendAdapter', () => ({
  backend: {
    markAllReleasesAsRead: markAllReleasesOnBackend,
    updateReleasesReadStatus: updateReleasesReadStatusOnBackend,
  },
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: vi.fn(),
}));

const toastMock = vi.fn();
const confirmMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    confirm: confirmMock,
  }),
}));

vi.mock('../hooks/useDeviceTarget', () => ({
  useDeviceTarget: () => deviceState.current,
}));

const repository: Repository = {
  id: 7,
  name: 'repo',
  full_name: 'owner/repo',
  description: null,
  html_url: 'https://github.com/owner/repo',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
  pushed_at: '2026-08-01T00:00:00.000Z',
  topics: [],
  owner: { login: 'owner', avatar_url: 'https://github.com/owner.png' },
};

// 带“资产已更新”标识的未读 Release：展开资产按钮会触发 markReleaseAsRead，
// 真实 store 会同时清空 updated_asset_ids 并生成新的 releases 数组。
const createRelease = (): Release => ({
  id: 101,
  tag_name: 'v1.0.0',
  name: null,
  body: null,
  published_at: '2026-08-20T00:00:00.000Z',
  html_url: 'https://github.com/owner/repo/releases/tag/v1.0.0',
  prerelease: false,
  repository: {
    id: repository.id,
    full_name: repository.full_name,
    name: repository.name,
  },
  assets: [
    {
      id: 501,
      name: 'app.zip',
      size: 1024,
      download_count: 3,
      browser_download_url: 'https://github.com/owner/repo/releases/download/v1.0.0/app.zip',
      content_type: 'application/zip',
      created_at: '2026-08-21T00:00:00.000Z',
      updated_at: '2026-08-21T00:00:00.000Z',
    },
  ],
  updated_asset_ids: [501],
});

let storeState: ReturnType<typeof createStoreState>;

const baseStoreState = () => ({
  releases: [createRelease()],
  repositories: [repository],
  releaseSubscriptions: new Set<number>([repository.id]),
  releaseSourceSettings: defaultReleaseSourceSettings,
  readReleases: new Set<number>(),
  githubToken: 'token',
  user: null as { id?: number; login?: string } | null,
  language: 'zh' as const,
  assetFilters: [] as AssetFilter[],
  addReleases: vi.fn(),
  upsertReleases: vi.fn(),
  markReleaseAsRead: vi.fn(),
  markAssetAsRead: vi.fn(),
  markAllReleasesAsRead: vi.fn(),
  batchUnsubscribeReleases: vi.fn(),
  removeReleasesByRepoFullName: vi.fn(),
  updateRepository: vi.fn(),
  updateRepositoriesMetadata: vi.fn(),
  removeReleaseSourceRepository: vi.fn(),
  updateReleaseSourceRepository: vi.fn(),
  updateReleaseSourceRepositories: vi.fn(),
  addReleaseSourceRepository: vi.fn(),
  removeReleaseSourceRepositoryByName: vi.fn(),
  releaseViewMode: 'list' as 'list' | 'timeline',
  releaseSelectedFilters: [] as string[],
  releaseSearchQuery: '',
  releaseExpandedRepositories: new Set<number>([7]),
  releaseIsRefreshing: false,
  setReleaseViewMode: vi.fn(),
  toggleReleaseSelectedFilter: vi.fn(),
  clearReleaseSelectedFilters: vi.fn(),
  setReleaseSearchQuery: vi.fn(),
  toggleReleaseExpandedRepository: vi.fn(),
  setReleaseIsRefreshing: vi.fn(),
  includePreRelease: false,
  setIncludePreRelease: vi.fn(),
  releaseShowMode: 'unread' as 'unread' | 'all',
  setReleaseShowMode: vi.fn(),
  releaseLatestMode: 'all' as const,
  setReleaseLatestMode: vi.fn(),
  setCurrentView: vi.fn(),
  rpcDownloadConfig: { enabled: false, host: '', secret: '' },
  backendApiSecret: '',
  aiConfigs: [] as Array<{
    id: string;
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  }>,
  activeAIConfig: null as string | null,
  aiCacheSettings: {
    releaseSummary: { enabled: true, retentionDays: 30 },
    discoveryAnalysis: { enabled: true, retentionDays: 30 },
  },
});

const createStoreState = (overrides: Partial<ReturnType<typeof baseStoreState>> = {}) => ({
  ...baseStoreState(),
  ...overrides,
});

const mockUseAppStore = vi.mocked(useAppStore);

const getMainContent = () => document.querySelector('.workspace-content') as HTMLElement;

const expectMainText = async (text: string) => {
  expect((await within(getMainContent()).findAllByText(text)).length).toBeGreaterThan(0);
};

const queryMainByText = (text: string) => {
  const matches = within(getMainContent()).queryAllByText(text);
  return matches.length > 0 ? matches[0] : null;
};

const wireStoreMocks = () => {
  storeState = createStoreState();

  mockUseAppStore.mockImplementation(((selector?: (s: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as unknown as typeof useAppStore);
  Object.assign(mockUseAppStore, {
    getState: vi.fn(() => storeState),
    setState: vi.fn(
      (
        update:
          Partial<typeof storeState> | ((state: typeof storeState) => Partial<typeof storeState>),
      ) => {
        const next = typeof update === 'function' ? update(storeState) : update;
        Object.assign(storeState, next);
      },
    ),
  });

  // 复刻真实 store 的 markReleaseAsRead 行为：标记已读并清空
  // updated_asset_ids 时会生成新的 releases 数组（引用变化）。
  markAllReleasesOnBackend.mockResolvedValue(undefined);
  updateReleasesReadStatusOnBackend.mockResolvedValue({ status: 'ok', missingIds: [] });
  storeState.markAllReleasesAsRead = vi.fn(() => {
    storeState.readReleases = new Set(storeState.releases.map((release) => release.id));
  });
  storeState.markReleaseAsRead = vi.fn((releaseId: number) => {
    storeState.readReleases = new Set(storeState.readReleases);
    storeState.readReleases.add(releaseId);
    storeState.releases = storeState.releases.map((r) =>
      r.id === releaseId && (r.updated_asset_ids?.length ?? 0) > 0
        ? { ...r, updated_asset_ids: [] }
        : r,
    );
  }) as unknown as typeof storeState.markReleaseAsRead;
};

beforeEach(() => {
  clearPendingCommandAction();
  deviceState.current = {
    platform: null,
    architecture: undefined,
    architectureSource: 'none',
    architectureSettled: true,
  };
});

describe('ReleaseTimeline unread snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deviceState.current = {
      platform: null,
      architecture: undefined,
      architectureSource: 'none',
      architectureSettled: true,
    };
    wireStoreMocks();
  });

  it('restores the prior read state when backend bulk mark-all fails', async () => {
    const user = userEvent.setup();
    storeState.readReleases = new Set([999]);
    markAllReleasesOnBackend.mockRejectedValueOnce(new Error('backend offline'));

    render(<ReleaseTimeline />);
    await user.click(screen.getByRole('button', { name: '全部已读 (1)' }));

    await waitFor(() => {
      expect(storeState.readReleases).toEqual(new Set([999]));
      expect(storeState.releases[0].updated_asset_ids).toEqual([501]);
      expect(toastMock).toHaveBeenCalledWith('标记全部已读失败', 'error');
    });
  });

  it('expanding an asset-updated release keeps it visible under unread-only mode', async () => {
    const user = userEvent.setup();
    render(<ReleaseTimeline />);

    const itemTexts = await screen.findAllByText('owner/repo');
    expect(itemTexts.length).toBeGreaterThan(0);

    await user.click(screen.getByRole('button', { name: '资产 (显示下载资产)' }));

    await waitFor(() => {
      expect(storeState.markReleaseAsRead).toHaveBeenCalledWith(101);
    });

    // 标记已读后条目必须保留在“仅显示未读”列表中，直到快照真正刷新
    await waitFor(() => {
      expect(screen.queryAllByText('owner/repo')).toHaveLength(itemTexts.length);
    });
    // 展开确实生效：资产行可见
    expect(await screen.findByText('app.zip')).toBeInTheDocument();
  });
});

const makeRepo = (id: number, name: string, fullName: string): Repository => ({
  ...repository,
  id,
  name,
  full_name: fullName,
});

const makeRepoRelease = (id: number, repo: Repository, assetNames: string[]): Release => ({
  id,
  tag_name: `v${id}`,
  name: null,
  body: null,
  published_at: '2026-08-20T00:00:00.000Z',
  html_url: `https://github.com/${repo.full_name}/releases/tag/v${id}`,
  prerelease: false,
  repository: { id: repo.id, full_name: repo.full_name, name: repo.name },
  assets: assetNames.map((name, index) => ({
    id: id * 100 + index,
    name,
    size: 1024,
    download_count: 0,
    browser_download_url: `https://github.com/${repo.full_name}/releases/download/v${id}/${name}`,
    content_type: 'application/zip',
    created_at: '2026-08-20T00:00:00.000Z',
    updated_at: '2026-08-20T00:00:00.000Z',
  })),
});

describe('ReleaseTimeline asset filter matching', () => {
  const beta = makeRepo(8, 'beta', 'owner/beta');
  const gamma = makeRepo(9, 'gamma', 'owner/gamma');

  // 复刻 issue #404 场景：Portable 过滤器；beta 的 Release 不含 Portable 字眼，
  // 但被加入「始终包含」列表，启用过滤器时必须照常出现。
  const portableFilter: AssetFilter = {
    id: 'f1',
    name: 'Portable',
    keywords: ['portable'],
    includeRepos: ['owner/beta'],
  };

  const activateFilter = (filter: AssetFilter = portableFilter) => {
    storeState.assetFilters = [filter];
    storeState.releaseSelectedFilters = ['f1'];
    storeState.releaseViewMode = 'timeline';
    storeState.releaseShowMode = 'all';
  };

  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
  });

  it('shows releases whose repo is on the include list even without keyword hits', async () => {
    storeState.repositories = [beta];
    storeState.releaseSubscriptions = new Set([beta.id]);
    storeState.releases = [makeRepoRelease(201, beta, ['beta-1.0.zip'])];
    activateFilter();

    render(<ReleaseTimeline />);
    await expectMainText('owner/beta');
  });

  it('hides releases that neither hit keywords nor sit on the include list', async () => {
    storeState.repositories = [gamma];
    storeState.releaseSubscriptions = new Set([gamma.id]);
    storeState.releases = [makeRepoRelease(301, gamma, ['tool-1.0.exe'])];
    activateFilter();

    render(<ReleaseTimeline />);
    expect(
      await screen.findByText('当前过滤器没有匹配到任何资产，请尝试其他过滤条件'),
    ).toBeInTheDocument();
    expect(queryMainByText('owner/gamma')).not.toBeInTheDocument();
  });

  it('shows keyword-matching releases when the filter is active', async () => {
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [makeRepoRelease(101, alpha, ['app-portable.zip'])];
    activateFilter();

    render(<ReleaseTimeline />);
    await expectMainText('owner/alpha');
  });

  it('lists only the keyword-matching assets and reveals the rest on demand', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    // app-setup.exe 不命中 portable 关键词：默认不列出，但可用「显示全部」展开
    storeState.releases = [makeRepoRelease(101, alpha, ['app-portable.zip', 'app-setup.exe'])];
    activateFilter();

    render(<ReleaseTimeline />);
    const assetToggles = await screen.findAllByRole('button', { name: '资产 (显示下载资产)' });
    await user.click(assetToggles[0]);

    expect(await screen.findByText('app-portable.zip')).toBeInTheDocument();
    expect(screen.queryByText('app-setup.exe')).not.toBeInTheDocument();

    // 卡片提供展开全部资产的入口，并在展开后允许收回
    await user.click(screen.getByRole('button', { name: '显示全部 2 个' }));
    expect(await screen.findByText('app-setup.exe')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '仅显示命中的 1 个' }));
    expect(screen.queryByText('app-setup.exe')).not.toBeInTheDocument();
  });

  it('keeps only assets whose names hit the include keywords (macos / arm64), source archives excluded', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    const release = makeRepoRelease(601, alpha, [
      'koreader-macos-11.0-arm64-v1.7z',
      'koreader-android-x86-v1.apk',
      'koreader-appimage-aarch64-latest-nightly',
    ]);
    // GitHub 为每个 Release 自动生成的源码归档伪资产：含 zip/mac 的都不该被展示
    release.zipball_url = 'https://github.com/owner/alpha/zipball/v601';
    release.tarball_url = 'https://github.com/owner/alpha/tarball/v601';
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [release];
    activateFilter({ id: 'f1', name: 'macOS', keywords: ['macos', 'arm64'] });

    render(<ReleaseTimeline />);
    const assetToggles = await screen.findAllByRole('button', { name: '资产 (显示下载资产)' });
    await user.click(assetToggles[0]);

    // 只保留名称含 macos 或 arm64 的那一项
    expect(await screen.findByText('koreader-macos-11.0-arm64-v1.7z')).toBeInTheDocument();
    expect(screen.queryByText('koreader-android-x86-v1.apk')).not.toBeInTheDocument();
    expect(screen.queryByText('koreader-appimage-aarch64-latest-nightly')).not.toBeInTheDocument();
    expect(screen.queryByText('Source code (v601.zip)')).not.toBeInTheDocument();
    expect(screen.queryByText('Source code (v601.tar.gz)')).not.toBeInTheDocument();
    // 3 个真实资产 + 2 个源码归档被折叠，计数跟随可见项
    expect(screen.getByText('(1)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '显示全部 5 个' })).toBeInTheDocument();
  });

  it('shows every asset of an always-included repository even when keywords miss them', async () => {
    const user = userEvent.setup();
    const beta = makeRepo(8, 'beta', 'owner/beta');
    storeState.repositories = [beta];
    storeState.releaseSubscriptions = new Set([beta.id]);
    storeState.releases = [makeRepoRelease(201, beta, ['beta-1.0.zip', 'beta-1.0.exe'])];
    // includeRepos 绕过关键词判断：该仓库的 Release 不受资产级裁剪
    activateFilter({
      id: 'f1',
      name: 'Portable',
      keywords: ['portable'],
      includeRepos: ['owner/beta'],
    });

    render(<ReleaseTimeline />);
    const assetToggles = await screen.findAllByRole('button', { name: '资产 (显示下载资产)' });
    await user.click(assetToggles[0]);

    expect(await screen.findByText('beta-1.0.zip')).toBeInTheDocument();
    expect(screen.getByText('beta-1.0.exe')).toBeInTheDocument();
    expect(
      within(getMainContent()).queryByRole('button', { name: /显示全部/ }),
    ).not.toBeInTheDocument();
  });

  it('ignores the auto-generated source archives when matching include keywords', async () => {
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    const beta = makeRepo(8, 'beta', 'owner/beta');
    // 复刻线上误报：GitHub 给每个 Release 都挂 "Source code (<tag>.zip)"，
    // 于是只要关键词里有 zip，零资产或纯 .whl 的 Release 也会出现在过滤结果里。
    const whlOnly = makeRepoRelease(101, alpha, ['mineru-4.0.0-py3-none-any.whl']);
    whlOnly.zipball_url = 'https://github.com/owner/alpha/zipball/v101';
    whlOnly.tarball_url = 'https://github.com/owner/alpha/tarball/v101';
    const realZip = makeRepoRelease(201, beta, ['app-1.0.zip']);
    realZip.zipball_url = 'https://github.com/owner/beta/zipball/v201';

    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id]);
    storeState.releases = [whlOnly, realZip];
    activateFilter({ id: 'f1', name: 'Zip', keywords: ['zip'] });

    render(<ReleaseTimeline />);
    await expectMainText('owner/beta');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
  });

  it('sanitizes monorepo tag names in source archive labels', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    const release = makeRepoRelease(701, alpha, ['app.zip']);
    release.tag_name = 'packages/app/v7.0.0';
    release.zipball_url = 'https://github.com/owner/alpha/zipball/packages%2Fapp%2Fv7.0.0';
    release.tarball_url = 'https://github.com/owner/alpha/tarball/packages%2Fapp%2Fv7.0.0';

    storeState = createStoreState({
      repositories: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [release],
      releaseShowMode: 'all',
      releaseViewMode: 'timeline',
      releaseSelectedFilters: [],
    });

    render(<ReleaseTimeline />);
    const assetToggles = await screen.findAllByRole('button', { name: '资产 (显示下载资产)' });
    await user.click(assetToggles[0]);

    expect(await screen.findByText('Source code (packages_app_v7.0.0.zip)')).toBeInTheDocument();
    expect(await screen.findByText('Source code (packages_app_v7.0.0.tar.gz)')).toBeInTheDocument();
  });
});

describe('ReleaseTimeline per-filter repository exclusions', () => {
  const beta = makeRepo(8, 'beta', 'owner/beta');
  const gamma = makeRepo(9, 'gamma', 'owner/gamma');
  const alpha = makeRepo(7, 'alpha', 'owner/alpha');

  const activate = (filters: AssetFilter[], selectedIds: string[]) => {
    storeState.assetFilters = filters;
    storeState.releaseSelectedFilters = selectedIds;
    storeState.releaseViewMode = 'timeline';
    storeState.releaseShowMode = 'all';
    storeState.releaseLatestMode = 'all';
  };

  const expectVisible = async (fullName: string) => {
    await expectMainText(fullName);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
  });

  it('hides a release whose repo is always-excluded even with keyword hits and include listing', async () => {
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [makeRepoRelease(101, alpha, ['app.zip'])];
    activate(
      [
        {
          id: 'f1',
          name: 'Zip',
          keywords: ['zip'],
          includeRepos: ['owner/alpha'],
          alwaysExcludeRepos: ['owner/alpha'],
        },
      ],
      ['f1'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('当前过滤器没有匹配到任何资产，请尝试其他过滤条件');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
  });

  it('lets always-include bypass the same filter\u2019s exclude keywords', async () => {
    storeState.repositories = [beta];
    storeState.releaseSubscriptions = new Set([beta.id]);
    // 资产名同时命中包含词与排除词，但仓库被始终包含 → 绕过关键词判断
    storeState.releases = [makeRepoRelease(201, beta, ['beta-app.zip'])];
    activate(
      [
        {
          id: 'f1',
          name: 'App',
          keywords: ['app'],
          excludeKeywords: ['beta'],
          includeRepos: ['owner/beta'],
        },
      ],
      ['f1'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('owner/beta');
  });

  it('shows only whitelisted repositories for a pure includeRepos filter', async () => {
    storeState.repositories = [beta, gamma];
    storeState.releaseSubscriptions = new Set([beta.id, gamma.id]);
    storeState.releases = [
      makeRepoRelease(201, beta, ['beta-1.0.zip']),
      makeRepoRelease(301, gamma, ['gamma-1.0.zip']),
    ];
    activate([{ id: 'f1', name: 'Beta only', keywords: [], includeRepos: ['owner/beta'] }], ['f1']);

    render(<ReleaseTimeline />);
    await expectVisible('owner/beta');
    expect(queryMainByText('owner/gamma')).not.toBeInTheDocument();
  });

  it('shows every other repository for a pure alwaysExcludeRepos filter', async () => {
    storeState.repositories = [beta, gamma];
    storeState.releaseSubscriptions = new Set([beta.id, gamma.id]);
    storeState.releases = [
      makeRepoRelease(201, beta, ['beta-1.0.zip']),
      makeRepoRelease(301, gamma, ['gamma-1.0.zip']),
    ];
    activate(
      [{ id: 'f1', name: 'No gamma', keywords: [], alwaysExcludeRepos: ['owner/gamma'] }],
      ['f1'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('owner/beta');
    expect(queryMainByText('owner/gamma')).not.toBeInTheDocument();
  });

  it('hides releases whose real assets are all excluded, even when pseudo assets survive', async () => {
    const excluded = makeRepoRelease(401, alpha, ['app-setup.exe']);
    excluded.zipball_url = 'https://github.com/owner/alpha/zipball/v401';
    const noRealAssets = makeRepoRelease(402, beta, []);
    noRealAssets.zipball_url = 'https://github.com/owner/beta/zipball/v402';
    const surviving = makeRepoRelease(403, gamma, ['app.zip', 'app-setup.exe']);
    surviving.zipball_url = 'https://github.com/owner/gamma/zipball/v403';

    storeState.repositories = [alpha, beta, gamma];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id, gamma.id]);
    storeState.releases = [excluded, noRealAssets, surviving];
    activate([{ id: 'f1', name: 'No setup', keywords: [], excludeKeywords: ['setup'] }], ['f1']);

    render(<ReleaseTimeline />);
    await expectVisible('owner/gamma');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
    expect(queryMainByText('owner/beta')).not.toBeInTheDocument();
  });

  it('keeps pseudo-asset name matching when include keywords are present (preset-source regression)', async () => {
    const release = makeRepoRelease(501, alpha, ['binary.bin']);
    release.zipball_url = 'https://github.com/owner/alpha/zipball/v501';

    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [release];
    // preset-source 不在 assetFilters 中时由 PRESET_FILTERS 常量兜底
    activate([], ['preset-source']);

    render(<ReleaseTimeline />);
    await expectVisible('owner/alpha');
  });

  it('does not let one filter\u2019s exclusion veto another filter\u2019s match (OR across filters)', async () => {
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [makeRepoRelease(101, alpha, ['app-portable.zip'])];
    activate(
      [
        { id: 'f1', name: 'Portable', keywords: ['portable'] },
        { id: 'f2', name: 'No alpha', keywords: [], alwaysExcludeRepos: ['owner/alpha'] },
      ],
      ['f1', 'f2'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('owner/alpha');
  });

  it('hides a release only when every selected filter misses it', async () => {
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [makeRepoRelease(101, alpha, ['app.zip'])];
    activate(
      [
        { id: 'f1', name: 'Deb only', keywords: ['deb'] },
        { id: 'f2', name: 'No alpha', keywords: [], alwaysExcludeRepos: ['owner/alpha'] },
      ],
      ['f1', 'f2'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('当前过滤器没有匹配到任何资产，请尝试其他过滤条件');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
  });

  it('matches repository keys case-insensitively for exclusions and includes', async () => {
    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id]);
    storeState.releases = [
      makeRepoRelease(101, alpha, ['alpha-1.0.zip']),
      makeRepoRelease(201, beta, ['beta-1.0.zip']),
    ];
    activate(
      [
        {
          id: 'f1',
          name: 'Case',
          keywords: [],
          includeRepos: ['OWNER/BETA'],
          alwaysExcludeRepos: ['OWNER/ALPHA'],
        },
      ],
      ['f1'],
    );

    render(<ReleaseTimeline />);
    await expectVisible('owner/beta');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
  });

  it('hides repositories outside both lists when a filter combines include and exclude repos', async () => {
    const delta = makeRepo(10, 'delta', 'owner/delta');
    storeState.repositories = [alpha, beta, delta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id, delta.id]);
    storeState.releases = [
      makeRepoRelease(101, alpha, ['alpha-1.0.zip']),
      makeRepoRelease(201, beta, ['beta-1.0.zip']),
      makeRepoRelease(401, delta, ['delta-1.0.zip']),
    ];
    activate(
      [
        {
          id: 'f1',
          name: 'Beta minus alpha',
          keywords: [],
          includeRepos: ['owner/beta'],
          alwaysExcludeRepos: ['owner/alpha'],
        },
      ],
      ['f1'],
    );

    render(<ReleaseTimeline />);
    // 包含列表内的仓库显示；排除列表与两组之外的仓库都隐藏
    await expectVisible('owner/beta');
    expect(queryMainByText('owner/alpha')).not.toBeInTheDocument();
    expect(queryMainByText('owner/delta')).not.toBeInTheDocument();
  });
});

describe('ReleaseTimeline context sidebar migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
  });

  it('renders exactly one releases sidebar with inbox controls while main content keeps its own tools', () => {
    render(<ReleaseTimeline />);

    const sidebars = document.querySelectorAll('[data-context-sidebar="releases"]');
    expect(sidebars).toHaveLength(1);

    const sidebar = sidebars[0];
    expect(
      within(sidebar as HTMLElement).getByRole('button', { name: /^全部 Release/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(within(sidebar as HTMLElement).getByRole('button', { name: /^未读/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      within(sidebar as HTMLElement).getByRole('button', { name: '显示全部版本' }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(
      within(sidebar as HTMLElement).getByRole('button', { name: /^仅显示最新版本/ }),
    ).toHaveAttribute('aria-pressed', 'false');
    expect(sidebar.querySelector('[role="switch"][aria-label="包含 Pre-release"]')).toBeNull();
    expect(sidebar.querySelectorAll('button[title="Release 来源设置"]')).toHaveLength(1);

    const mainContent = document.querySelector('.workspace-content');
    expect(mainContent).not.toBeNull();
    expect(mainContent?.querySelector('input[placeholder="搜索Release…"]')).not.toBeNull();
    expect(mainContent?.querySelector('[aria-label="视图模式"]')).not.toBeNull();
    expect(
      within(mainContent as HTMLElement).getByRole('switch', { name: '包含 Pre-release' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '全部已读 (1)' })).toHaveLength(1);
    expect(
      within(sidebar as HTMLElement).getByRole('button', { name: '新建过滤器' }),
    ).toBeInTheDocument();
    expect(
      within(mainContent as HTMLElement).queryByRole('button', { name: '新建过滤器' }),
    ).not.toBeInTheDocument();
    expect(within(mainContent as HTMLElement).queryAllByText('来源设置')).toHaveLength(0);
    expect(screen.queryAllByText('仓库分类')).toHaveLength(0);
  });

  it('routes Display range changes through the store action', async () => {
    const user = userEvent.setup();
    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    await user.click(within(sidebar).getByRole('button', { name: /^全部 Release/ }));

    expect(storeState.setReleaseShowMode).toHaveBeenCalledWith('all');
  });

  it('expands and collapses the release source list', async () => {
    const user = userEvent.setup();
    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    const sourceList = sidebar.querySelector('#release-source-list');
    expect(sourceList).not.toBeNull();

    const collapseButton = within(sidebar).getByRole('button', { name: '收起来源' });
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true');
    await user.click(collapseButton);

    expect(within(sidebar).getByRole('button', { name: '展开来源' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(sidebar.querySelector('#release-source-list')).toBeNull();

    await user.click(within(sidebar).getByRole('button', { name: '展开来源' }));
    expect(sidebar.querySelector('#release-source-list')).not.toBeNull();
  });

  it('filters a release source by exact normalized repository name and counts by name', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    const beta = makeRepo(8, 'beta', 'owner/beta');
    const alphaRelease = makeRepoRelease(101, alpha, ['alpha.zip']);
    const betaRelease = makeRepoRelease(201, beta, ['beta.zip']);
    betaRelease.body = 'This release mentions owner/alpha in its body.';
    alphaRelease.repository.id = -1001;
    betaRelease.repository.id = -1002;
    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id]);
    storeState.releases = [alphaRelease, betaRelease];
    storeState.releaseShowMode = 'all';

    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    const alphaSource = sidebar.querySelector('button[title^="owner/alpha"]') as HTMLButtonElement;
    expect(alphaSource).toHaveTextContent('1');
    expect(within(getMainContent()).getAllByText('owner/beta').length).toBeGreaterThan(0);

    await user.click(alphaSource);

    expect(alphaSource).toHaveAttribute('aria-pressed', 'true');
    expect(within(getMainContent()).getAllByText('owner/alpha').length).toBeGreaterThan(0);
    expect(within(getMainContent()).queryAllByText('owner/beta')).toHaveLength(0);

    await user.click(alphaSource);

    expect(alphaSource).toHaveAttribute('aria-pressed', 'false');
    expect(within(getMainContent()).getAllByText('owner/beta').length).toBeGreaterThan(0);
  });

  it('keeps the sidebar controls disabled in the no-subscription empty state', () => {
    storeState.releases = [];
    storeState.releaseSubscriptions = new Set<number>();

    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]');
    expect(sidebar).not.toBeNull();

    const displayButton = within(sidebar as HTMLElement).getByRole('button', {
      name: /^全部 Release/,
    });
    const versionButton = within(sidebar as HTMLElement).getByRole('button', {
      name: '显示全部版本',
    });
    const mainContent = document.querySelector('.workspace-content') as HTMLElement;
    const preReleaseSwitch = within(mainContent).getByRole('switch', { name: '包含 Pre-release' });
    const sourceButton = sidebar?.querySelector('button[title="Release 来源设置"]') as HTMLElement;
    expect(displayButton).toHaveAttribute('disabled');
    expect(versionButton).toHaveAttribute('disabled');
    expect(preReleaseSwitch).toHaveAttribute('disabled');
    expect(sourceButton).not.toHaveAttribute('disabled');

    expect(screen.getByRole('heading', { level: 1, name: 'Release时间线' })).toBeInTheDocument();
    expect(screen.getByText('没有Release订阅')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-context-sidebar="releases"]')).toHaveLength(1);
  });

  it('keeps the sidebar controls disabled in the subscribed-but-no-releases empty state', () => {
    storeState.releases = [];

    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]');
    expect(sidebar).not.toBeNull();

    const displayButton = within(sidebar as HTMLElement).getByRole('button', {
      name: /^全部 Release/,
    });
    const versionButton = within(sidebar as HTMLElement).getByRole('button', {
      name: '显示全部版本',
    });
    const mainContent = document.querySelector('.workspace-content') as HTMLElement;
    const preReleaseSwitch = within(mainContent).getByRole('switch', { name: '包含 Pre-release' });
    const sourceButton = sidebar?.querySelector('button[title="Release 来源设置"]') as HTMLElement;
    expect(displayButton).not.toHaveAttribute('disabled');
    expect(versionButton).not.toHaveAttribute('disabled');
    expect(preReleaseSwitch).not.toHaveAttribute('disabled');
    expect(sourceButton).not.toHaveAttribute('disabled');

    expect(screen.getByText('没有最近的Release')).toBeInTheDocument();
    expect(within(mainContent).getByRole('button', { name: '刷新' })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-context-sidebar="releases"]')).toHaveLength(1);
  });
});

describe('ReleaseTimeline current-system built-in filter', () => {
  const alpha = makeRepo(7, 'alpha', 'owner/alpha');
  const macDevice = {
    platform: 'macos' as const,
    architecture: 'arm64' as const,
    architectureSource: 'ua-ch' as const,
    architectureSettled: true,
  };

  const activateCurrentSystem = () => {
    storeState.repositories = [alpha];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releaseSelectedFilters = ['builtin-current-system'];
    storeState.releaseShowMode = 'all';
    storeState.releaseViewMode = 'timeline';
    storeState.releaseLatestMode = 'all';
  };

  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
  });

  it('renders the built-in row first with its badge and no edit/delete actions', () => {
    render(<ReleaseTimeline />);
    const panel = document.querySelector('#asset-filter-panel') as HTMLElement;
    const firstRow = panel.querySelector('.app-side-filter-row') as HTMLElement;

    expect(firstRow).toHaveTextContent('当前系统');
    expect(within(firstRow).getByText('内置')).toBeInTheDocument();
    expect(within(firstRow).queryByTitle('编辑')).not.toBeInTheDocument();
    expect(within(firstRow).queryByTitle('删除')).not.toBeInTheDocument();
  });

  it('keeps the device line on its own row so the fixed-height row cannot clip it', () => {
    deviceState.current = macDevice;
    render(<ReleaseTimeline />);
    const firstRow = document.querySelector('.app-side-filter-row') as HTMLElement;
    const deviceLine = within(firstRow).getByText(/macOS/);

    expect(deviceLine).toHaveClass('truncate');
    expect(firstRow.querySelector('.app-side-item')).toHaveClass('app-side-multiline-label');
  });

  it('filters both releases and default assets by the detected device', async () => {
    const user = userEvent.setup();
    deviceState.current = macDevice;
    activateCurrentSystem();
    storeState.releases = [
      makeRepoRelease(701, alpha, ['App-arm64.dmg', 'App-setup.exe', 'App-x86_64.AppImage']),
    ];

    render(<ReleaseTimeline />);
    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    expect(within(sidebar).getByRole('button', { name: /当前系统/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(await screen.findByRole('button', { name: '资产 (显示下载资产)' }));
    expect(await screen.findByText('App-arm64.dmg')).toBeInTheDocument();
    expect(screen.queryByText('App-setup.exe')).not.toBeInTheDocument();
    expect(screen.queryByText('App-x86_64.AppImage')).not.toBeInTheDocument();
  });

  it('never empties the list when the device platform cannot be detected', async () => {
    activateCurrentSystem();
    storeState.releases = [makeRepoRelease(702, alpha, ['App-setup.exe'])];

    render(<ReleaseTimeline />);
    await expectMainText('owner/alpha');
  });

  it('takes the OR of the built-in filter and regular filters at release level', async () => {
    const user = userEvent.setup();
    deviceState.current = macDevice;
    activateCurrentSystem();
    storeState.releaseSelectedFilters = ['builtin-current-system', 'preset-windows'];
    storeState.releases = [makeRepoRelease(703, alpha, ['App-arm64.dmg', 'App-setup.exe'])];

    render(<ReleaseTimeline />);
    await expectMainText('owner/alpha');
    await user.click(await screen.findByRole('button', { name: '资产 (显示下载资产)' }));
    expect(await screen.findByText('App-arm64.dmg')).toBeInTheDocument();
    expect(await screen.findByText('App-setup.exe')).toBeInTheDocument();
  });

  it('clears the built-in selection with clear-all', async () => {
    const user = userEvent.setup();
    deviceState.current = macDevice;
    activateCurrentSystem();
    storeState.releases = [makeRepoRelease(704, alpha, ['App-arm64.dmg'])];

    render(<ReleaseTimeline />);
    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    await user.click(within(sidebar).getByTitle('清除所有筛选'));
    expect(storeState.clearReleaseSelectedFilters).toHaveBeenCalledTimes(1);
  });

  it('shows a device-specific empty state with a turn-off action', async () => {
    const user = userEvent.setup();
    deviceState.current = macDevice;
    activateCurrentSystem();
    storeState.releases = [makeRepoRelease(705, alpha, ['App-setup.exe'])];

    render(<ReleaseTimeline />);
    expect(
      await screen.findByText('没有找到适用于 macOS · Apple Silicon 的资产'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '关闭「当前系统」过滤器' }));
    expect(storeState.toggleReleaseSelectedFilter).toHaveBeenCalledWith('builtin-current-system');
  });

  it('does not blame the device filter when the search box hides everything', async () => {
    deviceState.current = macDevice;
    activateCurrentSystem();
    storeState.releases = [makeRepoRelease(706, alpha, ['App-arm64.dmg'])];
    storeState.releaseSearchQuery = 'no-such-release';

    render(<ReleaseTimeline />);
    expect(
      await screen.findByText('当前过滤器没有匹配到任何资产，请尝试其他过滤条件'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/没有找到适用于/)).not.toBeInTheDocument();
  });

  it('skips evaluateCurrentSystem while inactive on mount and refresh, and evaluates once active', async () => {
    const evaluateSpy = vi.spyOn(assetCompatibility, 'evaluateCurrentSystem');
    try {
      deviceState.current = macDevice;
      storeState.repositories = [alpha];
      storeState.releaseSubscriptions = new Set([alpha.id]);
      storeState.releaseSelectedFilters = [];
      storeState.releaseShowMode = 'all';
      storeState.releaseViewMode = 'timeline';
      storeState.releaseLatestMode = 'all';
      storeState.releases = [makeRepoRelease(707, alpha, ['App-arm64.dmg', 'App-setup.exe'])];

      const { rerender } = render(<ReleaseTimeline />);
      await expectMainText('owner/alpha');
      expect(evaluateSpy).not.toHaveBeenCalled();

      // Simulating a refresh with new release objects while filter stays inactive
      storeState.releases = [
        makeRepoRelease(707, alpha, ['App-arm64.dmg', 'App-setup.exe']),
        makeRepoRelease(708, alpha, ['App-v2-arm64.dmg', 'App-v2-setup.exe']),
      ];
      rerender(<ReleaseTimeline />);
      expect(evaluateSpy).not.toHaveBeenCalled();

      // Enabling the current system filter evaluates all subscribed releases
      storeState.releaseSelectedFilters = ['builtin-current-system'];
      rerender(<ReleaseTimeline />);
      expect(evaluateSpy).toHaveBeenCalledTimes(2);

      // Disabling it again performs no additional evaluations
      evaluateSpy.mockClear();
      storeState.releaseSelectedFilters = [];
      rerender(<ReleaseTimeline />);
      expect(evaluateSpy).not.toHaveBeenCalled();
    } finally {
      evaluateSpy.mockRestore();
    }
  });
});

describe('ReleaseTimeline sidebar release source UX', () => {
  const wireMutatingSourceActions = () => {
    vi.mocked(forceSyncToBackend).mockResolvedValue(undefined);

    storeState.updateRepository = vi.fn((updated: Repository) => {
      storeState.repositories = storeState.repositories.map((repo) =>
        repo.id === updated.id ? updated : repo,
      );
    });
    storeState.batchUnsubscribeReleases = vi.fn((repoIds: number[]) => {
      const next = new Set(storeState.releaseSubscriptions);
      repoIds.forEach((id) => next.delete(id));
      storeState.releaseSubscriptions = next;
    });
    storeState.updateReleaseSourceRepository = vi.fn(
      (sourceId: ReleaseSourceId, fullName: string, updates: Partial<CustomReleaseRepository>) => {
        const listKey =
          sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
            ? 'watchCustomReleaseRepos'
            : 'customReleaseRepos';
        const targetKey = normalizeRepoKey(fullName);
        storeState.releaseSourceSettings = {
          ...storeState.releaseSourceSettings,
          [listKey]: storeState.releaseSourceSettings[listKey].map((repo) =>
            normalizeRepoKey(repo.full_name) === targetKey ? { ...repo, ...updates } : repo,
          ),
        };
      },
    );
    storeState.removeReleaseSourceRepository = vi.fn(
      (sourceId: ReleaseSourceId, fullName: string) => {
        const listKey =
          sourceId === WATCH_CUSTOM_RELEASE_SOURCE_ID
            ? 'watchCustomReleaseRepos'
            : 'customReleaseRepos';
        const targetKey = normalizeRepoKey(fullName);
        storeState.releaseSourceSettings = {
          ...storeState.releaseSourceSettings,
          [listKey]: storeState.releaseSourceSettings[listKey].filter(
            (repo) => normalizeRepoKey(repo.full_name) !== targetKey,
          ),
        };
      },
    );
    storeState.removeReleasesByRepoFullName = vi.fn((fullName: string) => {
      const targetKey = normalizeRepoKey(fullName);
      const removedRepoIds = new Set(
        storeState.releases
          .filter((release) => normalizeRepoKey(release.repository.full_name) === targetKey)
          .map((release) => release.repository.id),
      );
      storeState.releases = storeState.releases.filter(
        (release) => normalizeRepoKey(release.repository.full_name) !== targetKey,
      );
      const remainingReleaseIds = new Set(storeState.releases.map((release) => release.id));
      storeState.readReleases = new Set(
        Array.from(storeState.readReleases).filter((releaseId) =>
          remainingReleaseIds.has(releaseId),
        ),
      );
      const nextExpanded = new Set(storeState.releaseExpandedRepositories);
      removedRepoIds.forEach((id) => nextExpanded.delete(id));
      storeState.releaseExpandedRepositories = nextExpanded;
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
    wireMutatingSourceActions();
  });

  it('renders Bell, Eye, and Link2 subscription source icons instead of PackageOpen and enriches titles', () => {
    const starredRepo = makeRepo(7, 'starred-app', 'owner/starred-app');
    const watchRepo = createCustomReleaseRepository(
      'owner/watch-app',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const customRepo = createCustomReleaseRepository('owner/custom-app', CUSTOM_RELEASE_SOURCE_ID)!;
    const multiRepo = makeRepo(8, 'multi-app', 'owner/multi-app');
    const multiWatch = createCustomReleaseRepository(
      'owner/multi-app',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const multiCustom = createCustomReleaseRepository('owner/multi-app', CUSTOM_RELEASE_SOURCE_ID)!;

    storeState.repositories = [starredRepo, multiRepo];
    storeState.releaseSubscriptions = new Set([starredRepo.id, multiRepo.id]);
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [watchRepo, multiWatch],
      customReleaseRepos: [customRepo, multiCustom],
    };

    render(<ReleaseTimeline />);

    const sourceList = document.querySelector('#release-source-list') as HTMLElement;
    expect(sourceList).not.toBeNull();
    expect(sourceList.querySelector('svg.lucide-package-open')).toBeNull();

    const rows = sourceList.querySelectorAll('.app-side-source-row');
    expect(rows).toHaveLength(4);

    // No nested button inside button
    rows.forEach((row) => {
      expect(row.querySelector('button button')).toBeNull();
    });

    const starredButton = sourceList.querySelector(
      'button[title^="owner/starred-app"]',
    ) as HTMLButtonElement;
    expect(starredButton).toHaveAttribute('title', expect.stringContaining('星标订阅'));
    expect(starredButton.querySelector('svg.lucide-bell')).not.toBeNull();

    const watchButton = sourceList.querySelector(
      'button[title^="owner/watch-app"]',
    ) as HTMLButtonElement;
    expect(watchButton).toHaveAttribute('title', expect.stringContaining('Watch 仓库'));
    expect(watchButton.querySelector('svg.lucide-eye')).not.toBeNull();

    const customButton = sourceList.querySelector(
      'button[title^="owner/custom-app"]',
    ) as HTMLButtonElement;
    expect(customButton).toHaveAttribute('title', expect.stringContaining('自定义订阅'));
    expect(customButton.querySelector('svg[class*="lucide-link"]')).not.toBeNull();

    const multiButton = sourceList.querySelector(
      'button[title^="owner/multi-app"]',
    ) as HTMLButtonElement;
    expect(multiButton).toHaveAttribute('title', expect.stringContaining('星标订阅'));
    expect(multiButton).toHaveAttribute('title', expect.stringContaining('Watch 仓库'));
    expect(multiButton).toHaveAttribute('title', expect.stringContaining('自定义订阅'));
    expect(multiButton.querySelector('svg.lucide-bell')).not.toBeNull();
    expect(multiButton.querySelector('svg.lucide-eye')).not.toBeNull();
    expect(multiButton.querySelector('svg[class*="lucide-link"]')).not.toBeNull();
  });

  it('opens the unsubscribe modal from the delete button even when the repository has 0 releases', async () => {
    const user = userEvent.setup();
    const customRepo = createCustomReleaseRepository(
      'owner/zero-release-repo',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    storeState.repositories = [];
    storeState.releaseSubscriptions = new Set();
    storeState.releases = [];
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [customRepo],
    };

    render(<ReleaseTimeline />);

    const deleteButton = screen.getByRole('button', { name: '取消订阅 owner/zero-release-repo' });
    await user.click(deleteButton);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('取消订阅 Release')).toBeInTheDocument();
    expect(within(dialog).getByText('owner/zero-release-repo')).toBeInTheDocument();
    expect(within(dialog).getByText('自定义订阅')).toBeInTheDocument();
    expect(within(dialog).getByText('从自定义订阅列表中移除')).toBeInTheDocument();
  });

  it('unsubscribes a starred repository on confirm and removes cached releases', async () => {
    const user = userEvent.setup();
    const starredRepo = makeRepo(7, 'alpha', 'owner/alpha');
    storeState.repositories = [starredRepo];
    storeState.releaseSubscriptions = new Set([starredRepo.id]);
    storeState.releases = [makeRepoRelease(101, starredRepo, ['alpha.zip'])];
    storeState.releaseShowMode = 'all';

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/alpha' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(storeState.updateRepository).toHaveBeenCalledWith(
        expect.objectContaining({
          id: starredRepo.id,
          subscribed_to_releases: false,
        }),
      );
      expect(storeState.batchUnsubscribeReleases).toHaveBeenCalledWith([starredRepo.id]);
      expect(storeState.removeReleasesByRepoFullName).toHaveBeenCalledWith('owner/alpha');
      expect(forceSyncToBackend).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('hides a Watch repository via release_hidden: true instead of deleting it', async () => {
    const user = userEvent.setup();
    const watchRepo = createCustomReleaseRepository(
      'owner/watched-repo',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    storeState.repositories = [];
    storeState.releaseSubscriptions = new Set();
    storeState.releases = [
      makeRepoRelease(
        201,
        {
          ...repository,
          id: watchRepo.id,
          name: watchRepo.name,
          full_name: watchRepo.full_name,
        },
        ['watched.zip'],
      ),
    ];
    storeState.releaseShowMode = 'all';
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [watchRepo],
      customReleaseRepos: [],
    };

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/watched-repo' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(storeState.updateReleaseSourceRepository).toHaveBeenCalledWith(
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        'owner/watched-repo',
        {
          release_hidden: true,
          has_fetched_releases: false,
          last_release_fetch_time: undefined,
        },
      );
      expect(storeState.removeReleaseSourceRepository).not.toHaveBeenCalled();
      expect(storeState.removeReleasesByRepoFullName).toHaveBeenCalledWith('owner/watched-repo');
    });
  });

  it('removes a Custom repository via removeReleaseSourceRepository on confirm', async () => {
    const user = userEvent.setup();
    const customRepo = createCustomReleaseRepository(
      'owner/custom-repo',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    storeState.repositories = [];
    storeState.releaseSubscriptions = new Set();
    storeState.releases = [];
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [customRepo],
    };

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/custom-repo' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(storeState.removeReleaseSourceRepository).toHaveBeenCalledWith(
        CUSTOM_RELEASE_SOURCE_ID,
        'owner/custom-repo',
      );
      expect(storeState.removeReleasesByRepoFullName).toHaveBeenCalledWith('owner/custom-repo');
    });
  });

  it('supports unsubscribing all or a subset of sources for multi-source repositories', async () => {
    const user = userEvent.setup();
    const starredRepo = makeRepo(7, 'shared-repo', 'owner/shared-repo');
    const customRepo = createCustomReleaseRepository(
      'owner/shared-repo',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    storeState.repositories = [starredRepo];
    storeState.releaseSubscriptions = new Set([starredRepo.id]);
    storeState.releases = [makeRepoRelease(301, starredRepo, ['shared.zip'])];
    storeState.releaseShowMode = 'all';
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [customRepo],
    };

    const { rerender } = render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/shared-repo' }));
    const dialog = await screen.findByRole('dialog');

    const starredCheckbox = within(dialog).getByRole('checkbox', { name: /星标订阅/ });
    const customCheckbox = within(dialog).getByRole('checkbox', { name: /自定义订阅/ });
    expect(starredCheckbox).toBeChecked();
    expect(customCheckbox).toBeChecked();

    // Unchecking both disables Confirm
    await user.click(starredCheckbox);
    await user.click(customCheckbox);
    expect(within(dialog).getByRole('button', { name: '确认取消订阅' })).toBeDisabled();

    // Re-check only custom source: starred stays active so releases are kept
    await user.click(customCheckbox);
    expect(within(dialog).getByRole('button', { name: '确认取消订阅' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(storeState.removeReleaseSourceRepository).toHaveBeenCalledWith(
        CUSTOM_RELEASE_SOURCE_ID,
        'owner/shared-repo',
      );
      expect(storeState.batchUnsubscribeReleases).not.toHaveBeenCalled();
      expect(storeState.removeReleasesByRepoFullName).not.toHaveBeenCalled();
    });

    // Re-render and unsubscribe remaining starred source
    rerender(<ReleaseTimeline />);
    await user.click(screen.getByRole('button', { name: '取消订阅 owner/shared-repo' }));
    const singleDialog = await screen.findByRole('dialog');
    await user.click(within(singleDialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(storeState.batchUnsubscribeReleases).toHaveBeenCalledWith([starredRepo.id]);
      expect(storeState.removeReleasesByRepoFullName).toHaveBeenCalledWith('owner/shared-repo');
    });
  });

  it('rolls back store state and keeps the modal open when backend sync fails', async () => {
    const user = userEvent.setup();
    const customRepo = createCustomReleaseRepository('owner/fail-repo', CUSTOM_RELEASE_SOURCE_ID)!;
    storeState.repositories = [];
    storeState.releaseSubscriptions = new Set();
    storeState.releases = [];
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [customRepo],
    };
    vi.mocked(forceSyncToBackend).mockRejectedValueOnce(new Error('network error'));

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/fail-repo' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
      expect(toastMock).toHaveBeenCalledWith('取消订阅失败，请检查后端连接。', 'error');
      expect(storeState.releaseSourceSettings.customReleaseRepos).toHaveLength(1);
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('preserves concurrent store updates when handleUnsubscribeReleaseSource rolls back on sync failure', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    alpha.subscribed_to_releases = true;
    const beta = makeRepo(8, 'beta', 'owner/beta');
    const gamma = makeRepo(9, 'gamma', 'owner/gamma');
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaCustom = createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!;
    const otherCustom = createCustomReleaseRepository('owner/other', CUSTOM_RELEASE_SOURCE_ID)!;
    const concurrentCustom = createCustomReleaseRepository(
      'owner/gamma',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaRelease = makeRepoRelease(101, alpha, ['alpha.zip']);
    const gammaRelease = makeRepoRelease(999, gamma, ['gamma.zip']);

    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [alphaRelease];
    storeState.readReleases = new Set([alphaRelease.id]);
    storeState.releaseExpandedRepositories = new Set([alpha.id]);
    storeState.releaseShowMode = 'all';
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [alphaWatch],
      customReleaseRepos: [otherCustom, alphaCustom],
    };

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/alpha' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    });

    // Simulate concurrent refresh / user updates while sync is in-flight
    storeState.releases = [...storeState.releases, gammaRelease];
    storeState.readReleases = new Set([...storeState.readReleases, gammaRelease.id]);
    storeState.releaseSubscriptions = new Set([...storeState.releaseSubscriptions, beta.id]);
    storeState.releaseSourceSettings = {
      ...storeState.releaseSourceSettings,
      customReleaseRepos: [
        ...storeState.releaseSourceSettings.customReleaseRepos,
        concurrentCustom,
      ],
    };

    rejectSync(new Error('network error'));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith('取消订阅失败，请检查后端连接。', 'error');
    });

    // Target repo state is restored
    expect(storeState.repositories.find((r) => r.id === alpha.id)?.subscribed_to_releases).toBe(
      true,
    );
    expect(storeState.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(
      storeState.releaseSourceSettings.watchCustomReleaseRepos.find(
        (r) => r.full_name === 'owner/alpha',
      )?.release_hidden,
    ).toBeUndefined();
    expect(storeState.releaseSourceSettings.customReleaseRepos.map((r) => r.full_name)).toEqual([
      'owner/other',
      'owner/alpha',
      'owner/gamma',
    ]);
    expect(storeState.releases.map((r) => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
    expect(storeState.readReleases.has(alphaRelease.id)).toBe(true);
    expect(storeState.releaseExpandedRepositories.has(alpha.id)).toBe(true);

    // Concurrent updates are preserved
    expect(storeState.releaseSubscriptions.has(beta.id)).toBe(true);
    expect(storeState.readReleases.has(gammaRelease.id)).toBe(true);
  });

  it('preserves concurrent store updates when handleUnsubscribeRelease rolls back on sync failure', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    alpha.subscribed_to_releases = true;
    const beta = makeRepo(8, 'beta', 'owner/beta');
    const gamma = makeRepo(9, 'gamma', 'owner/gamma');
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const concurrentCustom = createCustomReleaseRepository(
      'owner/delta',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaRelease = makeRepoRelease(101, alpha, ['alpha.zip']);
    const gammaRelease = makeRepoRelease(888, gamma, ['gamma.zip']);

    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id]);
    storeState.releases = [alphaRelease];
    storeState.readReleases = new Set([alphaRelease.id]);
    storeState.releaseExpandedRepositories = new Set([alpha.id]);
    storeState.releaseShowMode = 'all';
    storeState.releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [alphaWatch],
      customReleaseRepos: [],
    };
    confirmMock.mockResolvedValueOnce(true);

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 Release' }));

    await waitFor(() => {
      expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    });

    // Simulate concurrent refresh / user updates while sync is in-flight
    storeState.releases = [...storeState.releases, gammaRelease];
    storeState.readReleases = new Set([...storeState.readReleases, gammaRelease.id]);
    storeState.releaseSubscriptions = new Set([...storeState.releaseSubscriptions, beta.id]);
    storeState.releaseSourceSettings = {
      ...storeState.releaseSourceSettings,
      customReleaseRepos: [concurrentCustom],
    };

    rejectSync(new Error('network error'));

    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith('取消订阅失败，请检查后端连接。', 'error');
    });

    // Target repo state is restored
    expect(storeState.repositories.find((r) => r.id === alpha.id)?.subscribed_to_releases).toBe(
      true,
    );
    expect(storeState.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(
      storeState.releaseSourceSettings.watchCustomReleaseRepos.map((r) => r.full_name),
    ).toEqual(['owner/alpha']);
    expect(storeState.releases.map((r) => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
    expect(storeState.readReleases.has(alphaRelease.id)).toBe(true);
    expect(storeState.releaseExpandedRepositories.has(alpha.id)).toBe(true);

    // Concurrent updates are preserved
    expect(storeState.releaseSubscriptions.has(beta.id)).toBe(true);
    expect(storeState.readReleases.has(gammaRelease.id)).toBe(true);
    expect(storeState.releaseSourceSettings.customReleaseRepos.map((r) => r.full_name)).toEqual([
      'owner/delta',
    ]);
  });

  it('keeps the unsubscribe modal mounted with isSubmitting intact when unsubscribing the last repository empties releases', async () => {
    const user = userEvent.setup();
    const starredRepo = makeRepo(7, 'alpha', 'owner/alpha');
    storeState.repositories = [starredRepo];
    storeState.releaseSubscriptions = new Set([starredRepo.id]);
    storeState.releases = [makeRepoRelease(101, starredRepo, ['alpha.zip'])];
    storeState.releaseShowMode = 'all';

    let resolveSync!: () => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSync = resolve;
        }),
    );

    const { rerender } = render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '取消订阅 owner/alpha' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    });

    // Simulate store-driven re-render after optimistic removal empties subscribedReleases
    rerender(<ReleaseTimeline />);

    expect(screen.getByText('没有Release订阅')).toBeInTheDocument();
    const pendingDialog = screen.getByRole('dialog');
    const cancelButton = within(pendingDialog).getByRole('button', { name: '取消' });
    const confirmingButton = within(pendingDialog).getByRole('button', { name: '取消订阅中…' });
    expect(cancelButton).toBeDisabled();
    expect(confirmingButton).toBeDisabled();

    await user.click(confirmingButton);
    expect(forceSyncToBackend).toHaveBeenCalledTimes(1);

    resolveSync();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('restores focus to the triggering delete button when closing the unsubscribe modal via Cancel or Escape', async () => {
    const user = userEvent.setup();
    const starredRepo = makeRepo(7, 'alpha', 'owner/alpha');
    storeState.repositories = [starredRepo];
    storeState.releaseSubscriptions = new Set([starredRepo.id]);
    storeState.releases = [makeRepoRelease(101, starredRepo, ['alpha.zip'])];
    storeState.releaseShowMode = 'all';

    render(<ReleaseTimeline />);

    const deleteButton = screen.getByRole('button', { name: '取消订阅 owner/alpha' });
    await user.click(deleteButton);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(deleteButton).toHaveFocus();
    });
    expect(document.body).not.toHaveFocus();

    await user.click(deleteButton);
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(deleteButton).toHaveFocus();
    });
    expect(document.body).not.toHaveFocus();
  });

  it('moves focus to the next remaining source item or settings button after confirming full unsubscribe', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/alpha');
    const beta = makeRepo(8, 'beta', 'owner/beta');
    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id]);
    storeState.releases = [
      makeRepoRelease(101, alpha, ['alpha.zip']),
      makeRepoRelease(102, beta, ['beta.zip']),
    ];
    storeState.releaseShowMode = 'all';

    render(<ReleaseTimeline />);

    // First unsubscribe alpha while beta remains -> focus moves to remaining source item
    await user.click(screen.getByRole('button', { name: '取消订阅 owner/alpha' }));
    const firstDialog = await screen.findByRole('dialog');
    await user.click(within(firstDialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    const remainingSourceButton = document.querySelector(
      '#release-source-list .app-side-item',
    ) as HTMLElement;
    expect(remainingSourceButton).not.toBeNull();
    await waitFor(() => {
      expect(remainingSourceButton).toHaveFocus();
    });
    expect(document.body).not.toHaveFocus();

    // Unsubscribe last source beta -> focus moves to Release 来源设置 button
    await user.click(screen.getByRole('button', { name: '取消订阅 owner/beta' }));
    const secondDialog = await screen.findByRole('dialog');
    await user.click(within(secondDialog).getByRole('button', { name: '确认取消订阅' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    const settingsButton = screen.getByRole('button', { name: 'Release 来源设置' });
    await waitFor(() => {
      expect(settingsButton).toHaveFocus();
    });
    expect(document.body).not.toHaveFocus();
  });

  it('renders search icon to the left of settings, auto-expands, filters case-insensitively, and clears on close', async () => {
    const user = userEvent.setup();
    const alpha = makeRepo(7, 'alpha', 'owner/Alpha-Tool');
    const beta = makeRepo(8, 'beta', 'other/Beta-App');
    storeState.repositories = [alpha, beta];
    storeState.releaseSubscriptions = new Set([alpha.id, beta.id]);
    storeState.releases = [makeRepoRelease(101, alpha, ['alpha.zip'])];
    storeState.releaseShowMode = 'all';

    render(<ReleaseTimeline />);

    const sidebar = document.querySelector('[data-context-sidebar="releases"]') as HTMLElement;
    const sourcesSection = within(sidebar).getByRole('region', { name: '来源设置' });
    const headerButtons = within(sourcesSection).getAllByRole('button').slice(0, 3);
    expect(headerButtons[0]).toHaveAttribute('aria-label', '搜索来源仓库');
    expect(headerButtons[1]).toHaveAttribute('aria-label', 'Release 来源设置');
    expect(headerButtons[2]).toHaveAttribute('aria-label', '收起来源');

    // Collapse first, then click search to verify auto-expand + focus
    await user.click(headerButtons[2]);
    expect(sidebar.querySelector('#release-source-list')).toBeNull();

    const searchToggle = within(sourcesSection).getByRole('button', { name: '搜索来源仓库' });
    await user.click(searchToggle);

    expect(searchToggle).toHaveAttribute('aria-pressed', 'true');
    const searchInput = within(sourcesSection).getByRole('textbox', { name: '搜索仓库名…' });
    expect(searchInput).toHaveFocus();
    expect(sidebar.querySelector('#release-source-list')).not.toBeNull();

    // Case-insensitive filtering
    await user.type(searchInput, 'alpha');
    const sourceList = sidebar.querySelector('#release-source-list') as HTMLElement;
    expect(within(sourceList).getByText('owner/Alpha-Tool')).toBeInTheDocument();
    expect(within(sourceList).queryByText('other/Beta-App')).not.toBeInTheDocument();

    // Empty match state
    await user.clear(searchInput);
    await user.type(searchInput, 'no-match-xyz');
    expect(within(sourceList).getByText('没有匹配的来源仓库')).toBeInTheDocument();

    // Escape closes and clears query
    await user.keyboard('{Escape}');
    expect(
      within(sourcesSection).queryByRole('textbox', { name: '搜索仓库名…' }),
    ).not.toBeInTheDocument();
    expect(searchToggle).toHaveAttribute('aria-pressed', 'false');
    expect(within(sourceList).getByText('owner/Alpha-Tool')).toBeInTheDocument();
    expect(within(sourceList).getByText('other/Beta-App')).toBeInTheDocument();

    // Re-open, type, and close via toggle button -> query clears
    await user.click(searchToggle);
    const reopenedInput = within(sourcesSection).getByRole('textbox', { name: '搜索仓库名…' });
    expect(reopenedInput).toHaveValue('');
    await user.type(reopenedInput, 'beta');
    expect(within(sourceList).queryByText('owner/Alpha-Tool')).not.toBeInTheDocument();

    await user.click(searchToggle);
    expect(within(sourceList).getByText('owner/Alpha-Tool')).toBeInTheDocument();
    expect(within(sourceList).getByText('other/Beta-App')).toBeInTheDocument();
  });

  it('shows clickable Go to Repositories and Configure Release Sources buttons when there are zero subscribed repositories', async () => {
    const user = userEvent.setup();
    storeState = createStoreState({
      releases: [],
      repositories: [],
      releaseSubscriptions: new Set<number>(),
    });

    render(<ReleaseTimeline />);

    const mainContent = getMainContent();
    const goToReposButton = within(mainContent).getByRole('button', { name: '前往仓库页面' });
    const configureSourcesButton = within(mainContent).getByRole('button', {
      name: '配置 Release 来源',
    });

    await user.click(goToReposButton);
    expect(storeState.setCurrentView).toHaveBeenCalledWith('repositories');

    await user.click(configureSourcesButton);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('collapses Release filters into a left Sheet drawer with a compact two-row toolbar below 1024px', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const user = userEvent.setup();

    try {
      render(<ReleaseTimeline />);

      // Sidebar is not rendered inline on mobile
      expect(document.querySelector('aside[data-context-sidebar="releases"]')).toBeNull();
      expect(screen.getByTestId('mobile-releases-toolbar')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: /Release时间线/ })).toBeInTheDocument();

      // Open the mobile filters drawer
      const filterTrigger = screen.getByRole('button', { name: '发布筛选' });
      expect(filterTrigger).toHaveTextContent('1');
      await user.click(filterTrigger);

      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('全部 Release')).toBeInTheDocument();
      expect(within(dialog).getByText('仅显示最新版本')).toBeInTheDocument();

      // Selecting an inbox filter applies it and closes the drawer
      await user.click(within(dialog).getByRole('button', { name: /全部 Release/ }));
      expect(storeState.setReleaseShowMode).toHaveBeenCalledWith('all');
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });
});

describe('ReleaseTimeline collapsed-group unmounting and memoized ReleaseCard stability', () => {
  const makeRepoAndRelease = (index: number) => {
    const repo: Repository = {
      ...repository,
      id: 200 + index,
      name: `repo-${index}`,
      full_name: `owner/repo-${index}`,
      html_url: `https://github.com/owner/repo-${index}`,
    };
    const rel: Release = {
      id: 300 + index,
      tag_name: `v1.0.${index}`,
      name: `Release ${index}`,
      body: `Release notes for repo-${index}\n\n${'Line content. '.repeat(20)}`,
      published_at: new Date(Date.UTC(2026, 7, 20 - index)).toISOString(),
      html_url: `https://github.com/owner/repo-${index}/releases/tag/v1.0.${index}`,
      prerelease: false,
      repository: {
        id: repo.id,
        full_name: repo.full_name,
        name: repo.name,
      },
      assets: [
        {
          id: 900 + index,
          name: `app-${index}.zip`,
          size: 2048,
          download_count: 5,
          browser_download_url: `https://github.com/owner/repo-${index}/releases/download/v1.0.${index}/app-${index}.zip`,
          content_type: 'application/zip',
          created_at: '2026-08-20T00:00:00.000Z',
          updated_at: '2026-08-20T00:00:00.000Z',
        },
      ],
    };
    return { repo, rel };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    releaseCardRenderCounts.reset();
    wireStoreMocks();
  });

  it('mounts 0 ReleaseCard elements for collapsed repository groups and mounts only expanded groups', () => {
    const items = [1, 2, 3, 4, 5].map(makeRepoAndRelease);
    storeState = createStoreState({
      repositories: items.map((item) => item.repo),
      releases: items.map((item) => item.rel),
      releaseSubscriptions: new Set(items.map((item) => item.repo.id)),
      releaseViewMode: 'list',
      releaseShowMode: 'all',
      releaseExpandedRepositories: new Set<number>(),
    });

    const { container, rerender } = render(<ReleaseTimeline />);

    // All 5 repository groups are collapsed -> 0 ReleaseCard instances mount
    expect(container.querySelectorAll('.release-card')).toHaveLength(0);
    expect(releaseCardRenderCounts.byReleaseId.size).toBe(0);

    // Header ARIA attributes and controls containers remain intact
    for (const { repo } of items) {
      const headerButton = container.querySelector(
        `button[aria-controls="release-group-${repo.id}"]`,
      );
      expect(headerButton).not.toBeNull();
      expect(headerButton).toHaveAttribute('aria-expanded', 'false');
      expect(container.querySelector(`#release-group-${repo.id}`)).not.toBeNull();
    }

    // Expand only the first repository group -> mounts only its ReleaseCard
    storeState.releaseExpandedRepositories = new Set([items[0].repo.id]);
    rerender(<ReleaseTimeline />);

    expect(container.querySelectorAll('.release-card')).toHaveLength(1);
    expect(releaseCardRenderCounts.byReleaseId.get(items[0].rel.id)).toBe(1);
    for (const { rel } of items.slice(1)) {
      expect(releaseCardRenderCounts.byReleaseId.get(rel.id)).toBeUndefined();
    }
    expect(
      container.querySelector(`button[aria-controls="release-group-${items[0].repo.id}"]`),
    ).toHaveAttribute('aria-expanded', 'true');

    // Collapsing the group unmounts its ReleaseCard immediately
    storeState.releaseExpandedRepositories = new Set<number>();
    rerender(<ReleaseTimeline />);
    expect(container.querySelectorAll('.release-card')).toHaveLength(0);
  });

  it('re-renders only the interacted ReleaseCard when toggling assets or notes in timeline view', () => {
    const items = [1, 2, 3, 4, 5].map(makeRepoAndRelease);
    storeState = createStoreState({
      repositories: items.map((item) => item.repo),
      releases: items.map((item) => item.rel),
      releaseSubscriptions: new Set(items.map((item) => item.repo.id)),
      readReleases: new Set(items.map((item) => item.rel.id)),
      releaseViewMode: 'timeline',
      releaseShowMode: 'all',
      releaseExpandedRepositories: new Set<number>(),
    });

    render(<ReleaseTimeline />);
    expect(releaseCardRenderCounts.byReleaseId.size).toBe(5);

    // Toggle assets on the first card
    releaseCardRenderCounts.reset();
    const assetButtons = screen.getAllByRole('button', { name: '资产 (显示下载资产)' });
    fireEvent.click(assetButtons[0]);

    expect(releaseCardRenderCounts.byReleaseId.get(items[0].rel.id)).toBe(1);
    for (const { rel } of items.slice(1)) {
      expect(releaseCardRenderCounts.byReleaseId.get(rel.id)).toBeUndefined();
    }

    // Toggle release notes on the second card
    releaseCardRenderCounts.reset();
    const noteButtons = screen.getAllByRole('button', { name: '日志 (显示更新日志)' });
    fireEvent.click(noteButtons[1]);

    expect(releaseCardRenderCounts.byReleaseId.get(items[1].rel.id)).toBe(1);
    for (const { rel } of [items[0], ...items.slice(2)]) {
      expect(releaseCardRenderCounts.byReleaseId.get(rel.id)).toBeUndefined();
    }
  });

  it('re-renders only the interacted ReleaseCard across multiple expanded repository groups', () => {
    const items = [1, 2, 3, 4].map(makeRepoAndRelease);
    storeState = createStoreState({
      repositories: items.map((item) => item.repo),
      releases: items.map((item) => item.rel),
      releaseSubscriptions: new Set(items.map((item) => item.repo.id)),
      readReleases: new Set(items.map((item) => item.rel.id)),
      releaseViewMode: 'list',
      releaseShowMode: 'all',
      releaseExpandedRepositories: new Set([items[0].repo.id, items[1].repo.id]),
    });

    render(<ReleaseTimeline />);
    // Only the 2 expanded groups mount cards
    expect(releaseCardRenderCounts.byReleaseId.size).toBe(2);

    releaseCardRenderCounts.reset();
    const assetButtons = screen.getAllByRole('button', { name: '资产 (显示下载资产)' });
    fireEvent.click(assetButtons[0]);

    expect(releaseCardRenderCounts.byReleaseId.get(items[0].rel.id)).toBe(1);
    expect(releaseCardRenderCounts.byReleaseId.get(items[1].rel.id)).toBeUndefined();
    expect(releaseCardRenderCounts.byReleaseId.get(items[2].rel.id)).toBeUndefined();
    expect(releaseCardRenderCounts.byReleaseId.get(items[3].rel.id)).toBeUndefined();
  });

  it('keeps an in-flight AI summary alive when its repository group is collapsed and re-expanded', async () => {
    const { repo, rel } = makeRepoAndRelease(1);
    storeState = createStoreState({
      repositories: [repo],
      releases: [rel],
      releaseSubscriptions: new Set([repo.id]),
      readReleases: new Set([rel.id]),
      releaseViewMode: 'list',
      releaseShowMode: 'all',
      releaseExpandedRepositories: new Set([repo.id]),
      aiConfigs: [
        {
          id: 'ai-config',
          name: 'Test AI',
          baseUrl: 'https://example.com/v1',
          apiKey: 'ai-key',
          model: 'ai-model',
        },
      ],
      activeAIConfig: 'ai-config',
      aiCacheSettings: {
        releaseSummary: { enabled: false, retentionDays: 30 },
        discoveryAnalysis: { enabled: false, retentionDays: 30 },
      },
    });

    let resolveSummary!: (value: string) => void;
    analyzeReleaseSummary.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveSummary = resolve;
        }),
    );

    const { container, rerender } = render(<ReleaseTimeline />);

    fireEvent.click(screen.getByRole('button', { name: '总结 (AI 总结本次更新)' }));
    await waitFor(() => expect(analyzeReleaseSummary).toHaveBeenCalledTimes(1));
    const signal = analyzeReleaseSummary.mock.calls[0][2] as AbortSignal;
    expect(signal.aborted).toBe(false);

    // Collapsing unmounts the card but must not abort the in-flight summary.
    storeState.releaseExpandedRepositories = new Set<number>();
    rerender(<ReleaseTimeline />);
    expect(container.querySelectorAll('.release-card')).toHaveLength(0);
    expect(signal.aborted).toBe(false);

    // Re-expanding before the request finishes restores the loading state (still disabled).
    storeState.releaseExpandedRepositories = new Set([repo.id]);
    rerender(<ReleaseTimeline />);
    expect(screen.getByRole('button', { name: '总结 (AI 总结本次更新)' })).toBeDisabled();

    await act(async () => {
      resolveSummary('折叠期间完成的总结');
    });

    await waitFor(() => {
      expect(screen.getByText('折叠期间完成的总结')).toBeInTheDocument();
    });
  });

  it('renders unified refresh progress banner instead of empty state while initial release sync is active', () => {
    storeState = createStoreState({
      repositories: [repository],
      releases: [],
      releaseSubscriptions: new Set([repository.id]),
      releaseIsRefreshing: true,
    });

    const { rerender } = render(<ReleaseTimeline />);

    const progressBar = screen.getByTestId('release-refresh-progress-bar');
    expect(progressBar).toBeInTheDocument();
    expect(progressBar).toHaveAttribute('role', 'status');
    expect(progressBar).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByTestId('release-refresh-progress-cancel')).toBeInTheDocument();
    expect(screen.queryByTestId('release-refresh-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByText('没有最近的Release')).not.toBeInTheDocument();

    storeState = createStoreState({
      repositories: [repository],
      releases: [],
      releaseSubscriptions: new Set([repository.id]),
      releaseIsRefreshing: false,
    });
    rerender(<ReleaseTimeline />);

    expect(screen.queryByTestId('release-refresh-progress-bar')).not.toBeInTheDocument();
    expect(screen.getByText('没有最近的Release')).toBeInTheDocument();
  });

  it('renders unified refresh progress banner both when filtered visibleResultCount is 0 and when cached releases are visible during refresh', () => {
    const release = createRelease();
    storeState = createStoreState({
      repositories: [repository],
      releases: [release],
      releaseSubscriptions: new Set([repository.id]),
      releaseSearchQuery: 'no-match-query',
      releaseIsRefreshing: true,
    });

    const { rerender } = render(<ReleaseTimeline />);

    expect(screen.getByTestId('release-refresh-progress-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('release-refresh-progress-card')).not.toBeInTheDocument();
    expect(screen.queryByText('没有匹配的结果')).not.toBeInTheDocument();

    // With visible cached releases during background refresh, keep the same unified banner and cards visible
    storeState = createStoreState({
      repositories: [repository],
      releases: [release],
      releaseSubscriptions: new Set([repository.id]),
      releaseSearchQuery: '',
      releaseIsRefreshing: true,
    });
    rerender(<ReleaseTimeline />);

    expect(screen.queryByTestId('release-refresh-progress-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('release-refresh-progress-bar')).toBeInTheDocument();
    expect(screen.getByText('v1.0.0')).toBeInTheDocument();
  });
});

describe('ReleaseTimeline command palette refresh action', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wireStoreMocks();
  });

  it('consumes a pending refresh-releases command and starts a refresh once', async () => {
    const user = { id: 77, login: 'tester' };
    const getMultipleRepositoryReleases = vi.fn().mockResolvedValue({
      releases: [],
      latestReleases: [],
      failedRepos: [],
      repoHealthUpdates: {},
    });
    vi.mocked(GitHubApiService).mockImplementationOnce(function MockGitHubApiService() {
      return { getMultipleRepositoryReleases } as unknown as GitHubApiService;
    });
    storeState = createStoreState({ user, releaseIsRefreshing: false });
    enqueuePendingCommandAction('refresh-releases', buildCommandSessionIdentity(user));

    render(<ReleaseTimeline />);

    await waitFor(() => expect(getMultipleRepositoryReleases).toHaveBeenCalledTimes(1));
    expect(peekPendingCommandAction()).toBeNull();
    expect(storeState.setReleaseIsRefreshing).toHaveBeenCalledWith(true);
  });

  it('does not restart an in-flight refresh when a pending refresh-releases command is consumed', async () => {
    const user = { id: 77, login: 'tester' };
    const getMultipleRepositoryReleases = vi.fn();
    vi.mocked(GitHubApiService).mockImplementationOnce(function MockGitHubApiService() {
      return { getMultipleRepositoryReleases } as unknown as GitHubApiService;
    });
    storeState = createStoreState({ user, releaseIsRefreshing: true });
    enqueuePendingCommandAction('refresh-releases', buildCommandSessionIdentity(user));

    render(<ReleaseTimeline />);

    await waitFor(() => expect(peekPendingCommandAction()).toBeNull());
    expect(getMultipleRepositoryReleases).not.toHaveBeenCalled();
    expect(storeState.setReleaseIsRefreshing).not.toHaveBeenCalled();
  });
});

describe('ReleaseTimeline performance regressions (WeakMap cache & keep-alive gating)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    releaseCardRenderCounts.reset();
    wireStoreMocks();
  });

  it('reuses WeakMap-cached allLinks across asset filter toggles and search changes without re-parsing markdown', () => {
    const releaseWithBodyLinks: Release = {
      ...createRelease(),
      id: 901,
      zipball_url: 'https://github.com/owner/repo/archive/refs/tags/v1.0.0.zip',
      body: 'Download [Mac DMG](https://github.com/owner/repo/releases/download/v1.0.0/app.dmg) and [Duplicate DMG](https://github.com/owner/repo/releases/download/v1.0.0/app.dmg)',
    };
    const zipFilter: AssetFilter = {
      id: 'filter-zip',
      name: 'ZIP',
      keywords: ['.zip'],
    };

    storeState = createStoreState({
      repositories: [repository],
      releases: [releaseWithBodyLinks],
      releaseSubscriptions: new Set([repository.id]),
      releaseShowMode: 'all',
      releaseViewMode: 'timeline',
      assetFilters: [zipFilter],
      releaseSelectedFilters: [],
      releaseSearchQuery: '',
    });

    const { rerender } = render(<ReleaseTimeline />);
    const initialAllLinks = releaseCardRenderCounts.allDownloadLinksByReleaseId.get(901);
    expect(initialAllLinks).toBeDefined();
    expect(initialAllLinks).toHaveLength(3); // app.zip + zipball + Mac DMG (duplicate URL deduped)

    const execSpy = vi.spyOn(RegExp.prototype, 'exec');
    try {
      // Toggle asset filter on and change searchQuery while keeping the same Release reference
      storeState = createStoreState({
        repositories: [repository],
        releases: [releaseWithBodyLinks],
        releaseSubscriptions: new Set([repository.id]),
        releaseShowMode: 'all',
        releaseViewMode: 'timeline',
        assetFilters: [zipFilter],
        releaseSelectedFilters: ['filter-zip'],
        releaseSearchQuery: 'v1.0.0',
      });
      rerender(<ReleaseTimeline />);

      const afterFilterAllLinks = releaseCardRenderCounts.allDownloadLinksByReleaseId.get(901);
      expect(afterFilterAllLinks).toBe(initialAllLinks);
      const bodyRegexCalls = execSpy.mock.calls.filter(
        ([input]) => typeof input === 'string' && input.includes('Mac DMG'),
      );
      expect(bodyRegexCalls).toHaveLength(0);
    } finally {
      execSpy.mockRestore();
    }
  });

  const createRealZustandTestStore = (
    initialOverrides: Partial<ReturnType<typeof baseStoreState>> = {},
  ) => {
    const useTestStore = create<ReturnType<typeof baseStoreState>>()((set) => ({
      ...createStoreState(initialOverrides),
      updateRepository: vi.fn((updatedRepo: Repository) =>
        set((state) => ({
          repositories: state.repositories.map((item) =>
            item.id === updatedRepo.id ? updatedRepo : item,
          ),
        })),
      ),
      addReleases: vi.fn((incoming: Release[]) =>
        set((state) => ({
          releases: [...state.releases, ...incoming],
        })),
      ),
    }));

    mockUseAppStore.mockImplementation(((
      selector?: (s: ReturnType<typeof baseStoreState>) => unknown,
    ) => (selector ? useTestStore(selector) : useTestStore())) as unknown as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: () => useTestStore.getState(),
      setState: useTestStore.setState,
    });

    return useTestStore;
  };

  it('triggers 0 profiler commits and 0ms actualDuration across 50 unsubscribed updateRepository calls when hidden', () => {
    const subscribedRepo: Repository = {
      ...repository,
      id: 1,
      name: 'sub-1',
      full_name: 'owner/sub-1',
    };
    const unsubscribedRepos: Repository[] = Array.from({ length: 50 }, (_, index) => ({
      ...repository,
      id: 100 + index,
      name: `unsub-${index}`,
      full_name: `owner/unsub-${index}`,
    }));
    const release: Release = {
      ...createRelease(),
      id: 201,
      repository: {
        id: subscribedRepo.id,
        name: subscribedRepo.name,
        full_name: subscribedRepo.full_name,
      },
    };

    const useTestStore = createRealZustandTestStore({
      repositories: [subscribedRepo, ...unsubscribedRepos],
      releaseSubscriptions: new Set([subscribedRepo.id]),
      releases: [release],
      releaseShowMode: 'all',
      releaseViewMode: 'timeline',
    });

    let commitCount = 0;
    let totalActualDuration = 0;
    const onRender: React.ProfilerOnRenderCallback = (_id, _phase, actualDuration) => {
      commitCount += 1;
      totalActualDuration += actualDuration;
    };

    render(
      <KeepAliveViewActiveContext value={false}>
        <React.Profiler id="release-timeline-hidden" onRender={onRender}>
          <ReleaseTimeline />
        </React.Profiler>
      </KeepAliveViewActiveContext>,
    );

    // Reset counters after initial mount
    commitCount = 0;
    totalActualDuration = 0;

    act(() => {
      for (let i = 0; i < 50; i++) {
        useTestStore.getState().updateRepository({
          ...unsubscribedRepos[i],
          ai_summary: `Batch AI summary ${i}`,
          ai_tags: ['ai', `tag-${i}`],
        });
      }
      // Even a subscribed repo metadata update must not trigger hidden renders
      useTestStore.getState().updateRepository({
        ...subscribedRepo,
        description: 'Changed while hidden',
      });
    });

    expect(commitCount).toBe(0);
    expect(totalActualDuration).toBe(0);
  });

  it('triggers 0 rerenders when active for unsubscribed repo and AI-only subscribed repo edits, but updates immediately on subscribed metadata or subscription changes', () => {
    const subscribedRepo: Repository = {
      ...repository,
      id: 1,
      name: 'sub-1',
      full_name: 'owner/sub-1',
      description: 'initial desc',
      language: 'TypeScript',
      topics: ['cli'],
    };
    const unsubscribedRepo: Repository = {
      ...repository,
      id: 2,
      name: 'unsub-2',
      full_name: 'owner/unsub-2',
    };
    const release: Release = {
      ...createRelease(),
      id: 301,
      repository: {
        id: subscribedRepo.id,
        name: subscribedRepo.name,
        full_name: subscribedRepo.full_name,
      },
    };

    const useTestStore = createRealZustandTestStore({
      repositories: [subscribedRepo, unsubscribedRepo],
      releaseSubscriptions: new Set([subscribedRepo.id]),
      releases: [release],
      releaseShowMode: 'all',
      releaseViewMode: 'timeline',
    });

    // Measure ReleaseTimeline renders via ReleaseCard (FilterModal lives inside AssetFilterManager
    // outside this PR's file scope and still subscribes to raw repositories on its own).
    let timelineRenders = 0;
    const TrackedTimeline: React.FC = () => {
      timelineRenders += 1;
      return <ReleaseTimeline />;
    };

    render(
      <KeepAliveViewActiveContext value={true}>
        <TrackedTimeline />
      </KeepAliveViewActiveContext>,
    );

    const cardRendersBefore = releaseCardRenderCounts.byReleaseId.get(301) ?? 0;
    const timelineRendersBefore = timelineRenders;

    // 1. Unsubscribed repo update -> 0 ReleaseTimeline / ReleaseCard rerenders
    act(() => {
      useTestStore.getState().updateRepository({
        ...unsubscribedRepo,
        description: 'unsubscribed edit',
        ai_summary: 'unsubscribed ai',
      });
    });
    expect(timelineRenders).toBe(timelineRendersBefore);
    expect(releaseCardRenderCounts.byReleaseId.get(301)).toBe(cardRendersBefore);

    // 2. Subscribed repo AI-only update -> 0 ReleaseTimeline / ReleaseCard rerenders
    act(() => {
      useTestStore.getState().updateRepository({
        ...subscribedRepo,
        ai_summary: 'new ai summary',
        ai_tags: ['ai-tag'],
        stargazers_count: 42,
      });
    });
    expect(timelineRenders).toBe(timelineRendersBefore);
    expect(releaseCardRenderCounts.byReleaseId.get(301)).toBe(cardRendersBefore);

    // 3. Subscribed repo release-relevant metadata update -> immediate update in sidebar/sources
    act(() => {
      useTestStore.getState().updateRepository({
        ...subscribedRepo,
        full_name: 'owner/sub-1-renamed',
        description: 'updated release metadata',
      });
    });
    expect(screen.getByText('owner/sub-1-renamed')).toBeInTheDocument();

    // 4. releaseSubscriptions change -> immediate update in sidebar/sources
    act(() => {
      useTestStore.setState({
        releaseSubscriptions: new Set([subscribedRepo.id, unsubscribedRepo.id]),
      });
    });
    expect(screen.getByText('owner/unsub-2')).toBeInTheDocument();
  });

  it('preserves local UI state across hide/show transitions and reflects updates made while hidden', () => {
    const subscribedRepo: Repository = {
      ...repository,
      id: 1,
      name: 'sub-1',
      full_name: 'owner/sub-1',
    };
    const release1: Release = {
      ...createRelease(),
      id: 401,
      tag_name: 'v1.0.0',
      repository: {
        id: subscribedRepo.id,
        name: subscribedRepo.name,
        full_name: subscribedRepo.full_name,
      },
    };
    const release2: Release = {
      ...createRelease(),
      id: 402,
      tag_name: 'v2.0.0',
      published_at: '2026-09-01T00:00:00.000Z',
      repository: {
        id: subscribedRepo.id,
        name: subscribedRepo.name,
        full_name: subscribedRepo.full_name,
      },
    };

    const useTestStore = createRealZustandTestStore({
      repositories: [subscribedRepo],
      releaseSubscriptions: new Set([subscribedRepo.id]),
      releases: [release1],
      releaseShowMode: 'all',
      releaseViewMode: 'timeline',
    });

    let commitCount = 0;
    const onRender: React.ProfilerOnRenderCallback = () => {
      commitCount += 1;
    };

    const { rerender } = render(
      <KeepAliveViewActiveContext value={true}>
        <React.Profiler id="release-timeline-transition" onRender={onRender}>
          <ReleaseTimeline />
        </React.Profiler>
      </KeepAliveViewActiveContext>,
    );

    // Collapse the sources section (local UI state)
    const collapseButton = screen.getByRole('button', { name: '收起来源' });
    fireEvent.click(collapseButton);
    expect(screen.getByRole('button', { name: '展开来源' })).toBeInTheDocument();

    // Hide view
    rerender(
      <KeepAliveViewActiveContext value={false}>
        <React.Profiler id="release-timeline-transition" onRender={onRender}>
          <ReleaseTimeline />
        </React.Profiler>
      </KeepAliveViewActiveContext>,
    );

    commitCount = 0;

    // Add a new release while hidden -> 0 profiler commits
    act(() => {
      useTestStore.getState().addReleases([release2]);
    });
    expect(commitCount).toBe(0);
    expect(screen.queryByText('v2.0.0')).not.toBeInTheDocument();

    // Show view again -> new release appears AND local collapsed sources state is preserved
    rerender(
      <KeepAliveViewActiveContext value={true}>
        <React.Profiler id="release-timeline-transition" onRender={onRender}>
          <ReleaseTimeline />
        </React.Profiler>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.getByText('v2.0.0')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开来源' })).toBeInTheDocument();
  });
});

describe('ReleaseTimeline filter-aware batch mark-read and empty-state recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    deviceState.current = {
      platform: null,
      architecture: undefined,
      architectureSource: 'none',
      architectureSettled: true,
    };
    const repoA: Repository = {
      ...repository,
      id: 7,
      name: 'alpha',
      full_name: 'owner/alpha',
    };
    const repoB: Repository = {
      ...repository,
      id: 8,
      name: 'beta',
      full_name: 'owner/beta',
    };
    const relA: Release = {
      ...createRelease(),
      id: 101,
      tag_name: 'v1.0.0',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
      updated_asset_ids: [501],
    };
    const relB: Release = {
      ...createRelease(),
      id: 102,
      tag_name: 'v2.0.0',
      repository: { id: 8, full_name: 'owner/beta', name: 'beta' },
      is_read: false,
      updated_asset_ids: [502],
    };
    wireStoreMocks();
    Object.assign(storeState, {
      repositories: [repoA, repoB],
      releaseSubscriptions: new Set([7, 8]),
      releases: [relA, relB],
      readReleases: new Set<number>(),
      releaseShowMode: 'all',
      releaseLatestMode: 'all',
      releaseSearchQuery: '',
    });
  });

  it('shows split button when filtered by searchQuery and marks only filtered releases', async () => {
    const user = userEvent.setup();
    storeState.releaseSearchQuery = 'alpha';
    render(<ReleaseTimeline />);

    const primaryBtn = screen.getByRole('button', { name: '标当前筛选已读 (1)' });
    expect(primaryBtn).toBeEnabled();
    await user.click(primaryBtn);

    await waitFor(() => {
      expect(updateReleasesReadStatusOnBackend).toHaveBeenCalledWith([{ id: 101, is_read: true }]);
    });
    expect(markAllReleasesOnBackend).not.toHaveBeenCalled();
    expect(storeState.readReleases).toEqual(new Set([101]));
    expect(storeState.releases.find((r) => r.id === 102)?.updated_asset_ids).toEqual([502]);
  });

  it('offers Mark all as read (N) inside the split dropdown menu when filtered', async () => {
    const user = userEvent.setup();
    storeState.releaseSearchQuery = 'alpha';
    render(<ReleaseTimeline />);

    await user.click(screen.getByRole('button', { name: '更多批量已读选项' }));
    const markAllItem = await screen.findByRole('menuitem', { name: /全部标为已读 \(2\)/ });
    await user.click(markAllItem);

    await waitFor(() => {
      expect(markAllReleasesOnBackend).toHaveBeenCalledTimes(1);
    });
    expect(storeState.readReleases).toEqual(new Set([101, 102]));
  });

  it('renders a one-click Clear Search button in empty state when searchQuery matches nothing', async () => {
    const user = userEvent.setup();
    storeState.releaseSearchQuery = 'nonexistent-query';
    render(<ReleaseTimeline />);

    expect(screen.getByText('无符合条件的结果')).toBeInTheDocument();
    const clearButtons = screen.getAllByRole('button', { name: '清除搜索' });
    // Click the empty-state Clear Search button (last one, inside empty state)
    await user.click(clearButtons[clearButtons.length - 1]);
    expect(storeState.setReleaseSearchQuery).toHaveBeenCalledWith('');
  });

  it('provides accessible search input label and WCAG 2.5.3 Label-in-Name on source repository filter buttons', () => {
    const prevStorage = window.localStorage.getItem('gsm_release_monitor_v1:default');
    try {
      updateRepoMonitorHealthBatch('default', {
        'owner/alpha': {
          monitor_status: 'no_releases',
          last_checked_at: '2026-12-28T00:00:00Z',
        },
        'owner/beta': {
          monitor_status: 'error',
          last_checked_at: '2026-12-28T00:00:00Z',
          last_error_message: 'API rate limit exceeded',
        },
      });

      render(<ReleaseTimeline />);

      // Search input has an accessible name
      const searchInput = screen.getByRole('textbox', { name: /搜索/ });
      expect(searchInput).toBeInTheDocument();

      // Source repository filter buttons start with visible repo name + status badge and hide decorative count
      const alphaBtn = screen.getByRole('button', { name: /^owner\/alpha/ });
      expectLabelInAccessibleName(alphaBtn, 'owner/alpha 无发布');
      expect(alphaBtn.querySelector('.app-side-source-count')).toHaveAttribute(
        'aria-hidden',
        'true',
      );

      const betaBtn = screen.getByRole('button', { name: /^owner\/beta/ });
      expectLabelInAccessibleName(betaBtn, 'owner/beta 拉取异常');
      expect(betaBtn).toHaveAttribute(
        'aria-label',
        expect.stringContaining('API rate limit exceeded'),
      );
      expect(betaBtn.querySelector('.app-side-source-count')).toHaveAttribute(
        'aria-hidden',
        'true',
      );
    } finally {
      if (prevStorage === null) {
        window.localStorage.removeItem('gsm_release_monitor_v1:default');
      } else {
        window.localStorage.setItem('gsm_release_monitor_v1:default', prevStorage);
      }
    }
  });

  it('silently scans desktop local apps, auto-binds high-confidence matches, and populates Updatable Only', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const scanMock = vi.fn(async () => ({
      ok: true,
      apps: [
        {
          type: 'macos_app' as const,
          display_name: 'Alpha',
          bundle_id: 'com.owner.alpha',
          install_path: '/Applications/Alpha.app',
          version: '0.9.0',
        },
      ],
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      await waitFor(() => {
        expect(scanMock).toHaveBeenCalledTimes(1);
      });

      // High-confidence auto-bind immediately makes owner/alpha v1.0.0 visible in Updatable Only
      await waitFor(() => {
        expect(screen.getByText(/0\.9\.0.*v1\.0\.0/)).toBeInTheDocument();
      });
      expect(screen.getByTestId('rescan-local-apps-btn')).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('refreshes already-bound app versions and removes upgraded apps from Updatable Only when clicking Rescan Local Apps', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.8.0',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.9.0',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '1.0.0',
          },
        ],
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      // Initial scan binds 0.8.0 -> shown in Updatable Only
      await waitFor(() => {
        expect(screen.getByText(/0\.8\.0.*v1\.0\.0/)).toBeInTheDocument();
      });

      // Click Rescan after upgrading to 0.9.0 -> badge immediately refreshes to 0.9.0 -> v1.0.0
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(screen.getByText(/0\.9\.0.*v1\.0\.0/)).toBeInTheDocument();
      });
      expect(scanMock).toHaveBeenCalledTimes(2);

      // Click Rescan after upgrading to latest 1.0.0 -> disappears from Updatable Only
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(screen.queryByTestId('release-installed-vs-latest-badge')).not.toBeInTheDocument();
      });
      expect(scanMock).toHaveBeenCalledTimes(3);
      expect(screen.getByTestId('release-filter-updatable')).toHaveTextContent('0');
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('syncs pre-persisted bound repo rules into ReleaseTimeline state on rescan without re-triggering background scans', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    // Pre-persist an already-bound rule in localStorage (simulating restart with stale installed_version)
    saveRepoReleaseRule('default', 'owner/alpha', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '0.8.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Alpha',
        bundle_id: 'com.owner.alpha',
        install_path: '/Applications/Alpha.app',
      },
    });

    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.8.0',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '1.0.0',
          },
        ],
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      await waitFor(() => {
        expect(screen.getByText(/0\.8\.0.*v1\.0\.0/)).toBeInTheDocument();
      });
      expect(scanMock).toHaveBeenCalledTimes(1);

      // Click Rescan -> pre-persisted monitorSnapshot.repoRules must sync via syncRepoRules and clear Updatable Only
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(screen.queryByTestId('release-installed-vs-latest-badge')).not.toBeInTheDocument();
      });
      expect(screen.getByTestId('release-filter-updatable')).toHaveTextContent('0');
      // Updating repoRules must NOT trigger an extra background scan effect
      expect(scanMock).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('selects the highest comparable release version rather than a later-published maintenance patch in Updatable Only', async () => {
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    // User has installed 1.9.1; v2.0.0 was published earlier, while maintenance patch v1.9.1 was published later
    saveRepoReleaseRule('default', 'owner/alpha', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '1.9.1',
    });

    const latestMajorEarlier: Release = {
      ...createRelease(),
      id: 201,
      tag_name: 'v2.0.0',
      name: 'Release v2.0.0',
      published_at: '2026-08-01T00:00:00.000Z',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };
    const maintenancePatchLater: Release = {
      ...createRelease(),
      id: 202,
      tag_name: 'v1.9.1',
      name: 'Maintenance v1.9.1',
      published_at: '2026-08-20T00:00:00.000Z',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };

    try {
      (storeState as { releases: Release[] }).releases = [
        maintenancePatchLater,
        latestMajorEarlier,
      ];
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';

      render(<ReleaseTimeline />);

      // Must compare against v2.0.0 (not v1.9.1) and show owner/alpha as updatable
      await waitFor(() => {
        expect(screen.getByText(/1\.9\.1.*v2\.0\.0/)).toBeInTheDocument();
      });
      expect(screen.getByTestId('release-filter-updatable')).toHaveTextContent('1');
    } finally {
      localStorage.clear();
    }
  });

  it('keeps Updatable Only badge count and Latest Only list consistent when a maintenance patch is published later than a newer major release', async () => {
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    saveRepoReleaseRule('default', 'owner/alpha', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '1.9.5',
    });

    const latestMajorEarlier: Release = {
      ...createRelease(),
      id: 211,
      tag_name: 'v2.0.0',
      name: 'Release v2.0.0',
      published_at: '2026-08-01T00:00:00.000Z',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };
    const maintenancePatchLater: Release = {
      ...createRelease(),
      id: 212,
      tag_name: 'v1.9.5',
      name: 'Maintenance v1.9.5',
      published_at: '2026-08-25T00:00:00.000Z',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };

    try {
      (storeState as { releases: Release[] }).releases = [
        maintenancePatchLater,
        latestMajorEarlier,
      ];
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      (storeState as { releaseLatestMode: 'all' | 'latest' }).releaseLatestMode = 'latest';

      render(<ReleaseTimeline />);

      // Badge count is 1 and Latest Only keeps v2.0.0 (not v1.9.5), so the list renders v2.0.0 instead of empty
      expect(screen.getByTestId('release-filter-updatable')).toHaveTextContent('1');
      await waitFor(() => {
        expect(screen.getByText('Release v2.0.0')).toBeInTheDocument();
        expect(screen.getByText(/1\.9\.5.*v2\.0\.0/)).toBeInTheDocument();
      });
      expect(screen.queryByText('Maintenance v1.9.5')).not.toBeInTheDocument();
    } finally {
      (storeState as { releaseLatestMode: 'all' | 'latest' }).releaseLatestMode = 'all';
      localStorage.clear();
    }
  });

  it('shows low-confidence local app candidates in Updatable Only empty state without silent auto-binding', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const scanMock = vi.fn(async () => ({
      ok: true,
      apps: [
        {
          type: 'macos_app' as const,
          display_name: 'Alpha Companion',
          bundle_id: 'org.other.companion',
          install_path: '/Applications/Alpha Companion.app',
          version: '0.9.0',
        },
      ],
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      await waitFor(() => {
        expect(screen.getByTestId('updatable-empty-candidates')).toBeInTheDocument();
      });

      // One-click confirm binds the candidate and immediately shows the updatable release
      await user.click(screen.getByTestId('confirm-candidate-bind-owner/alpha'));
      await waitFor(() => {
        expect(screen.queryByTestId('updatable-empty-candidates')).not.toBeInTheDocument();
      });
      expect(screen.getByText(/0\.9\.0.*v1\.0\.0/)).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('does not show local app candidates when Updatable Only is filtered to no results', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const scanMock = vi.fn(async () => ({
      ok: true,
      apps: [
        {
          type: 'macos_app' as const,
          display_name: 'Alpha Companion',
          bundle_id: 'org.other.companion',
          install_path: '/Applications/Alpha Companion.app',
          version: '0.9.0',
        },
      ],
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      storeState.releaseSearchQuery = 'no-such-release';
      render(<ReleaseTimeline />);

      await waitFor(() => {
        expect(scanMock).toHaveBeenCalledTimes(1);
      });
      expect(screen.queryByTestId('updatable-empty-candidates')).not.toBeInTheDocument();
      expect(screen.queryByTestId('empty-rescan-local-apps-btn')).not.toBeInTheDocument();
      expect(screen.getByText(/No matching results|无符合条件的结果/i)).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('hides rescan controls when no release repositories are subscribed', () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const scanMock = vi.fn(async () => ({ ok: true, apps: [] }));
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      storeState.repositories = [];
      storeState.releaseSubscriptions = new Set<number>();
      storeState.releases = [];
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      expect(screen.queryByTestId('rescan-local-apps-btn')).not.toBeInTheDocument();
      expect(screen.queryByTestId('empty-rescan-local-apps-btn')).not.toBeInTheDocument();
      expect(scanMock).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('shows Web-appropriate empty state copy in Updatable Only mode without desktop rescan text', () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    try {
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      expect(screen.queryByTestId('empty-rescan-local-apps-btn')).not.toBeInTheDocument();
      expect(screen.queryByText(/重新扫描|Rescan/i)).not.toBeInTheDocument();
      expect(
        screen.queryByText(/No updatable local apps|暂无待更新的本机应用/i),
      ).not.toBeInTheDocument();
      expect(screen.getByText(/No matching results|无符合条件的结果/i)).toBeInTheDocument();
      expect(screen.getByText(/手动标记已安装版本|Mark an installed version/i)).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      resetLocalAppBackupCacheForTests();
      localStorage.clear();
    }
  });

  it('includes risk-signal filters in unified active filter state and provides one-click reset and empty-state recovery', () => {
    const repoA: Repository = {
      ...repository,
      id: 7,
      name: 'alpha',
      full_name: 'owner/alpha',
    };
    const safeRelease: Release = {
      ...createRelease(),
      id: 501,
      tag_name: 'v1.0.0',
      name: 'Routine Update',
      body: 'Routine maintenance improvements.',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };
    const securityRelease: Release = {
      ...createRelease(),
      id: 502,
      tag_name: 'v1.0.1',
      name: 'Security Patch',
      body: 'Fixed CVE-2026-99999 vulnerability.',
      repository: { id: 7, full_name: 'owner/alpha', name: 'alpha' },
      is_read: false,
    };

    storeState.repositories = [repoA];
    storeState.releaseSubscriptions = new Set([7]);
    storeState.releases = [safeRelease, securityRelease];
    storeState.releaseShowMode = 'all';
    storeState.releaseSearchQuery = '';

    render(<ReleaseTimeline />);

    // Activate Security Fix filter -> results bar shows (已筛选) and Reset Filters button
    const sidebar = screen.getByRole('complementary');
    const securityFilterBtn = within(sidebar).getByRole('button', {
      name: /安全修复|Security Fix/i,
    });
    fireEvent.click(securityFilterBtn);

    expect(screen.getByText(/已筛选|filtered/i)).toBeInTheDocument();
    const resetBtn = screen.getByTestId('release-results-reset-filters-btn');
    expect(resetBtn).toBeInTheDocument();
    expect(screen.getByText('v1.0.1')).toBeInTheDocument();
    expect(screen.queryByText('v1.0.0')).not.toBeInTheDocument();

    // Switch to Breaking Change filter -> 0 matches -> risk-only empty state with recovery button
    fireEvent.click(securityFilterBtn);
    const breakingFilterBtn = within(sidebar).getByRole('button', {
      name: /破坏性变更|Breaking Change/i,
    });
    fireEvent.click(breakingFilterBtn);

    expect(
      screen.getByText(
        /当前风险筛选条件下暂无匹配的 Release|No releases match the active risk filters/i,
      ),
    ).toBeInTheDocument();
    const clearRiskBtn = screen.getByTestId('empty-clear-risk-filters-btn');
    fireEvent.click(clearRiskBtn);

    // Both releases restored
    expect(screen.getByText('v1.0.0')).toBeInTheDocument();
    expect(screen.getByText('v1.0.1')).toBeInTheDocument();
    expect(screen.queryByTestId('release-results-reset-filters-btn')).not.toBeInTheDocument();
  });

  it('auto-hydrates desktop backups for card-header quick rollback and retries rollback with quitRunningApp on confirm', async () => {
    const originalElectronAPI = window.electronAPI;
    confirmMock.mockResolvedValue(true);
    localStorage.clear();
    resetLocalAppScanCacheForTests();
    resetLocalAppBackupCacheForTests();

    const listAllBackupsMock = vi.fn(async () => ({
      ok: true,
      backupsByRepo: {
        'owner/alpha': [
          {
            id: 'bk-alpha-1',
            repoFullName: 'owner/alpha',
            type: 'macos_app' as const,
            installPath: '/Applications/Alpha.app',
            backupPath: '/tmp/bk-alpha-1.app',
            previousVersion: 'v0.9.5',
            createdAt: '2026-07-01T10:00:00.000Z',
          },
        ],
      },
    }));
    const rollbackMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'APP_RUNNING',
        appRunning: true,
        error: 'Alpha is running',
      })
      .mockResolvedValueOnce({
        ok: true,
        restoredVersion: 'v0.9.5',
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: rollbackMock,
          listBackups: vi.fn(async () => ({ ok: true, backups: [] })),
          listAllBackups: listAllBackupsMock,
          runHook: vi.fn(),
        },
      },
    });

    try {
      render(<ReleaseTimeline />);

      const rollbackBtn = await screen.findByTestId('release-card-rollback-btn');
      expect(rollbackBtn).toHaveTextContent('v0.9.5');

      fireEvent.click(rollbackBtn);

      await waitFor(() => {
        expect(rollbackMock).toHaveBeenCalledTimes(2);
      });
      expect(confirmMock).toHaveBeenCalledTimes(2);
      // Both attempts are bound to the exact backup whose version was shown.
      expect(rollbackMock).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ repoFullName: 'owner/alpha', backupId: 'bk-alpha-1' }),
      );
      expect(rollbackMock).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          repoFullName: 'owner/alpha',
          quitRunningApp: true,
          backupId: 'bk-alpha-1',
        }),
      );
      expect(confirmMock.mock.calls.some(([, message]) => String(message).includes('v0.9.5'))).toBe(
        true,
      );
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      resetLocalAppBackupCacheForTests();
      localStorage.clear();
    }
  });

  it('shows honest partial-failure empty state in updatable and unread modes and retries failed repos', async () => {
    localStorage.clear();
    const getMultipleRepositoryReleases = vi.fn().mockResolvedValue({
      releases: [],
      latestReleases: [],
      failedRepos: [],
      repoHealthUpdates: {},
    });
    vi.mocked(GitHubApiService).mockReset();
    vi.mocked(GitHubApiService).mockImplementation(function MockGitHubApiService() {
      return { getMultipleRepositoryReleases } as unknown as GitHubApiService;
    });

    const failedRepo = makeRepo(901, 'uv', 'astral-sh/uv');
    storeState = createStoreState({
      repositories: [failedRepo],
      releases: [],
      releaseSubscriptions: new Set([failedRepo.id]),
    });
    (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
      'updatable';
    updateRepoMonitorHealthBatch(null, {
      'astral-sh/uv': {
        monitor_status: 'error',
        last_error_message: 'GitHub API 请求超时，请稍后重试',
      },
    });

    try {
      const user = userEvent.setup();
      const { rerender } = render(<ReleaseTimeline />);

      expect(screen.getByTestId('release-partial-failure-empty-state')).toBeInTheDocument();
      expect(screen.getByTestId('release-partial-failure-empty-state')).toHaveTextContent(
        '部分发布源检查失败（1 个仓库）',
      );
      expect(screen.getByTestId('partial-failure-empty-list')).toHaveTextContent('astral-sh/uv');
      expect(screen.getByTestId('partial-failure-empty-list')).toHaveTextContent(
        'GitHub API 请求超时，请稍后重试',
      );
      expect(screen.queryByText('暂无待更新的本机应用')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('empty-retry-failed-sources-btn'));
      await waitFor(() => {
        expect(getMultipleRepositoryReleases).toHaveBeenCalledTimes(1);
      });

      // Also verify unread empty state shows honest partial-failure card instead of "all read"
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'unread';
      rerender(<ReleaseTimeline />);
      expect(screen.getByTestId('release-partial-failure-empty-state')).toBeInTheDocument();
      expect(screen.queryByText('所有 Release 都已标记为已读')).not.toBeInTheDocument();
    } finally {
      localStorage.clear();
    }
  });

  it('shows collapsible top failed-sources banner when list is non-empty and retries failed repos', async () => {
    localStorage.clear();
    const getMultipleRepositoryReleases = vi.fn().mockResolvedValue({
      releases: [],
      latestReleases: [],
      failedRepos: [],
      repoHealthUpdates: {},
    });
    vi.mocked(GitHubApiService).mockReset();
    vi.mocked(GitHubApiService).mockImplementation(function MockGitHubApiService() {
      return { getMultipleRepositoryReleases } as unknown as GitHubApiService;
    });

    const okRepo = makeRepo(902, 'neovim', 'neovim/neovim');
    const failedRepo = makeRepo(903, 'bun', 'oven-sh/bun');
    storeState = createStoreState({
      repositories: [okRepo, failedRepo],
      releases: [{ ...makeRepoRelease(9021, okRepo, ['nvim.tar.gz']), tag_name: 'v0.11.0' }],
      releaseSubscriptions: new Set([okRepo.id, failedRepo.id]),
      releaseShowMode: 'all',
    });
    updateRepoMonitorHealthBatch(null, {
      'oven-sh/bun': {
        monitor_status: 'error',
        last_error_message: 'HTTP 403 rate limit',
      },
    });

    try {
      const user = userEvent.setup();
      render(<ReleaseTimeline />);

      expect(screen.getByTestId('release-failed-sources-banner')).toBeInTheDocument();
      expect(screen.getByTestId('release-failed-sources-banner')).toHaveTextContent(
        '部分发布源检查失败（1 个仓库）',
      );
      expect(screen.queryByTestId('failed-sources-banner-details')).not.toBeInTheDocument();

      await user.click(screen.getByTestId('failed-sources-toggle-btn'));
      expect(screen.getByTestId('failed-sources-banner-details')).toHaveTextContent('oven-sh/bun');
      expect(screen.getByTestId('failed-sources-banner-details')).toHaveTextContent(
        'HTTP 403 rate limit',
      );

      await user.click(screen.getByTestId('failed-sources-retry-btn'));
      await waitFor(() => {
        expect(getMultipleRepositoryReleases).toHaveBeenCalledTimes(1);
      });
    } finally {
      localStorage.clear();
    }
  });

  it('shows success, info, and error toasts plus inline retry banner when clicking Rescan Local Apps', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();
    toastMock.mockClear();

    const scanMock = vi
      .fn()
      // Initial mount scan: empty
      .mockResolvedValueOnce({ ok: true, apps: [] })
      // 1st manual rescan: finds high-confidence Alpha -> auto-binds (success toast)
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.9.0',
          },
        ],
      })
      // 2nd manual rescan: same app, no changes (info toast)
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.9.0',
          },
        ],
      })
      // 3rd manual rescan: fails (error toast + inline error banner)
      .mockResolvedValueOnce({
        ok: false,
        apps: [],
        error: 'Scan permission denied',
      })
      // 4th retry from inline banner: succeeds and clears banner
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Alpha',
            bundle_id: 'com.owner.alpha',
            install_path: '/Applications/Alpha.app',
            version: '0.9.0',
          },
        ],
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
        'updatable';
      render(<ReleaseTimeline />);

      await waitFor(() => {
        expect(scanMock).toHaveBeenCalledTimes(1);
      });

      // 1st manual rescan -> success toast
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'success');
      });

      // 2nd manual rescan -> info toast (no changes)
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'info');
      });

      // 3rd manual rescan -> error toast + inline error banner
      await user.click(screen.getByTestId('rescan-local-apps-btn'));
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(
          expect.stringContaining('Scan permission denied'),
          'error',
        );
      });
      expect(screen.getByTestId('local-app-scan-error-banner')).toHaveTextContent(
        'Scan permission denied',
      );

      // Retry from inline error banner -> clears banner
      await user.click(screen.getByTestId('scan-error-retry-btn'));
      await waitFor(() => {
        expect(screen.queryByTestId('local-app-scan-error-banner')).not.toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('keeps collapsible review candidates strip visible when updatableCount > 0 and expands beyond 5 items', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const updatableRepo = makeRepo(950, 'alpha', 'owner/alpha');
    const candidateRepos = Array.from({ length: 7 }, (_, i) =>
      makeRepo(951 + i, `tool${i + 1}`, `owner/tool${i + 1}`),
    );
    storeState = createStoreState({
      repositories: [updatableRepo, ...candidateRepos],
      releases: [
        { ...makeRepoRelease(9501, updatableRepo, ['alpha.dmg']), tag_name: 'v2.0.0' },
        ...candidateRepos.map((repo, i) => ({
          ...makeRepoRelease(9511 + i, repo, [`tool${i + 1}.dmg`]),
          tag_name: 'v2.0.0',
        })),
      ],
      releaseSubscriptions: new Set([updatableRepo.id, ...candidateRepos.map((r) => r.id)]),
    });
    (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
      'updatable';

    // Pre-bind owner/alpha so updatableCount > 0
    saveRepoReleaseRule(null, 'owner/alpha', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: 'v1.0.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Alpha',
        bundle_id: 'com.owner.alpha',
        install_path: '/Applications/Alpha.app',
      },
    });

    // Each tool1..tool7 has a low-confidence companion app match so all 7 become reviewCandidates
    const scannedApps = candidateRepos.map((_, i) => ({
      type: 'macos_app' as const,
      display_name: `Tool${i + 1} Companion`,
      bundle_id: `org.other.companion${i + 1}`,
      install_path: `/Applications/Tool${i + 1} Companion.app`,
      version: '1.0.0',
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: scannedApps })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const user = userEvent.setup();
      render(<ReleaseTimeline />);

      // Persistent strip is visible above the updatable release and collapsed by default
      await waitFor(() => {
        expect(screen.getByTestId('updatable-review-candidates-strip')).toBeInTheDocument();
      });
      expect(screen.getByTestId('updatable-review-candidates-strip')).toHaveTextContent('7 项');
      expect(screen.queryByTestId('updatable-empty-candidates')).not.toBeInTheDocument();

      // Expand the strip -> initially shows 5 candidates + "Show all" button
      await user.click(screen.getByTestId('review-candidates-toggle-btn'));
      expect(screen.getByTestId('updatable-empty-candidates')).toBeInTheDocument();
      expect(screen.getByTestId('review-candidates-show-all-btn')).toBeInTheDocument();
      expect(screen.queryByTestId('confirm-candidate-bind-owner/tool7')).not.toBeInTheDocument();

      // Click "Show all" -> reveals candidates 6 and 7
      await user.click(screen.getByTestId('review-candidates-show-all-btn'));
      expect(screen.getByTestId('confirm-candidate-bind-owner/tool6')).toBeInTheDocument();
      expect(screen.getByTestId('confirm-candidate-bind-owner/tool7')).toBeInTheDocument();

      // Confirm binding candidate 7 -> removes it from pending review candidates
      await user.click(screen.getByTestId('confirm-candidate-bind-owner/tool7'));
      await waitFor(() => {
        expect(screen.queryByTestId('confirm-candidate-bind-owner/tool7')).not.toBeInTheDocument();
      });
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });

  it('renders English singular and plural forms for partial-check-failed-title and candidates-count-badge', async () => {
    const originalElectronAPI = window.electronAPI;
    localStorage.clear();
    resetLocalAppScanCacheForTests();

    const failedRepo1 = makeRepo(961, 'uv', 'astral-sh/uv');
    const failedRepo2 = makeRepo(962, 'bun', 'oven-sh/bun');
    const candidateRepo = makeRepo(963, 'tool1', 'owner/tool1');
    storeState = createStoreState({
      language: 'en' as 'zh',
      repositories: [failedRepo1, failedRepo2, candidateRepo],
      releases: [{ ...makeRepoRelease(9631, candidateRepo, ['tool1.dmg']), tag_name: 'v2.0.0' }],
      releaseSubscriptions: new Set([failedRepo1.id, failedRepo2.id, candidateRepo.id]),
    });
    (storeState as { releaseShowMode: 'all' | 'unread' | 'updatable' }).releaseShowMode =
      'updatable';
    updateRepoMonitorHealthBatch(null, {
      'astral-sh/uv': { monitor_status: 'error', last_error_message: 'timeout' },
    });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({
            ok: true,
            apps: [
              {
                type: 'macos_app' as const,
                display_name: 'Tool1 Companion',
                bundle_id: 'org.other.companion1',
                install_path: '/Applications/Tool1 Companion.app',
                version: '1.0.0',
              },
            ],
          })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    try {
      const { unmount } = render(<ReleaseTimeline />);

      // Singular: 1 failed repository + 1 review candidate item
      await waitFor(() => {
        expect(screen.getByTestId('updatable-review-candidates-strip')).toHaveTextContent('1 item');
      });
      expect(screen.getByTestId('release-partial-failure-empty-state')).toHaveTextContent(
        'Some release sources failed to check (1 repository)',
      );

      // Plural: 2 failed repositories
      unmount();
      updateRepoMonitorHealthBatch(null, {
        'oven-sh/bun': { monitor_status: 'error', last_error_message: 'rate limit' },
      });
      render(<ReleaseTimeline />);
      await waitFor(() => {
        expect(screen.getByTestId('release-partial-failure-empty-state')).toHaveTextContent(
          'Some release sources failed to check (2 repositories)',
        );
      });
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        configurable: true,
        writable: true,
        value: originalElectronAPI,
      });
      resetLocalAppScanCacheForTests();
      localStorage.clear();
    }
  });
});
