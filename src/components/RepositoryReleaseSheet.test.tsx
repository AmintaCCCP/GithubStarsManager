import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Release, Repository } from '../types';
import type {
  DesktopDownloadTask,
  ReleaseArtifactSummaryState,
} from '../hooks/useReleaseArtifactActions';
import { computeRpcDownloadKey } from '../hooks/useReleaseArtifactActions';
import { aggregateReleaseRange } from '../features/releases/application/releaseRangeAggregator';
import { RepositoryReleaseSheet, type RepositorySheetTab } from './RepositoryReleaseSheet';

const healthEnrichmentMock = vi.hoisted(() => ({
  useRepositoryHealthEnrichment: vi.fn(),
  refresh: vi.fn(),
}));

const hookMocks = vi.hoisted(() => ({
  loadReleases: vi.fn(),
  sendAssetToRpc: vi.fn(),
  downloadAsset: vi.fn(),
  skipChecksumDownload: vi.fn(),
  reverifyDesktopChecksum: vi.fn(),
  generateSummary: vi.fn(),
  generateRangeSummary: vi.fn(),
  aggregateRange: vi.fn(),
  cancelPendingRequests: vi.fn(),
  revealDownload: vi.fn(),
  retryDownload: vi.fn(),
  cancelDownload: vi.fn(),
  state: {
    releases: [] as Release[],
    isLoading: false,
    error: null as string | null,
    summaries: {} as Record<number, ReleaseArtifactSummaryState>,
    rangeSummaries: {} as Record<string, ReleaseArtifactSummaryState>,
    downloadStates: {} as Record<string, 'idle' | 'sending' | 'sent'>,
    isRpcEnabled: false,
    desktopDownloads: undefined as
      | {
          tasks?: DesktopDownloadTask[];
          tasksByKey: Map<string, DesktopDownloadTask>;
          preparingKeys?: ReadonlySet<string>;
          reverifyingTaskIds?: ReadonlySet<string>;
          cancelPreparing?: (key: string) => void;
          skipChecksumAndStart?: (key: string, request: unknown) => Promise<unknown>;
          cancelDownload: (taskId: string) => void;
          retryDownload: (taskId: string) => void;
          reverifyDownloadChecksum?: (taskId: string) => Promise<unknown>;
          revealInFolder: (taskId: string) => void;
        }
      | undefined,
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: { language: 'zh' }) => unknown) => selector({ language: 'zh' }),
}));

vi.mock('../features/repositories/hooks/useRepositoryReleaseSheet', () => ({
  useRepositoryReleaseSheet: () => ({
    ...hookMocks.state,
    loadReleases: hookMocks.loadReleases,
    sendAssetToRpc: hookMocks.sendAssetToRpc,
    downloadAsset: hookMocks.downloadAsset,
    skipChecksumDownload: hookMocks.skipChecksumDownload,
    reverifyDesktopChecksum: hookMocks.reverifyDesktopChecksum,
    generateSummary: hookMocks.generateSummary,
    generateRangeSummary: hookMocks.generateRangeSummary,
    aggregateRange: hookMocks.aggregateRange,
    cancelPendingRequests: hookMocks.cancelPendingRequests,
  }),
}));

vi.mock('../features/repositories/hooks/useRepositoryHealthEnrichment', () => ({
  useRepositoryHealthEnrichment: (...args: unknown[]) =>
    healthEnrichmentMock.useRepositoryHealthEnrichment(...args),
}));

