import { getDateFnsLocale } from '../i18n/format';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { LiveStatusRegion } from './ui/live-status-region';
import { PaginationBar } from './ui/PaginationBar';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Package,
  Search,
  X,
  RefreshCw,
  LoaderCircle,
  GitFork,
  ArrowDownUp,
  CheckCheck,
  CircleHelp,
  UserRound,
  GitCompare,
  TriangleAlert,
  Unlink,
  Layers,
  ExternalLink,
  Archive,
  Clock,
  GitPullRequest,
  Pin,
  Sparkles,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import ForkCard from './ForkCard';
import { ForkBatchSyncModal } from './ForkBatchSyncModal';
import { ForkHygieneCleanupModal } from './ForkHygieneCleanupModal';
import { ForkDiffPreviewPanel } from '../features/forks/components/ForkDiffPreviewPanel';
import { ForkMonitorSettingsModal } from '../features/forks/components/ForkMonitorSettingsModal';
import { Textarea } from './ui/textarea';
import { useForkTimelineActions } from '../features/forks/hooks/useForkTimelineActions';
import { useForkMonitor } from '../features/forks/hooks/useForkMonitor';
import {
  enrichForkSyncResult,
  getForkEffectiveSidebarBucket,
  isParentArchivedFork,
  isStaleUnmodifiedFork,
  partitionForksForHygieneCleanup,
  partitionForksForSafeBatchSync,
  type ForkSidebarBucket,
} from '../features/forks/application/forkSyncClassification';
import { useT } from '../i18n/useT';
import { Modal } from './Modal';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Switch } from './ui/switch';
import { MAX_TRACKED_FORK_BRANCHES, getForkTrackedBranches } from '../store/slices/timelineSlice';
import { TimelineCardSkeletonList } from './ui/skeleton';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { ContextSidebarBody } from './ContextSidebarBody';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';

type ForkSyncFilter =
  'all' | ForkSidebarBucket | 'has_upstream_pr' | 'parent_archived' | 'stale_unmodified';

