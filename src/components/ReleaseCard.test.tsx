import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ReleaseCard from './ReleaseCard';
import { computeRpcDownloadKey } from '../hooks/useReleaseArtifactActions';
import {
  hashReleaseBody,
  releaseSummaryCacheStorage,
} from '../services/releaseSummaryCacheStorage';
import type { Release } from '../types';

const storeState: Record<string, unknown> = {
  rpcDownloadConfig: { enabled: true, host: '', port: 6800 },
  backendApiSecret: null,
  aiConfigs: [],
  activeAIConfig: null,
  language: 'zh',
};

const desktopDownloadMock = vi.hoisted(() => ({
  supported: false,
  tasks: [] as Array<Record<string, unknown>>,
  tasksByKey: new Map<string, Record<string, unknown>>(),
  preparingKeys: new Set<string>(),
  reverifyingTaskIds: new Set<string>(),
  startDownload: vi.fn(),
  prepareAndStartDownload: vi.fn(),
  cancelPreparing: vi.fn(),
  skipChecksumAndStart: vi.fn(),
  cancelDownload: vi.fn(),
  retryDownload: vi.fn(),
  reverifyDownloadChecksum: vi.fn(),
  revealInFolder: vi.fn(),
  clearCompleted: vi.fn(),
}));

vi.mock('../hooks/useReleaseArtifactActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../hooks/useReleaseArtifactActions')>();
  return {
    ...actual,
    useDesktopReleaseDownloads: () => desktopDownloadMock,
  };
});

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn((selector?: (state: Record<string, unknown>) => unknown) =>
    selector ? selector(storeState) : storeState,
  ),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn(), confirm: vi.fn() }),
}));

vi.mock('../services/rpcDownloadService', () => ({
  // 永不 resolve，避免异步 setState 触发 act() 警告；点击行为本身是同步的
  sendToRpcDownload: vi.fn(() => new Promise(() => {})),
}));

vi.mock('./MarkdownRenderer', () => ({
  default: () => null,
}));

vi.mock('../services/aiService', () => ({
  AIService: vi.fn(),
}));

const makeRelease = (id: number, overrides: Partial<Release> = {}): Release => ({
  id,
  tag_name: `v${id}`,
  name: `Release ${id}`,
  body: null,
  published_at: '2026-01-01T00:00:00.000Z',
  html_url: `https://github.com/owner/repo/releases/tag/v${id}`,
  assets: [
    {
      id: 101,
      name: 'app.dmg',
      size: 1000,
      download_count: 5,
      browser_download_url: 'https://example.com/app.dmg',
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
    },
  ],
  repository: { id: 1, full_name: 'owner/repo', name: 'repo' },
  ...overrides,
});

const buildCardProps = (
  props: Partial<Parameters<typeof ReleaseCard>[0]> = {},
): Parameters<typeof ReleaseCard>[0] => ({
  release: makeRelease(1, { updated_asset_ids: [101] }),
  downloadLinks: [
    {
      name: 'app.dmg',
      url: 'https://example.com/app.dmg',
      size: 1000,
      downloadCount: 5,
      assetId: 101,
    },
  ],
  isUnread: true,
  isAssetsExpanded: true,
  isReleaseNotesExpanded: false,
  isFullContent: false,
  truncatedBody: '',
  onToggleAssets: () => {},
  onToggleReleaseNotes: () => {},
  onToggleFullContent: () => {},
  onUnsubscribe: () => {},
  onMarkAsRead: () => {},
  onMarkAssetAsRead: () => {},
  language: 'zh',
  formatFileSize: (bytes: number) => `${bytes} B`,
  ...props,
});

const renderCard = (props: Partial<Parameters<typeof ReleaseCard>[0]> = {}) => {
  return render(<ReleaseCard {...buildCardProps(props)} />);
};

