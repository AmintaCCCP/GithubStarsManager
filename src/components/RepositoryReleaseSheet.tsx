import { useT } from '../i18n/useT';
import { formatDate, getDateFnsLocale } from '../i18n/format';
import type { AppLanguage } from '../i18n/languages';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Calendar,
  CircleCheck,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  LoaderCircle,
  PackageOpen,
  RefreshCw,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import type { AdoptionStatus, Release, Repository } from '../types';
import MarkdownRenderer from './MarkdownRenderer';
import AssetLeadingIcon from './AssetLeadingIcon';
import { useAppStore } from '../store/useAppStore';
import { useRepositoryReleaseSheet } from '../features/repositories/hooks/useRepositoryReleaseSheet';
import {
  computeReleaseRangeSummaryKey,
  computeRpcDownloadKey,
  getSyncExpectedSha256ForAsset,
  type DesktopDownloadTask,
  type ReleaseArtifactSummaryState,
} from '../hooks/useReleaseArtifactActions';
import { ReleaseSummaryErrorState } from './ReleaseSummaryErrorState';
import { buildReleaseDownloadLinks, type ReleaseDownloadLink } from '../utils/releaseDownloadLinks';
import { formatFileSize } from '../utils/formatBytes';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { TimelineCardSkeletonList } from './ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { ReleasePluginRecommendations } from './ReleasePluginRecommendations';
import { RepositoryHealthPanel } from './RepositoryHealthPanel';
import { useRepositoryHealthEnrichment } from '../features/repositories/hooks/useRepositoryHealthEnrichment';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { deriveVersionEvolutionSinceStar } from '../utils/repositoryHealth';
import { InstallableAssetRecommendation } from './InstallableAssetRecommendation';
import {
  DesktopAssetChecksumBadge,
  DesktopAssetDownloadControl,
} from './DesktopAssetDownloadControl';

const RELEASES_PER_PAGE = 10;
const ASSETS_PER_PAGE = 8;

export type RepositorySheetTab = 'overview' | 'releases';

interface RepositoryReleaseSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onCloseAutoFocus?: () => void;
  repository: Repository;
  /** 打开抽屉时的默认标签页：仓库详情/健康入口定位到 overview，版本演进徽章等定位到 releases。 */
  initialTab?: RepositorySheetTab;
  /** 采用状态快捷切换回调，透传至「概览与健康」标签页。 */
  onAdoptionStatusChange?: (status: AdoptionStatus) => void;
}

const Pagination: React.FC<{
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  label: string;
}> = ({ page, totalPages, onPageChange, label }) => {
  const t = useT('releases');
  if (totalPages <= 1) return null;

  return (
    <nav className="mt-3 flex items-center justify-end gap-1" aria-label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-control-sm rounded-sm"
        disabled={page === 1}
        onClick={() => onPageChange(page - 1)}
        aria-label={t('repositoryReleaseSheet.pagination-previous-page', { label })}
      >
        <ChevronLeft className="size-3.5" aria-hidden="true" />
      </Button>
      <span
        className="min-w-12 text-center text-label-sm text-tertiary tabular-nums"
        aria-live="polite"
      >
        {page} / {totalPages}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-control-sm rounded-sm"
        disabled={page === totalPages}
        onClick={() => onPageChange(page + 1)}
        aria-label={t('repositoryReleaseSheet.pagination-next-page', { label })}
      >
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </Button>
    </nav>
  );
};

