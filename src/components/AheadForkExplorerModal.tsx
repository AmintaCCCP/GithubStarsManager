import React, { useEffect, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import {
  AlertTriangle,
  Archive,
  ArrowUpDown,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitFork,
  Info,
  Link2,
  LoaderCircle,
  Pause,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Star,
  Tag,
  Terminal,
  Wrench,
  Boxes,
  X,
  Zap,
} from 'lucide-react';
import type { Repository } from '../types';
import { useT } from '../i18n/useT';
import { formatDate, getDateFnsLocale, parseValidDate } from '../i18n/format';
import { formatNumber } from '../utils/repositoryDisplay';
import { useAppStore } from '../store/useAppStore';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { useAheadForkExplorer } from '../features/repositories/hooks/useAheadForkExplorer';
import type {
  AheadForkItem,
  AheadForkSortBy,
  CommunityRelayReason,
} from '../features/repositories/application/aheadForkExplorer';

export interface AheadForkExplorerModalProps {
  isOpen: boolean;
  repository: Repository | null;
  onClose: () => void;
}

export const AheadForkExplorerModal: React.FC<AheadForkExplorerModalProps> = ({
  isOpen,
  repository,
  onClose,
}) => {
  const t = useT('repositories');
  const language = useAppStore((state) => state.language);
  const dateFnsLocale = getDateFnsLocale(language);

  const explorer = useAheadForkExplorer({ repository, isOpen });
  const [commitsExpanded, setCommitsExpanded] = useState(false);
  const [copiedUrlId, setCopiedUrlId] = useState<number | null>(null);
  const [copiedRemoteId, setCopiedRemoteId] = useState<number | null>(null);

  useEffect(() => {
    setCommitsExpanded(false);
  }, [explorer.selectedForkId]);

  useEffect(() => {
    if (copiedUrlId === null) return undefined;
    const timer = window.setTimeout(() => setCopiedUrlId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedUrlId]);

  useEffect(() => {
    if (copiedRemoteId === null) return undefined;
    const timer = window.setTimeout(() => setCopiedRemoteId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedRemoteId]);

  const formatRelativeTime = (iso: string | null | undefined): string => {
    const parsed = parseValidDate(iso);
    if (!parsed) return t('aheadForkExplorer.unknown-time');
    return formatDistanceToNow(parsed, { addSuffix: true, locale: dateFnsLocale });
  };

  const formatShortDate = (iso: string | null | undefined): string => {
    const parsed = parseValidDate(iso);
    if (!parsed) return t('aheadForkExplorer.unknown-date');
    return formatDate(parsed, language, { year: 'numeric', month: '2-digit', day: '2-digit' });
  };

  const formatResetTime = (resetAt: number | null | undefined): string | null => {
    const parsed = parseValidDate(resetAt);
    if (!parsed) return null;
    return formatDate(parsed, language, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const formatRelayReason = (reason: CommunityRelayReason): string => {
    switch (reason) {
      case 'base-archived':
        return t('aheadForkExplorer.relay-reason-base-archived');
      case 'base-stale':
        return t('aheadForkExplorer.relay-reason-base-stale');
      case 'fork-recently-active':
        return t('aheadForkExplorer.relay-reason-fork-active');
      case 'fork-meaningful-ahead':
        return t('aheadForkExplorer.relay-reason-fork-ahead');
      case 'fork-community-stars':
        return t('aheadForkExplorer.relay-reason-fork-stars');
    }
  };

  const renderBaselineSummary = (item: AheadForkItem): string | null => {
    if (!item.baseline) return null;
    const dateStr = item.baseline.date
      ? formatShortDate(item.baseline.date)
      : t('aheadForkExplorer.unknown-date');
    return t('aheadForkExplorer.baseline-inline', {
      date: dateStr,
      sha: item.baseline.shortSha,
      behind: item.baseline.behindBy,
    });
  };

  const handleCopyUrl = async (item: AheadForkItem) => {
    const ok = await explorer.copyForkUrl(item);
    if (ok) setCopiedUrlId(item.id);
  };

  const handleCopyRemote = async (item: AheadForkItem) => {
    const ok = await explorer.copyGitRemoteCommand(item);
    if (ok) setCopiedRemoteId(item.id);
  };

  const isScanning =
    explorer.scanStats.stage === 'loading-context' ||
    explorer.scanStats.stage === 'loading-forks' ||
    explorer.scanStats.stage === 'comparing';

  const modalTitle = explorer.baseRepo
    ? t('aheadForkExplorer.modal-title-with-repo', { repo: explorer.baseRepo.full_name })
    : t('aheadForkExplorer.modal-title');

  const isVsUpstream = explorer.isCurrentRepoFork && explorer.perspective === 'vs-upstream';
  const showSamplingControls = !isVsUpstream;
  const isSampledRepository = Boolean(
    showSamplingControls && explorer.baseRepo && explorer.baseRepo.forks_count > 50,
  );
  const samplingStrategyLabel =
    explorer.forkFetchSort === 'newest'
      ? t('aheadForkExplorer.sampling-strategy-newest')
      : t('aheadForkExplorer.sampling-strategy-stargazers');
  const sampledCountDisplay =
    explorer.scanStats.rawForkCount > 0
      ? explorer.scanStats.rawForkCount
      : Math.min(50, explorer.baseRepo?.forks_count ?? 50);

  const selected = explorer.selectedItem;
  const selectedSummary = selected ? explorer.summariesByForkId[selected.id] : undefined;
  const selectedIsSummarizing = selected ? explorer.summarizingForkIds.has(selected.id) : false;
  const selectedSummaryError = selected ? explorer.summaryErrorsByForkId[selected.id] : undefined;
  const selectedStarred = selected ? explorer.isForkStarred(selected.repo) : false;
  const selectedStarring = selected ? explorer.starringForkIds.has(selected.id) : false;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={modalTitle}
      fullscreen
      scrollable
      dialogClassName="overflow-hidden"
      contentClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
    >
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
        data-testid="ahead-fork-explorer-modal"
      >
        {/* Top Context & Filter Bar */}
        <div className="shrink-0 space-y-2.5 border-b border-subtle bg-raised px-5 py-3">
          {/* Context Row */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {explorer.baseRepo && (
                <>
                  <span
                    className="max-w-[360px] truncate font-mono text-label font-semibold text-foreground"
                    title={explorer.baseRepo.full_name}
                    data-testid="ahead-fork-base-repo"
                  >
                    {explorer.baseRepo.full_name}
                  </span>
                  <Badge variant="outline" className="gap-1 font-mono text-caption">
                    <GitBranch className="size-3" aria-hidden="true" />
                    <span>{explorer.baseRepo.default_branch}</span>
                  </Badge>
                  <span className="inline-flex items-center gap-1 text-caption text-secondary">
                    <Clock className="size-3" aria-hidden="true" />
                    <span>
                      {t('aheadForkExplorer.last-pushed', {
                        time: formatRelativeTime(explorer.baseRepo.pushed_at),
                      })}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1 text-caption text-secondary tabular-nums">
                    <GitFork className="size-3" aria-hidden="true" />
                    <span>
                      {t('aheadForkExplorer.total-forks', {
                        count: formatNumber(explorer.baseRepo.forks_count),
                      })}
                    </span>
                  </span>
                </>
              )}
            </div>

            {/* Fork Perspective Switcher when current repo itself is a Fork */}
            {explorer.isCurrentRepoFork && (
              <div
                className="flex shrink-0 items-center gap-1 rounded-md border border-subtle bg-sunken p-0.5"
                role="group"
                aria-label={t('aheadForkExplorer.perspective-group-label')}
                data-testid="ahead-fork-perspective-switcher"
              >
                <button
                  type="button"
                  aria-pressed={explorer.perspective === 'vs-upstream'}
                  onClick={() => explorer.setPerspective('vs-upstream')}
                  className={`rounded-sm px-2.5 py-1 text-caption font-medium transition-colors ${
                    explorer.perspective === 'vs-upstream'
                      ? 'bg-accent-tint text-accent-text'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  {t('aheadForkExplorer.perspective-vs-upstream')}
                </button>
                <button
                  type="button"
                  aria-pressed={explorer.perspective === 'siblings'}
                  onClick={() => explorer.setPerspective('siblings')}
                  className={`rounded-sm px-2.5 py-1 text-caption font-medium transition-colors ${
                    explorer.perspective === 'siblings'
                      ? 'bg-accent-tint text-accent-text'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  {t('aheadForkExplorer.perspective-siblings')}
                </button>
              </div>
            )}
          </div>

          {/* Archived / Stale Warning Banner */}
          {(explorer.baseHealth.isArchived || explorer.baseHealth.isStale) && (
            <div
              role="status"
              data-testid="ahead-fork-base-warning-banner"
              className="flex items-center gap-2 rounded-md border border-status-amber/40 bg-warning-tint/60 px-3 py-1.5 text-caption text-status-amber"
            >
              {explorer.baseHealth.isArchived ? (
                <Archive className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                {explorer.baseHealth.isArchived
                  ? t('aheadForkExplorer.base-archived-banner')
                  : t('aheadForkExplorer.base-stale-banner', {
                      months: explorer.baseHealth.monthsSincePush ?? 12,
                    })}
              </span>
            </div>
          )}

          {/* Rate-Limit Circuit-Breaker Banner */}
          {explorer.scanStats.rateLimited && (
            <div
              role="alert"
              data-testid="ahead-fork-rate-limit-banner"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-caption text-destructive"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
                <span>
                  {(() => {
                    const resetTime = formatResetTime(
                      explorer.scanStats.rateLimitResetAt ?? explorer.rateLimit.resetAt,
                    );
                    return resetTime
                      ? t('aheadForkExplorer.rate-limit-paused-with-reset', {
                          done: explorer.scanStats.comparedCount,
                          total: explorer.scanStats.candidateCount,
                          resetTime,
                        })
                      : t('aheadForkExplorer.rate-limit-paused', {
                          done: explorer.scanStats.comparedCount,
                          total: explorer.scanStats.candidateCount,
                        });
                  })()}
                </span>
              </div>
              {explorer.pausedCount > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isScanning}
                  onClick={() => void explorer.resumeRemainingCompares()}
                  className="h-6 shrink-0 border-destructive/40 bg-raised px-2 text-caption text-foreground hover:bg-fill-hover"
                  data-testid="ahead-fork-resume-btn"
                >
                  <RefreshCw className="mr-1 size-3" aria-hidden="true" />
                  <span>
                    {t('aheadForkExplorer.resume-remaining', { count: explorer.pausedCount })}
                  </span>
                </Button>
              )}
            </div>
          )}

          {/* Filter, Sort, Progress & Batch AI Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {showSamplingControls && (
                <>
                  <div
                    className="flex items-center gap-1 rounded-md border border-subtle bg-sunken/70 p-0.5 text-caption"
                    role="group"
                    aria-label={t('aheadForkExplorer.sampling-label')}
                    data-testid="ahead-fork-sampling-switcher"
                  >
                    <span className="pl-1.5 pr-0.5 text-tertiary">
                      {t('aheadForkExplorer.sampling-label')}
                    </span>
                    <button
                      type="button"
                      aria-pressed={explorer.forkFetchSort === 'stargazers'}
                      disabled={isScanning}
                      onClick={() => explorer.setForkFetchSort('stargazers')}
                      data-testid="ahead-fork-sampling-stargazers"
                      className={`rounded-xs px-2 py-0.5 transition-colors disabled:opacity-60 ${
                        explorer.forkFetchSort === 'stargazers'
                          ? 'bg-raised font-medium text-foreground shadow-2xs'
                          : 'text-secondary hover:text-foreground'
                      }`}
                    >
                      {t('aheadForkExplorer.sampling-stargazers')}
                    </button>
                    <button
                      type="button"
                      aria-pressed={explorer.forkFetchSort === 'newest'}
                      disabled={isScanning}
                      onClick={() => explorer.setForkFetchSort('newest')}
                      data-testid="ahead-fork-sampling-newest"
                      className={`rounded-xs px-2 py-0.5 transition-colors disabled:opacity-60 ${
                        explorer.forkFetchSort === 'newest'
                          ? 'bg-raised font-medium text-foreground shadow-2xs'
                          : 'text-secondary hover:text-foreground'
                      }`}
                    >
                      {t('aheadForkExplorer.sampling-newest')}
                    </button>
                  </div>

                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-subtle bg-sunken/70 px-2.5 py-1 text-caption text-foreground select-none">
                    <input
                      type="checkbox"
                      checked={explorer.onlyAhead}
                      onChange={(e) => explorer.setOnlyAhead(e.target.checked)}
                      className="size-3.5 accent-accent-solid"
                    />
                    <span>{t('aheadForkExplorer.filter-only-ahead')}</span>
                  </label>

                  <div className="flex items-center gap-1 rounded-md border border-subtle bg-sunken/70 p-0.5 text-caption">
                    <ArrowUpDown className="ml-1.5 size-3 text-tertiary" aria-hidden="true" />
                    {(
                      [
                        ['ahead', t('aheadForkExplorer.sort-ahead')],
                        ['pushed', t('aheadForkExplorer.sort-pushed')],
                        ['stars', t('aheadForkExplorer.sort-stars')],
                      ] as Array<[AheadForkSortBy, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={explorer.sortBy === key}
                        onClick={() => explorer.setSortBy(key)}
                        className={`rounded-xs px-2 py-0.5 transition-colors ${
                          explorer.sortBy === key
                            ? 'bg-raised font-medium text-foreground shadow-2xs'
                            : 'text-secondary hover:text-foreground'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* Scan Progress & Empty Shell Filter Status */}
              <div
                className="flex items-center gap-2 text-caption text-secondary tabular-nums"
                data-testid="ahead-fork-scan-status"
              >
                {isScanning && (
                  <span className="inline-flex items-center gap-1 text-accent-text">
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    {explorer.scanStats.stage === 'comparing'
                      ? t('aheadForkExplorer.status-comparing', {
                          done: explorer.scanStats.comparedCount,
                          total: explorer.scanStats.candidateCount,
                        })
                      : t('aheadForkExplorer.status-loading')}
                  </span>
                )}
                {explorer.scanStats.filteredEmptyCount > 0 && (
                  <span>
                    {t('aheadForkExplorer.filtered-empty-shells', {
                      count: explorer.scanStats.filteredEmptyCount,
                    })}
                  </span>
                )}
                {explorer.rateLimit.remaining !== null && (
                  <span className="rounded-xs bg-sunken px-1.5 py-0.5 text-tertiary">
                    {t('aheadForkExplorer.api-quota-remaining', {
                      remaining: explorer.rateLimit.remaining,
                    })}
                  </span>
                )}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {!isVsUpstream &&
                (explorer.isBatchSummarizing ? (
                  <div className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-flex items-center gap-1.5 rounded-md border border-subtle bg-sunken px-2.5 py-1 text-caption text-secondary tabular-nums"
                      data-testid="ahead-fork-batch-ai-progress"
                    >
                      <LoaderCircle
                        className="size-3.5 animate-spin text-accent-text"
                        aria-hidden="true"
                      />
                      <span>
                        {t('aheadForkExplorer.batch-ai-running', {
                          current: explorer.batchProgress.current,
                          total: explorer.batchProgress.total,
                        })}
                      </span>
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={explorer.cancelBatchSummarize}
                      className="gap-1 border-destructive/40 text-destructive hover:bg-destructive/10"
                      data-testid="ahead-fork-cancel-batch-ai-btn"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                      <span>{t('aheadForkExplorer.cancel-batch-ai')}</span>
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={explorer.items.length === 0}
                    onClick={() => void explorer.batchSummarizeTopForks()}
                    className="gap-1.5"
                    data-testid="ahead-fork-batch-ai-btn"
                  >
                    <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                    <span>{t('aheadForkExplorer.batch-ai-top5')}</span>
                  </Button>
                ))}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={explorer.refresh}
                disabled={isScanning}
                className="gap-1.5"
                data-testid="ahead-fork-refresh-btn"
              >
                <RefreshCw
                  className={isScanning ? 'size-3.5 animate-spin' : 'size-3.5'}
                  aria-hidden="true"
                />
                <span>{t('aheadForkExplorer.refresh')}</span>
              </Button>
            </div>
          </div>
        </div>

        {/* Main Split Body */}
        {explorer.scanStats.stage === 'error' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <ShieldAlert className="size-8 text-destructive" aria-hidden="true" />
            <p className="max-w-md text-label text-foreground">
              {explorer.scanStats.errorMessage || t('aheadForkExplorer.scan-failed')}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={explorer.refresh}>
              {t('aheadForkExplorer.retry')}
            </Button>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-[minmax(360px,42%)_minmax(0,1fr)] divide-x divide-subtle overflow-hidden">
            {/* Left Pane: Fork Scan List */}
            <div
              className="flex min-h-0 flex-col overflow-hidden bg-sunken/30"
              data-testid="ahead-fork-list-pane"
            >
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-subtle px-4 py-2 text-caption text-secondary">
                <span>
                  {t('aheadForkExplorer.list-heading', {
                    shown: explorer.items.length,
                    total: explorer.allItemsCount,
                  })}
                </span>
                {isSampledRepository && explorer.baseRepo && (
                  <span
                    className="text-[11px] text-tertiary tabular-nums"
                    data-testid="ahead-fork-sampling-range"
                  >
                    {t('aheadForkExplorer.sampled-range', {
                      strategy: samplingStrategyLabel,
                      sampled: formatNumber(sampledCountDisplay),
                      total: formatNumber(explorer.baseRepo.forks_count),
                    })}
                  </span>
                )}
              </div>

              {isSampledRepository &&
                explorer.forkFetchSort === 'stargazers' &&
                explorer.sortBy === 'pushed' && (
                  <div
                    role="status"
                    data-testid="ahead-fork-pushed-stargazers-hint"
                    className="flex shrink-0 items-center justify-between gap-2 border-b border-accent-solid/20 bg-accent-tint/50 px-3.5 py-2 text-caption text-accent-text"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Info className="size-3.5 shrink-0" aria-hidden="true" />
                      <span>{t('aheadForkExplorer.pushed-stargazers-hint')}</span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isScanning}
                      onClick={() => explorer.setForkFetchSort('newest')}
                      className="h-6 shrink-0 border-accent-solid/30 bg-raised px-2 text-[11px] text-accent-text hover:bg-fill-hover"
                      data-testid="ahead-fork-switch-newest-hint-btn"
                    >
                      {t('aheadForkExplorer.switch-to-newest-sampling')}
                    </Button>
                  </div>
                )}

              <div className="min-h-0 flex-1 overflow-y-auto p-2.5 scrollbar-auto">
                {explorer.items.length === 0 ? (
                  <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2.5 p-6 text-center text-label-sm text-tertiary">
                    {isScanning ? (
                      <>
                        <LoaderCircle
                          className="size-5 animate-spin text-accent-text"
                          aria-hidden="true"
                        />
                        <span>{t('aheadForkExplorer.status-loading')}</span>
                      </>
                    ) : (
                      <>
                        <GitFork className="size-6 opacity-50" aria-hidden="true" />
                        <span>
                          {explorer.onlyAhead
                            ? t('aheadForkExplorer.empty-only-ahead')
                            : t('aheadForkExplorer.empty-no-forks')}
                        </span>
                        {isSampledRepository && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              explorer.setForkFetchSort(
                                explorer.forkFetchSort === 'stargazers' ? 'newest' : 'stargazers',
                              )
                            }
                            data-testid="ahead-fork-empty-switch-sampling-btn"
                          >
                            {explorer.forkFetchSort === 'stargazers'
                              ? t('aheadForkExplorer.empty-switch-to-newest')
                              : t('aheadForkExplorer.empty-switch-to-stargazers')}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {explorer.items.map((item) => {
                      const isSelected = item.id === explorer.selectedForkId;
                      const starred = explorer.isForkStarred(item.repo);
                      const summary = explorer.summariesByForkId[item.id];
                      const baselineLine = renderBaselineSummary(item);

                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => explorer.setSelectedForkId(item.id)}
                          data-testid={`ahead-fork-item-${item.id}`}
                          aria-pressed={isSelected}
                          className={`w-full rounded-lg border p-3 text-left transition-colors ${
                            isSelected
                              ? 'border-accent-solid bg-raised ring-1 ring-accent-solid/30'
                              : 'border-subtle bg-raised/70 hover:bg-fill-hover'
                          }`}
                        >
                          {/* Row 1: Repo full name + Stars + Local Starred */}
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="min-w-0 flex-1 truncate font-mono text-label-sm font-medium text-foreground"
                              title={item.repo.full_name}
                            >
                              {item.repo.full_name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {starred && (
                                <Badge
                                  variant="secondary"
                                  className="bg-accent-tint px-1.5 py-0 text-[11px] text-accent-text"
                                >
                                  {t('aheadForkExplorer.badge-starred-local')}
                                </Badge>
                              )}
                              <span className="inline-flex items-center gap-0.5 text-caption text-secondary tabular-nums">
                                <Star className="size-3 text-status-amber" aria-hidden="true" />
                                <span>{formatNumber(item.repo.stargazers_count)}</span>
                              </span>
                            </div>
                          </div>

                          {/* Row 2: Ahead/Behind + Relay Badge + Relative Active Time */}
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            {item.compareStatus === 'ready' ? (
                              <Badge
                                variant="outline"
                                className={`font-mono text-[11px] tabular-nums ${
                                  item.aheadBy > 0
                                    ? 'border-status-green/40 bg-success-tint/60 text-status-green'
                                    : 'text-secondary'
                                }`}
                              >
                                {t('aheadForkExplorer.ahead-behind-badge', {
                                  ahead: item.aheadBy,
                                  behind: item.behindBy,
                                })}
                              </Badge>
                            ) : item.compareStatus === 'error' ? (
                              <Badge
                                variant="outline"
                                className="border-destructive/40 text-[11px] text-destructive"
                              >
                                {t('aheadForkExplorer.compare-error-badge')}
                              </Badge>
                            ) : item.compareStatus === 'paused' ||
                              (item.compareStatus === 'pending' && !isScanning) ? (
                              <Badge
                                variant="outline"
                                className="gap-1 border-status-amber/40 bg-warning-tint/60 text-[11px] text-status-amber"
                                data-testid={`ahead-fork-paused-badge-${item.id}`}
                              >
                                <Pause className="size-2.5" aria-hidden="true" />
                                <span>{t('aheadForkExplorer.paused-badge')}</span>
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="gap-1 text-[11px] text-tertiary">
                                <LoaderCircle
                                  className="size-2.5 animate-spin"
                                  aria-hidden="true"
                                />
                                <span>{t('aheadForkExplorer.comparing-badge')}</span>
                              </Badge>
                            )}

                            {item.relay.isRelay && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="inline-flex items-center gap-1 rounded-full border border-accent-solid/40 bg-accent-tint px-2 py-0.5 text-[11px] font-medium text-accent-text">
                                    <Zap className="size-3" aria-hidden="true" />
                                    <span>{t('aheadForkExplorer.community-relay-badge')}</span>
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="top" className="max-w-xs space-y-1">
                                  <p className="font-medium text-foreground">
                                    {t('aheadForkExplorer.community-relay-tooltip-title')}
                                  </p>
                                  <ul className="list-disc space-y-0.5 pl-4 text-caption text-secondary">
                                    {item.relay.reasons.map((reason) => (
                                      <li key={reason}>{formatRelayReason(reason)}</li>
                                    ))}
                                  </ul>
                                </TooltipContent>
                              </Tooltip>
                            )}

                            <span className="ml-auto text-[11px] text-tertiary">
                              {formatRelativeTime(item.repo.pushed_at)}
                            </span>
                          </div>

                          {/* Row 3: Tag-independent Baseline */}
                          {baselineLine && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-secondary">
                              <span className="truncate font-mono">{baselineLine}</span>
                              {item.baseline?.tagName && (
                                <span className="inline-flex items-center gap-0.5 rounded-xs bg-sunken px-1.5 py-0.25 font-mono text-[10px] text-accent-text">
                                  <Tag className="size-2.5" aria-hidden="true" />
                                  {item.baseline.tagName}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Row 4: AI One-Liner Preview */}
                          {summary?.oneLiner && (
                            <p className="mt-1.5 line-clamp-2 rounded-sm bg-accent-tint/40 px-2 py-1 text-caption text-foreground">
                              {summary.oneLiner}
                            </p>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Right Pane: Selected Fork Detail & Structured AI Summary */}
            <div
              className="flex min-h-0 flex-col overflow-y-auto p-5 scrollbar-auto"
              data-testid="ahead-fork-detail-pane"
            >
              {!selected ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-label-sm text-tertiary">
                  <GitCompare className="size-7 opacity-40" aria-hidden="true" />
                  <span>{t('aheadForkExplorer.select-fork-prompt')}</span>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Fork Header */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3
                          className="truncate font-mono text-title font-semibold text-foreground"
                          title={selected.repo.full_name}
                        >
                          {selected.repo.full_name}
                        </h3>
                        {selected.repo.description && (
                          <p className="mt-1 text-label-sm text-secondary">
                            {selected.repo.description}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md border border-subtle bg-raised px-2 py-1 text-caption font-medium text-foreground tabular-nums">
                          <Star className="size-3.5 text-status-amber" aria-hidden="true" />
                          <span>{formatNumber(selected.repo.stargazers_count)}</span>
                        </span>
                        <Badge variant="outline" className="gap-1 font-mono text-caption">
                          <GitBranch className="size-3" aria-hidden="true" />
                          <span>{selected.repo.default_branch}</span>
                        </Badge>
                      </div>
                    </div>

                    {selected.relay.isRelay && (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-accent-solid/30 bg-accent-tint/50 px-3 py-2 text-caption text-accent-text">
                        <Zap className="size-3.5 shrink-0" aria-hidden="true" />
                        <span className="font-medium">
                          {t('aheadForkExplorer.community-relay-badge')}
                        </span>
                        <span className="text-secondary">
                          {selected.relay.reasons.map(formatRelayReason).join(' · ')}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Action Bar */}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant={selectedStarred ? 'secondary' : 'primary'}
                      size="sm"
                      disabled={selectedStarred || selectedStarring}
                      onClick={() => void explorer.starFork(selected)}
                      className="gap-1.5"
                      data-testid="ahead-fork-star-btn"
                    >
                      {selectedStarring ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Star
                          className={`size-3.5 ${selectedStarred ? 'fill-current text-status-amber' : ''}`}
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {selectedStarred
                          ? t('aheadForkExplorer.action-starred')
                          : t('aheadForkExplorer.action-star')}
                      </span>
                    </Button>

                    <Button type="button" variant="outline" size="sm" asChild className="gap-1.5">
                      <a href={selected.repo.html_url} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="size-3.5" aria-hidden="true" />
                        <span>{t('aheadForkExplorer.action-open-browser')}</span>
                      </a>
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopyUrl(selected)}
                      className="gap-1.5"
                      data-testid="ahead-fork-copy-url-btn"
                    >
                      {copiedUrlId === selected.id ? (
                        <Check className="size-3.5 text-status-green" aria-hidden="true" />
                      ) : (
                        <Link2 className="size-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {copiedUrlId === selected.id
                          ? t('aheadForkExplorer.copied')
                          : t('aheadForkExplorer.action-copy-url')}
                      </span>
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleCopyRemote(selected)}
                      className="gap-1.5"
                      data-testid="ahead-fork-copy-remote-btn"
                    >
                      {copiedRemoteId === selected.id ? (
                        <Check className="size-3.5 text-status-green" aria-hidden="true" />
                      ) : (
                        <Terminal className="size-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {copiedRemoteId === selected.id
                          ? t('aheadForkExplorer.copied')
                          : t('aheadForkExplorer.action-copy-git-remote')}
                      </span>
                    </Button>

                    <Button type="button" variant="outline" size="sm" asChild className="gap-1.5">
                      <a
                        href={selected.compareHtmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="ahead-fork-compare-diff-link"
                      >
                        <GitCompare className="size-3.5" aria-hidden="true" />
                        <span>{t('aheadForkExplorer.action-view-compare-diff')}</span>
                      </a>
                    </Button>
                  </div>

                  {/* Fork Evolution Baseline Card */}
                  <div
                    className="rounded-lg border border-subtle bg-raised p-4"
                    data-testid="ahead-fork-baseline-card"
                  >
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="text-label font-medium text-foreground">
                        {t('aheadForkExplorer.baseline-card-title')}
                      </span>
                      {selected.baseline?.tagName && (
                        <Badge variant="secondary" className="gap-1 font-mono text-caption">
                          <Tag className="size-3" aria-hidden="true" />
                          <span>{selected.baseline.tagName}</span>
                        </Badge>
                      )}
                    </div>

                    {selected.compareStatus === 'ready' ? (
                      <div className="grid grid-cols-3 gap-3">
                        <div className="rounded-md border border-subtle bg-sunken/50 p-3">
                          <div className="text-caption text-tertiary">
                            {t('aheadForkExplorer.baseline-point-label')}
                          </div>
                          <div className="mt-1 font-mono text-label-sm font-semibold text-foreground">
                            {selected.baseline
                              ? formatShortDate(selected.baseline.date)
                              : t('aheadForkExplorer.unknown-date')}
                          </div>
                          <div className="mt-0.5 font-mono text-caption text-secondary">
                            {selected.baseline?.shortSha || '—'}
                          </div>
                        </div>

                        <div className="rounded-md border border-subtle bg-sunken/50 p-3">
                          <div className="text-caption text-tertiary">
                            {t('aheadForkExplorer.baseline-base-progress-label')}
                          </div>
                          <div className="mt-1 font-mono text-title font-semibold text-foreground tabular-nums">
                            {t('aheadForkExplorer.behind-commits-value', {
                              count: selected.behindBy,
                            })}
                          </div>
                          <div className="mt-0.5 text-caption text-secondary">
                            {t('aheadForkExplorer.baseline-base-progress-hint')}
                          </div>
                        </div>

                        <div className="rounded-md border border-status-green/30 bg-success-tint/40 p-3">
                          <div className="text-caption text-status-green">
                            {t('aheadForkExplorer.baseline-fork-evolution-label')}
                          </div>
                          <div className="mt-1 font-mono text-title font-semibold text-status-green tabular-nums">
                            {t('aheadForkExplorer.ahead-commits-value', {
                              count: selected.aheadBy,
                            })}
                          </div>
                          <div className="mt-0.5 text-caption text-secondary">
                            {t('aheadForkExplorer.baseline-fork-evolution-hint')}
                          </div>
                        </div>
                      </div>
                    ) : selected.compareStatus === 'error' ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-caption text-destructive">
                          {selected.compareError || t('aheadForkExplorer.compare-error-badge')}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isScanning}
                          onClick={() => void explorer.retryCompareFork(selected)}
                          className="gap-1.5"
                          data-testid="ahead-fork-retry-compare-btn"
                        >
                          <RefreshCw className="size-3.5" aria-hidden="true" />
                          <span>{t('aheadForkExplorer.retry-compare')}</span>
                        </Button>
                      </div>
                    ) : selected.compareStatus === 'paused' ||
                      (selected.compareStatus === 'pending' && !isScanning) ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-caption text-status-amber">
                          <Pause className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>{t('aheadForkExplorer.paused-detail-hint')}</span>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isScanning}
                          onClick={() => void explorer.retryCompareFork(selected)}
                          className="gap-1.5"
                          data-testid="ahead-fork-retry-compare-btn"
                        >
                          <RefreshCw className="size-3.5" aria-hidden="true" />
                          <span>{t('aheadForkExplorer.retry-compare')}</span>
                        </Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-caption text-secondary">
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                        <span>{t('aheadForkExplorer.comparing-badge')}</span>
                      </div>
                    )}
                  </div>

                  {/* Structured AI Summary Section */}
                  <div
                    className="space-y-3 rounded-lg border border-subtle bg-raised p-4"
                    data-testid="ahead-fork-ai-summary-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Bot className="size-4 text-accent-text" aria-hidden="true" />
                        <span className="text-label font-medium text-foreground">
                          {t('aheadForkExplorer.ai-summary-title')}
                        </span>
                      </div>
                      {explorer.aiConfigStatus.isConfigured &&
                        selected.compareStatus === 'ready' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={selectedIsSummarizing}
                            onClick={() =>
                              void explorer.generateSummaryForFork(
                                selected,
                                Boolean(selectedSummary),
                              )
                            }
                            className="gap-1.5"
                            data-testid="ahead-fork-generate-ai-btn"
                          >
                            {selectedIsSummarizing ? (
                              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                            )}
                            <span>
                              {selectedSummary
                                ? t('aheadForkExplorer.ai-regenerate')
                                : t('aheadForkExplorer.ai-generate')}
                            </span>
                          </Button>
                        )}
                    </div>

                    {!explorer.aiConfigStatus.isConfigured ? (
                      <div
                        className="flex items-start gap-2.5 rounded-md border border-subtle bg-sunken/70 p-3 text-caption text-secondary"
                        data-testid="ahead-fork-ai-unconfigured-guide"
                      >
                        <Bot className="mt-0.5 size-4 shrink-0 text-tertiary" aria-hidden="true" />
                        <span>{t('aheadForkExplorer.ai-not-configured')}</span>
                      </div>
                    ) : selectedIsSummarizing ? (
                      <div className="flex items-center gap-2 py-4 text-label-sm text-secondary">
                        <LoaderCircle
                          className="size-4 animate-spin text-accent-text"
                          aria-hidden="true"
                        />
                        <span>{t('aheadForkExplorer.ai-generating')}</span>
                      </div>
                    ) : selectedSummaryError ? (
                      <div className="rounded-md border border-destructive/30 bg-destructive-tint/40 p-3 text-caption text-destructive">
                        {selectedSummaryError}
                      </div>
                    ) : selectedSummary ? (
                      <div className="space-y-3.5">
                        {selectedSummary.oneLiner && (
                          <div className="rounded-md border border-accent-solid/25 bg-accent-tint/40 px-3 py-2 text-label-sm font-medium text-foreground">
                            {selectedSummary.oneLiner}
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3">
                          {/* Dimension 1: Core New Features */}
                          <div className="rounded-md border border-subtle bg-sunken/40 p-3">
                            <div className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold text-foreground">
                              <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
                              <span>{t('aheadForkExplorer.ai-dim-features')}</span>
                            </div>
                            {selectedSummary.coreFeatures.length > 0 ? (
                              <ul className="list-disc space-y-1 pl-4 text-label-sm text-secondary">
                                {selectedSummary.coreFeatures.map((line, index) => (
                                  <li key={index}>{line}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-caption text-tertiary">
                                {t('aheadForkExplorer.ai-dim-empty')}
                              </p>
                            )}
                          </div>

                          {/* Dimension 2: Bug Fixes & Compatibility */}
                          <div className="rounded-md border border-subtle bg-sunken/40 p-3">
                            <div className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold text-foreground">
                              <Wrench className="size-3.5 text-status-green" aria-hidden="true" />
                              <span>{t('aheadForkExplorer.ai-dim-fixes')}</span>
                            </div>
                            {selectedSummary.bugFixesAndCompatibility.length > 0 ? (
                              <ul className="list-disc space-y-1 pl-4 text-label-sm text-secondary">
                                {selectedSummary.bugFixesAndCompatibility.map((line, index) => (
                                  <li key={index}>{line}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-caption text-tertiary">
                                {t('aheadForkExplorer.ai-dim-empty')}
                              </p>
                            )}
                          </div>

                          {/* Dimension 3: Dependency & Architecture */}
                          <div className="rounded-md border border-subtle bg-sunken/40 p-3">
                            <div className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold text-foreground">
                              <Boxes className="size-3.5 text-status-amber" aria-hidden="true" />
                              <span>{t('aheadForkExplorer.ai-dim-arch')}</span>
                            </div>
                            {selectedSummary.dependencyAndArchitecture.length > 0 ? (
                              <ul className="list-disc space-y-1 pl-4 text-label-sm text-secondary">
                                {selectedSummary.dependencyAndArchitecture.map((line, index) => (
                                  <li key={index}>{line}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-caption text-tertiary">
                                {t('aheadForkExplorer.ai-dim-empty')}
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between rounded-md border border-dashed border-subtle p-3 text-caption text-secondary">
                        <span>{t('aheadForkExplorer.ai-click-to-generate')}</span>
                      </div>
                    )}
                  </div>

                  {/* Collapsible Key Commits List */}
                  {selected.compareStatus === 'ready' && (
                    <div className="rounded-lg border border-subtle bg-raised">
                      <button
                        type="button"
                        aria-expanded={commitsExpanded}
                        onClick={() => setCommitsExpanded((prev) => !prev)}
                        className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-fill-hover"
                        data-testid="ahead-fork-commits-toggle"
                      >
                        <div className="flex items-center gap-2">
                          {commitsExpanded ? (
                            <ChevronDown className="size-4 text-tertiary" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-4 text-tertiary" aria-hidden="true" />
                          )}
                          <GitCommitHorizontal
                            className="size-4 text-secondary"
                            aria-hidden="true"
                          />
                          <span className="text-label font-medium text-foreground">
                            {t('aheadForkExplorer.key-commits-heading', {
                              count: selected.commits.length,
                            })}
                          </span>
                        </div>
                      </button>

                      {commitsExpanded && (
                        <div className="divide-y divide-subtle border-t border-subtle">
                          {selected.commits.length === 0 ? (
                            <div className="p-4 text-center text-caption text-tertiary">
                              {t('aheadForkExplorer.no-commits-available')}
                            </div>
                          ) : (
                            [...selected.commits].reverse().map((commit) => (
                              <div
                                key={commit.sha}
                                className="flex items-center justify-between gap-3 px-4 py-2 text-caption"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-medium text-foreground">
                                    {commit.firstLine || commit.shortSha}
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-tertiary">
                                    {commit.authorName} · {formatShortDate(commit.date)}
                                  </div>
                                </div>
                                {commit.htmlUrl ? (
                                  <a
                                    href={commit.htmlUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="shrink-0 rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-accent-text hover:underline"
                                  >
                                    {commit.shortSha}
                                  </a>
                                ) : (
                                  <span className="shrink-0 rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-secondary">
                                    {commit.shortSha}
                                  </span>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
};