describe('ReleaseCard asset updated indicator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 模块级 store 状态被所有用例共享：英文用例设置的 en 不得泄漏到后续用例
    storeState.language = 'zh';
  });

  it('shows container-level and per-asset indicators from the same source (updated_asset_ids)', () => {
    renderCard({ isUnread: true });
    // 容器级与资产级标识都会展示
    expect(screen.getAllByText('资产已更新')).toHaveLength(2);
  });

  it('shows no indicator once updated_asset_ids is cleared (release marked read)', () => {
    renderCard({
      isUnread: false,
      release: makeRelease(1, { updated_asset_ids: [] }),
    });
    expect(screen.queryByText('资产已更新')).not.toBeInTheDocument();
  });

  it('regression: asset updated_at newer than published_at alone shows no indicator', () => {
    // makeRelease 的资产 updated_at 晚于 published_at，但没有 updated_asset_ids
    // （即资产相对上次拉取未变化）时不得出现任何“资产已更新”标识。
    renderCard({
      isUnread: true,
      release: makeRelease(1, { updated_asset_ids: undefined }),
    });
    expect(screen.queryByText('资产已更新')).not.toBeInTheDocument();
  });

  it('does not show the indicator for assets without an asset id (source code links)', () => {
    renderCard({
      isUnread: true,
      release: makeRelease(1, { updated_asset_ids: [101] }),
      downloadLinks: [
        {
          name: 'Source code (v1.zip)',
          url: 'https://example.com/v1.zip',
          size: 0,
          downloadCount: 0,
        },
      ],
    });
    // 容器级标识仍展示（updated_asset_ids 非空），但源码行没有 assetId，不展示资产级标识
    expect(screen.getAllByText('资产已更新')).toHaveLength(1);
  });

  it('marks only the clicked asset as read via onMarkAssetAsRead', () => {
    const onMarkAssetAsRead = vi.fn();
    renderCard({ onMarkAssetAsRead });

    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    fireEvent.click(assetRow);

    expect(onMarkAssetAsRead).toHaveBeenCalledTimes(1);
    expect(onMarkAssetAsRead).toHaveBeenCalledWith(101);
  });

  it('passes release.id or release.repository.id to parameterized card callbacks', () => {
    const onToggleAssets = vi.fn();
    const onToggleReleaseNotes = vi.fn();
    const onToggleFullContent = vi.fn();
    const onUnsubscribe = vi.fn();
    const onMarkAsRead = vi.fn();
    const release = makeRelease(42, {
      body: 'A'.repeat(600),
      repository: { id: 99, full_name: 'owner/repo', name: 'repo' },
    });

    renderCard({
      release,
      isAssetsExpanded: false,
      isReleaseNotesExpanded: true,
      truncatedBody: 'A'.repeat(100),
      onToggleAssets,
      onToggleReleaseNotes,
      onToggleFullContent,
      onUnsubscribe,
      onMarkAsRead,
    });

    fireEvent.click(screen.getByRole('button', { name: '资产 (显示下载资产)' }));
    expect(onToggleAssets).toHaveBeenCalledWith(42);

    fireEvent.click(screen.getByRole('button', { name: '日志 (隐藏更新日志)' }));
    expect(onToggleReleaseNotes).toHaveBeenCalledWith(42);

    fireEvent.click(screen.getByRole('button', { name: '查看完整' }));
    expect(onToggleFullContent).toHaveBeenCalledWith(42, expect.anything());

    fireEvent.click(screen.getByRole('button', { name: '取消订阅 Release' }));
    expect(onUnsubscribe).toHaveBeenCalledWith(99);

    fireEvent.click(screen.getByRole('link', { name: '在GitHub上查看' }));
    expect(onMarkAsRead).toHaveBeenCalledWith(42);

    fireEvent.click(screen.getByRole('button', { name: 'repo, 标记为已读' }));
    expect(onMarkAsRead).toHaveBeenCalledTimes(2);
    expect(onMarkAsRead).toHaveBeenLastCalledWith(42);
  });

  it('regression: an RPC asset can be clicked again after a successful send', async () => {
    const { sendToRpcDownload } = await import('../services/rpcDownloadService');
    vi.mocked(sendToRpcDownload).mockResolvedValue({ success: true });

    renderCard({});
    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    fireEvent.click(assetRow);

    await waitFor(() => expect(sendToRpcDownload).toHaveBeenCalledTimes(1));
    // 成功后按钮必须保持可点（仅下载进行中才禁用）
    await waitFor(() => expect(assetRow).not.toBeDisabled());

    fireEvent.click(assetRow);
    await waitFor(() => expect(sendToRpcDownload).toHaveBeenCalledTimes(2));
  });

  it('regression: a failed RPC retry clears the previous success check', async () => {
    const { sendToRpcDownload } = await import('../services/rpcDownloadService');
    const mocked = vi.mocked(sendToRpcDownload);
    mocked.mockReset();
    mocked.mockResolvedValueOnce({ success: true });
    mocked.mockResolvedValueOnce({ success: false, error: 'boom' });

    renderCard({});
    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    fireEvent.click(assetRow);
    // 首次成功后显示 ✓（CircleCheck 带 text-success）
    await waitFor(() => expect(assetRow.querySelector('.text-success')).not.toBeNull());

    fireEvent.click(assetRow);
    await waitFor(() => expect(mocked).toHaveBeenCalledTimes(2));
    // 重试失败后不得残留 ✓
    await waitFor(() => expect(assetRow.querySelector('.text-success')).toBeNull());
  });

  it('regression: a new asset version (same URL, new updatedAt) drops the stale success check', async () => {
    const { sendToRpcDownload } = await import('../services/rpcDownloadService');
    const mocked = vi.mocked(sendToRpcDownload);
    mocked.mockReset();
    mocked.mockResolvedValue({ success: true });
    const linkV1 = {
      name: 'app.dmg',
      url: 'https://example.com/app.dmg',
      size: 1000,
      downloadCount: 5,
      assetId: 101,
      updatedAt: '2026-01-02T00:00:00.000Z',
    };
    const linkV2 = { ...linkV1, updatedAt: '2026-02-01T00:00:00.000Z' };

    const view = renderCard({ downloadLinks: [linkV1] });
    fireEvent.click(screen.getByRole('button', { name: /app\.dmg/ }));
    await waitFor(() => expect(mocked).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /app\.dmg/ }).querySelector('.text-success'),
      ).not.toBeNull(),
    );

    // 同 URL 新版本：不得沿用旧 key 的 ✓，且仍可发送
    view.rerender(<ReleaseCard {...buildCardProps({ downloadLinks: [linkV2] })} />);
    const v2Row = screen.getByRole('button', { name: /app\.dmg/ });
    expect(v2Row.querySelector('.text-success')).toBeNull();

    fireEvent.click(v2Row);
    await waitFor(() => expect(mocked).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /app\.dmg/ }).querySelector('.text-success'),
      ).not.toBeNull(),
    );
  });

  it('renders all five English header controls when body and download links exist', () => {
    storeState.language = 'en';
    renderCard({
      language: 'en',
      release: makeRelease(1, { body: 'release notes', updated_asset_ids: [101] }),
    });
    expect(screen.getByRole('button', { name: 'Assets (Hide Assets)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Notes (Show Changelog)' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Summary (AI Summary of this update)' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unsubscribe from releases' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View on GitHub' })).toBeInTheDocument();
  });

  it('preserves Assets and Notes visible noun labels when both panels are expanded (zh & en)', () => {
    const release = makeRelease(1, { body: 'release notes body', updated_asset_ids: [101] });

    const { unmount } = renderCard({
      language: 'zh',
      release,
      isAssetsExpanded: true,
      isReleaseNotesExpanded: true,
      truncatedBody: 'release notes body',
    });

    const zhAssetsBtn = screen.getByRole('button', { name: '资产 (隐藏下载资产)' });
    const zhNotesBtn = screen.getByRole('button', { name: '日志 (隐藏更新日志)' });
    expect(zhAssetsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(zhNotesBtn).toHaveAttribute('aria-expanded', 'true');
    expect(zhAssetsBtn).toHaveTextContent('资产');
    expect(zhNotesBtn).toHaveTextContent('日志');
    expect(zhAssetsBtn).not.toHaveTextContent('隐藏');
    expect(zhNotesBtn).not.toHaveTextContent('隐藏');
    unmount();

    storeState.language = 'en';
    renderCard({
      language: 'en',
      release,
      isAssetsExpanded: true,
      isReleaseNotesExpanded: true,
      truncatedBody: 'release notes body',
    });

    const enAssetsBtn = screen.getByRole('button', { name: 'Assets (Hide Assets)' });
    const enNotesBtn = screen.getByRole('button', { name: 'Notes (Hide Changelog)' });
    expect(enAssetsBtn).toHaveAttribute('aria-expanded', 'true');
    expect(enNotesBtn).toHaveAttribute('aria-expanded', 'true');
    expect(enAssetsBtn).toHaveTextContent('Assets');
    expect(enNotesBtn).toHaveTextContent('Notes');
    expect(enAssetsBtn).not.toHaveTextContent('Hide');
    expect(enNotesBtn).not.toHaveTextContent('Hide');
  });

  it('renders pluralized, locale-formatted download counts', () => {
    storeState.language = 'en';
    renderCard({
      language: 'en',
      downloadLinks: [
        {
          name: 'one.dmg',
          url: 'https://example.com/one.dmg',
          size: 1000,
          downloadCount: 1,
          assetId: 101,
        },
        {
          name: 'many.dmg',
          url: 'https://example.com/many.dmg',
          size: 1000,
          downloadCount: 1234,
          assetId: 102,
        },
      ],
    });
    expect(screen.getByText('1 download')).toBeInTheDocument();
    expect(screen.getByText('1,234 downloads')).toBeInTheDocument();
  });

  it('renders relative times in Chinese (release header and asset row) when language is zh', () => {
    // 资产 updated_at 为 2026-01-02，早于当前时间；头部 effectiveTime 同理，
    // 相对时间必然以 “…前” 结尾
    renderCard({
      downloadLinks: [
        {
          name: 'app.dmg',
          url: 'https://example.com/app.dmg',
          size: 1000,
          downloadCount: 5,
          assetId: 101,
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    });
    // 头部（effectiveReleaseTime）与资产行各渲染一条中文相对时间
    expect(screen.getAllByText(/个月前|周前|天前|小时前|分钟前|年前/).length).toBe(2);
    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    expect(within(assetRow).getByText(/前$/)).toBeInTheDocument();
  });

  it('hides the asset updated time when updated_at is missing', () => {
    renderCard({
      downloadLinks: [
        {
          name: 'app.dmg',
          url: 'https://example.com/app.dmg',
          size: 1000,
          downloadCount: 5,
          assetId: 101,
        },
      ],
    });
    // 头部仍有中文相对时间，只能断言资产行内没有
    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    expect(within(assetRow).queryByText(/前$/)).not.toBeInTheDocument();
  });

  it('hides the asset updated time when updated_at is invalid', () => {
    renderCard({
      downloadLinks: [
        {
          name: 'app.dmg',
          url: 'https://example.com/app.dmg',
          size: 1000,
          downloadCount: 5,
          assetId: 101,
          updatedAt: 'not-a-date',
        },
      ],
    });
    const assetRow = screen.getByRole('button', { name: /app\.dmg/ });
    expect(within(assetRow).queryByText(/前$/)).not.toBeInTheDocument();
  });

  describe('ReleaseCard long tag truncation', () => {
    it('regression: an overly long tag truncates and expands on click to show the full tag', () => {
      // 截图中 cmux 的超长 tag 会溢出并覆盖右侧时间列；修复后徽标按 200px 截断，
      // 且 title 在触摸设备/键盘上不可达，徽标渲染为按钮，点击/回车可展开查看完整 tag
      const longTag = 'cmux-app-ffi-dd99e8611da8ceb325798a92c7e201ce06bae07e';
      const onMarkAsRead = vi.fn();
      renderCard({ onMarkAsRead, release: makeRelease(1, { tag_name: longTag }) });

      const tag = screen.getByRole('button', { name: longTag });
      expect(tag).toHaveTextContent(longTag);
      expect(tag).toHaveAttribute('aria-expanded', 'false');
      expect(tag).toHaveClass('truncate');
      expect(tag).toHaveClass('max-w-[min(200px,100%)]');

      // 展开（button 原生支持触摸点按与键盘 Enter/Space）
      fireEvent.click(tag);
      expect(tag).toHaveAttribute('aria-expanded', 'true');
      expect(tag).not.toHaveClass('truncate');
      expect(tag).toHaveClass('break-all');
      expect(tag).toHaveTextContent(longTag);

      // 再次点击收起
      fireEvent.click(tag);
      expect(tag).toHaveAttribute('aria-expanded', 'false');
      expect(tag).toHaveClass('truncate');

      // 点击徽标（展开/收起）不应触发卡片的「标记已读」
      expect(onMarkAsRead).not.toHaveBeenCalled();
    });

    it('keeps short tags as plain non-interactive badges', () => {
      renderCard({ release: makeRelease(1, { tag_name: 'v2.16.0' }) });
      expect(screen.queryByRole('button', { name: 'v2.16.0' })).not.toBeInTheDocument();
      const tag = screen.getByTitle('v2.16.0');
      expect(tag).toHaveTextContent('v2.16.0');
      expect(tag).toHaveClass('truncate');
      expect(tag).toHaveClass('max-w-[min(200px,100%)]');
    });
  });

  describe('ReleaseCard asset list filtering', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      // 前面的用例会把 store 语言切成 en（模块级共享状态），这里复位到 zh
      storeState.language = 'zh';
    });

    const links = [
      {
        name: 'app.dmg',
        url: 'https://example.com/app.dmg',
        size: 1000,
        downloadCount: 5,
        assetId: 101,
      },
      {
        name: 'app.exe',
        url: 'https://example.com/app.exe',
        size: 1000,
        downloadCount: 0,
        assetId: 102,
      },
      {
        name: 'app.AppImage',
        url: 'https://example.com/app.AppImage',
        size: 1000,
        downloadCount: 0,
        assetId: 103,
      },
    ];

    it('lists only the filtered assets and can reveal the rest via the show-all toggle', () => {
      renderCard({ downloadLinks: [links[0]], allDownloadLinks: links });

      expect(screen.getByText('app.dmg')).toBeInTheDocument();
      expect(screen.queryByText('app.exe')).not.toBeInTheDocument();
      expect(screen.queryByText('app.AppImage')).not.toBeInTheDocument();
      // 标题计数跟随可见资产数
      expect(screen.getByText('(1)')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '显示全部 3 个' }));
      expect(screen.getByText('app.exe')).toBeInTheDocument();
      expect(screen.getByText('app.AppImage')).toBeInTheDocument();
      expect(screen.getByText('(3)')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '仅显示命中的 1 个' }));
      expect(screen.queryByText('app.exe')).not.toBeInTheDocument();
      expect(screen.getByText('(1)')).toBeInTheDocument();
    });

    it('falls back to the filtered list when the match set changes (filter switched or edited)', () => {
      const view = renderCard({ downloadLinks: [links[0]], allDownloadLinks: links });

      fireEvent.click(screen.getByRole('button', { name: '显示全部 3 个' }));
      expect(screen.getByText('app.exe')).toBeInTheDocument();

      // 过滤器被切换或关键词被编辑（命中集合变化）→ 自动回到「只显示命中的资产」，
      // 不让旧的展开态继续展示未命中的文件
      view.rerender(
        <ReleaseCard {...buildCardProps({ downloadLinks: [links[1]], allDownloadLinks: links })} />,
      );
      expect(screen.queryByText('app.dmg')).not.toBeInTheDocument();
      expect(screen.getByText('app.exe')).toBeInTheDocument();
      expect(screen.queryByText('app.AppImage')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '显示全部 3 个' })).toBeInTheDocument();
    });

    it('renders every asset without a toggle when nothing was filtered out', () => {
      renderCard({ downloadLinks: links });

      expect(screen.getByText('app.dmg')).toBeInTheDocument();
      expect(screen.getByText('app.exe')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /显示全部/ })).not.toBeInTheDocument();
    });
  });

  describe('ReleaseCard current-system asset badges', () => {
    it('renders recommended, emulated and unverified badges with tooltips', () => {
      const links = [
        {
          name: 'App.dmg',
          url: 'https://example.com/App.dmg',
          size: 1,
          downloadCount: 0,
          assetId: 201,
        },
        {
          name: 'App-x64.dmg',
          url: 'https://example.com/App-x64.dmg',
          size: 1,
          downloadCount: 0,
          assetId: 202,
        },
        {
          name: 'App.zip',
          url: 'https://example.com/App.zip',
          size: 1,
          downloadCount: 0,
          assetId: 203,
        },
      ];
      renderCard({
        downloadLinks: links,
        assetBadges: new Map([
          [links[0].url, 'recommended'],
          [links[1].url, 'emulated'],
          [links[2].url, 'unverified'],
        ]),
        currentPlatform: 'macos',
      });

      expect(screen.getByText('推荐')).toHaveAttribute('title', '与当前系统和架构精确匹配');
      expect(screen.getByText('需转译')).toHaveAttribute('title', '将通过 Rosetta 2 运行');
      expect(screen.getByText('平台未确认')).toHaveAttribute(
        'title',
        '文件名未声明平台，也无法根据同版本资产或仓库信息推断',
      );
    });
  });

  describe('ReleaseCard AI summary cache and regenerate', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      releaseSummaryCacheStorage.__resetForTests();
      storeState.language = 'zh';
      storeState.aiConfigs = [
        {
          id: 'ai-config',
          name: 'Test AI',
          baseUrl: 'https://example.com/v1',
          apiKey: 'ai-key',
          model: 'ai-model',
        },
      ];
      storeState.activeAIConfig = 'ai-config';
    });

    it('stays collapsed on mount, shows cached badge + regenerate button on cache hit, and forces regeneration on click', async () => {
      const analyzeMock = vi.fn().mockResolvedValue('新的总结内容');
      const { AIService } = await import('../services/aiService');
      vi.mocked(AIService).mockImplementation(function () {
        return { analyzeReleaseSummary: analyzeMock } as unknown as InstanceType<typeof AIService>;
      });

      const releaseWithBody = makeRelease(10, { body: 'Release notes body' });
      await releaseSummaryCacheStorage.set({
        releaseId: releaseWithBody.id,
        repoFullName: releaseWithBody.repository.full_name,
        tagName: releaseWithBody.tag_name,
        language: 'zh',
        bodyHash: hashReleaseBody('Release notes body'),
        content: '缓存的总结内容',
        model: 'ai-model',
        updatedAt: Date.now() - 60_000,
      });

      renderCard({
        release: releaseWithBody,
        isAssetsExpanded: false,
      });

      // 挂载时不得预填充或自动展开 AI 总结面板
      expect(screen.queryByText('AI 总结')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '总结 (AI 总结本次更新)' }));

      const cachedBadge = await screen.findByText('已缓存');
      expect(cachedBadge).toHaveAttribute('title', expect.stringMatching(/^缓存于 /));
      expect(analyzeMock).not.toHaveBeenCalled();

      const regenerateButton = screen.getByRole('button', { name: '重新总结' });
      fireEvent.click(regenerateButton);

      await waitFor(() => expect(analyzeMock).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByText('已缓存')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: '重新总结' })).toBeInTheDocument();

      // 清空缓存后已展开的总结面板应自动收起
      await act(async () => {
        await releaseSummaryCacheStorage.clearAll();
      });
      await waitFor(() => expect(screen.queryByText('AI 总结')).not.toBeInTheDocument());
    });
  });

  describe('ReleaseCard CardPrimaryTrigger and heading hierarchy', () => {
    it('renders h2 by default and h3 when headingLevel="h3", and only renders mark-as-read button when unread', () => {
      const onMarkAsRead = vi.fn();
      const { rerender } = renderCard({ isUnread: true, onMarkAsRead });

      const heading = screen.getByRole('heading', { level: 2 });
      expect(heading).toHaveTextContent('repo');
      const markReadBtn = screen.getByRole('button', { name: 'repo, 标记为已读' });
      expect(heading).toContainElement(markReadBtn);

      fireEvent.click(markReadBtn);
      expect(onMarkAsRead).toHaveBeenCalledWith(1);

      rerender(<ReleaseCard {...buildCardProps({ isUnread: false, headingLevel: 'h3' })} />);
      expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('repo');
      expect(screen.queryByRole('button', { name: 'repo, 标记为已读' })).not.toBeInTheDocument();
    });
  });

  describe('ReleaseCard desktop full-row asset click', () => {
    it('dispatches row clicks to download, reveal, or retry without nesting role="button"', () => {
      const prevRpc = storeState.rpcDownloadConfig;
      storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };
      desktopDownloadMock.supported = true;
      desktopDownloadMock.tasks = [];
      desktopDownloadMock.tasksByKey = new Map();
      desktopDownloadMock.startDownload.mockReset();
      desktopDownloadMock.revealInFolder.mockReset();
      desktopDownloadMock.retryDownload.mockReset();
      try {
        const onMarkAssetAsRead = vi.fn();
        const { rerender } = renderCard({ onMarkAssetAsRead });

        const assetRow = screen.getByTestId('release-asset-row-0');
        expect(assetRow).not.toHaveAttribute('role', 'button');
        expect(assetRow).not.toHaveAttribute('tabindex');

        // Idle state: clicking the filename area triggers download once
        fireEvent.click(screen.getByText('app.dmg'));
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);
        expect(onMarkAssetAsRead).toHaveBeenCalledWith(101);

        const rpcKey = (desktopDownloadMock.startDownload.mock.calls[0]?.[0] as { key: string })
          .key;

        // Completed state: clicking row reveals in folder instead of starting duplicate download
        const completedTask = {
          id: 'dl-completed',
          key: rpcKey,
          fileName: 'app.dmg',
          url: 'https://example.com/app.dmg',
          status: 'completed',
          receivedBytes: 1000,
          totalBytes: 1000,
        };
        desktopDownloadMock.tasks = [completedTask];
        desktopDownloadMock.tasksByKey = new Map([[rpcKey, completedTask]]);
        rerender(<ReleaseCard {...buildCardProps({ onMarkAssetAsRead })} />);

        fireEvent.click(screen.getByText('app.dmg'));
        expect(desktopDownloadMock.revealInFolder).toHaveBeenCalledTimes(1);
        expect(desktopDownloadMock.revealInFolder).toHaveBeenCalledWith('dl-completed');
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);

        // Clicking inner reveal button must not double-fire
        fireEvent.click(within(assetRow).getByRole('button', { name: '打开所在文件夹' }));
        expect(desktopDownloadMock.revealInFolder).toHaveBeenCalledTimes(2);

        // Failed state: clicking row retries download instead of starting duplicate download
        const failedTask = {
          ...completedTask,
          id: 'dl-failed',
          status: 'failed',
          error: 'Network error',
        };
        desktopDownloadMock.tasks = [failedTask];
        desktopDownloadMock.tasksByKey = new Map([[rpcKey, failedTask]]);
        rerender(<ReleaseCard {...buildCardProps({ onMarkAssetAsRead })} />);

        fireEvent.click(screen.getByText('app.dmg'));
        expect(desktopDownloadMock.retryDownload).toHaveBeenCalledTimes(1);
        expect(desktopDownloadMock.retryDownload).toHaveBeenCalledWith('dl-failed');
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);

        // Clicking inner retry button must not double-fire
        fireEvent.click(within(assetRow).getByRole('button', { name: '重试' }));
        expect(desktopDownloadMock.retryDownload).toHaveBeenCalledTimes(2);
      } finally {
        storeState.rpcDownloadConfig = prevRpc;
        desktopDownloadMock.supported = false;
        desktopDownloadMock.tasks = [];
        desktopDownloadMock.tasksByKey = new Map();
      }
    });

    it('prevents double-trigger when clicking inner download button and ignores row clicks while downloading', () => {
      const prevRpc = storeState.rpcDownloadConfig;
      storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };
      desktopDownloadMock.supported = true;
      desktopDownloadMock.tasks = [];
      desktopDownloadMock.tasksByKey = new Map();
      desktopDownloadMock.startDownload.mockReset();
      desktopDownloadMock.cancelDownload.mockReset();
      try {
        const { rerender } = renderCard();

        // Clicking the inner download button should only call startDownload once
        const assetRow = screen.getByTestId('release-asset-row-0');
        expect(assetRow).not.toHaveAttribute('role', 'button');
        const downloadBtn = within(assetRow).getByRole('button', { name: /app\.dmg/ });
        fireEvent.click(downloadBtn);
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);

        // While task is downloading, clicking the row container must NOT start a duplicate download
        const rpcKey = (desktopDownloadMock.startDownload.mock.calls[0]?.[0] as { key: string })
          .key;
        const activeTask = {
          id: 'dl-1',
          key: rpcKey,
          fileName: 'app.dmg',
          url: 'https://github.com/owner/repo/releases/download/v1/app.dmg',
          status: 'downloading',
          receivedBytes: 128,
          totalBytes: 1024,
        };
        desktopDownloadMock.tasks = [activeTask];
        desktopDownloadMock.tasksByKey = new Map([[rpcKey, activeTask]]);
        rerender(<ReleaseCard {...buildCardProps()} />);

        fireEvent.click(screen.getByText('app.dmg'));
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);

        // Clicking inner cancel button invokes cancelDownload without triggering startDownload
        fireEvent.click(screen.getByRole('button', { name: '取消' }));
        expect(desktopDownloadMock.cancelDownload).toHaveBeenCalledWith('dl-1');
        expect(desktopDownloadMock.startDownload).toHaveBeenCalledTimes(1);
      } finally {
        storeState.rpcDownloadConfig = prevRpc;
        desktopDownloadMock.supported = false;
        desktopDownloadMock.tasks = [];
        desktopDownloadMock.tasksByKey = new Map();
      }
    });

    it('wires cancel/skip during preparing and re-verify on fetch_failed checksum badges', () => {
      const prevRpc = storeState.rpcDownloadConfig;
      storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };
      desktopDownloadMock.supported = true;
      desktopDownloadMock.tasks = [];
      desktopDownloadMock.tasksByKey = new Map();
      desktopDownloadMock.preparingKeys = new Set<string>();
      desktopDownloadMock.reverifyingTaskIds = new Set<string>();
      desktopDownloadMock.cancelPreparing.mockReset();
      desktopDownloadMock.skipChecksumAndStart.mockReset();
      desktopDownloadMock.reverifyDownloadChecksum.mockReset();
      try {
        const rpcKey = computeRpcDownloadKey({ url: 'https://example.com/app.dmg' });
        const { rerender } = renderCard();

        desktopDownloadMock.preparingKeys = new Set([rpcKey]);
        rerender(<ReleaseCard {...buildCardProps()} />);
        fireEvent.click(screen.getByTestId('desktop-download-skip-checksum-btn'));
        expect(desktopDownloadMock.skipChecksumAndStart).toHaveBeenCalledTimes(1);
        expect(desktopDownloadMock.skipChecksumAndStart.mock.calls[0]?.[0]).toBe(rpcKey);

        fireEvent.click(screen.getByTestId('desktop-download-cancel-preparing-btn'));
        expect(desktopDownloadMock.cancelPreparing).toHaveBeenCalledWith(rpcKey);

        const fetchFailedTask = {
          id: 'dl-reverify',
          key: rpcKey,
          fileName: 'app.dmg',
          url: 'https://example.com/app.dmg',
          status: 'completed',
          checksumStatus: 'fetch_failed',
          receivedBytes: 1000,
          totalBytes: 1000,
        };
        desktopDownloadMock.preparingKeys = new Set<string>();
        desktopDownloadMock.tasks = [fetchFailedTask];
        desktopDownloadMock.tasksByKey = new Map([[rpcKey, fetchFailedTask]]);
        rerender(<ReleaseCard {...buildCardProps()} />);

        fireEvent.click(screen.getByTestId('checksum-reverify-btn'));
        expect(desktopDownloadMock.reverifyDownloadChecksum).toHaveBeenCalledTimes(1);
        expect(desktopDownloadMock.reverifyDownloadChecksum.mock.calls[0]?.[0]).toBe('dl-reverify');

        desktopDownloadMock.reverifyingTaskIds = new Set(['dl-reverify']);
        rerender(<ReleaseCard {...buildCardProps()} />);
        expect(screen.getByTestId('checksum-reverify-btn')).toBeDisabled();
      } finally {
        storeState.rpcDownloadConfig = prevRpc;
        desktopDownloadMock.supported = false;
        desktopDownloadMock.tasks = [];
        desktopDownloadMock.tasksByKey = new Map();
        desktopDownloadMock.preparingKeys = new Set<string>();
        desktopDownloadMock.reverifyingTaskIds = new Set<string>();
      }
    });
  });

  describe('security and breaking change risk badges', () => {
    it('renders security fix and breaking change badges when detected in release body', () => {
      renderCard({
        release: makeRelease(7771, {
          body: '## Security\n- Patched CVE-2026-12345\n\nBREAKING CHANGE: removed legacy flag',
        }),
      });

      expect(screen.getByText(/CVE-2026-12345/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /安全修复|Security Fix/i })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /破坏性变更|Breaking Change/i }),
      ).toBeInTheDocument();
    });

    it('does not render risk badges when CVE or breaking text only appears inside fenced code blocks', () => {
      renderCard({
        release: makeRelease(7772, {
          body: '```bash\necho "CVE-2026-12345"\necho "BREAKING CHANGE: nope"\n```',
        }),
      });

      expect(
        screen.queryByRole('button', { name: /安全修复|Security Fix/i }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /破坏性变更|Breaking Change/i }),
      ).not.toBeInTheDocument();
    });

    it('does not render breaking badge when release notes only state there are no breaking changes', () => {
      renderCard({
        release: makeRelease(7773, {
          body: '本次发布优化了缓存策略，无破坏性变更，推荐平滑升级。\n\n## Breaking Changes\n- None.',
        }),
      });

      expect(
        screen.queryByRole('button', { name: /破坏性变更|Breaking Change/i }),
      ).not.toBeInTheDocument();
    });

    it('applies responsive width, vertical scroll cap, and anywhere-wrapping classes to breaking and security popovers', async () => {
      const longUrl =
        'https://www.prisma.io/docs/orm/more/upgrade-guides/upgrading-versions/upgrading-to-prisma-6#breaking-changes-in-client-runtime-superlongtokenwithoutspaces';
      renderCard({
        release: makeRelease(7774, {
          body: [
            '## Security',
            `- Patched CVE-2026-55555 see ${longUrl}`,
            '',
            '## Breaking Changes',
            `- Run \`npx prisma migrate deploy --schema=./prisma/schema.prisma --preview-feature --url=${longUrl}\``,
          ].join('\n'),
        }),
      });

      const breakingBtn = screen.getByRole('button', { name: /破坏性变更|Breaking Change/i });
      fireEvent.click(breakingBtn);

      const breakingItem = await screen.findByText((content) =>
        content.includes('npx prisma migrate deploy'),
      );
      const breakingList = breakingItem.closest('ul');
      const breakingPopover = breakingList?.parentElement;
      expect(breakingPopover).toHaveClass(
        'w-[min(24rem,calc(100vw-2rem))]',
        'max-h-72',
        'overflow-y-auto',
        'overflow-x-hidden',
      );
      expect(breakingList).toHaveClass(
        'break-words',
        '[overflow-wrap:anywhere]',
        'whitespace-normal',
      );
      expect(breakingItem).toHaveClass(
        'break-words',
        '[overflow-wrap:anywhere]',
        'whitespace-normal',
      );

      const securityBtn = screen.getByRole('button', { name: /安全修复|Security Fix/i });
      fireEvent.click(securityBtn);

      const securityItem = await screen.findByText((content) =>
        content.includes('Patched CVE-2026-55555'),
      );
      const securityList = securityItem.closest('ul');
      const securityPopover = securityList?.parentElement;
      expect(securityPopover).toHaveClass(
        'w-[min(24rem,calc(100vw-2rem))]',
        'max-h-72',
        'overflow-y-auto',
        'overflow-x-hidden',
      );
      expect(securityList).toHaveClass(
        'break-words',
        '[overflow-wrap:anywhere]',
        'whitespace-normal',
      );
    });
  });

  describe('local updater card-header rollback and 3-tier asset action classification', () => {
    it('renders card-header quick rollback button with previous version when backup exists and triggers onRollbackUpdate', () => {
      const onRollbackUpdate = vi.fn();
      renderCard({
        release: makeRelease(8801),
        isDesktopApp: true,
        hasRollbackBackup: true,
        latestRollbackVersion: 'v1.4.0',
        onRollbackUpdate,
      });

      const rollbackBtn = screen.getByTestId('release-card-rollback-btn');
      expect(rollbackBtn).toHaveTextContent('v1.4.0');
      fireEvent.click(rollbackBtn);
      expect(onRollbackUpdate).toHaveBeenCalledWith('owner/repo');
    });

    it('classifies completed assets into replace_local_app, open_installer, and open_file tiers', () => {
      const makeCompletedTask = (id: string, fileName: string) => ({
        id,
        key: id,
        url: `https://example.com/${fileName}`,
        fileName,
        filePath: `/tmp/${fileName}`,
        repoFullName: 'owner/repo',
        tagName: 'v2.0.0',
        status: 'completed' as const,
        receivedBytes: 100,
        totalBytes: 100,
        speedBytesPerSec: 0,
        sha256: 'abc',
        expectedSha256: null,
        checksumStatus: 'unverified' as const,
        error: null,
        startedAt: 1,
        updatedAt: 2,
      });

      const release = makeRelease(8802, {
        assets: [
          {
            id: 1,
            name: 'Demo-2.0.dmg',
            browser_download_url: 'https://example.com/Demo-2.0.dmg',
            size: 1024,
            download_count: 1,
            content_type: 'application/octet-stream',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 2,
            name: 'Demo-2.0.pkg',
            browser_download_url: 'https://example.com/Demo-2.0.pkg',
            size: 1024,
            download_count: 1,
            content_type: 'application/octet-stream',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z',
          },
        ],
      });

      const dmgLink = {
        name: 'Demo-2.0.dmg',
        url: 'https://example.com/Demo-2.0.dmg',
        size: 1024,
        downloadCount: 1,
        source: 'asset' as const,
      };
      const pkgLink = {
        name: 'Demo-2.0.pkg',
        url: 'https://example.com/Demo-2.0.pkg',
        size: 1024,
        downloadCount: 1,
        source: 'asset' as const,
      };

      const prevSupported = desktopDownloadMock.supported;
      desktopDownloadMock.supported = true;
      desktopDownloadMock.tasksByKey = new Map([
        [computeRpcDownloadKey(dmgLink), makeCompletedTask('t-1', 'Demo-2.0.dmg')],
        [computeRpcDownloadKey(pkgLink), makeCompletedTask('t-2', 'Demo-2.0.pkg')],
      ]);
      storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };

      try {
        renderCard({
          release,
          downloadLinks: [dmgLink, pkgLink],
          isDesktopApp: true,
          isAssetsExpanded: true,
          repoRule: {
            prerelease_mode: 'inherit',
            version_include_regex: '',
            version_exclude_regex: '',
            installed_version: 'v1.0.0',
            local_target: {
              type: 'macos_app',
              install_path: '/Applications/Demo.app',
            },
          },
          onInstallAsset: vi.fn(),
        });

        const installButtons = screen.getAllByTestId('desktop-download-install-btn');
        expect(installButtons).toHaveLength(2);
        expect(installButtons[0]).toHaveTextContent(/更新本机应用|Update Local App/i);
        expect(installButtons[1]).toHaveTextContent(/打开安装程序|Open Installer/i);
      } finally {
        desktopDownloadMock.supported = prevSupported;
        desktopDownloadMock.tasksByKey = new Map();
        storeState.rpcDownloadConfig = { enabled: true, host: '', port: 6800 };
      }
    });

    it('hands the bound local target to the installer only for a real replacement', () => {
      const makeCompletedTask = (id: string, fileName: string) => ({
        id,
        key: id,
        url: `https://example.com/${fileName}`,
        fileName,
        filePath: `/tmp/${fileName}`,
        repoFullName: 'owner/repo',
        tagName: 'v2.0.0',
        status: 'completed' as const,
        receivedBytes: 100,
        totalBytes: 100,
        speedBytesPerSec: 0,
        sha256: 'abc',
        expectedSha256: null,
        checksumStatus: 'unverified' as const,
        error: null,
        startedAt: 1,
        updatedAt: 2,
      });
      const assetNames = ['demo-linux-amd64', 'Demo-2.0.msi', 'repo-abc123.tar.gz'];
      const release = makeRelease(8803, {
        assets: assetNames.map((name, idx) => ({
          id: idx + 1,
          name,
          browser_download_url: `https://example.com/${name}`,
          size: 1024,
          download_count: 1,
          content_type: 'application/octet-stream',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        })),
      });
      const binaryLink = {
        name: assetNames[0],
        url: `https://example.com/${assetNames[0]}`,
        size: 1024,
        downloadCount: 1,
      };
      const msiLink = {
        name: assetNames[1],
        url: `https://example.com/${assetNames[1]}`,
        size: 1024,
        downloadCount: 1,
      };
      const sourceLink = {
        name: assetNames[2],
        url: `https://example.com/${assetNames[2]}`,
        size: 1024,
        downloadCount: 1,
        isSourceCode: true,
      };
      const repoRule = {
        prerelease_mode: 'inherit' as const,
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: 'v1.0.0',
        local_target: { type: 'executable' as const, install_path: '/usr/local/bin/demo' },
      };
      const onInstallAsset = vi.fn();

      const prevSupported = desktopDownloadMock.supported;
      desktopDownloadMock.supported = true;
      desktopDownloadMock.tasksByKey = new Map([
        [computeRpcDownloadKey(binaryLink), makeCompletedTask('t-1', assetNames[0])],
        [computeRpcDownloadKey(msiLink), makeCompletedTask('t-2', assetNames[1])],
        [computeRpcDownloadKey(sourceLink), makeCompletedTask('t-3', assetNames[2])],
      ]);
      storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };

      try {
        renderCard({
          release,
          downloadLinks: [binaryLink, msiLink, sourceLink],
          isDesktopApp: true,
          isAssetsExpanded: true,
          repoRule,
          onInstallAsset,
        });

        const installButtons = screen.getAllByTestId('desktop-download-install-btn');
        expect(installButtons).toHaveLength(3);
        expect(installButtons[0]).toHaveAttribute('data-action-mode', 'replace_local_app');
        expect(installButtons[1]).toHaveAttribute('data-action-mode', 'open_file');
        expect(installButtons[2]).toHaveAttribute('data-action-mode', 'open_file');
        expect(installButtons[1]).toHaveTextContent(/打开文件|Open File/i);
        expect(installButtons[2]).toHaveTextContent(/打开文件|Open File/i);

        fireEvent.click(installButtons[1]);
        fireEvent.click(installButtons[2]);
        expect(onInstallAsset).toHaveBeenCalledTimes(2);
        for (const call of onInstallAsset.mock.calls) {
          // "Open" actions must never carry the bound target to the main process.
          expect(call[1]).toBeUndefined();
        }
        expect(onInstallAsset.mock.calls[0][0]).toMatchObject({ fileName: 'Demo-2.0.msi' });
        expect(onInstallAsset.mock.calls[1][0]).toMatchObject({ fileName: 'repo-abc123.tar.gz' });

        fireEvent.click(installButtons[0]);
        expect(onInstallAsset).toHaveBeenCalledTimes(3);
        expect(onInstallAsset.mock.calls[2][1]).toBe(repoRule);
      } finally {
        desktopDownloadMock.supported = prevSupported;
        desktopDownloadMock.tasksByKey = new Map();
        storeState.rpcDownloadConfig = { enabled: true, host: '', port: 6800 };
      }
    });
  });

  describe('adaptive action button spacing and vertical alignment', () => {
    it('renders Assets, Notes, and Summary in a content-adaptive flex row without fixed grid columns', () => {
      const { container } = renderCard({
        release: makeRelease(9101, { body: '## Notes\n- Improved performance' }),
        downloadLinks: [
          {
            name: 'demo-v2.0.0.dmg',
            url: 'https://example.com/demo-v2.0.0.dmg',
            size: 1024,
            downloadCount: 1,
          },
        ],
      });

      const actionsRow = container.querySelector('[data-release-actions]');
      expect(actionsRow).not.toBeNull();
      expect(actionsRow?.className).toContain('flex');
      expect(actionsRow?.className).toContain('items-center');
      expect(actionsRow?.className).toContain('justify-end');
      expect(actionsRow?.className).not.toContain('xl:grid-cols-');

      const labelButtons = actionsRow?.querySelectorAll('[data-release-action-label]');
      expect(labelButtons).toHaveLength(3);
      for (const btn of Array.from(labelButtons ?? [])) {
        expect(btn.className).toContain('app-row-action--label');
        expect(btn.className).toContain('whitespace-nowrap');
      }
      expect(actionsRow?.querySelectorAll('[data-release-action-placeholder]')).toHaveLength(0);
    });

    it('renders inert language-matched placeholders without text nodes when optional actions are absent', () => {
      const { container } = renderCard({
        release: makeRelease(9102, { body: '' }),
        downloadLinks: [],
      });

      const actionsRow = container.querySelector('[data-release-actions]');
      expect(actionsRow).not.toBeNull();
      expect(actionsRow?.querySelectorAll('[data-release-action-label]')).toHaveLength(0);

      const placeholders = actionsRow?.querySelectorAll('[data-release-action-placeholder]');
      expect(placeholders).toHaveLength(3);
      expect(
        actionsRow
          ?.querySelector('[data-release-action-placeholder="assets"]')
          ?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(
        actionsRow
          ?.querySelector('[data-release-action-placeholder="notes"]')
          ?.getAttribute('aria-hidden'),
      ).toBe('true');
      expect(
        actionsRow
          ?.querySelector('[data-release-action-placeholder="summary"]')
          ?.getAttribute('aria-hidden'),
      ).toBe('true');

      // Placeholders use CSS attr(data-placeholder-label) so they do not pollute DOM text or screen queries.
      expect(
        actionsRow?.querySelector('[data-release-action-placeholder="assets"]')?.textContent,
      ).toBe('');
      expect(
        actionsRow
          ?.querySelector(
            '[data-release-action-placeholder="assets"] .release-action-placeholder-text',
          )
          ?.getAttribute('data-placeholder-label'),
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: /资产|Assets/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /日志|Notes/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /总结|Summary/i })).toBeNull();
    });

    it('wraps AISetupIndicatorDot in a fixed-size trailing slot when AI is unconfigured', () => {
      const prevConfigs = storeState.aiConfigs;
      const prevActive = storeState.activeAIConfig;
      storeState.aiConfigs = [];
      storeState.activeAIConfig = null;

      try {
        renderCard({
          release: makeRelease(9103, { body: '## Notes\n- Added feature' }),
        });

        const summaryBtn = screen.getByRole('button', { name: '总结 (AI 总结本次更新)' });
        const trailingSlot = summaryBtn.querySelector('.release-action-trailing-slot');
        expect(trailingSlot).not.toBeNull();
        expect(trailingSlot).toHaveAttribute('aria-hidden', 'true');

        const indicator = within(summaryBtn).getByTestId('ai-setup-indicator');
        expect(trailingSlot).toContainElement(indicator);
      } finally {
        storeState.aiConfigs = prevConfigs;
        storeState.activeAIConfig = prevActive;
      }
    });

    it('preserves a fixed-size trailing slot while summary is loading to prevent horizontal shift', async () => {
      const prevConfigs = storeState.aiConfigs;
      const prevActive = storeState.activeAIConfig;
      storeState.aiConfigs = [
        {
          id: 'ai-config',
          name: 'Test AI',
          baseUrl: 'https://example.com/v1',
          apiKey: 'ai-key',
          model: 'ai-model',
        },
      ];
      storeState.activeAIConfig = 'ai-config';

      let resolveSummary: ((value: string) => void) | undefined;
      const analyzeMock = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveSummary = resolve;
          }),
      );
      const { AIService } = await import('../services/aiService');
      vi.mocked(AIService).mockImplementation(function () {
        return { analyzeReleaseSummary: analyzeMock } as unknown as InstanceType<typeof AIService>;
      });

      try {
        renderCard({
          release: makeRelease(9104, { body: '## Notes\n- Performance fix' }),
        });

        const summaryBtn = screen.getByRole('button', { name: '总结 (AI 总结本次更新)' });
        expect(summaryBtn.querySelector('.release-action-trailing-slot')).toBeNull();

        fireEvent.click(summaryBtn);

        await waitFor(() => expect(summaryBtn).toBeDisabled());
        const trailingSlot = summaryBtn.querySelector('.release-action-trailing-slot');
        expect(trailingSlot).not.toBeNull();
        expect(trailingSlot).toHaveAttribute('aria-hidden', 'true');

        await act(async () => {
          resolveSummary?.('总结结果');
        });
        await waitFor(() => expect(summaryBtn).not.toBeDisabled());
        expect(summaryBtn.querySelector('.release-action-trailing-slot')).toBeNull();
      } finally {
        storeState.aiConfigs = prevConfigs;
        storeState.activeAIConfig = prevActive;
      }
    });
  });

  it('shows local-version-ahead badge and hides Update Local App button when installed version is newer than release', async () => {
    const { computeRpcDownloadKey } = await import('../hooks/useReleaseArtifactActions');
    const release = makeRelease(9201, {
      tag_name: 'v0.172.0',
      name: 'v0.172.0',
      repository: {
        id: 77,
        name: 'zed',
        full_name: 'zed-industries/zed',
      },
    });
    const dmgLink = {
      name: 'Zed-aarch64.dmg',
      url: 'https://github.com/zed-industries/zed/releases/download/v0.172.0/Zed-aarch64.dmg',
      size: 142800000,
      downloadCount: 10,
    };
    const taskKey = computeRpcDownloadKey(dmgLink);
    const prevSupported = desktopDownloadMock.supported;
    const prevRpcConfig = storeState.rpcDownloadConfig;
    storeState.rpcDownloadConfig = { enabled: false, host: '', port: 6800 };
    desktopDownloadMock.supported = true;
    desktopDownloadMock.tasksByKey.set(taskKey, {
      id: 'dl-zed-1',
      url: dmgLink.url,
      fileName: dmgLink.name,
      filePath: '/tmp/Zed-aarch64.dmg',
      repoFullName: 'zed-industries/zed',
      tagName: 'v0.172.0',
      status: 'completed',
      receivedBytes: 1000,
      totalBytes: 1000,
      speedBytesPerSec: 0,
      checksumStatus: 'verified',
    });

    try {
      renderCard({
        release,
        isAssetsExpanded: true,
        isDesktopApp: true,
        isUpdatable: false,
        repoRule: {
          prerelease_mode: 'inherit',
          version_include_regex: '',
          version_exclude_regex: '',
          installed_version: 'v0.174.0-pre',
          local_target: {
            type: 'macos_app',
            display_name: 'Zed',
            install_path: '/Applications/Zed.app',
          },
        },
        downloadLinks: [dmgLink],
        onInstallAsset: vi.fn(),
      });

      expect(screen.getByTestId('release-local-ahead-badge')).toHaveTextContent('v0.174.0-pre');
      expect(screen.queryByTestId('release-installed-vs-latest-badge')).toBeNull();
      expect(screen.queryByTestId('desktop-download-install-btn')).toBeNull();
      expect(screen.getByTestId('desktop-download-downgrade-blocked')).toBeInTheDocument();
      expect(screen.getByTestId('desktop-download-reveal-btn')).toBeInTheDocument();
    } finally {
      storeState.rpcDownloadConfig = prevRpcConfig;
      desktopDownloadMock.supported = prevSupported;
      desktopDownloadMock.tasksByKey.delete(taskKey);
    }
  });
});
