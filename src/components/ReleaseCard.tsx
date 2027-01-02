import { formatDate, getDateFnsLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import React, { memo, useCallback, useContext, useMemo, useState, useEffect } from 'react';
import {
  ExternalLink,
  GitBranch,
  Calendar,
  Download,
  ChevronDown,
  ChevronUp,
  BookOpen,
  ArrowUpRight,
  Folder,
  FolderOpen,
  BellOff,
  FileArchive,
  Code2,
  LoaderCircle,
  CircleCheck,
  Sparkles,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  AlertTriangle,
} from 'lucide-react';
import { Release } from '../types';
import { formatDistanceToNow } from 'date-fns';
import MarkdownRenderer from './MarkdownRenderer';
import AssetLeadingIcon from './AssetLeadingIcon';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import {
  ReleaseArtifactActionsContext,
  computeRpcDownloadKey,
  getSyncExpectedSha256ForAsset,
  hasAsyncChecksumManifestForAsset,
  resolveExpectedSha256DetailsForAsset,
  useDesktopReleaseDownloads,
  useReleaseArtifactActions,
  type DesktopDownloadTask,
} from '../hooks/useReleaseArtifactActions';
import { isTrustedGitHubAuthUrl } from '../utils/releaseDownloadLinks';
import {
  DesktopAssetChecksumBadge,
  DesktopAssetDownloadControl,
} from './DesktopAssetDownloadControl';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { ReleaseSummaryErrorState } from './ReleaseSummaryErrorState';
import { effectiveReleaseTime, shouldShowAssetsUpdatedIndicator } from '../utils/releaseAssets';
import { Button } from './ui/button';
import { CardPrimaryTrigger } from './ui/card';
import { Badge } from './ui/badge';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { ReleasePluginRecommendations } from './ReleasePluginRecommendations';
import {
  extractReleaseRiskSignals,
  type ReleaseRiskSignals,
} from '../features/releases/application/releaseRangeAggregator';
import type { InstallablePlatform } from '../types/installableAsset';
import type { RepoReleaseRule } from '../types/releaseMonitor';
import type { LocalAppUpdateLog } from '../features/releases/hooks/useLocalAppUpdater';
import { resolveAssetLocalUpdateCapability } from '../features/releases/application/localAppUpdaterErrors';
import {
  classifyReleaseVersionRelation,
  type ReleaseVersionRelation,
} from '../features/releases/application/releaseRuleEngine';

interface DownloadLink {
  name: string;
  url: string;
  size: number;
  downloadCount: number;
  isSourceCode?: boolean;
  assetId?: number;
  updatedAt?: string;
  contentType?: string;
}

/** 资产相对时间：updated_at 非法时不渲染，避免 date-fns 对 Invalid Date 抛错；中文界面用 zhCN。 */
const AssetUpdatedTime = ({
  updatedAt,
  language,
}: {
  updatedAt?: string;
  language: AppLanguage;
}) => {
  if (!updatedAt) return null;
  const time = new Date(updatedAt).getTime();
  if (Number.isNaN(time)) return null;
  return (
    <span title={formatDate(time, language, { dateStyle: 'medium', timeStyle: 'short' })}>
      {formatDistanceToNow(new Date(time), {
        addSuffix: true,
        locale: getDateFnsLocale(language),
      })}
    </span>
  );
};

interface ReleaseCardProps {
  release: Release;
  /** 默认展示的下载链接：已启用过滤器时只有命中过滤器的资产 */
  downloadLinks: DownloadLink[];
  /** 该 Release 的全部下载链接（未裁剪）；省略时视为与 downloadLinks 相同 */
  allDownloadLinks?: DownloadLink[];
  /** Keyed by URL because card-local link order can differ from the filter input order. */
  assetBadges?: Map<string, 'recommended' | 'emulated' | 'unverified'>;
  currentPlatform?: InstallablePlatform;
  headingLevel?: 'h2' | 'h3';
  isUnread: boolean;
  isAssetsExpanded: boolean;
  isReleaseNotesExpanded: boolean;
  isFullContent: boolean;
  truncatedBody: string;
  onToggleAssets: (releaseId: number) => void;
  onToggleReleaseNotes: (releaseId: number) => void;
  onToggleFullContent: (releaseId: number, e: React.MouseEvent) => void;
  onUnsubscribe: (repositoryId: number) => void;
  onMarkAsRead: (releaseId: number) => void;
  onMarkAssetAsRead: (assetId: number) => void;
  language: AppLanguage;
  formatFileSize: (bytes: number) => string;
  riskSignals?: ReleaseRiskSignals;
  repoRule?: RepoReleaseRule;
  isUpdatable?: boolean;
  versionRelation?: ReleaseVersionRelation;
  isDesktopApp?: boolean;
  hasRollbackBackup?: boolean;
  latestRollbackVersion?: string;
  applyingTaskId?: string | null;
  runningHookTaskId?: string | null;
  isRollingBack?: boolean;
  updateLogsByTaskId?: Record<string, LocalAppUpdateLog>;
  onMarkInstalled?: (repoFullName: string, version: string) => void;
  onRefreshInstalledVersion?: (repoFullName: string, rule: RepoReleaseRule) => void;
  onInstallAsset?: (task: DesktopDownloadTask, rule?: RepoReleaseRule) => void;
  onRunHookForAsset?: (task: DesktopDownloadTask, rule: RepoReleaseRule) => void;
  onRollbackUpdate?: (repoFullName: string, taskId?: string) => void;
}

const AssetCompatibilityBadge: React.FC<{
  kind: 'recommended' | 'emulated' | 'unverified';
  platform?: InstallablePlatform;
}> = ({ kind, platform }) => {
  const t = useT('releases');
  if (kind === 'recommended') {
    return (
      <Badge
        variant="success"
        className="h-5 shrink-0 border-0 px-1.5 text-caption font-medium"
        title={t('releaseCard.asset-recommended-tip')}
      >
        {t('releaseCard.asset-recommended')}
      </Badge>
    );
  }
  if (kind === 'emulated') {
    return (
      <Badge
        variant="secondary"
        className="h-5 shrink-0 border-0 bg-warning-tint px-1.5 text-caption font-medium text-warning"
        title={
          platform === 'macos'
            ? t('releaseCard.asset-emulated-tip-macos')
            : t('releaseCard.asset-emulated-tip-windows')
        }
      >
        {t('releaseCard.asset-emulated')}
      </Badge>
    );
  }
  return (
    <Badge
      variant="secondary"
      className="h-5 shrink-0 border-0 px-1.5 text-caption font-normal text-tertiary"
      title={t('releaseCard.asset-unverified-tip')}
    >
      {t('releaseCard.asset-unverified')}
    </Badge>
  );
};

// 超过该长度的 tag 徽标按 200px 截断（text-xs 下约容纳 28 个字符），并渲染为
// 可展开按钮；取 24 保证所有可能被截断的 tag 都能展开，个别未截断的长 tag
// 可展开也无副作用
const LONG_TAG_MIN_LENGTH = 24;

const ReleaseCard: React.FC<ReleaseCardProps> = memo(
  ({
    release,
    downloadLinks,
    allDownloadLinks,
    assetBadges,
    currentPlatform,
    headingLevel = 'h2',
    isUnread,
    isAssetsExpanded,
    isReleaseNotesExpanded,
    isFullContent,
    truncatedBody,
    onToggleAssets,
    onToggleReleaseNotes,
    onToggleFullContent,
    onUnsubscribe,
    onMarkAsRead,
    onMarkAssetAsRead,
    language,
    formatFileSize,
    riskSignals: riskSignalsProp,
    repoRule,
    isUpdatable = false,
    versionRelation,
    isDesktopApp = false,
    hasRollbackBackup = false,
    latestRollbackVersion,
    applyingTaskId = null,
    runningHookTaskId = null,
    isRollingBack = false,
    updateLogsByTaskId,
    onMarkInstalled,
    onRefreshInstalledVersion,
    onInstallAsset,
    onRunHookForAsset,
    onRollbackUpdate,
  }) => {
    const t = useT('releases');

    const effectiveTime = effectiveReleaseTime(release);
    const showAssetsUpdatedIndicator = shouldShowAssetsUpdatedIndicator(release);

    // RPC 发送与 AI 总结动作由共享 hook 承担（useRepositoryReleaseSheet 同源委托）
    const { rpcDownloadConfig, githubToken } = useAppStore(
      useShallow((state) => ({
        rpcDownloadConfig: state.rpcDownloadConfig,
        githubToken: state.githubToken,
      })),
    );
    // 仓库分组折叠会卸载本卡片。ReleaseTimeline 在分组级用 context 提供资产动作
    // （状态随分组存活），避免折叠时丢失在途摘要/已发送状态；单独渲染本卡片时回退到自有 hook。
    const sharedArtifactActions = useContext(ReleaseArtifactActionsContext);
    const ownArtifactActions = useReleaseArtifactActions();
    const {
      summaries,
      rpcDownloadStates,
      sendRpcDownload,
      generateSummary,
      aiConfigStatus: hookAIConfigStatus,
    } = sharedArtifactActions ?? ownArtifactActions;
    const fallbackAIConfigStatus = useAIConfigStatus();
    const aiConfigStatus = hookAIConfigStatus ?? fallbackAIConfigStatus;
    const desktopDownloads = useDesktopReleaseDownloads();
    // AI 总结状态内聚在 hook（展开态留在卡片内，不持久化）。
    const [isSummaryExpanded, setIsSummaryExpanded] = useState(false);
    const summary = useMemo(
      () => summaries[release.id] ?? { status: 'idle' as const },
      [summaries, release.id],
    );

    // 超长 tag 的展开态（留在卡片内，不持久化）：title 提示在触摸设备上不可达、
    // 键盘也无法聚焦，故以按钮切换展开/收起来查看完整 tag
    const [isTagExpanded, setIsTagExpanded] = useState(false);

    // 资产清单裁剪：已启用过滤器命中的资产默认展示，未命中的资产由用户按需展开。
    // 「展开全部」状态用**当前命中资产集合的签名**记录，而不是布尔值：过滤器被切换、
    // 或关键词被编辑导致命中集合变化时自动回到「只显示命中的资产」，避免旧的展开态
    // 让人再次误以为过滤器没生效（审计发现）。展开态留在卡片内、不持久化，与资产/日志/
    // 总结展开态一致。
    const everyDownloadLink = allDownloadLinks ?? downloadLinks;
    const hiddenDownloadCount = Math.max(everyDownloadLink.length - downloadLinks.length, 0);
    const matchedLinksSignature = downloadLinks.map((link) => link.name).join('\u0000');
    const [expandedAllSignature, setExpandedAllSignature] = useState<string | null>(null);
    const isShowingAllAssets =
      hiddenDownloadCount > 0 && expandedAllSignature === matchedLinksSignature;
    const visibleDownloadLinks = isShowingAllAssets ? everyDownloadLink : downloadLinks;

    const handleToggleAllAssets = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        setExpandedAllSignature((current) =>
          current === matchedLinksSignature ? null : matchedLinksSignature,
        );
      },
      [matchedLinksSignature],
    );

    // 展开/收起超长 tag；stopPropagation 避免触发卡片的「标记已读」点击
    const handleToggleTag = useCallback((e: React.MouseEvent) => {
      e.stopPropagation();
      setIsTagExpanded((current) => !current);
    }, []);

    // 完成或失败后自动展开；当缓存清空或语言切换使状态回到 idle 时自动收起面板
    useEffect(() => {
      if (summary.status === 'done' || summary.status === 'error') {
        setIsSummaryExpanded(true);
      } else if (summary.status === 'idle') {
        setIsSummaryExpanded(false);
      }
    }, [summary.status]);
    const isSummaryLoading = summary.status === 'loading';

    // 判断是否有任何内容展开
    const isAnyExpanded = isAssetsExpanded || isReleaseNotesExpanded || isSummaryExpanded;

    const handleRpcDownload = useCallback(
      async (link: DownloadLink) => {
        await sendRpcDownload(link);
      },
      [sendRpcDownload],
    );

    const handleToggleSummary = useCallback(
      async (e: React.MouseEvent) => {
        e.stopPropagation();

        // 已展开时：一律收起（出错态也先收起，再次点击已收起的错误态才会重试）
        if (isSummaryExpanded) {
          setIsSummaryExpanded(false);
          return;
        }

        // 已有结论且未展开 → 直接展开（不重复分析）
        if (summary.status === 'done' && summary.content) {
          setIsSummaryExpanded(true);
          return;
        }

        // 未分析或上次失败 → 触发 AI 分析（按钮转圈，完成后自动展开）
        await generateSummary(release);
      },
      [isSummaryExpanded, summary, generateSummary, release],
    );

    const HeadingTag = headingLevel;
    const resolvedVersionRelation = useMemo(
      () =>
        versionRelation ??
        classifyReleaseVersionRelation(release.tag_name, repoRule?.installed_version),
      [versionRelation, release.tag_name, repoRule?.installed_version],
    );
    const isLocalVersionAhead =
      Boolean(repoRule?.installed_version) && resolvedVersionRelation === 'downgrade';
    const riskSignals = useMemo(
      () => riskSignalsProp ?? extractReleaseRiskSignals(release),
      [riskSignalsProp, release],
    );

    const securityBadgeText = useMemo(() => {
      if (!riskSignals.hasSecurityFix) return null;
      if (riskSignals.securityIdentifiers.length === 1) {
        return `${t('releaseRisk.security-fix')} · ${riskSignals.securityIdentifiers[0]}`;
      }
      if (riskSignals.securityIdentifiers.length > 1) {
        return t('releaseRisk.security-fix-count', {
          count: riskSignals.securityIdentifiers.length,
        });
      }
      return t('releaseRisk.security-fix');
    }, [riskSignals, t]);

    return (
      <div
        data-release-card-id={release.id}
        className={`release-card ui-card transition-[color,background-color,border-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
          isAnyExpanded ? 'is-expanded bg-raised! hover:bg-raised!' : ''
        }`}
      >
        {/* 头部区域 - 仅显示元信息，不可点击展开 */}
        <div
          className={`relative px-3.5 py-3 sm:px-4 ${
            isAnyExpanded
              ? 'transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant'
              : ''
          }`}
        >
          <div className="flex items-stretch justify-between gap-3">
            <div className="flex items-center min-w-0 flex-1">
              <span className="app-unread-marker-slot" aria-hidden="true">
                {isUnread && <span className="app-unread-marker" />}
              </span>
              <div className="linear-platform-icon flex items-center justify-center size-7 shrink-0">
                <GitBranch className="size-3.5 text-secondary" />
              </div>
              <div className="min-w-0 flex-1 ml-2.5">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <HeadingTag
                    className={`font-semibold text-foreground text-label-lg min-w-0 ${isUnread ? '' : 'truncate'}`}
                  >
                    {isUnread ? (
                      <CardPrimaryTrigger
                        onClick={() => onMarkAsRead(release.id)}
                        aria-label={`${release.repository.name}, ${t('common:cardActions.mark-as-read')}`}
                        className="max-w-full truncate"
                      >
                        <span className="truncate">{release.repository.name}</span>
                      </CardPrimaryTrigger>
                    ) : (
                      release.repository.name
                    )}
                  </HeadingTag>
                  {/* 超长 tag（如含完整 SHA 的 tag）截断为省略号，避免把右侧时间列挤出或覆盖。
                      title 在触摸设备/键盘上不可达，超长 tag 故渲染为按钮：
                      点击或回车展开显示完整 tag（换行、不破坏布局），再次操作收起 */}
                  {release.tag_name.length > LONG_TAG_MIN_LENGTH ? (
                    <button
                      type="button"
                      onClick={handleToggleTag}
                      className={`linear-card-tag relative z-10 px-1.5 py-0.5 text-label-sm font-medium tabular-nums shrink-0 cursor-pointer text-left ${
                        isTagExpanded
                          ? 'max-w-full whitespace-normal break-all'
                          : 'max-w-[min(200px,100%)] truncate'
                      }`}
                      title={release.tag_name}
                      aria-expanded={isTagExpanded}
                    >
                      {release.tag_name}
                    </button>
                  ) : (
                    <span
                      className="linear-card-tag px-1.5 py-0.5 text-label-sm font-medium tabular-nums shrink-0 max-w-[min(200px,100%)] truncate"
                      title={release.tag_name}
                    >
                      {release.tag_name}
                    </span>
                  )}
                  {release.name && release.name !== release.tag_name && (
                    <span className="text-label-sm text-secondary truncate max-w-[200px]">
                      {release.name}
                    </span>
                  )}
                  {isUpdatable && !isLocalVersionAhead && repoRule?.installed_version && (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-xs border border-warning/40 bg-warning-tint/70 px-1.5 py-0.5 font-mono text-caption font-medium text-warning-text tabular-nums"
                      data-testid="release-installed-vs-latest-badge"
                    >
                      {t('localUpdater.installed-vs-latest-badge', {
                        installed: repoRule.installed_version,
                        latest: release.tag_name,
                      })}
                    </span>
                  )}
                  {isLocalVersionAhead && repoRule?.installed_version && (
                    <span
                      className="inline-flex shrink-0 items-center gap-1 rounded-xs border border-accent/35 bg-accent-tint/60 px-1.5 py-0.5 font-mono text-caption font-medium text-accent-text tabular-nums"
                      data-testid="release-local-ahead-badge"
                    >
                      <Shield className="size-3 shrink-0" aria-hidden="true" />
                      <span>
                        {t('localUpdater.local-version-ahead-badge', {
                          installed: repoRule.installed_version,
                        })}
                      </span>
                    </span>
                  )}
                  {onMarkInstalled && (isUpdatable || repoRule?.installed_version) && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkInstalled(release.repository.full_name, release.tag_name);
                      }}
                      className="relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xs border border-subtle bg-paper px-1.5 py-0.5 text-caption font-medium text-secondary transition-colors hover:border-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="release-mark-installed-btn"
                    >
                      {t('localUpdater.mark-as-installed')}
                    </button>
                  )}
                  {isDesktopApp && onRefreshInstalledVersion && repoRule?.local_target && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRefreshInstalledVersion(release.repository.full_name, repoRule);
                      }}
                      className="relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xs border border-subtle bg-paper px-1.5 py-0.5 text-caption text-tertiary transition-colors hover:border-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="release-refresh-local-version-btn"
                    >
                      {t('localUpdater.refresh-version')}
                    </button>
                  )}
                  {isDesktopApp && hasRollbackBackup && onRollbackUpdate && (
                    <button
                      type="button"
                      disabled={isRollingBack}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRollbackUpdate(release.repository.full_name);
                      }}
                      className="relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xs border border-subtle bg-paper px-1.5 py-0.5 text-caption font-medium text-secondary transition-colors hover:border-destructive/50 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid="release-card-rollback-btn"
                    >
                      <RotateCcw className="size-3 shrink-0" aria-hidden="true" />
                      <span>
                        {latestRollbackVersion
                          ? t('localUpdater.rollback-previous-version', {
                              version: latestRollbackVersion,
                            })
                          : t('localUpdater.rollback-previous')}
                      </span>
                    </button>
                  )}
                  {riskSignals.hasSecurityFix && securityBadgeText && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          onClick={(e) => e.stopPropagation()}
                          className="relative z-10 inline-flex max-w-[220px] shrink-0 cursor-pointer items-center gap-1 rounded-xs border border-destructive/35 bg-destructive-tint/60 px-1.5 py-0.5 text-caption font-medium text-destructive transition-colors hover:bg-destructive-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          title={securityBadgeText}
                          aria-label={t('releaseRisk.security-badge-aria', {
                            label: securityBadgeText,
                          })}
                        >
                          <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{securityBadgeText}</span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="start"
                        className="w-[min(24rem,calc(100vw-2rem))] max-h-72 overflow-y-auto overflow-x-hidden space-y-2 p-3"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-1.5 text-label-sm font-semibold text-destructive">
                          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('releaseRisk.security-popover-title')}</span>
                        </div>
                        {riskSignals.securityIdentifiers.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {riskSignals.securityIdentifiers.map((id) => (
                              <span
                                key={id}
                                className="max-w-full rounded-xs bg-destructive-tint px-1.5 py-0.5 font-mono text-caption text-destructive break-words [overflow-wrap:anywhere]"
                              >
                                {id}
                              </span>
                            ))}
                          </div>
                        )}
                        <ul className="space-y-1 text-caption text-secondary break-words [overflow-wrap:anywhere] whitespace-normal [&_code]:break-words [&_code]:[overflow-wrap:anywhere] [&_code]:whitespace-normal">
                          {riskSignals.securityItems.slice(0, 5).map((item, idx) => (
                            <li
                              key={`${item.releaseId}-sec-${idx}`}
                              className="leading-snug break-words [overflow-wrap:anywhere] whitespace-normal"
                            >
                              • {item.text}
                            </li>
                          ))}
                        </ul>
                      </PopoverContent>
                    </Popover>
                  )}
                  {riskSignals.hasBreakingChange && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          onClick={(e) => e.stopPropagation()}
                          className="relative z-10 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-xs border border-warning/40 bg-warning-tint/60 px-1.5 py-0.5 text-caption font-medium text-warning-text transition-colors hover:bg-warning-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          title={t('releaseRisk.breaking-change')}
                          aria-label={t('releaseRisk.breaking-badge-aria', {
                            count: riskSignals.breakingChanges.length,
                          })}
                        >
                          <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                          <span>
                            {riskSignals.breakingChanges.length > 1
                              ? t('releaseRisk.breaking-change-count', {
                                  count: riskSignals.breakingChanges.length,
                                })
                              : t('releaseRisk.breaking-change')}
                          </span>
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="start"
                        className="w-[min(24rem,calc(100vw-2rem))] max-h-72 overflow-y-auto overflow-x-hidden space-y-2 p-3"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-1.5 text-label-sm font-semibold text-warning-text">
                          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('releaseRisk.breaking-popover-title')}</span>
                        </div>
                        <ul className="space-y-1 text-caption text-secondary break-words [overflow-wrap:anywhere] whitespace-normal [&_code]:break-words [&_code]:[overflow-wrap:anywhere] [&_code]:whitespace-normal">
                          {riskSignals.breakingChanges.slice(0, 5).map((item, idx) => (
                            <li
                              key={`${item.releaseId}-brk-${idx}`}
                              className="leading-snug break-words [overflow-wrap:anywhere] whitespace-normal"
                            >
                              • {item.text}
                            </li>
                          ))}
                        </ul>
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
                <p className="text-label-sm text-tertiary font-mono truncate mt-0.5">
                  {release.repository.full_name}
                </p>
              </div>
            </div>

            {/* 固定时间列与按界面语言自适应宽度的操作区：
              按钮采用自然内容宽度与统一间距，宽屏下缺项时用同文案宽度的不可见占位保持纵向列对齐。 */}
            <div className="flex items-center gap-4 shrink-0 self-center md:justify-end">
              <div className="hidden md:flex md:w-[168px] shrink-0 flex-col justify-center gap-1 text-label-sm text-tertiary tabular-nums">
                <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                  <Calendar className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {formatDistanceToNow(new Date(effectiveTime), {
                      addSuffix: true,
                      locale: getDateFnsLocale(language),
                    })}
                  </span>
                </div>
                {(downloadLinks.length > 0 || showAssetsUpdatedIndicator) && (
                  <div className="flex min-w-0 items-center gap-1.5">
                    {downloadLinks.length > 0 && (
                      <>
                        <Download className="size-3.5 shrink-0" />
                        <span>{visibleDownloadLinks.length}</span>
                      </>
                    )}
                    {showAssetsUpdatedIndicator && (
                      <span className="truncate rounded-xs bg-accent-tint px-1.5 py-px text-caption font-medium text-accent-text">
                        {t('releaseCard.assets-updated')}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div
                className="app-row-actions relative z-10 flex items-center justify-end shrink-0"
                data-release-actions
              >
                {downloadLinks.length > 0 ? (
                  <Button
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleAssets(release.id);
                    }}
                    variant={isAssetsExpanded ? 'secondary' : 'ghost'}
                    className="app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                    title={
                      isAssetsExpanded ? t('releaseCard.hide-assets') : t('releaseCard.show-assets')
                    }
                    aria-label={`${t('releaseCard.assets')} (${isAssetsExpanded ? t('releaseCard.hide-assets') : t('releaseCard.show-assets')})`}
                    data-release-action-label
                    aria-expanded={isAssetsExpanded}
                  >
                    {isAssetsExpanded ? (
                      <FolderOpen className="size-3.5 shrink-0" />
                    ) : (
                      <Folder className="size-3.5 shrink-0" />
                    )}
                    <span className="text-label-sm font-medium">{t('releaseCard.assets')}</span>
                    {isAssetsExpanded ? (
                      <ChevronUp className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="size-3.5 shrink-0" />
                    )}
                  </Button>
                ) : (
                  <span
                    aria-hidden="true"
                    data-release-action-placeholder="assets"
                    className="release-action-placeholder app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                  >
                    <span className="release-action-placeholder-icon" />
                    <span
                      className="release-action-placeholder-text text-label-sm font-medium"
                      data-placeholder-label={t('releaseCard.assets')}
                    />
                    <span className="release-action-placeholder-icon" />
                  </span>
                )}

                {release.body ? (
                  <Button
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleReleaseNotes(release.id);
                    }}
                    variant={isReleaseNotesExpanded ? 'secondary' : 'ghost'}
                    className="app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                    title={
                      isReleaseNotesExpanded
                        ? t('releaseCard.hide-changelog')
                        : t('releaseCard.show-changelog')
                    }
                    aria-label={`${t('releaseCard.notes')} (${isReleaseNotesExpanded ? t('releaseCard.hide-changelog') : t('releaseCard.show-changelog')})`}
                    data-release-action-label
                    aria-expanded={isReleaseNotesExpanded}
                  >
                    <BookOpen className="size-3.5 shrink-0" />
                    <span className="text-label-sm font-medium">{t('releaseCard.notes')}</span>
                    {isReleaseNotesExpanded ? (
                      <ChevronUp className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="size-3.5 shrink-0" />
                    )}
                  </Button>
                ) : (
                  <span
                    aria-hidden="true"
                    data-release-action-placeholder="notes"
                    className="release-action-placeholder app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                  >
                    <span className="release-action-placeholder-icon" />
                    <span
                      className="release-action-placeholder-text text-label-sm font-medium"
                      data-placeholder-label={t('releaseCard.notes')}
                    />
                    <span className="release-action-placeholder-icon" />
                  </span>
                )}

                {release.body?.trim() ? (
                  !aiConfigStatus.isConfigured && summary.status !== 'done' ? (
                    <AISetupPopover reason={aiConfigStatus.reason} stopPropagation>
                      <Button
                        type="button"
                        onClick={(e) => e.stopPropagation()}
                        variant="ghost"
                        className="app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                        title={t('releaseCard.ai-summary-of-this-update')}
                        aria-label={`${t('releaseCard.summary')} (${t('releaseCard.ai-summary-of-this-update')})`}
                        data-release-action-label
                      >
                        <Sparkles className="size-3.5 shrink-0" />
                        <span className="text-label-sm font-medium">
                          {t('releaseCard.summary')}
                        </span>
                        <span className="release-action-trailing-slot" aria-hidden="true">
                          <AISetupIndicatorDot />
                        </span>
                      </Button>
                    </AISetupPopover>
                  ) : (
                    <Button
                      onClick={handleToggleSummary}
                      disabled={summary.status === 'loading'}
                      variant={isSummaryExpanded ? 'secondary' : 'ghost'}
                      className="app-row-action app-row-action--label shrink-0 whitespace-nowrap disabled:opacity-70"
                      title={
                        isSummaryExpanded
                          ? t('releaseCard.hide-ai-summary')
                          : summary.status === 'error'
                            ? t('releaseCard.retry-ai-summary')
                            : t('releaseCard.ai-summary-of-this-update')
                      }
                      aria-label={`${t('releaseCard.summary')} (${
                        isSummaryExpanded
                          ? t('releaseCard.hide-ai-summary')
                          : summary.status === 'error'
                            ? t('releaseCard.retry-ai-summary')
                            : t('releaseCard.ai-summary-of-this-update')
                      })`}
                      data-release-action-label
                      aria-expanded={isSummaryExpanded}
                    >
                      {summary.status === 'loading' ? (
                        <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
                      ) : (
                        <Sparkles className="size-3.5 shrink-0" />
                      )}
                      <span className="text-label-sm font-medium">{t('releaseCard.summary')}</span>
                      {summary.status === 'loading' ? (
                        <span className="release-action-trailing-slot" aria-hidden="true" />
                      ) : isSummaryExpanded ? (
                        <ChevronUp className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronDown className="size-3.5 shrink-0" />
                      )}
                    </Button>
                  )
                ) : (
                  <span
                    aria-hidden="true"
                    data-release-action-placeholder="summary"
                    className="release-action-placeholder app-row-action app-row-action--label shrink-0 whitespace-nowrap"
                  >
                    <span className="release-action-placeholder-icon" />
                    <span
                      className="release-action-placeholder-text text-label-sm font-medium"
                      data-placeholder-label={t('releaseCard.summary')}
                    />
                    <span className="release-action-placeholder-icon" />
                  </span>
                )}

                <Button
                  variant="ghost"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUnsubscribe(release.repository.id);
                  }}
                  className="app-row-action shrink-0"
                  title={t('releaseCard.unsubscribe-from-releases')}
                  aria-label={t('releaseCard.unsubscribe-from-releases')}
                >
                  <BellOff className="size-3.5" />
                </Button>
                <a
                  href={release.html_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="app-row-action shrink-0"
                  title={t('releaseCard.view-on-github')}
                  aria-label={t('releaseCard.view-on-github')}
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkAsRead(release.id);
                  }}
                >
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* 可展开内容区域 */}
        <div
          className="relative z-10 grid transition-[grid-template-rows] duration-300 ease-in-out"
          style={{
            gridTemplateRows:
              isAssetsExpanded || isReleaseNotesExpanded || isSummaryExpanded ? '1fr' : '0fr',
          }}
        >
          <div className="overflow-hidden min-h-0">
            <div className="px-3.5 sm:px-4 pb-3.5 pt-3 border-t border-default bg-sunken">
              {isAssetsExpanded && visibleDownloadLinks.length > 0 && (
                <div className="py-1.5">
                  <ReleasePluginRecommendations release={release} language={language} />
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FileArchive className="size-3.5 text-tertiary shrink-0" />
                      <span className="text-label-sm font-medium text-secondary">
                        {t('releaseCard.download-files')}
                      </span>
                      <span className="text-label-sm text-tertiary tabular-nums">
                        ({visibleDownloadLinks.length})
                      </span>
                    </div>
                    {hiddenDownloadCount > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleToggleAllAssets}
                        aria-pressed={isShowingAllAssets}
                        className="shrink-0 text-accent-text hover:bg-accent-tint"
                      >
                        {isShowingAllAssets
                          ? t('releaseCard.show-matching-assets-only', {
                              count: downloadLinks.length,
                            })
                          : t('releaseCard.show-all-assets', { count: everyDownloadLink.length })}
                      </Button>
                    )}
                  </div>

                  <div className="max-h-72 overflow-y-auto rounded-md border border-default bg-paper divide-y divide-separator">
                    {visibleDownloadLinks.map((link, index) => {
                      const isRpcEnabled = rpcDownloadConfig.enabled;
                      // 与 sendRpcDownload 使用相同的版本化 key
                      const rpcKey = computeRpcDownloadKey(link);
                      const isDownloading = rpcDownloadStates[rpcKey] === 'sending';
                      const isDownloaded = rpcDownloadStates[rpcKey] === 'sent';
                      const isAssetUpdated =
                        link.assetId !== undefined &&
                        release.updated_asset_ids?.includes(link.assetId) === true;

                      const leadingIcon =
                        isRpcEnabled && isDownloading ? (
                          <LoaderCircle className="size-3.5 text-tertiary animate-spin shrink-0" />
                        ) : isRpcEnabled && isDownloaded ? (
                          <CircleCheck className="size-3.5 text-success shrink-0" />
                        ) : link.isSourceCode ? (
                          <Code2 className="size-3.5 text-tertiary shrink-0" />
                        ) : (
                          <AssetLeadingIcon name={link.name} contentType={link.contentType} />
                        );

                      const rowBody = (
                        <>
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {leadingIcon}
                            <span
                              className={`text-label truncate ${link.isSourceCode ? 'text-secondary font-medium' : 'text-foreground'}`}
                            >
                              {link.name}
                            </span>
                            {assetBadges?.get(link.url) && (
                              <AssetCompatibilityBadge
                                kind={assetBadges.get(link.url)!}
                                platform={currentPlatform}
                              />
                            )}
                          </div>
                          <div className="flex items-center gap-2.5 text-label-sm text-tertiary tabular-nums shrink-0">
                            {isAssetUpdated && (
                              <span className="rounded-xs bg-accent-tint px-1.5 py-px text-caption font-medium text-accent-text whitespace-nowrap">
                                {t('releaseCard.asset-updated')}
                              </span>
                            )}
                            <AssetUpdatedTime updatedAt={link.updatedAt} language={language} />
                            {link.size > 0 && <span>{formatFileSize(link.size)}</span>}
                            {link.downloadCount > 0 && (
                              <span>
                                {t('releaseCard.download-count', { count: link.downloadCount })}
                              </span>
                            )}
                          </div>
                        </>
                      );

                      if (isRpcEnabled) {
                        return (
                          <Button
                            key={index}
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (link.assetId !== undefined) onMarkAssetAsRead(link.assetId);
                              handleRpcDownload(link);
                            }}
                            disabled={isDownloading}
                            className={`h-auto! min-h-[42px] flex items-center justify-between gap-3 rounded-none px-3 py-2.5 w-full text-left font-normal hover:bg-fill-hover disabled:opacity-60 ${
                              link.isSourceCode ? 'bg-sunken/60' : ''
                            }`}
                          >
                            {rowBody}
                          </Button>
                        );
                      }

                      if (desktopDownloads.supported) {
                        const desktopTask = desktopDownloads.tasksByKey.get(rpcKey);
                        const knownExpectedSha256 = getSyncExpectedSha256ForAsset(release, {
                          name: link.name,
                          assetId: link.assetId,
                        });
                        const progressPct =
                          desktopTask && desktopTask.totalBytes > 0
                            ? Math.min(
                                100,
                                Math.round(
                                  (desktopTask.receivedBytes / desktopTask.totalBytes) * 100,
                                ),
                              )
                            : null;

                        const isDesktopDownloading = desktopTask?.status === 'downloading';
                        const isDesktopPreparing = Boolean(
                          desktopDownloads.preparingKeys?.has(rpcKey),
                        );
                        const isDesktopBusy = isDesktopDownloading || isDesktopPreparing;
                        const authenticatedUrl =
                          link.assetId !== undefined
                            ? `https://api.github.com/repos/${release.repository.full_name}/releases/assets/${link.assetId}`
                            : link.isSourceCode && isTrustedGitHubAuthUrl(link.url)
                              ? link.url
                              : undefined;
                        const trustedAuthUrl =
                          githubToken && isTrustedGitHubAuthUrl(authenticatedUrl)
                            ? authenticatedUrl
                            : undefined;

                        const resolveChecksumDetails = (signal?: AbortSignal) =>
                          resolveExpectedSha256DetailsForAsset(
                            release,
                            {
                              name: link.name,
                              assetId: link.assetId,
                            },
                            { authToken: githubToken, signal },
                          );

                        const buildBaseRequest = () => ({
                          url: trustedAuthUrl ?? link.url,
                          fileName: link.name,
                          key: rpcKey,
                          size: link.size,
                          repoFullName: release.repository.full_name,
                          tagName: release.tag_name,
                          ...(trustedAuthUrl && githubToken ? { authToken: githubToken } : {}),
                        });
                        const triggerDesktopDownload = () => {
                          if (isDesktopBusy) return;
                          if (link.assetId !== undefined) onMarkAssetAsRead(link.assetId);
                          const buildPayload = (
                            expectedSha256?: string | null,
                            checksumFetchFailed = false,
                          ) => ({
                            ...buildBaseRequest(),
                            ...(expectedSha256 ? { expectedSha256 } : {}),
                            ...(checksumFetchFailed ? { checksumFetchFailed: true } : {}),
                          });

                          if (
                            knownExpectedSha256 ||
                            !hasAsyncChecksumManifestForAsset(release, link.name)
                          ) {
                            void desktopDownloads.startDownload(buildPayload(knownExpectedSha256));
                            return;
                          }
                          void desktopDownloads.prepareAndStartDownload(
                            rpcKey,
                            async ({ signal }) => {
                              const details = await resolveChecksumDetails(signal);
                              return buildPayload(details.expectedSha256, details.fetchFailed);
                            },
                          );
                        };
                        const handleDesktopRowClick = (e: React.MouseEvent<HTMLDivElement>) => {
                          e.stopPropagation();
                          if (e.target instanceof Element && e.target.closest('button, a')) return;
                          if (isDesktopBusy) return;
                          if (desktopTask?.status === 'completed') {
                            void desktopDownloads.revealInFolder(desktopTask.id);
                            return;
                          }
                          if (desktopTask?.status === 'failed') {
                            void desktopDownloads.retryDownload(desktopTask.id);
                            return;
                          }
                          triggerDesktopDownload();
                        };
                        const installActionMode = resolveAssetLocalUpdateCapability({
                          fileName: link.name,
                          isSourceCode: link.isSourceCode,
                          repoRule,
                        });

                        return (
                          <div
                            key={index}
                            data-testid={`release-asset-row-${index}`}
                            className={`min-h-[42px] px-3 py-2.5 transition-[background-color] duration-micro ease-out-subtle ${
                              isDesktopBusy
                                ? 'cursor-default'
                                : 'cursor-pointer hover:bg-fill-hover hover:duration-instant'
                            } ${link.isSourceCode ? 'bg-sunken/60' : ''}`}
                            onClick={handleDesktopRowClick}
                          >
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                {desktopTask?.status === 'completed' ? (
                                  <CircleCheck className="size-3.5 shrink-0 text-success" />
                                ) : isDesktopBusy ? (
                                  <LoaderCircle className="size-3.5 shrink-0 animate-spin text-accent-text" />
                                ) : (
                                  leadingIcon
                                )}
                                <span
                                  className={`truncate text-label ${link.isSourceCode ? 'font-medium text-secondary' : 'text-foreground'}`}
                                >
                                  {link.name}
                                </span>
                                {assetBadges?.get(link.url) && (
                                  <AssetCompatibilityBadge
                                    kind={assetBadges.get(link.url)!}
                                    platform={currentPlatform}
                                  />
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-2 text-label-sm text-tertiary tabular-nums">
                                {isAssetUpdated && (
                                  <span className="whitespace-nowrap rounded-xs bg-accent-tint px-1.5 py-px text-caption font-medium text-accent-text">
                                    {t('releaseCard.asset-updated')}
                                  </span>
                                )}
                                <DesktopAssetDownloadControl
                                  task={desktopTask}
                                  isPreparing={isDesktopPreparing}
                                  showSpeed
                                  showCompletedLabel
                                  onCancelPreparing={() => desktopDownloads.cancelPreparing(rpcKey)}
                                  onSkipChecksum={() => {
                                    void desktopDownloads.skipChecksumAndStart(
                                      rpcKey,
                                      buildBaseRequest(),
                                      () => resolveChecksumDetails(),
                                    );
                                  }}
                                  onCancel={(taskId) =>
                                    void desktopDownloads.cancelDownload(taskId)
                                  }
                                  onRetry={(taskId) => void desktopDownloads.retryDownload(taskId)}
                                  onReveal={(taskId) =>
                                    void desktopDownloads.revealInFolder(taskId)
                                  }
                                  onRedownload={triggerDesktopDownload}
                                  onInstallUpdate={
                                    isDesktopApp &&
                                    desktopTask &&
                                    onInstallAsset &&
                                    !(
                                      isLocalVersionAhead &&
                                      installActionMode === 'replace_local_app'
                                    )
                                      ? () =>
                                          // Only a real replacement may receive the bound
                                          // local target; "open" actions must never let the
                                          // main process copy the file over it.
                                          onInstallAsset(
                                            desktopTask,
                                            installActionMode === 'replace_local_app'
                                              ? repoRule
                                              : undefined,
                                          )
                                      : undefined
                                  }
                                  isInstallingUpdate={Boolean(
                                    desktopTask && applyingTaskId === desktopTask.id,
                                  )}
                                  installActionMode={installActionMode}
                                  isDowngradeBlocked={
                                    isLocalVersionAhead && installActionMode === 'replace_local_app'
                                  }
                                  installButtonLabel={
                                    installActionMode === 'replace_local_app'
                                      ? t('localUpdater.update-local-app')
                                      : installActionMode === 'open_installer'
                                        ? t('localUpdater.open-installer')
                                        : t('localUpdater.open-file')
                                  }
                                  onRunHook={
                                    isDesktopApp &&
                                    desktopTask &&
                                    onRunHookForAsset &&
                                    repoRule?.post_download_hook?.enabled &&
                                    repoRule.post_download_hook.command.trim()
                                      ? () => onRunHookForAsset(desktopTask, repoRule)
                                      : undefined
                                  }
                                  isRunningHook={Boolean(
                                    desktopTask && runningHookTaskId === desktopTask.id,
                                  )}
                                  onRollback={
                                    isDesktopApp && hasRollbackBackup && onRollbackUpdate
                                      ? () =>
                                          onRollbackUpdate(
                                            release.repository.full_name,
                                            desktopTask?.id,
                                          )
                                      : undefined
                                  }
                                  isRollingBack={isRollingBack}
                                  latestRollbackVersion={latestRollbackVersion}
                                  onMarkInstalled={
                                    onMarkInstalled
                                      ? () =>
                                          onMarkInstalled(
                                            release.repository.full_name,
                                            release.tag_name,
                                          )
                                      : undefined
                                  }
                                  updateLog={
                                    desktopTask && updateLogsByTaskId
                                      ? (updateLogsByTaskId[desktopTask.id] ?? null)
                                      : null
                                  }
                                  idleSlot={
                                    <>
                                      <AssetUpdatedTime
                                        updatedAt={link.updatedAt}
                                        language={language}
                                      />
                                      {link.size > 0 && <span>{formatFileSize(link.size)}</span>}
                                      {link.downloadCount > 0 && (
                                        <span>
                                          {t('releaseCard.download-count', {
                                            count: link.downloadCount,
                                          })}
                                        </span>
                                      )}
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={isDesktopBusy}
                                        className="h-6 px-2 text-label-sm text-secondary hover:text-foreground"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          triggerDesktopDownload();
                                        }}
                                        aria-label={t('desktopDownloads.download-asset', {
                                          name: link.name,
                                        })}
                                      >
                                        <Download className="size-3.5" aria-hidden="true" />
                                      </Button>
                                    </>
                                  }
                                />
                              </div>
                            </div>
                            <DesktopAssetChecksumBadge
                              task={desktopTask}
                              knownExpectedSha256={knownExpectedSha256}
                              onReverify={(taskId) => {
                                void desktopDownloads.reverifyDownloadChecksum(taskId, () =>
                                  resolveChecksumDetails(),
                                );
                              }}
                              isReverifying={Boolean(
                                desktopTask &&
                                desktopDownloads.reverifyingTaskIds.has(desktopTask.id),
                              )}
                            />
                            {desktopTask?.status === 'downloading' && (
                              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                                <div
                                  className="h-full rounded-full bg-accent-solid transition-[width] duration-150"
                                  style={{ width: `${progressPct ?? 15}%` }}
                                />
                              </div>
                            )}
                          </div>
                        );
                      }

                      return (
                        <a
                          key={index}
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`min-h-[42px] flex items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant ${
                            link.isSourceCode ? 'bg-sunken/60' : ''
                          }`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (link.assetId !== undefined) onMarkAssetAsRead(link.assetId);
                          }}
                        >
                          {rowBody}
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {isReleaseNotesExpanded && release.body && (
                <div className="py-1.5">
                  <div className="flex items-center gap-1.5 mb-2.5">
                    <BookOpen className="size-3.5 text-tertiary" />
                    <span className="text-label-sm font-medium text-secondary">
                      {t('releaseCard.release-notes')}
                    </span>
                  </div>

                  <div className="rounded-md border border-default bg-paper px-4 pt-4 pb-3.5">
                    <MarkdownRenderer
                      content={isFullContent ? release.body || '' : truncatedBody}
                      shouldRender={true}
                      fontSize="small"
                      baseUrl={`https://github.com/${release.repository.full_name}`}
                    />

                    {(release.body || '').length > truncatedBody.length && (
                      <div className="mt-3 flex items-center justify-center gap-2 border-t border-subtle pt-3">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleFullContent(release.id, e);
                          }}
                        >
                          <BookOpen className="size-3.5" />
                          <span>
                            {isFullContent ? t('releaseCard.collapse') : t('releaseCard.view-full')}
                          </span>
                        </Button>
                        <a
                          href={release.html_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-control-sm items-center gap-1 rounded-sm bg-fill-hover px-2.5 text-label-sm font-medium text-foreground transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-pressed hover:duration-instant whitespace-nowrap"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMarkAsRead(release.id);
                          }}
                        >
                          <ArrowUpRight className="size-3.5" />
                          <span>{t('releaseCard.github')}</span>
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {isSummaryExpanded && release.body?.trim() && (
                <div className="py-1.5">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Sparkles className="size-3.5 text-accent-text shrink-0" />
                      <span className="text-label-sm font-medium text-secondary">
                        {t('releaseCard.ai-summary')}
                      </span>
                      {summary.status === 'done' && summary.fromCache && (
                        <Badge
                          variant="secondary"
                          className="h-5 border-0 px-1.5 text-caption font-normal text-tertiary"
                          title={
                            summary.cachedAt
                              ? t('releaseCard.summary-cached-at', {
                                  time: formatDistanceToNow(new Date(summary.cachedAt), {
                                    addSuffix: true,
                                    locale: getDateFnsLocale(language),
                                  }),
                                })
                              : undefined
                          }
                        >
                          {t('releaseCard.summary-cached')}
                        </Badge>
                      )}
                    </div>
                    {(summary.status === 'done' || summary.status === 'error') &&
                      (aiConfigStatus.isConfigured ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            void generateSummary(release, { force: true });
                          }}
                          disabled={isSummaryLoading}
                          className="h-6 px-2 text-label-sm text-secondary hover:text-foreground shrink-0"
                        >
                          <RefreshCw className="size-3.5" />
                          <span>{t('releaseCard.regenerate-ai-summary')}</span>
                        </Button>
                      ) : (
                        <AISetupPopover reason={aiConfigStatus.reason} stopPropagation>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={(e) => e.stopPropagation()}
                            className="h-6 gap-1.5 px-2 text-label-sm text-secondary hover:text-foreground shrink-0"
                          >
                            <RefreshCw className="size-3.5" />
                            <span>{t('releaseCard.regenerate-ai-summary')}</span>
                            <AISetupIndicatorDot />
                          </Button>
                        </AISetupPopover>
                      ))}
                  </div>

                  <div className="relative rounded-md border border-default bg-paper px-4 py-3">
                    {summary.status === 'loading' && (
                      <div className="flex items-center justify-center gap-2 py-4 text-label-sm text-tertiary">
                        <LoaderCircle className="size-4 animate-spin" />
                        <span>{t('releaseCard.analyzing-update')}</span>
                      </div>
                    )}
                    {summary.status === 'done' && summary.content && (
                      <MarkdownRenderer
                        content={summary.content}
                        shouldRender={true}
                        breaks={true}
                      />
                    )}
                    {summary.status === 'error' && (
                      <ReleaseSummaryErrorState
                        error={summary.error}
                        errorInfo={summary.errorInfo}
                        onRetry={() => void generateSummary(release)}
                        isRetrying={isSummaryLoading}
                        stopPropagation
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  },
);

ReleaseCard.displayName = 'ReleaseCard';

export default ReleaseCard;