const ReleaseAssetsTable: React.FC<{
  release: Release;
  assetPage: number;
  onAssetPageChange: (page: number) => void;
  downloadStates: Record<string, 'idle' | 'sending' | 'sent'>;
  onDownload: (link: ReleaseDownloadLink) => void;
  desktopTasksByKey?: Map<string, DesktopDownloadTask>;
  preparingKeys?: ReadonlySet<string>;
  onCancelDesktopDownload?: (taskId: string) => void;
  onCancelPreparingDesktopDownload?: (key: string) => void;
  onSkipChecksumDesktopDownload?: (link: ReleaseDownloadLink) => void;
  onReverifyDesktopChecksum?: (taskId: string) => void;
  reverifyingTaskIds?: ReadonlySet<string>;
  onRetryDesktopDownload?: (taskId: string) => void;
  onRevealDesktopDownload?: (taskId: string) => void;
  language: AppLanguage;
}> = ({
  release,
  assetPage,
  onAssetPageChange,
  downloadStates,
  onDownload,
  desktopTasksByKey,
  preparingKeys,
  onCancelDesktopDownload,
  onCancelPreparingDesktopDownload,
  onSkipChecksumDesktopDownload,
  onReverifyDesktopChecksum,
  reverifyingTaskIds,
  onRetryDesktopDownload,
  onRevealDesktopDownload,
}) => {
  const t = useT('releases');
  const links = useMemo(() => buildReleaseDownloadLinks(release), [release]);
  const totalPages = Math.max(1, Math.ceil(links.length / ASSETS_PER_PAGE));
  const currentPage = Math.min(assetPage, totalPages);
  const displayedLinks = links.slice(
    (currentPage - 1) * ASSETS_PER_PAGE,
    currentPage * ASSETS_PER_PAGE,
  );

  useEffect(() => {
    if (assetPage !== currentPage) onAssetPageChange(currentPage);
  }, [assetPage, currentPage, onAssetPageChange]);

  if (links.length === 0) {
    return (
      <p className="py-5 text-center text-xs text-muted-foreground">
        {t('repositoryReleaseSheet.this-release-has-no-downloadable-assets')}
      </p>
    );
  }

  return (
    <>
      <Table aria-label={t('repositoryReleaseSheet.v1-assets', { v1: release.tag_name })}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('repositoryReleaseSheet.file')}</TableHead>
            <TableHead className="w-20 text-right">{t('repositoryReleaseSheet.size')}</TableHead>
            <TableHead className="w-40 text-right">{t('repositoryReleaseSheet.action')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {displayedLinks.map((link) => {
            const key = computeRpcDownloadKey(link);
            const downloadState = downloadStates[key] ?? 'idle';
            const desktopTask = desktopTasksByKey?.get(key);
            const isPreparing = preparingKeys?.has(key) ?? false;
            const knownExpectedSha256 = getSyncExpectedSha256ForAsset(release, {
              name: link.name,
              assetId: link.assetId,
              digest: link.digest,
            });
            const isSending = downloadState === 'sending';
            const isSent = downloadState === 'sent';
            const isRowInteractive = isPreparing
              ? false
              : desktopTask?.status === 'completed'
                ? Boolean(onRevealDesktopDownload)
                : desktopTask?.status === 'failed'
                  ? Boolean(onRetryDesktopDownload)
                  : desktopTask?.status !== 'downloading' && !isSending && !isSent;
            const handleRowClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
              if (e.target instanceof Element && e.target.closest('button, a')) return;
              if (isPreparing || desktopTask?.status === 'downloading') return;
              if (desktopTask?.status === 'completed') {
                onRevealDesktopDownload?.(desktopTask.id);
                return;
              }
              if (desktopTask?.status === 'failed') {
                onRetryDesktopDownload?.(desktopTask.id);
                return;
              }
              if (isSending || isSent) return;
              onDownload(link);
            };
            return (
              <TableRow
                key={link.id}
                data-testid={`sheet-asset-row-${link.id}`}
                className={`${link.isSourceCode ? 'bg-sunken/60 ' : ''}${
                  isRowInteractive ? 'cursor-pointer hover:bg-fill-hover' : 'cursor-default'
                }`}
                onClick={handleRowClick}
              >
                <TableCell className="max-w-0">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      {link.isSourceCode ? (
                        <Code2 className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                      ) : (
                        <AssetLeadingIcon name={link.name} contentType={link.contentType} />
                      )}
                      <span className="truncate text-label-sm text-foreground" title={link.name}>
                        {link.name}
                      </span>
                    </div>
                    <DesktopAssetChecksumBadge
                      task={desktopTask}
                      knownExpectedSha256={knownExpectedSha256}
                      onReverify={onReverifyDesktopChecksum}
                      isReverifying={Boolean(
                        desktopTask && reverifyingTaskIds?.has(desktopTask.id),
                      )}
                    />
                  </div>
                </TableCell>
                <TableCell className="text-right text-label-sm text-tertiary tabular-nums">
                  {formatFileSize(link.size)}
                </TableCell>
                <TableCell className="text-right">
                  <DesktopAssetDownloadControl
                    task={desktopTask}
                    isPreparing={isPreparing}
                    compact
                    onCancelPreparing={() => onCancelPreparingDesktopDownload?.(key)}
                    onSkipChecksum={() => onSkipChecksumDesktopDownload?.(link)}
                    onCancel={onCancelDesktopDownload}
                    onRetry={onRetryDesktopDownload}
                    onReveal={onRevealDesktopDownload}
                    onRedownload={() => onDownload(link)}
                    idleSlot={
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-control-sm rounded-sm px-2 text-label-sm"
                        disabled={isPreparing || isSending || isSent}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDownload(link);
                        }}
                      >
                        {isSending ? (
                          <LoaderCircle className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
                        ) : isSent ? (
                          <CircleCheck
                            className="mr-1 size-3.5 text-status-green"
                            aria-hidden="true"
                          />
                        ) : (
                          <Download className="mr-1 size-3.5" aria-hidden="true" />
                        )}
                        {isSent
                          ? t('repositoryReleaseSheet.sent')
                          : t('repositoryReleaseSheet.download')}
                      </Button>
                    }
                  />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <Pagination
        page={currentPage}
        totalPages={totalPages}
        onPageChange={onAssetPageChange}
        label={t('repositoryReleaseSheet.v1-asset-pagination', { v1: release.tag_name })}
      />
    </>
  );
};

const ReleaseContent: React.FC<{
  release: Release;
  assetPage: number;
  onAssetPageChange: (page: number) => void;
  downloadStates: Record<string, 'idle' | 'sending' | 'sent'>;
  onDownload: (link: ReleaseDownloadLink) => void;
  desktopTasksByKey?: Map<string, DesktopDownloadTask>;
  preparingKeys?: ReadonlySet<string>;
  onCancelDesktopDownload?: (taskId: string) => void;
  onCancelPreparingDesktopDownload?: (key: string) => void;
  onSkipChecksumDesktopDownload?: (link: ReleaseDownloadLink) => void;
  onReverifyDesktopChecksum?: (taskId: string) => void;
  reverifyingTaskIds?: ReadonlySet<string>;
  onRetryDesktopDownload?: (taskId: string) => void;
  onRevealDesktopDownload?: (taskId: string) => void;
  summary: ReleaseArtifactSummaryState | undefined;
  onGenerateSummary: () => void;
  onRegenerateSummary: () => void;
  language: AppLanguage;
  repository: Repository;
}> = ({
  release,
  assetPage,
  onAssetPageChange,
  downloadStates,
  onDownload,
  desktopTasksByKey,
  preparingKeys,
  onCancelDesktopDownload,
  onCancelPreparingDesktopDownload,
  onSkipChecksumDesktopDownload,
  onReverifyDesktopChecksum,
  reverifyingTaskIds,
  onRetryDesktopDownload,
  onRevealDesktopDownload,
  summary,
  onGenerateSummary,
  onRegenerateSummary,
  language,
  repository,
}) => {
  const t = useT('releases');
  const [activeTab, setActiveTab] = useState('assets');
  const hasBody = Boolean(release.body?.trim());

  const handleTabChange = (value: string) => {
    setActiveTab(value);
    if (value === 'summary' && hasBody) onGenerateSummary();
  };

  return (
    <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
      <TabsList className="grid w-full grid-cols-3">
        <TabsTrigger value="assets">{t('repositoryReleaseSheet.assets')}</TabsTrigger>
        <TabsTrigger value="notes">{t('repositoryReleaseSheet.notes')}</TabsTrigger>
        <TabsTrigger value="summary">{t('repositoryReleaseSheet.summary')}</TabsTrigger>
      </TabsList>
      <TabsContent value="assets" className="mt-3">
        <ReleasePluginRecommendations
          release={release}
          repository={repository}
          language={language}
        />
        <InstallableAssetRecommendation
          release={release}
          downloadStates={downloadStates}
          onDownload={onDownload}
          desktopTasksByKey={desktopTasksByKey}
          preparingKeys={preparingKeys}
          onCancelDesktopDownload={onCancelDesktopDownload}
          onCancelPreparingDesktopDownload={onCancelPreparingDesktopDownload}
          onSkipChecksumDesktopDownload={onSkipChecksumDesktopDownload}
          onReverifyDesktopChecksum={onReverifyDesktopChecksum}
          reverifyingTaskIds={reverifyingTaskIds}
          onRetryDesktopDownload={onRetryDesktopDownload}
          onRevealDesktopDownload={onRevealDesktopDownload}
        />
        <ReleaseAssetsTable
          release={release}
          assetPage={assetPage}
          onAssetPageChange={onAssetPageChange}
          downloadStates={downloadStates}
          onDownload={onDownload}
          desktopTasksByKey={desktopTasksByKey}
          preparingKeys={preparingKeys}
          onCancelDesktopDownload={onCancelDesktopDownload}
          onCancelPreparingDesktopDownload={onCancelPreparingDesktopDownload}
          onSkipChecksumDesktopDownload={onSkipChecksumDesktopDownload}
          onReverifyDesktopChecksum={onReverifyDesktopChecksum}
          reverifyingTaskIds={reverifyingTaskIds}
          onRetryDesktopDownload={onRetryDesktopDownload}
          onRevealDesktopDownload={onRevealDesktopDownload}
          language={language}
        />
      </TabsContent>
      <TabsContent value="notes" className="mt-3">
        {hasBody ? (
          <div className="rounded-md bg-sunken px-3 py-3 shadow-elev-0">
            <MarkdownRenderer
              content={release.body || ''}
              shouldRender
              fontSize="small"
              baseUrl={repository.html_url}
            />
          </div>
        ) : (
          <p className="py-5 text-center text-label-sm text-tertiary">
            {t('repositoryReleaseSheet.this-release-has-no-release-notes')}
          </p>
        )}
      </TabsContent>
      <TabsContent value="summary" className="mt-3">
        {!hasBody ? (
          <p className="py-5 text-center text-label-sm text-tertiary">
            {t('repositoryReleaseSheet.this-release-has-no-notes-to-summarize')}
          </p>
        ) : summary?.status === 'loading' ? (
          <div className="flex items-center justify-center gap-2 py-6 text-label-sm text-secondary">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            {t('repositoryReleaseSheet.generating-summary')}
          </div>
        ) : summary?.status === 'done' && summary.content ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                {summary.fromCache && (
                  <Badge
                    variant="secondary"
                    className="h-5 border-0 px-1.5 text-caption font-normal text-tertiary"
                    title={
                      summary.cachedAt
                        ? t('repositoryReleaseSheet.summary-cached-at', {
                            time: formatDistanceToNow(new Date(summary.cachedAt), {
                              addSuffix: true,
                              locale: getDateFnsLocale(language),
                            }),
                          })
                        : undefined
                    }
                  >
                    {t('repositoryReleaseSheet.summary-cached')}
                  </Badge>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onRegenerateSummary}
                className="h-6 px-2 text-label-sm text-secondary hover:text-foreground shrink-0"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                <span>{t('repositoryReleaseSheet.regenerate-summary')}</span>
              </Button>
            </div>
            <div className="rounded-md bg-sunken px-3 py-3 shadow-elev-0">
              <MarkdownRenderer
                content={summary.content}
                shouldRender
                breaks
                fontSize="small"
                baseUrl={repository.html_url}
              />
            </div>
          </div>
        ) : summary?.status === 'error' ? (
          <ReleaseSummaryErrorState
            error={summary.error}
            errorInfo={summary.errorInfo}
            onRetry={onGenerateSummary}
          />
        ) : (
          <div className="flex flex-col items-center gap-3 py-5 text-center">
            <p className="text-label-sm text-secondary">
              {t('repositoryReleaseSheet.this-tab-uses-the-current-ai-configuration-to-ge')}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={onGenerateSummary}>
              <Sparkles className="mr-1.5 size-3.5" aria-hidden="true" />
              {t('repositoryReleaseSheet.generate-summary')}
            </Button>
          </div>
        )}
      </TabsContent>
    </Tabs>
  );
};

export const RepositoryReleaseSheet: React.FC<RepositoryReleaseSheetProps> = ({
  isOpen,
  onClose,
  onCloseAutoFocus,
  repository,
  initialTab = 'overview',
  onAdoptionStatusChange,
}) => {
  const language = useAppStore((state) => state.language);
  const {
    releases,
    isLoading,
    error,
    summaries,
    rangeSummaries,
    downloadStates,
    desktopDownloads,
    loadReleases,
    downloadAsset,
    skipChecksumDownload,
    reverifyDesktopChecksum,
    generateSummary,
    generateRangeSummary,
    aggregateRange,
    cancelPendingRequests,
  } = useRepositoryReleaseSheet(repository);
  const [viewMode, setViewMode] = useState<'list' | 'compare'>('list');
  const [fromTag, setFromTag] = useState<string>('');
  const [toTag, setToTag] = useState<string>('');
  const [expandedCompareIds, setExpandedCompareIds] = useState<string[]>([]);
  const [releasePage, setReleasePage] = useState(1);
  const [assetPages, setAssetPages] = useState<Record<number, number>>({});
  const [expandedReleaseIds, setExpandedReleaseIds] = useState<string[]>([]);
  const t = useT('releases');

  const totalReleasePages = Math.max(1, Math.ceil(releases.length / RELEASES_PER_PAGE));
  const currentReleasePage = Math.min(releasePage, totalReleasePages);
  const visibleReleases = releases.slice(
    (currentReleasePage - 1) * RELEASES_PER_PAGE,
    currentReleasePage * RELEASES_PER_PAGE,
  );

  // 初始化跨版本对比默认区间（较旧版本 -> 最新版本）
  useEffect(() => {
    if (releases.length === 0) {
      setFromTag('');
      setToTag('');
      return;
    }
    const defaultTo = releases[0].tag_name;
    const defaultFrom = releases[Math.min(3, releases.length - 1)].tag_name;
    const normalizedDefaults =
      typeof aggregateRange === 'function' ? aggregateRange(defaultFrom, defaultTo) : null;
    const normalizedFrom = normalizedDefaults?.fromRelease.tag_name ?? defaultFrom;
    const normalizedTo = normalizedDefaults?.toRelease.tag_name ?? defaultTo;
    setToTag((prev) => (prev && releases.some((r) => r.tag_name === prev) ? prev : normalizedTo));
    setFromTag((prev) =>
      prev && releases.some((r) => r.tag_name === prev) ? prev : normalizedFrom,
    );
  }, [aggregateRange, releases]);

  const aggregatedRange = useMemo(() => {
    if (!fromTag || !toTag || typeof aggregateRange !== 'function') return null;
    return aggregateRange(fromTag, toTag);
  }, [aggregateRange, fromTag, toTag]);
  const updateTagRange = (nextFrom: string, nextTo: string) => {
    const normalized = aggregateRange(nextFrom, nextTo);
    if (normalized) {
      setFromTag(normalized.fromRelease.tag_name);
      setToTag(normalized.toRelease.tag_name);
      return;
    }
    setFromTag(nextFrom);
    setToTag(nextTo);
  };

  useEffect(() => {
    if (aggregatedRange && aggregatedRange.releasesDesc.length > 0) {
      setExpandedCompareIds([String(aggregatedRange.releasesDesc[0].id)]);
    } else {
      setExpandedCompareIds([]);
    }
  }, [aggregatedRange]);

  const targetCompareAssets = useMemo(() => {
    if (!aggregatedRange) return [];
    return buildReleaseDownloadLinks(aggregatedRange.toRelease).filter((l) => !l.isSourceCode);
  }, [aggregatedRange]);

  const activeRangeSummaryKey = aggregatedRange
    ? computeReleaseRangeSummaryKey(
        repository.full_name,
        aggregatedRange.fromRelease.tag_name,
        aggregatedRange.toRelease.tag_name,
      )
    : null;
  const activeRangeSummary = activeRangeSummaryKey
    ? rangeSummaries[activeRangeSummaryKey]
    : undefined;

  const resetPagination = () => {
    setReleasePage(1);
    setAssetPages({});
    setExpandedReleaseIds([]);
    setViewMode('list');
  };

  const refresh = () => {
    resetPagination();
    void loadReleases();
  };

  useEffect(() => {
    if (isOpen) refresh();
    return () => cancelPendingRequests();
    // The request should be started only when the Sheet opens or its repository changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, repository.id, repository.full_name]);

  const tabResetKey = `${isOpen ? '1' : '0'}:${repository.id}:${initialTab}`;
  const [tabState, setTabState] = useState<{ key: string; tab: RepositorySheetTab }>({
    key: tabResetKey,
    tab: initialTab,
  });
  if (tabState.key !== tabResetKey) {
    setTabState({ key: tabResetKey, tab: initialTab });
  }
  const activeSheetTab = tabState.key === tabResetKey ? tabState.tab : initialTab;
  const setActiveSheetTab = (nextTab: RepositorySheetTab) => {
    setTabState({ key: tabResetKey, tab: nextTab });
  };

  const {
    enrichment: healthEnrichment,
    licenseChange,
    isLoading: isHealthEnrichmentLoading,
    errorDetail: healthEnrichmentError,
    refresh: refreshHealthEnrichment,
  } = useRepositoryHealthEnrichment(repository, isOpen && activeSheetTab === 'overview');

  const handleOpenSettingsFromHealthPanel = () => {
    onClose();
    navigateToSettingsTab('general');
  };

  const versionEvolution = useMemo(
    () => deriveVersionEvolutionSinceStar(repository, isLoading || error ? undefined : releases),
    [error, isLoading, releases, repository],
  );

  useEffect(() => {
    if (releasePage !== currentReleasePage) setReleasePage(currentReleasePage);
  }, [currentReleasePage, releasePage]);

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('repositoryReleaseSheet.close-release-sheet')}
        onPointerDownOutside={(event) => {
          // Keep the overlay mounted through the current click sequence. Closing
          // immediately can retarget the browser click to the card beneath it.
          event.preventDefault();
          window.setTimeout(onClose, 0);
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseAutoFocus?.();
        }}
      >
        <SheetHeader className="min-w-0">
          <SheetTitle>{t('repositoryReleaseSheet.repository-releases')}</SheetTitle>
          <SheetDescription className="truncate" title={repository.full_name}>
            {repository.full_name}
          </SheetDescription>
        </SheetHeader>
        <Tabs
          value={activeSheetTab}
          onValueChange={(value) => setActiveSheetTab(value as RepositorySheetTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList
            aria-label={t('repositoryReleaseSheet.drawer-tabs-aria')}
            className="grid w-full shrink-0 grid-cols-2"
            data-testid="repository-sheet-tabs"
          >
            <TabsTrigger
              value="overview"
              data-testid="repository-sheet-tab-overview"
              className="min-w-0 whitespace-nowrap"
            >
              <Activity className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{t('repositoryReleaseSheet.tab-overview')}</span>
            </TabsTrigger>
            <TabsTrigger
              value="releases"
              data-testid="repository-sheet-tab-releases"
              className="min-w-0 whitespace-nowrap"
            >
              <PackageOpen className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{t('repositoryReleaseSheet.tab-releases')}</span>
              {!isLoading && !error && releases.length > 0 && (
                <span className="shrink-0 rounded-full bg-fill-hover px-1.5 py-0.2 text-[10px] tabular-nums text-tertiary">
                  {releases.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="overview"
            data-testid="repository-sheet-overview-panel"
            className="-mx-5 mt-3 min-h-0 flex-1 overflow-y-auto px-5 pb-2"
          >
            <RepositoryHealthPanel
              repository={repository}
              // 拉取中/拉取失败时不把「本地没有 Release」当成事实——那样会把网络故障
              // 误报成「该仓库没有 Release」。此时相关事实显示为「未知」。
              releases={isLoading || error ? undefined : releases}
              language={language}
              enrichment={healthEnrichment}
              isEnrichmentLoading={isHealthEnrichmentLoading}
              enrichmentError={healthEnrichmentError}
              onRefreshEnrichment={refreshHealthEnrichment}
              onOpenSettings={handleOpenSettingsFromHealthPanel}
              licenseChange={licenseChange}
              versionEvolution={versionEvolution}
              onAdoptionStatusChange={onAdoptionStatusChange}
            />
          </TabsContent>

          <TabsContent
            value="releases"
            data-testid="repository-sheet-releases-panel"
            className="mt-3 flex min-h-0 flex-1 flex-col gap-3 data-[state=inactive]:hidden"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle pb-3">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={refresh}
                  disabled={isLoading}
                  className="h-control rounded-md"
                >
                  <RefreshCw
                    className={`mr-1.5 size-3.5 ${isLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {t('repositoryReleaseSheet.refresh')}
                </Button>
                <Button
                  asChild
                  type="button"
                  variant="ghost"
                  size="md"
                  className="h-control rounded-md text-secondary hover:text-foreground"
                >
                  <a
                    href={`${repository.html_url}/releases`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalLink className="mr-1.5 size-3.5" aria-hidden="true" />
                    GitHub
                  </a>
                </Button>
              </div>
              {releases.length >= 2 && (
                <div
                  className="inline-flex items-center rounded-md border border-default bg-sunken p-0.5"
                  role="group"
                  aria-label={t('repositoryReleaseSheet.view-mode-switch')}
                >
                  <button
                    type="button"
                    aria-pressed={viewMode === 'list'}
                    data-testid="release-sheet-mode-list"
                    onClick={() => setViewMode('list')}
                    className={`rounded-sm px-2.5 py-1 text-label-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      viewMode === 'list'
                        ? 'bg-raised font-medium text-foreground shadow-elev-0'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    {t('repositoryReleaseSheet.mode-list')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === 'compare'}
                    data-testid="release-sheet-mode-compare"
                    onClick={() => setViewMode('compare')}
                    className={`rounded-sm px-2.5 py-1 text-label-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      viewMode === 'compare'
                        ? 'bg-raised font-medium text-foreground shadow-elev-0'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    {t('repositoryReleaseSheet.mode-compare')}
                  </button>
                </div>
              )}
            </div>
            <div className="-mx-5 min-h-0 flex-1 overflow-y-auto px-5" data-testid="release-list">
              {isLoading ? (
                <TimelineCardSkeletonList
                  compact
                  label={t('repositoryReleaseSheet.loading-latest-releases')}
                  className="py-1"
                />
              ) : error ? (
                <div className="flex h-40 flex-col items-center justify-center gap-3 text-center">
                  <p className="max-w-sm text-label text-destructive">{error}</p>
                  <Button type="button" variant="outline" size="md" onClick={refresh}>
                    {t('repositoryReleaseSheet.retry')}
                  </Button>
                </div>
              ) : releases.length === 0 ? (
                <div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-secondary">
                  <PackageOpen className="size-8 stroke-[1.5] text-tertiary" aria-hidden="true" />
                  <p className="text-label">
                    {t('repositoryReleaseSheet.this-repository-has-no-releases')}
                  </p>
                </div>
              ) : viewMode === 'compare' && aggregatedRange ? (
                <div className="space-y-4 py-1" data-testid="release-compare-panel">
                  {/* Inline Version Range Selector Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-default bg-raised px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex items-center gap-1.5">
                        <label
                          className="shrink-0 text-label-sm text-secondary"
                          htmlFor="compare-from-tag"
                        >
                          {t('repositoryReleaseSheet.compare-from')}
                        </label>
                        <Select
                          value={fromTag}
                          onValueChange={(value) => updateTagRange(value, toTag)}
                        >
                          <SelectTrigger
                            id="compare-from-tag"
                            data-testid="compare-from-select"
                            aria-label={t('repositoryReleaseSheet.compare-from')}
                            className="h-7 w-auto max-w-[11rem] gap-1.5 bg-sunken px-2 font-mono text-label-sm"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {releases.map((rel) => (
                              <SelectItem
                                key={`from-${rel.id}`}
                                value={rel.tag_name}
                                className="font-mono text-label-sm"
                              >
                                {rel.tag_name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <ArrowRight className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                      <div className="inline-flex items-center gap-1.5">
                        <label
                          className="shrink-0 text-label-sm text-secondary"
                          htmlFor="compare-to-tag"
                        >
                          {t('repositoryReleaseSheet.compare-to')}
                        </label>
                        <Select
                          value={toTag}
                          onValueChange={(value) => updateTagRange(fromTag, value)}
                        >
                          <SelectTrigger
                            id="compare-to-tag"
                            data-testid="compare-to-select"
                            aria-label={t('repositoryReleaseSheet.compare-to')}
                            className="h-7 w-auto max-w-[11rem] gap-1.5 bg-sunken px-2 font-mono text-label-sm"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {releases.map((rel) => (
                              <SelectItem
                                key={`to-${rel.id}`}
                                value={rel.tag_name}
                                className="font-mono text-label-sm"
                              >
                                {rel.tag_name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <span
                      className="text-caption text-tertiary tabular-nums"
                      data-testid="compare-span-count"
                    >
                      {t('repositoryReleaseSheet.compare-version-span', {
                        count: aggregatedRange.versionCount,
                      })}
                    </span>
                  </div>

                  {/* Breaking Changes Callout */}
                  {aggregatedRange.breakingChanges.length > 0 && (
                    <div
                      className="rounded-lg border border-warning/40 bg-warning-tint px-3.5 py-3"
                      data-testid="compare-breaking-changes"
                    >
                      <div className="mb-1.5 flex items-center gap-1.5 text-warning">
                        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                        <h3 className="text-label font-semibold">
                          {t('repositoryReleaseSheet.compare-breaking-title', {
                            count: aggregatedRange.breakingChanges.length,
                          })}
                        </h3>
                      </div>
                      <ul className="space-y-1 pl-1 text-label-sm text-foreground">
                        {aggregatedRange.breakingChanges.map((item, idx) => (
                          <li key={`${item.releaseId}-${idx}`} className="flex items-start gap-1.5">
                            <span className="shrink-0 font-mono text-caption text-warning">
                              {item.tagName}
                            </span>
                            <span className="min-w-0 wrap-break-word">{item.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* AI Upgrade Briefing Card */}
                  <div
                    className="overflow-hidden rounded-lg border border-default bg-raised"
                    data-testid="compare-ai-briefing"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-subtle bg-sunken/50 px-3.5 py-2">
                      <div className="flex items-center gap-1.5">
                        <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                        <span className="text-label font-semibold text-foreground">
                          {t('repositoryReleaseSheet.compare-ai-title')}
                        </span>
                        {activeRangeSummary?.fromCache && (
                          <Badge
                            variant="secondary"
                            className="h-5 border-0 px-1.5 text-caption font-normal text-tertiary"
                          >
                            {t('repositoryReleaseSheet.summary-cached')}
                          </Badge>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={activeRangeSummary?.status === 'loading'}
                        data-testid="compare-ai-generate-btn"
                        onClick={() =>
                          void generateRangeSummary(
                            {
                              repoFullName: repository.full_name,
                              fromTag: aggregatedRange.fromRelease.tag_name,
                              toTag: aggregatedRange.toRelease.tag_name,
                              versionCount: aggregatedRange.versionCount,
                              combinedChangelog: aggregatedRange.combinedChangelogMarkdown,
                              breakingChanges: aggregatedRange.breakingChanges.map(
                                (b) => `[${b.tagName}] ${b.text}`,
                              ),
                            },
                            { force: activeRangeSummary?.status === 'done' },
                          )
                        }
                        className="h-7 px-2.5 text-label-sm"
                      >
                        {activeRangeSummary?.status === 'loading' ? (
                          <LoaderCircle className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="mr-1 size-3.5" aria-hidden="true" />
                        )}
                        {activeRangeSummary?.status === 'done'
                          ? t('repositoryReleaseSheet.regenerate-summary')
                          : t('repositoryReleaseSheet.compare-ai-generate')}
                      </Button>
                    </div>
                    <div className="px-3.5 py-3">
                      {activeRangeSummary?.status === 'loading' ? (
                        <div className="flex items-center gap-2 py-2 text-label-sm text-secondary">
                          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                          <span>{t('repositoryReleaseSheet.generating-summary')}</span>
                        </div>
                      ) : activeRangeSummary?.status === 'done' && activeRangeSummary.content ? (
                        <MarkdownRenderer
                          content={activeRangeSummary.content}
                          shouldRender
                          breaks
                          fontSize="small"
                          baseUrl={repository.html_url}
                        />
                      ) : activeRangeSummary?.status === 'error' ? (
                        <ReleaseSummaryErrorState
                          error={activeRangeSummary.error}
                          errorInfo={activeRangeSummary.errorInfo}
                          onRetry={() =>
                            void generateRangeSummary({
                              repoFullName: repository.full_name,
                              fromTag: aggregatedRange.fromRelease.tag_name,
                              toTag: aggregatedRange.toRelease.tag_name,
                              versionCount: aggregatedRange.versionCount,
                              combinedChangelog: aggregatedRange.combinedChangelogMarkdown,
                              breakingChanges: aggregatedRange.breakingChanges.map(
                                (b) => `[${b.tagName}] ${b.text}`,
                              ),
                            })
                          }
                        />
                      ) : (
                        <p className="text-label-sm text-secondary">
                          {t('repositoryReleaseSheet.compare-ai-idle-hint', {
                            from: aggregatedRange.fromRelease.tag_name,
                            to: aggregatedRange.toRelease.tag_name,
                          })}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Target Version Assets & Verification */}
                  {targetCompareAssets.length > 0 && (
                    <div
                      className="overflow-hidden rounded-lg border border-default bg-raised"
                      data-testid="compare-target-assets"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-subtle bg-sunken/50 px-3.5 py-2">
                        <span className="text-label font-semibold text-foreground">
                          {t('repositoryReleaseSheet.compare-target-assets', {
                            tag: aggregatedRange.toRelease.tag_name,
                          })}
                        </span>
                        <span className="text-caption text-tertiary tabular-nums">
                          {t('repositoryReleaseSheet.compare-assets-count', {
                            count: targetCompareAssets.length,
                          })}
                        </span>
                      </div>
                      <div className="divide-y divide-subtle">
                        {targetCompareAssets.map((link) => {
                          const key = computeRpcDownloadKey(link);
                          const desktopTask = desktopDownloads?.tasksByKey.get(key);
                          const isPreparing = desktopDownloads?.preparingKeys?.has(key) ?? false;
                          const downloadState = downloadStates[key] ?? 'idle';
                          const isSending = downloadState === 'sending';
                          const isSent = downloadState === 'sent';
                          const knownExpectedSha256 = getSyncExpectedSha256ForAsset(
                            aggregatedRange.toRelease,
                            { name: link.name, assetId: link.assetId, digest: link.digest },
                          );
                          return (
                            <div
                              key={link.id}
                              className="flex items-center justify-between gap-2 px-3.5 py-2.5 hover:bg-fill-hover/50"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="truncate font-mono text-label-sm text-foreground"
                                    title={link.name}
                                  >
                                    {link.name}
                                  </span>
                                  <span className="shrink-0 font-mono text-caption text-tertiary tabular-nums">
                                    {formatFileSize(link.size)}
                                  </span>
                                </div>
                                <DesktopAssetChecksumBadge
                                  task={desktopTask}
                                  knownExpectedSha256={knownExpectedSha256}
                                  showUnverifiedWhenIdle
                                  onReverify={(taskId) => void reverifyDesktopChecksum(taskId)}
                                  isReverifying={Boolean(
                                    desktopTask &&
                                    desktopDownloads?.reverifyingTaskIds?.has(desktopTask.id),
                                  )}
                                />
                              </div>
                              <DesktopAssetDownloadControl
                                task={desktopTask}
                                isPreparing={isPreparing}
                                compact
                                onCancelPreparing={() => desktopDownloads?.cancelPreparing(key)}
                                onSkipChecksum={() =>
                                  void skipChecksumDownload(link, aggregatedRange.toRelease)
                                }
                                onCancel={(taskId) => void desktopDownloads?.cancelDownload(taskId)}
                                onRetry={(taskId) => void desktopDownloads?.retryDownload(taskId)}
                                onReveal={(taskId) => void desktopDownloads?.revealInFolder(taskId)}
                                onRedownload={() =>
                                  void downloadAsset(link, aggregatedRange.toRelease)
                                }
                                idleSlot={
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-control-sm shrink-0 rounded-sm px-2.5 text-label-sm"
                                    disabled={isSending || isSent}
                                    onClick={() =>
                                      void downloadAsset(link, aggregatedRange.toRelease)
                                    }
                                  >
                                    {isSending ? (
                                      <LoaderCircle
                                        className="mr-1 size-3.5 animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : isSent ? (
                                      <CircleCheck
                                        className="mr-1 size-3.5 text-status-green"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Download className="mr-1 size-3.5" aria-hidden="true" />
                                    )}
                                    {isSent
                                      ? t('repositoryReleaseSheet.sent')
                                      : t('repositoryReleaseSheet.download')}
                                  </Button>
                                }
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Collapsible Intermediate Versions List */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between px-0.5">
                      <span className="text-label font-semibold text-foreground">
                        {t('repositoryReleaseSheet.compare-intermediate-versions')}
                      </span>
                      <span className="text-caption text-tertiary">
                        {t('repositoryReleaseSheet.compare-newest-first')}
                      </span>
                    </div>
                    <Accordion
                      type="multiple"
                      value={expandedCompareIds}
                      onValueChange={setExpandedCompareIds}
                      className="mx-0 overflow-hidden rounded-lg border border-default bg-raised px-3"
                    >
                      {aggregatedRange.releasesDesc.map((rel) => {
                        const hasBreaking = aggregatedRange.breakingChanges.some(
                          (item) => item.releaseId === rel.id,
                        );
                        return (
                          <AccordionItem key={`compare-${rel.id}`} value={String(rel.id)}>
                            <AccordionTrigger className="min-w-0">
                              <span className="flex min-w-0 flex-1 items-center gap-2">
                                <span
                                  className={`shrink-0 rounded-xs px-1.5 py-0.5 font-mono text-caption font-medium ${
                                    rel.id === aggregatedRange.toRelease.id
                                      ? 'bg-success-tint text-success'
                                      : hasBreaking
                                        ? 'bg-warning-tint text-warning'
                                        : 'bg-sunken text-secondary'
                                  }`}
                                >
                                  {rel.tag_name}
                                </span>
                                {rel.name && rel.name !== rel.tag_name && (
                                  <span className="truncate text-label-sm font-normal text-foreground">
                                    {rel.name}
                                  </span>
                                )}
                              </span>
                              <span className="mr-1 shrink-0 text-caption font-normal text-tertiary tabular-nums">
                                {formatDate(new Date(rel.published_at), language, {
                                  dateStyle: 'medium',
                                })}
                              </span>
                            </AccordionTrigger>
                            <AccordionContent>
                              {rel.body?.trim() ? (
                                <div className="rounded-md bg-sunken px-3 py-2.5">
                                  <MarkdownRenderer
                                    content={rel.body}
                                    shouldRender
                                    fontSize="small"
                                    baseUrl={repository.html_url}
                                  />
                                </div>
                              ) : (
                                <p className="py-3 text-center text-label-sm text-tertiary">
                                  {t('repositoryReleaseSheet.this-release-has-no-release-notes')}
                                </p>
                              )}
                            </AccordionContent>
                          </AccordionItem>
                        );
                      })}
                    </Accordion>
                  </div>
                </div>
              ) : (
                <>
                  <p className="mb-2 text-label-sm text-tertiary tabular-nums">
                    {t('repositoryReleaseSheet.v1-live-releases-loaded', { v1: releases.length })}
                  </p>
                  <Accordion
                    type="multiple"
                    value={expandedReleaseIds}
                    onValueChange={setExpandedReleaseIds}
                    className="mx-0 overflow-hidden rounded-lg border border-default bg-raised px-3"
                  >
                    {visibleReleases.map((release) => (
                      <AccordionItem key={release.id} value={String(release.id)}>
                        <AccordionTrigger className="min-w-0">
                          <span className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="truncate text-label font-semibold text-foreground">
                              {release.tag_name}
                            </span>
                            {release.name && release.name !== release.tag_name && (
                              <span className="truncate text-label-sm font-normal text-secondary">
                                {release.name}
                              </span>
                            )}
                          </span>
                          <span className="mr-1 flex shrink-0 items-center gap-1 text-label-sm font-normal text-tertiary tabular-nums">
                            <Calendar className="size-3.5" aria-hidden="true" />
                            {formatDistanceToNow(new Date(release.published_at), {
                              addSuffix: true,
                              locale: getDateFnsLocale(language),
                            })}
                          </span>
                        </AccordionTrigger>
                        <AccordionContent>
                          <ReleaseContent
                            release={release}
                            assetPage={assetPages[release.id] ?? 1}
                            onAssetPageChange={(page) =>
                              setAssetPages((previous) => ({ ...previous, [release.id]: page }))
                            }
                            downloadStates={downloadStates}
                            onDownload={(link) => void downloadAsset(link)}
                            desktopTasksByKey={desktopDownloads?.tasksByKey}
                            preparingKeys={desktopDownloads?.preparingKeys}
                            onCancelDesktopDownload={(taskId) =>
                              void desktopDownloads?.cancelDownload(taskId)
                            }
                            onCancelPreparingDesktopDownload={(key) =>
                              desktopDownloads?.cancelPreparing(key)
                            }
                            onSkipChecksumDesktopDownload={(link) =>
                              void skipChecksumDownload(link, release)
                            }
                            onReverifyDesktopChecksum={(taskId) =>
                              void reverifyDesktopChecksum(taskId)
                            }
                            reverifyingTaskIds={desktopDownloads?.reverifyingTaskIds}
                            onRetryDesktopDownload={(taskId) =>
                              void desktopDownloads?.retryDownload(taskId)
                            }
                            onRevealDesktopDownload={(taskId) =>
                              void desktopDownloads?.revealInFolder(taskId)
                            }
                            summary={summaries[release.id]}
                            onGenerateSummary={() => void generateSummary(release)}
                            onRegenerateSummary={() =>
                              void generateSummary(release, { force: true })
                            }
                            language={language}
                            repository={repository}
                          />
                        </AccordionContent>
                      </AccordionItem>
                    ))}
                  </Accordion>
                  <Pagination
                    page={currentReleasePage}
                    totalPages={totalReleasePages}
                    onPageChange={(page) => {
                      setReleasePage(page);
                      setExpandedReleaseIds([]);
                    }}
                    label={t('repositoryReleaseSheet.release-pagination')}
                  />
                </>
              )}
            </div>
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
};