vi.mock('./MarkdownRenderer', () => ({
  default: ({ content, fontSize }: { content: string; fontSize?: string }) => (
    <div data-testid="markdown" data-font-size={fontSize}>
      {content}
    </div>
  ),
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
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
};

const createRelease = (id: number, assetCount = 0): Release => ({
  id,
  tag_name: `v${id}`,
  name: `Release ${id}`,
  body: `# Release ${id}\n\nChanges for release ${id}.`,
  published_at: `2026-01-${String(Math.min(id, 28)).padStart(2, '0')}T00:00:00.000Z`,
  html_url: `https://github.com/owner/example-repository/releases/tag/v${id}`,
  assets: Array.from({ length: assetCount }, (_, index) => ({
    id: id * 100 + index,
    name: `asset-${id}-${index + 1}.zip`,
    size: 1024 * (index + 1),
    download_count: 0,
    browser_download_url: `https://example.com/asset-${id}-${index + 1}.zip`,
    content_type: 'application/zip',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  })),
  zipball_url: `https://api.github.com/repos/owner/example-repository/zipball/v${id}`,
  tarball_url: `https://api.github.com/repos/owner/example-repository/tarball/v${id}`,
  prerelease: false,
  repository: { id: repository.id, name: repository.name, full_name: repository.full_name },
});

const renderSheet = (initialTab: RepositorySheetTab = 'releases') =>
  render(
    <RepositoryReleaseSheet
      isOpen
      onClose={vi.fn()}
      repository={repository}
      initialTab={initialTab}
    />,
  );

// 侧栏现在还会渲染 Repository Health 事实面板，面板里的「最新稳定版本」同样是 tag 名，
// 因此针对 Release 条目的查询必须限定在 Release 列表容器内，避免与事实面板串台。
const releaseList = () => within(screen.getByTestId('release-list'));

describe('RepositoryReleaseSheet', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hookMocks.state.releases = Array.from({ length: 11 }, (_, index) =>
      createRelease(index + 1, index === 0 ? 7 : 0),
    );
    hookMocks.state.isLoading = false;
    hookMocks.state.error = null;
    hookMocks.state.summaries = {};
    hookMocks.state.rangeSummaries = {};
    hookMocks.state.downloadStates = {};
    hookMocks.state.isRpcEnabled = false;
    hookMocks.state.desktopDownloads = undefined;
    hookMocks.aggregateRange.mockImplementation((fromTag: string, toTag: string) =>
      aggregateReleaseRange(hookMocks.state.releases, fromTag, toTag),
    );
    healthEnrichmentMock.useRepositoryHealthEnrichment.mockReturnValue({
      enrichment: undefined,
      licenseChange: null,
      isLoading: false,
      error: null,
      refresh: healthEnrichmentMock.refresh,
    });
  });

  it('paginates releases and assets while including source code ZIP/TAR downloads', async () => {
    const user = userEvent.setup();
    renderSheet();

    expect(hookMocks.loadReleases).toHaveBeenCalledOnce();
    expect(releaseList().getByText('v1')).toBeInTheDocument();
    expect(releaseList().queryByText('v11')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Release 分页 下一页' }));
    expect(releaseList().getByText('v11')).toBeInTheDocument();
    expect(releaseList().queryByText('v1')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Release 分页 上一页' }));
    await user.click(releaseList().getByText('v1').closest('button')!);

    expect(screen.getByText('Source code (v1.zip)')).toBeInTheDocument();
    const zipRow = screen.getByText('Source code (v1.zip)').closest('tr');
    expect(zipRow).not.toBeNull();
    await user.click(within(zipRow!).getByRole('button', { name: '下载' }));
    expect(hookMocks.downloadAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        authenticatedUrl: 'https://api.github.com/repos/owner/example-repository/zipball/v1',
      }),
    );
    expect(screen.queryByText('Source code (v1.tar.gz)')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'v1 资产分页 下一页' }));
    expect(screen.getByText('Source code (v1.tar.gz)')).toBeInTheDocument();
  });

  it('normalizes reversed compare selections and exposes pressed-button mode controls', async () => {
    const user = userEvent.setup();
    renderSheet();

    const listMode = screen.getByTestId('release-sheet-mode-list');
    const compareMode = screen.getByTestId('release-sheet-mode-compare');
    expect(listMode).toHaveAttribute('aria-pressed', 'true');
    expect(compareMode).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
    expect(screen.getByRole('group', { name: '视图模式切换' })).toBeInTheDocument();

    await user.click(compareMode);
    expect(compareMode).toHaveAttribute('aria-pressed', 'true');
    expect(listMode).toHaveAttribute('aria-pressed', 'false');

    const fromSelect = screen.getByTestId('compare-from-select');
    const toSelect = screen.getByTestId('compare-to-select');
    expect(listMode).toHaveClass('focus-visible:ring-2');
    expect(compareMode).toHaveClass('focus-visible:ring-2');
    expect(fromSelect).toHaveTextContent('v1');
    expect(toSelect).toHaveTextContent('v4');

    await user.click(fromSelect);
    await user.click(screen.getByRole('option', { name: 'v11' }));
    expect(fromSelect).toHaveTextContent('v4');
    expect(toSelect).toHaveTextContent('v11');

    await user.click(toSelect);
    await user.click(screen.getByRole('option', { name: 'v1' }));
    expect(fromSelect).toHaveTextContent('v1');
    expect(toSelect).toHaveTextContent('v4');
  });

  it('renders small Markdown notes and lazily requests an AI summary on its tab', async () => {
    const user = userEvent.setup();
    renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);
    await user.click(screen.getByRole('tab', { name: '更新日志' }));
    expect(screen.getByTestId('markdown')).toHaveAttribute('data-font-size', 'small');

    await user.click(screen.getByRole('tab', { name: '总结' }));
    expect(hookMocks.generateSummary).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }));
  });

  it('shows the same platform badges as the Release page for asset icons', async () => {
    const user = userEvent.setup();
    hookMocks.state.releases = [
      {
        ...createRelease(1, 0),
        assets: [
          {
            id: 901,
            name: 'MyApp-1.0.dmg',
            size: 1024,
            download_count: 0,
            browser_download_url: 'https://example.com/MyApp-1.0.dmg',
            content_type: 'application/x-apple-diskimage',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 902,
            name: 'MyApp-1.0-setup.exe',
            size: 2048,
            download_count: 0,
            browser_download_url: 'https://example.com/MyApp-1.0-setup.exe',
            content_type: 'application/x-msdownload',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 903,
            name: 'myapp-1.0-linux-amd64.tar.gz',
            size: 4096,
            download_count: 0,
            browser_download_url: 'https://example.com/myapp-1.0-linux-amd64.tar.gz',
            content_type: 'application/gzip',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 904,
            name: 'myapp-1.0.zip',
            size: 8192,
            download_count: 0,
            browser_download_url: 'https://example.com/myapp-1.0.zip',
            content_type: 'application/zip',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    ];
    renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);

    // 可识别平台的资产渲染品牌徽章（与 ReleaseCard 的 AssetLeadingIcon 一致）。
    // getAllByTitle：simple-icons 的 svg 内部也带 <title>，需按徽章 class 过滤出外层 span。
    const getBadge = (title: string) =>
      screen.getAllByTitle(title).find((el) => el.classList.contains('asset-platform-badge'));
    expect(getBadge('macOS')).toBeDefined();
    expect(getBadge('Windows')).toBeDefined();
    expect(getBadge('Linux')).toBeDefined();

    // 平台不可识别的资产回退到通用下载图标，不猜平台。
    const zipRow = screen.getByText('myapp-1.0.zip').closest('tr');
    expect(zipRow).not.toBeNull();
    expect(zipRow!.querySelector('.asset-platform-badge')).toBeNull();
    expect(zipRow!.querySelector('svg.lucide-download')).not.toBeNull();
  });

  it('delegates asset download to the authenticated hook action when RPC is enabled', async () => {
    const user = userEvent.setup();
    hookMocks.state.isRpcEnabled = true;
    renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);
    await user.click(screen.getAllByRole('button', { name: '下载' })[0]);

    expect(hookMocks.downloadAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'asset-1-1.zip',
        url: 'https://example.com/asset-1-1.zip',
      }),
    );
  });

  it('shows cached badge with tooltip and triggers force regeneration from summary tab', async () => {
    const user = userEvent.setup();
    hookMocks.state.summaries = {
      1: {
        status: 'done',
        content: '# 缓存总结',
        fromCache: true,
        cachedAt: Date.now() - 60_000,
        model: 'gpt-4o',
      },
    };
    renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);
    await user.click(screen.getByRole('tab', { name: '总结' }));

    const cachedBadge = screen.getByText('已缓存');
    expect(cachedBadge).toHaveAttribute('title', expect.stringMatching(/^缓存于 /));
    expect(screen.getByTestId('markdown')).toHaveTextContent('# 缓存总结');

    await user.click(screen.getByRole('button', { name: '重新总结' }));
    expect(hookMocks.generateSummary).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), {
      force: true,
    });
  });

  it('hides cached badge for freshly generated summaries while keeping regenerate button', async () => {
    const user = userEvent.setup();
    hookMocks.state.summaries = {
      1: {
        status: 'done',
        content: '# 新生成总结',
        fromCache: false,
        cachedAt: Date.now(),
        model: 'gpt-4o',
      },
    };
    renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);
    await user.click(screen.getByRole('tab', { name: '总结' }));

    expect(screen.queryByText('已缓存')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新总结' })).toBeInTheDocument();
  });

  it('renders compact TimelineCardSkeletonList while loading releases', () => {
    hookMocks.state.isLoading = true;
    hookMocks.state.releases = [];
    renderSheet();

    const list = screen.getByTestId('release-list');
    const skeletonList = list.querySelector('[data-slot="timeline-card-skeleton-list"]');
    expect(skeletonList).not.toBeNull();
    expect(skeletonList).toHaveAttribute('role', 'status');
    expect(skeletonList).toHaveAttribute('aria-live', 'polite');
    expect(list.querySelectorAll('[data-slot="timeline-card-skeleton"]')).toHaveLength(3);
    expect(list.querySelector('svg.animate-spin')).toBeNull();
  });

  it('dispatches table row clicks per state without breaking native tr semantics', async () => {
    const user = userEvent.setup();
    const asset = {
      id: 701,
      name: 'release-mac.dmg',
      size: 1024 * 1024,
      download_count: 10,
      browser_download_url: 'https://github.com/owner/repo/releases/download/v1/release-mac.dmg',
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    };
    const key = computeRpcDownloadKey({
      url: asset.browser_download_url,
      updatedAt: asset.updated_at,
    });
    hookMocks.state.releases = [
      {
        ...hookMocks.state.releases[0],
        assets: [asset],
      },
    ];
    const { rerender } = renderSheet();

    await user.click(releaseList().getByText('v1').closest('button')!);
    await user.click(screen.getByRole('tab', { name: /资产/ }));

    const assetRow = screen.getByTestId('sheet-asset-row-asset-701');
    const assetCell = within(assetRow).getByText('release-mac.dmg');
    expect(assetRow).not.toHaveAttribute('role', 'button');
    expect(assetRow).not.toHaveAttribute('tabindex');

    // Idle state: clicking the filename cell inside the row triggers download once
    await user.click(assetCell);
    expect(hookMocks.downloadAsset).toHaveBeenCalledTimes(1);

    // Clicking the inner action button stops propagation and only triggers once
    const downloadBtn = within(assetRow).getByRole('button', { name: '下载' });
    await user.click(downloadBtn);
    expect(hookMocks.downloadAsset).toHaveBeenCalledTimes(2);

    // Downloading state: row click is a no-op
    hookMocks.state.desktopDownloads = {
      tasksByKey: new Map([
        [
          key,
          {
            id: 'dl-active',
            key,
            url: asset.browser_download_url,
            fileName: asset.name,
            repoFullName: repository.full_name,
            tagName: 'v1',
            status: 'downloading',
            receivedBytes: 256,
            totalBytes: 1024,
            speedBytesPerSec: 128,
            filePath: '/tmp/release-mac.dmg',
            sha256: null,
            error: null,
            startedAt: 1,
            updatedAt: 2,
          },
        ],
      ]),
      cancelDownload: hookMocks.cancelDownload,
      retryDownload: hookMocks.retryDownload,
      revealInFolder: hookMocks.revealDownload,
    };
    rerender(
      <RepositoryReleaseSheet
        isOpen
        onClose={vi.fn()}
        repository={repository}
        initialTab="releases"
      />,
    );
    await user.click(within(assetRow).getByText('release-mac.dmg'));
    expect(hookMocks.downloadAsset).toHaveBeenCalledTimes(2);
    expect(hookMocks.cancelDownload).not.toHaveBeenCalled();

    // Completed state: row click reveals in folder instead of triggering duplicate download
    hookMocks.state.desktopDownloads = {
      ...hookMocks.state.desktopDownloads,
      tasksByKey: new Map([
        [
          key,
          {
            id: 'dl-done',
            key,
            url: asset.browser_download_url,
            fileName: asset.name,
            repoFullName: repository.full_name,
            tagName: 'v1',
            status: 'completed',
            receivedBytes: 1024,
            totalBytes: 1024,
            speedBytesPerSec: 0,
            filePath: '/tmp/release-mac.dmg',
            sha256: 'abc',
            error: null,
            startedAt: 1,
            updatedAt: 2,
          },
        ],
      ]),
    };
    rerender(
      <RepositoryReleaseSheet
        isOpen
        onClose={vi.fn()}
        repository={repository}
        initialTab="releases"
      />,
    );
    await user.click(within(assetRow).getByText('release-mac.dmg'));
    expect(hookMocks.revealDownload).toHaveBeenCalledTimes(1);
    expect(hookMocks.revealDownload).toHaveBeenCalledWith('dl-done');
    expect(hookMocks.downloadAsset).toHaveBeenCalledTimes(2);

    // Clicking inner reveal button does not double-fire
    await user.click(within(assetRow).getByRole('button', { name: '打开所在文件夹' }));
    expect(hookMocks.revealDownload).toHaveBeenCalledTimes(2);

    // Failed state: row click retries download instead of starting duplicate download
    hookMocks.state.desktopDownloads = {
      ...hookMocks.state.desktopDownloads,
      tasksByKey: new Map([
        [
          key,
          {
            id: 'dl-failed',
            key,
            url: asset.browser_download_url,
            fileName: asset.name,
            repoFullName: repository.full_name,
            tagName: 'v1',
            status: 'failed',
            receivedBytes: 0,
            totalBytes: 1024,
            speedBytesPerSec: 0,
            filePath: '/tmp/release-mac.dmg',
            sha256: null,
            error: 'HTTP 500',
            startedAt: 1,
            updatedAt: 2,
          },
        ],
      ]),
    };
    rerender(
      <RepositoryReleaseSheet
        isOpen
        onClose={vi.fn()}
        repository={repository}
        initialTab="releases"
      />,
    );
    await user.click(within(assetRow).getByText('release-mac.dmg'));
    expect(hookMocks.retryDownload).toHaveBeenCalledTimes(1);
    expect(hookMocks.retryDownload).toHaveBeenCalledWith('dl-failed');
    expect(hookMocks.downloadAsset).toHaveBeenCalledTimes(2);
  });

  it('defaults to Overview & Health tab with Repository Details title and lazy health enrichment', async () => {
    const user = userEvent.setup();
    render(
      <RepositoryReleaseSheet
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          full_name: 'very-long-organization-name/extremely-long-repository-name-for-truncation',
        }}
      />,
    );

    expect(screen.getByRole('heading', { name: '仓库详情' })).toBeInTheDocument();
    const repoDesc = screen.getByText(
      'very-long-organization-name/extremely-long-repository-name-for-truncation',
    );
    expect(repoDesc).toHaveClass('truncate');
    expect(repoDesc).toHaveAttribute(
      'title',
      'very-long-organization-name/extremely-long-repository-name-for-truncation',
    );

    expect(screen.getByTestId('repository-sheet-tab-overview')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByTestId('repository-health-panel')).toBeVisible();
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: repository.id }),
      true,
    );

    await user.click(screen.getByTestId('repository-sheet-tab-releases'));
    expect(screen.getByTestId('repository-sheet-tab-releases')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByTestId('release-list')).toBeVisible();
  });

  it('defers health enrichment when opened on releases tab and resets tab on repository switch', async () => {
    const user = userEvent.setup();
    const repoB: Repository = {
      ...repository,
      id: 2,
      name: 'second-repo',
      full_name: 'owner/second-repo',
    };

    const { rerender } = render(
      <RepositoryReleaseSheet
        isOpen
        onClose={vi.fn()}
        repository={repository}
        initialTab="releases"
      />,
    );

    expect(screen.getByTestId('repository-sheet-tab-releases')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Opened directly on Releases tab: health enrichment must remain disabled (false)
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).toHaveBeenCalledWith(
      expect.objectContaining({ id: repository.id }),
      false,
    );
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: repository.id }),
      true,
    );

    // Switching to Overview & Health enables lazy enrichment
    await user.click(screen.getByTestId('repository-sheet-tab-overview'));
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: repository.id }),
      true,
    );

    // Switching to another repository with initialTab="releases" resets immediately without enabling enrichment for repoB
    healthEnrichmentMock.useRepositoryHealthEnrichment.mockClear();
    rerender(
      <RepositoryReleaseSheet isOpen onClose={vi.fn()} repository={repoB} initialTab="releases" />,
    );
    expect(screen.getByTestId('repository-sheet-tab-releases')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).toHaveBeenCalledWith(
      expect.objectContaining({ id: repoB.id }),
      false,
    );
    expect(healthEnrichmentMock.useRepositoryHealthEnrichment).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: repoB.id }),
      true,
    );
  });
});