export const ForkTimeline: React.FC = () => {
  const t = useT('releases');
  const isViewActive = useKeepAliveViewActive();
  const {
    readForks,
    language,
    markForkAsRead,
    forkSearchQuery,
    forkIsRefreshing,
    setForkSearchQuery,
    isLoadingOrganizations,
    personalOwnerLogin,
    activeForkOwner,
    ownerForks,
    forkOwnerOptions,
    lastRefreshTime,
    expandedWorkflows,
    workflowsMap,
    workflowErrors,
    workflowTriggerErrors,
    loadingWorkflows,
    syncingForks,
    retryingForks,
    runningWorkflows,
    forkSyncMap,
    forkBranchSyncMap,
    upstreamPrsMap,
    cleaningPrBranches,
    applyExternalSyncSnapshots,
    applyExternalBranchSyncSnapshots,
    dismissWorkflowTriggerError,
    syncModal,
    setSyncModal,
    syncModalBranches,
    syncModalBranchCheck,
    isFetchingBranches,
    existingSyncPr,
    isCheckingSyncPr,
    isCreatingSyncPr,
    createdSyncPr,
    isBatchSyncOpen,
    batchSyncState,
    isHygieneModalOpen,
    hygieneRunState,
    handleRefresh,
    handleCancelRefresh,
    retryForkSyncCheck,
    handleForkOwnerChange,
    toggleWorkflows,
    retryLoadWorkflows,
    handleSyncUpstream,
    handleSyncModalBranchChange,
    toggleTrackedBranch,
    cleanMergedPrBranch,
    confirmSyncUpstream,
    createSyncPr,
    openBatchSync,
    closeBatchSync,
    runSafeBatchSync,
    cancelSafeBatchSync,
    openHygieneModal,
    closeHygieneModal,
    runHygieneCleanup,
    cancelHygieneCleanup,
    handleRunWorkflow,
  } = useForkTimelineActions();

  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(20);
  const [forkSyncFilter, setForkSyncFilter] = useState<ForkSyncFilter>('all');
  const [syncPrTitle, setSyncPrTitle] = useState('');
  const [syncPrBody, setSyncPrBody] = useState('');
  const [isMonitorModalOpen, setIsMonitorModalOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchQuery = forkSearchQuery;

  const {
    monitorConfig,
    monitorLastSummary,
    monitorNextRunAt,
    monitorSchedulerMode,
    isMonitoringNow,
    updateMonitorConfig,
    runMonitorNow,
  } = useForkMonitor({
    accountKey: activeForkOwner || personalOwnerLogin || 'default',
    ownerForks,
    forkSyncMap,
    forkIsRefreshing,
    onSnapshotsUpdated: applyExternalSyncSnapshots,
    onBranchSnapshotsUpdated: applyExternalBranchSyncSnapshots,
  });

  const runningWorkflowPathsByFork = useMemo(() => {
    const map = new Map<number, Set<string>>();
    runningWorkflows.forEach((key) => {
      const separatorIndex = key.indexOf(':');
      if (separatorIndex <= 0) return;
      const forkId = Number(key.slice(0, separatorIndex));
      const workflowPath = key.slice(separatorIndex + 1);
      if (!Number.isFinite(forkId) || !workflowPath) return;
      let paths = map.get(forkId);
      if (!paths) {
        paths = new Set<string>();
        map.set(forkId, paths);
      }
      paths.add(workflowPath);
    });
    return map;
  }, [runningWorkflows]);

  useSearchShortcuts({
    inputRef: searchInputRef,
    onFocusSearch: () => {
      searchInputRef.current?.focus();
    },
    onClearSearch: () => {
      setForkSearchQuery('');
      setCurrentPage(1);
    },
  });
  const isForkUnread = (forkId: number) => !readForks.has(forkId);
  const handleForkOwnerSelection = (ownerLogin: string) => {
    handleForkOwnerChange(ownerLogin);
    setCurrentPage(1);
  };

  // Pre-parse sort timestamps once (decoupled from forkSyncMap updates)
  const sortedOwnerForks = useMemo(() => {
    const withTimestamps = ownerForks.map((fork) => ({
      fork,
      updatedAtMs: fork.source?.updated_at ? Date.parse(fork.source.updated_at) || 0 : 0,
    }));
    withTimestamps.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return withTimestamps.map((entry) => entry.fork);
  }, [ownerForks]);

  // Single-pass sidebar status counts (unified across default + pinned branches)
  const forkSyncCounts = useMemo(() => {
    const counts: Record<ForkSidebarBucket, number> = {
      update: 0,
      diverged: 0,
      current: 0,
      detached: 0,
      failed: 0,
      unchecked: 0,
    };
    for (const fork of ownerForks) {
      const bucket = getForkEffectiveSidebarBucket(fork, forkSyncMap, forkBranchSyncMap);
      counts[bucket] += 1;
    }
    return counts;
  }, [ownerForks, forkSyncMap, forkBranchSyncMap]);

  const upstreamPrForkCount = useMemo(
    () => ownerForks.filter((fork) => (upstreamPrsMap[fork.id]?.length ?? 0) > 0).length,
    [ownerForks, upstreamPrsMap],
  );

  const batchSyncPartition = useMemo(
    () =>
      partitionForksForSafeBatchSync(
        sortedOwnerForks,
        forkSyncMap,
        workflowsMap,
        forkBranchSyncMap,
      ),
    [sortedOwnerForks, forkSyncMap, workflowsMap, forkBranchSyncMap],
  );

  const hygienePartition = useMemo(
    () => partitionForksForHygieneCleanup(sortedOwnerForks, forkSyncMap, workflowsMap),
    [sortedOwnerForks, forkSyncMap, workflowsMap],
  );

  const batchSyncDisabledReason = useMemo(() => {
    if (forkIsRefreshing || batchSyncPartition.candidates.length > 0 || ownerForks.length === 0) {
      return null;
    }
    const manualOrExcludedCount =
      forkSyncCounts.diverged +
      forkSyncCounts.update +
      forkSyncCounts.detached +
      forkSyncCounts.failed;
    if (forkSyncCounts.unchecked > 0 && manualOrExcludedCount === 0) {
      return t('services:forkBatchSync.disabled-unchecked', {
        count: forkSyncCounts.unchecked,
      });
    }
    if (manualOrExcludedCount > 0) {
      return t('services:forkBatchSync.disabled-excluded', {
        count: manualOrExcludedCount,
      });
    }
    return t('services:forkBatchSync.disabled-up-to-date');
  }, [
    batchSyncPartition.candidates.length,
    forkIsRefreshing,
    forkSyncCounts.detached,
    forkSyncCounts.diverged,
    forkSyncCounts.failed,
    forkSyncCounts.unchecked,
    forkSyncCounts.update,
    ownerForks.length,
    t,
  ]);

  // Filter forks
  const filteredForks = useMemo(() => {
    let filtered = sortedOwnerForks;

    if (forkSyncFilter === 'has_upstream_pr') {
      filtered = filtered.filter((fork) => (upstreamPrsMap[fork.id]?.length ?? 0) > 0);
    } else if (forkSyncFilter === 'parent_archived') {
      filtered = filtered.filter((fork) =>
        isParentArchivedFork(
          fork,
          enrichForkSyncResult(forkSyncMap[fork.id], fork, workflowsMap[fork.id]),
        ),
      );
    } else if (forkSyncFilter === 'stale_unmodified') {
      filtered = filtered.filter((fork) =>
        isStaleUnmodifiedFork(
          fork,
          enrichForkSyncResult(forkSyncMap[fork.id], fork, workflowsMap[fork.id]),
        ),
      );
    } else if (forkSyncFilter !== 'all') {
      filtered = filtered.filter(
        (fork) =>
          getForkEffectiveSidebarBucket(fork, forkSyncMap, forkBranchSyncMap) === forkSyncFilter,
      );
    }

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (fork) =>
          fork.name.toLowerCase().includes(query) ||
          fork.full_name.toLowerCase().includes(query) ||
          (fork.source?.full_name || '').toLowerCase().includes(query) ||
          (fork.parent?.full_name || '').toLowerCase().includes(query) ||
          (fork.description || '').toLowerCase().includes(query) ||
          (fork.source?.description || '').toLowerCase().includes(query),
      );
    }

    return filtered;
  }, [
    sortedOwnerForks,
    forkSyncMap,
    forkBranchSyncMap,
    workflowsMap,
    upstreamPrsMap,
    forkSyncFilter,
    searchQuery,
  ]);

  // Pagination
  const totalPages = Math.ceil(filteredForks.length / itemsPerPage);
  const clampedPage = Math.max(1, Math.min(currentPage, totalPages || 1));
  const startIndex = filteredForks.length === 0 ? 0 : (clampedPage - 1) * itemsPerPage;
  const paginatedForks = filteredForks.slice(startIndex, startIndex + itemsPerPage);
  const displayStart = filteredForks.length === 0 ? 0 : startIndex + 1;
  const displayEnd = Math.min(startIndex + itemsPerPage, filteredForks.length);
  const hasActiveFilter = Boolean(searchQuery.trim()) || forkSyncFilter !== 'all';
  const clearForkFilters = () => {
    setForkSearchQuery('');
    setForkSyncFilter('all');
    setCurrentPage(1);
  };

  // Sync currentPage when data changes
  useEffect(() => {
    const maxPage = Math.max(totalPages, 1);
    if (currentPage < 1 || currentPage > maxPage) {
      setCurrentPage(Math.min(Math.max(currentPage, 1), maxPage));
    }
  }, [totalPages, currentPage]);

  const syncModalFork = useMemo(
    () => (syncModal.forkId ? ownerForks.find((f) => f.id === syncModal.forkId) : undefined),
    [ownerForks, syncModal.forkId],
  );
  const syncModalDefaultBranch = syncModalFork?.default_branch || 'main';
  const isNonDefaultSyncBranch = Boolean(
    syncModal.branch && syncModal.branch !== syncModalDefaultBranch,
  );
  const isSyncModalBranchChecking = Boolean(
    isNonDefaultSyncBranch &&
    syncModalBranchCheck?.branch === syncModal.branch &&
    syncModalBranchCheck.isLoading,
  );
  const syncModalResult = useMemo(() => {
    if (!syncModalFork) return undefined;
    const rawResult = isNonDefaultSyncBranch
      ? syncModalBranchCheck?.branch === syncModal.branch && syncModalBranchCheck.result
        ? syncModalBranchCheck.result
        : forkBranchSyncMap[syncModalFork.id]?.[syncModal.branch]
      : forkSyncMap[syncModalFork.id];
    return enrichForkSyncResult(rawResult, syncModalFork, workflowsMap[syncModalFork.id]);
  }, [
    syncModalFork,
    isNonDefaultSyncBranch,
    syncModalBranchCheck,
    syncModal.branch,
    forkBranchSyncMap,
    forkSyncMap,
    workflowsMap,
  ]);
  const syncModalTrackedBranches = useMemo(
    () => (syncModalFork ? getForkTrackedBranches(syncModalFork) : []),
    [syncModalFork],
  );
  const isCurrentBranchPinned = Boolean(
    isNonDefaultSyncBranch && syncModalTrackedBranches.includes(syncModal.branch),
  );
  const isPinLimitReached =
    !isCurrentBranchPinned && syncModalTrackedBranches.length >= MAX_TRACKED_FORK_BRANCHES;
  const isSyncModalDiverged = syncModalResult?.status === 'diverged';
  const syncModalParentFullName =
    syncModalFork?.parent?.full_name ||
    syncModalFork?.source?.full_name ||
    syncModalResult?.parentFullName ||
    '';

  useEffect(() => {
    if (!syncModal.isOpen || !isSyncModalDiverged) return;
    setSyncPrTitle(`Sync upstream ${syncModalParentFullName}:${syncModal.branch}`);
    setSyncPrBody(
      `Sync upstream changes from \`${syncModalParentFullName}\` into \`${syncModal.full_name}:${syncModal.branch}\`.\n\n` +
        `- Behind upstream: ${syncModalResult?.behindBy ?? 0} commits\n` +
        `- Ahead of upstream: ${syncModalResult?.aheadBy ?? 0} commits`,
    );
  }, [
    syncModal.isOpen,
    syncModal.branch,
    syncModal.full_name,
    isSyncModalDiverged,
    syncModalParentFullName,
    syncModalResult?.behindBy,
    syncModalResult?.aheadBy,
  ]);

  const sidebarStatusText = monitorLastSummary?.checkedAt
    ? t('services:forkMonitor.sidebar-last-check', {
        time: formatDistanceToNow(new Date(monitorLastSummary.checkedAt), {
          addSuffix: true,
          locale: getDateFnsLocale(language),
        }),
      })
    : lastRefreshTime
      ? `${t('forkTimeline.last-refresh')} ${formatDistanceToNow(new Date(lastRefreshTime), { addSuffix: true, locale: getDateFnsLocale(language) })}`
      : t('forkTimeline.status');

  const refreshStatusAnnouncement = forkIsRefreshing
    ? t('forkTimeline.refreshing')
    : isLoadingOrganizations
      ? t('forkTimeline.loading-organizations')
      : sidebarStatusText;

  const filterStatusAnnouncement = useMemo(() => {
    const parts = [
      t('forkTimeline.showing-displaystart-displayend-of-v3-forks', {
        displayStart,
        displayEnd,
        v3: filteredForks.length,
      }),
    ];
    if (hasActiveFilter) {
      parts.push(t('forkTimeline.filtered'));
    }
    if (batchSyncDisabledReason) {
      parts.push(batchSyncDisabledReason);
    }
    return parts.join(' ');
  }, [displayStart, displayEnd, filteredForks.length, hasActiveFilter, batchSyncDisabledReason, t]);

  const forkContextSidebar = (
    <aside
      id={isViewActive ? 'workspace-sidebar' : undefined}
      tabIndex={-1}
      data-context-sidebar="forks"
      aria-label={t('forkTimeline.fork')}
      className="context-sidebar w-full shrink-0 focus:outline-none lg:w-(--app-sidebar-width) lg:self-start"
    >
      <div className="context-sidebar-head">
        <div>
          <p className="app-side-eyebrow">{t('forkTimeline.fork-control-label')}</p>
          <h2 className="app-side-title">{t('forkTimeline.fork-status')}</h2>
        </div>
      </div>
      <ContextSidebarBody>
        <section className="app-side-section" aria-label={t('forkTimeline.status')}>
          <p className="app-section-label app-side-group-label">{t('forkTimeline.status')}</p>
          <div className="app-side-list">
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('all');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'all'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <GitFork className="h-4 w-4" />
                <span>{t('forkTimeline.all-forks')}</span>
              </span>
              <span className="app-side-count">{ownerForks.length}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('update');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'update'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <ArrowDownUp className="h-4 w-4" />
                <span>{t('forkTimeline.update-available')}</span>
              </span>
              <span className="app-side-count">{forkSyncCounts.update}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('diverged');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'diverged'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <GitCompare className="h-4 w-4" />
                <span>{t('forkTimeline.diverged')}</span>
              </span>
              <span className="app-side-count">{forkSyncCounts.diverged}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('current');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'current'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <CheckCheck className="h-4 w-4" />
                <span>{t('forkTimeline.up-to-date')}</span>
              </span>
              <span className="app-side-count">{forkSyncCounts.current}</span>
            </Button>
            {forkSyncCounts.detached > 0 && (
              <Button
                variant="ghost"
                onClick={() => {
                  setForkSyncFilter('detached');
                  setCurrentPage(1);
                }}
                aria-pressed={forkSyncFilter === 'detached'}
                className="app-side-item justify-between"
              >
                <span className="app-side-item-label">
                  <Unlink className="h-4 w-4" />
                  <span>{t('forkTimeline.detached')}</span>
                </span>
                <span className="app-side-count">{forkSyncCounts.detached}</span>
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('failed');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'failed'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <TriangleAlert className="h-4 w-4" />
                <span>{t('forkTimeline.check-failed')}</span>
              </span>
              <span className="app-side-count">{forkSyncCounts.failed}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('unchecked');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'unchecked'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <CircleHelp className="h-4 w-4" />
                <span>{t('forkTimeline.check-pending')}</span>
              </span>
              <span className="app-side-count">{forkSyncCounts.unchecked}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('has_upstream_pr');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'has_upstream_pr'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <GitPullRequest className="h-4 w-4" />
                <span>{t('forkUpstreamPrs.filter-has-upstream-pr')}</span>
              </span>
              <span className="app-side-count">{upstreamPrForkCount}</span>
            </Button>
          </div>
        </section>

        <section className="app-side-section" aria-label={t('forkHygiene.sidebar-section')}>
          <p className="app-section-label app-side-group-label">
            {t('forkHygiene.sidebar-section')}
          </p>
          <div className="app-side-list">
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('parent_archived');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'parent_archived'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <Archive className="h-4 w-4" />
                <span>{t('forkHygiene.filter-parent-archived')}</span>
              </span>
              <span className="app-side-count">{hygienePartition.parentArchivedCount}</span>
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setForkSyncFilter('stale_unmodified');
                setCurrentPage(1);
              }}
              aria-pressed={forkSyncFilter === 'stale_unmodified'}
              className="app-side-item justify-between"
            >
              <span className="app-side-item-label">
                <Clock className="h-4 w-4" />
                <span>{t('forkHygiene.filter-stale-unmodified')}</span>
              </span>
              <span className="app-side-count">{hygienePartition.staleUnmodifiedCount}</span>
            </Button>
          </div>
        </section>
      </ContextSidebarBody>
      <div className="context-sidebar-foot">
        <div className="app-side-foot-status">
          <span className="app-status-dot" aria-hidden="true" />
          <span>{sidebarStatusText}</span>
        </div>
        {monitorConfig.enabled && monitorNextRunAt && (
          <div className="text-caption text-tertiary truncate">
            {t('services:forkMonitor.sidebar-next-check', {
              time: formatDistanceToNow(new Date(monitorNextRunAt), {
                addSuffix: true,
                locale: getDateFnsLocale(language),
              }),
            })}
          </div>
        )}
        <div className="app-side-foot-meta">
          <span>{t('forkTimeline.fork-count', { count: ownerForks.length })}</span>
          <span>{t('forkTimeline.update-count', { count: forkSyncCounts.update })}</span>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <LiveStatusRegion message={refreshStatusAnnouncement} silentOnMount />
      <LiveStatusRegion message={filterStatusAnnouncement} debounceMs={300} silentOnMount />
      <div className="route-workspace">
        {forkContextSidebar}
        <div
          id={isViewActive ? 'main-content' : undefined}
          tabIndex={-1}
          className="workspace-content app-workspace-content focus:outline-none"
        >
          <div className="w-full">
            <WorkspacePageHeader
              eyebrow={t('forkTimeline.fork-control-label')}
              section={t('forkTimeline.fork')}
              title={t('forkTimeline.fork')}
              meta={
                <span className="app-workspace-meta-pill">
                  {t('forkTimeline.fork-count', { count: ownerForks.length })}
                </span>
              }
              actions={
                <div className="app-route-scope app-fork-owner-picker">
                  <span className="app-route-scope-label">{t('forkTimeline.owner')}</span>
                  <Select
                    value={activeForkOwner}
                    onValueChange={handleForkOwnerSelection}
                    disabled={!personalOwnerLogin || isLoadingOrganizations || forkIsRefreshing}
                  >
                    <SelectTrigger
                      className="app-route-scope-trigger"
                      aria-label={t('forkTimeline.owner')}
                    >
                      <UserRound className="shrink-0" />
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {forkOwnerOptions.map((owner) => (
                        <SelectItem key={owner.id} value={owner.login}>
                          {owner.isPersonal
                            ? t('forkTimeline.v1-personal', { v1: owner.login })
                            : owner.login}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {isLoadingOrganizations && (
                    <span className="app-side-inline-status">
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      <span>{t('forkTimeline.loading-organizations')}</span>
                    </span>
                  )}
                </div>
              }
            />

            {/* Search Bar */}
            <div className="ui-toolbar app-page-toolbar app-fork-search mt-3! mb-3">
              <div className="flex min-w-0 items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary" />
                  <Input
                    ref={searchInputRef}
                    type="text"
                    aria-label={t('forkTimeline.search-forks')}
                    placeholder={t('forkTimeline.search-forks-2')}
                    value={searchQuery}
                    onChange={(e) => {
                      setForkSearchQuery(e.target.value);
                      setCurrentPage(1);
                    }}
                    className="w-full pl-8 pr-8"
                  />
                  {searchQuery && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => {
                        setForkSearchQuery('');
                        setCurrentPage(1);
                      }}
                      aria-label={t('forkTimeline.clear-search')}
                      className="absolute right-1 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </Button>
                  )}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setIsMonitorModalOpen(true)}
                  className="shrink-0 gap-1.5"
                  title={t('services:forkMonitor.toolbar-button')}
                >
                  <Clock className="size-3.5" aria-hidden="true" />
                  <span className="tabular-nums">
                    {monitorConfig.enabled
                      ? t('services:forkMonitor.toolbar-enabled', {
                          minutes: monitorConfig.intervalMinutes,
                        })
                      : t('services:forkMonitor.toolbar-button')}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={openHygieneModal}
                  disabled={forkIsRefreshing || hygienePartition.candidates.length === 0}
                  className="shrink-0 gap-1.5"
                  title={t('forkHygiene.toolbar-button')}
                >
                  <Sparkles className="size-3.5" />
                  <span>{t('forkHygiene.toolbar-button')}</span>
                  {hygienePartition.candidates.length > 0 && (
                    <Badge variant="secondary" className="tabular-nums">
                      {hygienePartition.candidates.length}
                    </Badge>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={openBatchSync}
                  disabled={forkIsRefreshing || batchSyncPartition.candidates.length === 0}
                  className="shrink-0 gap-1.5"
                  title={batchSyncDisabledReason ?? t('forkBatchSync.toolbar-button')}
                  aria-label={
                    batchSyncDisabledReason
                      ? `${t('forkBatchSync.toolbar-button')}: ${batchSyncDisabledReason}`
                      : t('forkBatchSync.toolbar-button')
                  }
                >
                  <Layers className="size-3.5" />
                  <span>{t('forkBatchSync.toolbar-button')}</span>
                  {batchSyncPartition.candidates.length > 0 && (
                    <Badge variant="default" className="tabular-nums">
                      {batchSyncPartition.candidates.length}
                    </Badge>
                  )}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={handleRefresh}
                  disabled={forkIsRefreshing}
                  className="shrink-0 gap-1.5"
                  title={
                    forkIsRefreshing ? t('forkTimeline.refreshing') : t('forkTimeline.refresh')
                  }
                  aria-label={
                    forkIsRefreshing ? t('forkTimeline.refreshing') : t('forkTimeline.refresh')
                  }
                >
                  <RefreshCw className={`size-3.5 ${forkIsRefreshing ? 'animate-spin' : ''}`} />
                  <span>
                    {forkIsRefreshing ? t('forkTimeline.refreshing') : t('forkTimeline.refresh')}
                  </span>
                </Button>
                {forkIsRefreshing && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleCancelRefresh}
                    className="shrink-0 gap-1.5"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    <span>{t('common:githubStatus.cancel')}</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Results Info and Pagination Controls */}
            <div className="app-context-row-copy flex w-full min-w-0 flex-col gap-2 mb-3 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <span className="text-label-sm text-tertiary tabular-nums">
                  {t('forkTimeline.showing-displaystart-displayend-of-v3-forks', {
                    displayStart: displayStart,
                    displayEnd: displayEnd,
                    v3: filteredForks.length,
                  })}
                </span>
                {hasActiveFilter && (
                  <span className="text-label-sm text-accent-text">
                    ({t('forkTimeline.filtered')})
                  </span>
                )}
                {batchSyncDisabledReason && (
                  <span className="text-label-sm text-secondary">{batchSyncDisabledReason}</span>
                )}
              </div>

              <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2 sm:w-auto lg:w-auto lg:justify-self-end">
                {/* Items per page selector */}
                <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <span
                    id="fork-page-size-label"
                    className="whitespace-nowrap text-label-sm text-tertiary"
                  >
                    {t('forkTimeline.per-page')}
                  </span>
                  <Select
                    value={String(itemsPerPage)}
                    onValueChange={(value) => {
                      setItemsPerPage(Number(value));
                      setCurrentPage(1);
                    }}
                  >
                    <SelectTrigger
                      aria-labelledby="fork-page-size-label"
                      className="h-control w-20 max-w-20 min-w-20 shrink-0 px-2.5 text-label tabular-nums"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="20">20</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                      <SelectItem value="100">100</SelectItem>
                      <SelectItem value="200">200</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            {/* Fork List */}
            <div className="app-fork-list">
              {paginatedForks.length === 0 && (forkIsRefreshing || isLoadingOrganizations) ? (
                <TimelineCardSkeletonList
                  label={
                    isLoadingOrganizations
                      ? t('forkTimeline.loading-organizations')
                      : t('forkTimeline.refreshing')
                  }
                />
              ) : paginatedForks.length === 0 ? (
                <div className="ui-empty-state app-empty-state border-0">
                  <Package className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
                  <div className="app-empty-copy">
                    <h2 className="app-empty-title">
                      {hasActiveFilter
                        ? t('forkTimeline.no-matching-results')
                        : t('forkTimeline.no-forked-repositories')}
                    </h2>
                    <p className="app-empty-description">
                      {hasActiveFilter
                        ? t('forkTimeline.no-matching-forks-found')
                        : t('forkTimeline.no-forked-repositories-found-for-currentownerlab', {
                            currentOwnerLabel:
                              activeForkOwner || t('forkTimeline.personal-account'),
                          })}
                    </p>
                  </div>
                  {hasActiveFilter && (
                    <Button variant="secondary" onClick={clearForkFilters} className="mt-2">
                      {t('forkTimeline.clear-filters')}
                    </Button>
                  )}
                </div>
              ) : (
                paginatedForks.map((fork) => {
                  const isUnread = isForkUnread(fork.id);
                  const isWorkflowsExpanded = expandedWorkflows.has(fork.id);
                  const workflows = workflowsMap[fork.id] || [];
                  const isLoadingWf = loadingWorkflows.has(fork.id);
                  const isSyncing = syncingForks.has(fork.id);
                  const isRetrying = retryingForks.has(fork.id);
                  const runningWorkflowPaths = runningWorkflowPathsByFork.get(fork.id);
                  const enrichedSyncResult = enrichForkSyncResult(
                    forkSyncMap[fork.id],
                    fork,
                    workflowsMap[fork.id],
                  );
                  return (
                    <ForkCard
                      key={fork.id}
                      fork={fork}
                      isUnread={isUnread}
                      isWorkflowsExpanded={isWorkflowsExpanded}
                      onToggleWorkflows={() => toggleWorkflows(fork.id)}
                      onSyncUpstream={() => handleSyncUpstream(fork)}
                      onRetryCheck={() => void retryForkSyncCheck(fork)}
                      onMarkAsRead={() => markForkAsRead(fork.id)}
                      onRunWorkflow={(workflowPath, workflowName) =>
                        handleRunWorkflow(fork.id, workflowPath, workflowName)
                      }
                      workflows={workflows}
                      workflowError={workflowErrors[fork.id]}
                      workflowTriggerError={workflowTriggerErrors[fork.id]}
                      onDismissWorkflowTriggerError={() => dismissWorkflowTriggerError(fork.id)}
                      onRetryWorkflows={() => void retryLoadWorkflows(fork.id)}
                      isLoadingWorkflows={isLoadingWf}
                      isSyncing={isSyncing}
                      isRetryingCheck={isRetrying}
                      runningWorkflowPaths={runningWorkflowPaths}
                      syncResult={enrichedSyncResult}
                      trackedBranches={getForkTrackedBranches(fork)}
                      branchSnapshots={forkBranchSyncMap[fork.id]}
                      upstreamPrs={upstreamPrsMap[fork.id]}
                      cleaningPrBranches={cleaningPrBranches}
                      onSyncBranch={(branch) => void handleSyncUpstream(fork, branch)}
                      onManageBranches={() => void handleSyncUpstream(fork)}
                      onUnpinBranch={(branch) => toggleTrackedBranch(fork.id, branch)}
                      onCleanPrBranch={(pr) => void cleanMergedPrBranch(fork, pr)}
                      language={language}
                    />
                  );
                })
              )}
            </div>

            {/* Bottom Pagination */}
            <PaginationBar
              currentPage={clampedPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
              labels={{
                first: t('forkTimeline.first-page'),
                previous: t('forkTimeline.previous-page'),
                next: t('forkTimeline.next-page'),
                last: t('forkTimeline.last-page'),
              }}
            />
          </div>
        </div>
      </div>

      {/* Single-Fork Sync Branch Modal */}
      <Modal
        isOpen={syncModal.isOpen}
        closeDisabled={isCreatingSyncPr}
        onClose={() => setSyncModal((prev) => ({ ...prev, isOpen: false }))}
        title={t('forkTimeline.sync-upstream')}
        maxWidth="max-w-2xl"
        scrollable
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              disabled={isCreatingSyncPr}
              onClick={() => setSyncModal((prev) => ({ ...prev, isOpen: false }))}
            >
              {t('forkTimeline.cancel')}
            </Button>
            {isSyncModalDiverged ? (
              <>
                <Button
                  variant="ghost"
                  onClick={confirmSyncUpstream}
                  disabled={
                    isFetchingBranches ||
                    !syncModal.branch ||
                    isCreatingSyncPr ||
                    syncModalResult?.status === 'upstream_missing'
                  }
                >
                  {t('forkSyncPr.try-direct-merge')}
                </Button>
                {existingSyncPr || createdSyncPr ? (
                  <Button asChild variant="primary" className="gap-1.5">
                    <a
                      href={(createdSyncPr ?? existingSyncPr)!.html_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <GitPullRequest className="size-3.5" aria-hidden="true" />
                      <span>{t('forkSyncPr.open-pr-on-github')}</span>
                    </a>
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    onClick={() => void createSyncPr(syncPrTitle, syncPrBody)}
                    disabled={
                      isFetchingBranches ||
                      !syncModal.branch ||
                      isCreatingSyncPr ||
                      syncModalResult?.status === 'upstream_missing'
                    }
                    className="gap-1.5"
                  >
                    {isCreatingSyncPr ? (
                      <LoaderCircle className="size-3.5 animate-spin" />
                    ) : (
                      <GitPullRequest className="size-3.5" />
                    )}
                    <span>{t('forkSyncPr.create-sync-pr-recommended')}</span>
                  </Button>
                )}
              </>
            ) : (
              <Button
                variant="primary"
                onClick={confirmSyncUpstream}
                disabled={
                  isFetchingBranches ||
                  !syncModal.branch ||
                  syncModalResult?.status === 'upstream_missing'
                }
              >
                {t('forkTimeline.sync-branch')}
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-4">
          <p className="text-label text-secondary">
            {t('forkTimeline.select-the-branch-to-merge-upstream-changes-into', {
              v1: syncModal.full_name,
            })}
          </p>

          {isSyncModalBranchChecking && (
            <div className="flex items-center gap-2 rounded-md border border-subtle bg-sunken px-3 py-2 text-label-sm text-secondary">
              <LoaderCircle className="size-3.5 animate-spin shrink-0" aria-hidden="true" />
              <span>
                {t('forkPinnedBranches.checking-branch-diff', { branch: syncModal.branch })}
              </span>
            </div>
          )}

          {syncModalResult && (
            <div className="ui-inset-surface p-3 space-y-2 text-label-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant={
                    syncModalResult.status === 'diverged' ||
                    syncModalResult.status === 'check_failed'
                      ? 'destructive'
                      : syncModalResult.status === 'identical'
                        ? 'success'
                        : syncModalResult.status === 'ahead' ||
                            syncModalResult.status === 'upstream_missing'
                          ? 'outline'
                          : 'default'
                  }
                >
                  {syncModalResult.status === 'diverged'
                    ? t('forkCard.status-diverged')
                    : syncModalResult.status === 'identical'
                      ? t('forkCard.status-up-to-date')
                      : syncModalResult.status === 'ahead'
                        ? t('forkCard.status-ahead')
                        : syncModalResult.status === 'upstream_missing'
                          ? t('forkCard.status-upstream-missing')
                          : syncModalResult.status === 'check_failed'
                            ? t('forkCard.status-check-failed')
                            : t('forkCard.status-behind')}
                </Badge>
                {syncModalResult.behindBy > 0 && (
                  <span className="text-secondary tabular-nums">
                    {t('forkCard.commits-behind', { count: syncModalResult.behindBy })}
                  </span>
                )}
                {syncModalResult.aheadBy > 0 && (
                  <span className="text-secondary tabular-nums">
                    {t('forkCard.commits-ahead', { count: syncModalResult.aheadBy })}
                  </span>
                )}
              </div>

              {syncModalResult.status === 'diverged' && (
                <div className="flex items-start gap-1.5 text-destructive">
                  <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{t('forkTimeline.sync-modal-diverged-warning')}</span>
                </div>
              )}

              {syncModalResult.status === 'upstream_missing' && (
                <div className="flex items-start gap-1.5 text-secondary">
                  <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    {t('forkTimeline.sync-modal-upstream-branch-missing', {
                      branch: syncModal.branch,
                    })}
                  </span>
                </div>
              )}

              {syncModalResult.riskSignals.totalChangedFiles > 0 && (
                <p className="text-secondary tabular-nums">
                  {t('forkTimeline.sync-modal-file-summary', {
                    removed: syncModalResult.riskSignals.removedFilesCount,
                    total: syncModalResult.riskSignals.totalChangedFiles,
                  })}
                </p>
              )}

              {syncModalResult.riskSignals.highDeletionRisk && (
                <div className="flex items-start gap-1.5 text-destructive">
                  <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>
                    {t('forkTimeline.sync-modal-high-deletion-warning', {
                      count: syncModalResult.riskSignals.removedFilesCount,
                    })}
                  </span>
                </div>
              )}

              {(syncModalResult.riskSignals.workflowFilesChanged ||
                syncModalResult.riskSignals.hasActiveWorkflows) && (
                <div className="flex items-start gap-1.5 text-secondary">
                  <TriangleAlert className="size-3.5 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{t('forkTimeline.sync-modal-workflow-notice')}</span>
                </div>
              )}

              {syncModalResult.compareUrl && (
                <a
                  href={syncModalResult.compareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-accent-text hover:underline"
                >
                  <GitCompare className="size-3.5" aria-hidden="true" />
                  <span>{t('forkCard.compare-changes')}</span>
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              )}
            </div>
          )}

          {syncModalResult && (
            <ForkDiffPreviewPanel
              diffPreview={syncModalResult.diffPreview}
              language={language}
              onRetryCheck={
                syncModalFork
                  ? () => void retryForkSyncCheck(syncModalFork, syncModal.branch)
                  : undefined
              }
              isRetryingCheck={
                isSyncModalBranchChecking ||
                (syncModalFork ? retryingForks.has(syncModalFork.id) : false)
              }
            />
          )}

          <div className="flex flex-col gap-1.5">
            <span id="fork-target-branch-label" className="text-label font-medium text-foreground">
              {t('forkTimeline.target-branch')}
            </span>
            {isFetchingBranches ? (
              <div className="flex items-center gap-2 py-2 text-label text-secondary">
                <LoaderCircle className="size-4 animate-spin" />
                <span>{t('forkTimeline.loading-branches')}</span>
              </div>
            ) : (
              <Select value={syncModal.branch} onValueChange={handleSyncModalBranchChange}>
                <SelectTrigger
                  aria-labelledby="fork-target-branch-label"
                  className="app-fork-branch-select w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {syncModalBranches.length > 0 ? (
                    syncModalBranches.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))
                  ) : (
                    <SelectItem value={syncModal.branch}>{syncModal.branch}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            )}
          </div>

          {isNonDefaultSyncBranch && syncModalFork && (
            <div className="ui-inset-surface flex items-center justify-between gap-3 px-3.5 py-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <label
                  htmlFor="fork-pin-branch-switch"
                  className="inline-flex items-center gap-1.5 text-label-sm font-medium text-foreground cursor-pointer"
                >
                  <Pin className="size-3.5 text-accent-text shrink-0" aria-hidden="true" />
                  <span>{t('forkPinnedBranches.pin-toggle-label')}</span>
                </label>
                <p className="text-caption text-tertiary tabular-nums">
                  {isPinLimitReached
                    ? t('forkPinnedBranches.limit-reached', { max: MAX_TRACKED_FORK_BRANCHES })
                    : t('forkPinnedBranches.pin-toggle-hint', {
                        count: syncModalTrackedBranches.length,
                        max: MAX_TRACKED_FORK_BRANCHES,
                      })}
                </p>
              </div>
              <Switch
                id="fork-pin-branch-switch"
                checked={isCurrentBranchPinned}
                disabled={isPinLimitReached}
                onCheckedChange={() => toggleTrackedBranch(syncModalFork.id, syncModal.branch)}
                aria-label={t('forkPinnedBranches.pin-toggle-label')}
              />
            </div>
          )}

          {isNonDefaultSyncBranch && (
            <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning-tint px-3 py-2 text-label-sm text-foreground">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span>
                {t('services:forkTimeline.non-default-branch-notice', {
                  defaultBranch: syncModalDefaultBranch,
                  branch: syncModal.branch,
                })}
              </span>
            </div>
          )}

          {isSyncModalDiverged && (
            <div className="space-y-3 rounded-lg border border-subtle bg-sunken p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-label font-semibold text-foreground">
                  <GitPullRequest className="size-4 text-accent-text" />
                  {t('forkSyncPr.recommended-section-title')}
                </span>
                {isCheckingSyncPr && (
                  <span className="inline-flex items-center gap-1 text-caption text-tertiary">
                    <LoaderCircle className="size-3 animate-spin" />
                    {t('forkSyncPr.checking-existing')}
                  </span>
                )}
              </div>

              {existingSyncPr || createdSyncPr ? (
                <div className="flex items-center justify-between gap-2 rounded-md border border-success/30 bg-success-tint px-3 py-2 text-label-sm">
                  <span className="truncate text-foreground">
                    {t('forkSyncPr.existing-pr-notice', {
                      number: (createdSyncPr ?? existingSyncPr)!.number,
                    })}
                  </span>
                  <a
                    href={(createdSyncPr ?? existingSyncPr)!.html_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-medium text-accent-text hover:underline"
                  >
                    <span>{t('forkSyncPr.open-pr-on-github')}</span>
                    <ExternalLink className="size-3" />
                  </a>
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <label
                      htmlFor="fork-sync-pr-title"
                      className="block text-caption text-secondary"
                    >
                      {t('forkSyncPr.pr-title-label')}
                    </label>
                    <Input
                      id="fork-sync-pr-title"
                      value={syncPrTitle}
                      onChange={(e) => setSyncPrTitle(e.target.value)}
                      className="h-control text-label-sm"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="fork-sync-pr-body"
                      className="block text-caption text-secondary"
                    >
                      {t('forkSyncPr.pr-body-label')}
                    </label>
                    <Textarea
                      id="fork-sync-pr-body"
                      rows={3}
                      value={syncPrBody}
                      onChange={(e) => setSyncPrBody(e.target.value)}
                      className="text-caption"
                    />
                  </div>
                  <p className="text-caption text-tertiary">
                    {t('forkSyncPr.conflict-resolution-note')}
                  </p>
                </>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Safe Batch Sync Modal */}
      <ForkBatchSyncModal
        isOpen={isBatchSyncOpen}
        onClose={closeBatchSync}
        candidates={batchSyncPartition.candidates}
        excludedCount={batchSyncPartition.excludedCount}
        batchSyncState={batchSyncState}
        onStartBatchSync={(targets) => void runSafeBatchSync(targets)}
        onCancelBatchSync={cancelSafeBatchSync}
      />

      {/* Fork Hygiene Cleanup Modal */}
      <ForkHygieneCleanupModal
        isOpen={isHygieneModalOpen}
        onClose={closeHygieneModal}
        candidates={hygienePartition.candidates}
        runState={hygieneRunState}
        onStartCleanup={(forkIds, mode) => void runHygieneCleanup(forkIds, mode)}
        onCancelCleanup={cancelHygieneCleanup}
      />

      {/* Fork Scheduled Monitor Settings Modal */}
      <ForkMonitorSettingsModal
        isOpen={isMonitorModalOpen}
        onClose={() => setIsMonitorModalOpen(false)}
        config={monitorConfig}
        lastSummary={monitorLastSummary}
        nextRunAt={monitorNextRunAt}
        schedulerMode={monitorSchedulerMode}
        isMonitoringNow={isMonitoringNow}
        language={language}
        onSave={updateMonitorConfig}
        onRunNow={runMonitorNow}
      />
    </>
  );
};
