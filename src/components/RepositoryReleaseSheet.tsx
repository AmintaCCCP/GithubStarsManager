import { useT } from '../i18n/useT';
import { getDateFnsLocale } from '../i18n/format';
import type { AppLanguage } from '../i18n/languages';
import React, { useEffect, useMemo, useState } from 'react';
import {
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
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import type { Release, Repository } from '../types';
import MarkdownRenderer from './MarkdownRenderer';
import AssetLeadingIcon from './AssetLeadingIcon';
import { useAppStore } from '../store/useAppStore';
import { useRepositoryReleaseSheet } from '../features/repositories/hooks/useRepositoryReleaseSheet';
import {
  computeRpcDownloadKey,
  type DesktopDownloadTask,
  type ReleaseArtifactSummaryState,
} from '../hooks/useReleaseArtifactActions';
import { ReleaseSummaryErrorState } from './ReleaseSummaryErrorState';
import { buildReleaseDownloadLinks, type ReleaseDownloadLink } from '../utils/releaseDownloadLinks';
import { formatFileSize } from '../utils/formatBytes';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ui/accordion';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { TimelineCardSkeletonList } from './ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { ReleasePluginRecommendations } from './ReleasePluginRecommendations';
import { RepositoryHealthPanel } from './RepositoryHealthPanel';
import { InstallableAssetRecommendation } from './InstallableAssetRecommendation';

const RELEASES_PER_PAGE = 10;
const ASSETS_PER_PAGE = 8;

interface RepositoryReleaseSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onCloseAutoFocus?: () => void;
  repository: Repository;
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
  onCancelDesktopDownload?: (taskId: string) => void;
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
  onCancelDesktopDownload,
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
            <TableHead className="w-24 text-right">{t('repositoryReleaseSheet.action')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {displayedLinks.map((link) => {
            const key = computeRpcDownloadKey(link);
            const downloadState = downloadStates[key] ?? 'idle';
            const desktopTask = desktopTasksByKey?.get(key);
            const isSending = downloadState === 'sending';
            const isSent = downloadState === 'sent';
            const progressPct =
              desktopTask && desktopTask.totalBytes > 0
                ? Math.min(
                    100,
                    Math.round((desktopTask.receivedBytes / desktopTask.totalBytes) * 100),
                  )
                : null;
            const isRowInteractive =
              desktopTask?.status === 'completed'
                ? Boolean(onRevealDesktopDownload)
                : desktopTask?.status === 'failed'
                  ? Boolean(onRetryDesktopDownload)
                  : desktopTask?.status !== 'downloading' && !isSending && !isSent;
            const handleRowClick = (e: React.MouseEvent<HTMLTableRowElement>) => {
              if (e.target instanceof Element && e.target.closest('button, a')) return;
              if (desktopTask?.status === 'downloading') return;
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
                </TableCell>
                <TableCell className="text-right text-label-sm text-tertiary tabular-nums">
                  {formatFileSize(link.size)}
                </TableCell>
                <TableCell className="text-right">
                  {desktopTask?.status === 'downloading' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-control-sm rounded-sm px-2 text-label-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onCancelDesktopDownload?.(desktopTask.id);
                      }}
                    >
                      <LoaderCircle className="mr-1 size-3.5 animate-spin" aria-hidden="true" />
                      {progressPct !== null
                        ? `${progressPct}%`
                        : t('releases:desktopDownloads.cancel')}
                    </Button>
                  ) : desktopTask?.status === 'completed' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-control-sm rounded-sm px-2 text-label-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRevealDesktopDownload?.(desktopTask.id);
                      }}
                    >
                      <CircleCheck className="mr-1 size-3.5 text-status-green" aria-hidden="true" />
                      {t('releases:desktopDownloads.reveal-in-folder')}
                    </Button>
                  ) : desktopTask?.status === 'failed' ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-control-sm rounded-sm px-2 text-label-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRetryDesktopDownload?.(desktopTask.id);
                      }}
                    >
                      <RefreshCw className="mr-1 size-3.5" aria-hidden="true" />
                      {t('releases:desktopDownloads.retry')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-control-sm rounded-sm px-2 text-label-sm"
                      disabled={isSending || isSent}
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
                  )}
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
  onCancelDesktopDownload?: (taskId: string) => void;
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
  onCancelDesktopDownload,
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
          onCancelDesktopDownload={onCancelDesktopDownload}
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
          onCancelDesktopDownload={onCancelDesktopDownload}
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
}) => {
  const language = useAppStore((state) => state.language);
  const {
    releases,
    isLoading,
    error,
    summaries,
    downloadStates,
    desktopDownloads,
    loadReleases,
    downloadAsset,
    generateSummary,
    cancelPendingRequests,
  } = useRepositoryReleaseSheet(repository);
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

  const resetPagination = () => {
    setReleasePage(1);
    setAssetPages({});
    setExpandedReleaseIds([]);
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
        <SheetHeader>
          <SheetTitle>{t('repositoryReleaseSheet.repository-releases')}</SheetTitle>
          <SheetDescription className="truncate" title={repository.full_name}>
            {repository.full_name}
          </SheetDescription>
        </SheetHeader>
        <div className="flex shrink-0 items-center gap-1.5 border-b border-subtle pb-3">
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
            <a href={`${repository.html_url}/releases`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="mr-1.5 size-3.5" aria-hidden="true" />
              GitHub
            </a>
          </Button>
        </div>
        <RepositoryHealthPanel
          repository={repository}
          // 拉取中/拉取失败时不把「本地没有 Release」当成事实——那样会把网络故障
          // 误报成「该仓库没有 Release」。此时相关事实显示为「未知」。
          releases={isLoading || error ? undefined : releases}
          language={language}
        />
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
                        onCancelDesktopDownload={(taskId) =>
                          void desktopDownloads?.cancelDownload(taskId)
                        }
                        onRetryDesktopDownload={(taskId) =>
                          void desktopDownloads?.retryDownload(taskId)
                        }
                        onRevealDesktopDownload={(taskId) =>
                          void desktopDownloads?.revealInFolder(taskId)
                        }
                        summary={summaries[release.id]}
                        onGenerateSummary={() => void generateSummary(release)}
                        onRegenerateSummary={() => void generateSummary(release, { force: true })}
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
      </SheetContent>
    </Sheet>
  );
};
