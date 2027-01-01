import { getDateFnsLocale, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import React, { memo, useEffect, useState } from 'react';
import {
  ExternalLink,
  GitFork,
  GitBranch,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Folder,
  Play,
  LoaderCircle,
  TriangleAlert,
  GitCompare,
  GitPullRequest,
  GitMerge,
  CircleCheck,
  CircleX,
  Clock,
  Trash2,
  Pin,
  PinOff,
  RotateCcw,
  X,
  CloudCog,
} from 'lucide-react';
import type {
  ForkRepo,
  ForkSyncCheckResult,
  UpstreamContributionPr,
  WorkflowDefinition,
} from '../types';
import type { ForkSyncSnapshot } from '../store/slices/timelineSlice';
import type { WorkflowTriggerErrorState } from '../features/forks/hooks/useForkTimelineActions';
import {
  normalizeWorkflowState,
  type WorkflowDisabledReason,
} from '../features/forks/application/forkWorkflowStatus';
import {
  findManagedCloudSyncWorkflow,
  getForkCloudSyncSkipReason,
} from '../features/forks/application/forkCloudSyncWorkflow';
import { ForkCloudSyncModal } from '../features/forks/components/ForkCloudSyncModal';
import { formatDistanceToNow } from 'date-fns';
import { Button } from './ui/button';
import { CardPrimaryTrigger } from './ui/card';
import { Badge } from './ui/badge';

interface ForkCardProps {
  fork: ForkRepo;
  isUnread: boolean;
  isWorkflowsExpanded: boolean;
  onToggleWorkflows: () => void;
  onSyncUpstream: () => void;
  onRetryCheck?: () => void;
  onMarkAsRead: () => void;
  onRunWorkflow: (workflowPath: string, workflowName: string) => void;
  workflows: WorkflowDefinition[];
  workflowError?: string;
  workflowTriggerError?: WorkflowTriggerErrorState;
  onDismissWorkflowTriggerError?: () => void;
  onRetryWorkflows?: () => void;
  isLoadingWorkflows: boolean;
  isSyncing: boolean;
  isRetryingCheck?: boolean;
  isRunningWorkflow?: boolean;
  runningWorkflowPaths?: ReadonlySet<string>;
  syncResult?: ForkSyncCheckResult | ForkSyncSnapshot;
  trackedBranches?: string[];
  branchSnapshots?: Record<string, ForkSyncSnapshot>;
  upstreamPrs?: UpstreamContributionPr[];
  cleaningPrBranches?: ReadonlySet<string>;
  onSyncBranch?: (branch: string) => void;
  onManageBranches?: () => void;
  onUnpinBranch?: (branch: string) => void;
  onCleanPrBranch?: (pr: UpstreamContributionPr) => void;
  language: AppLanguage;
}

const ForkCard: React.FC<ForkCardProps> = memo(
  ({
    fork,
    isUnread,
    isWorkflowsExpanded,
    onToggleWorkflows,
    onSyncUpstream,
    onRetryCheck,
    onMarkAsRead,
    onRunWorkflow,
    workflows,
    workflowError,
    workflowTriggerError,
    onDismissWorkflowTriggerError,
    onRetryWorkflows,
    isLoadingWorkflows,
    isSyncing,
    isRetryingCheck = false,
    isRunningWorkflow = false,
    runningWorkflowPaths,
    syncResult,
    trackedBranches = [],
    branchSnapshots,
    upstreamPrs = [],
    cleaningPrBranches,
    onSyncBranch,
    onManageBranches,
    onUnpinBranch,
    onCleanPrBranch,
    language,
  }) => {
    const t = useT('releases');
    const [isPrsExpanded, setIsPrsExpanded] = useState(false);
    const [isCloudSyncOpen, setIsCloudSyncOpen] = useState(false);
    const [cloudSyncOverride, setCloudSyncOverride] = useState<'installed' | 'uninstalled' | null>(
      null,
    );
    useEffect(() => {
      setCloudSyncOverride(null);
    }, [workflows]);
    const defaultBranch = fork.default_branch || 'main';
    const managedCloudSync = findManagedCloudSyncWorkflow(workflows);
    const isCloudSyncInstalled =
      cloudSyncOverride === 'installed'
        ? true
        : cloudSyncOverride === 'uninstalled'
          ? false
          : managedCloudSync.installed;
    const isCloudSyncActive =
      cloudSyncOverride === 'installed'
        ? true
        : Boolean(managedCloudSync.normalizedState?.isActive);
    const cloudSyncSkipReason = getForkCloudSyncSkipReason(fork);
    const cloudSyncDisabledTitle =
      cloudSyncSkipReason === 'fork_archived' || cloudSyncSkipReason === 'parent_archived'
        ? t('services:forkCloudSync.card-unavailable-archived')
        : cloudSyncSkipReason === 'no_upstream'
          ? t('services:forkCloudSync.card-unavailable-no-upstream')
          : undefined;

    const sourceFullName =
      fork.source?.full_name || fork.parent?.full_name || syncResult?.parentFullName || '';
    const parentUrl = fork.parent?.html_url || fork.source?.html_url || syncResult?.parentHtmlUrl;
    const status = syncResult?.status ?? 'unchecked';
    const checkedAtDate = parseValidDate(
      syncResult && 'checkedAt' in syncResult ? syncResult.checkedAt : undefined,
    );
    const riskSignals = syncResult?.riskSignals;
    const isForkArchived = Boolean(fork.archived || riskSignals?.forkArchived);
    const isParentArchived = Boolean(
      fork.parent?.archived ||
      fork.source?.archived ||
      syncResult?.parentArchived ||
      riskSignals?.parentArchived,
    );
    const isArchived = isForkArchived || isParentArchived;
    const isDiverged = status === 'diverged';
    const canSync = (status === 'behind' || isDiverged) && !isArchived;

    const syncButtonLabel = canSync
      ? isDiverged
        ? t('forkSyncPr.create-sync-pr')
        : t('forkCard.update-branch')
      : isForkArchived
        ? t('forkHygiene.badge-fork-archived')
        : isParentArchived
          ? t('forkHygiene.badge-parent-archived')
          : status === 'identical' || status === 'ahead'
            ? t('forkCard.already-up-to-date')
            : status === 'detached'
              ? t('forkCard.status-detached')
              : status === 'upstream_missing'
                ? t('forkCard.status-upstream-missing')
                : status === 'check_failed'
                  ? t('forkCard.status-check-failed')
                  : t('forkTimeline.check-pending');

    const renderStatusBadge = (
      branchStatus: ForkSyncCheckResult['status'] | 'unchecked' = status,
      errorReason: string | undefined = syncResult?.errorReason,
    ) => {
      switch (branchStatus) {
        case 'behind':
          return <Badge variant="default">{t('forkCard.status-behind')}</Badge>;
        case 'diverged':
          return <Badge variant="destructive">{t('forkCard.status-diverged')}</Badge>;
        case 'ahead':
          return <Badge variant="outline">{t('forkCard.status-ahead')}</Badge>;
        case 'identical':
          return <Badge variant="success">{t('forkCard.status-up-to-date')}</Badge>;
        case 'detached':
          return <Badge variant="outline">{t('forkCard.status-detached')}</Badge>;
        case 'upstream_missing':
          return <Badge variant="outline">{t('forkCard.status-upstream-missing')}</Badge>;
        case 'check_failed':
          return (
            <Badge variant="destructive" title={errorReason}>
              {t('forkCard.status-check-failed')}
            </Badge>
          );
        default:
          return <Badge variant="secondary">{t('forkCard.status-check-pending')}</Badge>;
      }
    };

    const renderPrStateBadge = (pr: UpstreamContributionPr) => {
      switch (pr.state) {
        case 'MERGED':
          return (
            <Badge variant="success" className="gap-1">
              <GitMerge className="size-3" aria-hidden="true" />
              <span>{t('forkUpstreamPrs.state-merged')}</span>
            </Badge>
          );
        case 'CLOSED':
          return <Badge variant="secondary">{t('forkUpstreamPrs.state-closed')}</Badge>;
        default:
          if (pr.isDraft) {
            return (
              <Badge variant="secondary" className="gap-1">
                <GitPullRequest className="size-3" aria-hidden="true" />
                <span>{t('forkUpstreamPrs.state-draft')}</span>
              </Badge>
            );
          }
          return (
            <Badge variant="default" className="gap-1">
              <GitPullRequest className="size-3" aria-hidden="true" />
              <span>{t('forkUpstreamPrs.state-open')}</span>
            </Badge>
          );
      }
    };

    const renderPrReviewBadge = (pr: UpstreamContributionPr) => {
      switch (pr.reviewDecision) {
        case 'APPROVED':
          return <Badge variant="success">{t('forkUpstreamPrs.review-approved')}</Badge>;
        case 'CHANGES_REQUESTED':
          return (
            <Badge variant="destructive">{t('forkUpstreamPrs.review-changes-requested')}</Badge>
          );
        case 'REVIEW_REQUIRED':
          return <Badge variant="outline">{t('forkUpstreamPrs.review-required')}</Badge>;
        default:
          return null;
      }
    };

    const renderPrCiBadge = (pr: UpstreamContributionPr) => {
      switch (pr.ciStatus) {
        case 'SUCCESS':
          return (
            <Badge variant="success" className="gap-1">
              <CircleCheck className="size-3" aria-hidden="true" />
              <span>{t('forkUpstreamPrs.ci-success')}</span>
            </Badge>
          );
        case 'FAILURE':
        case 'ERROR':
          return (
            <Badge variant="destructive" className="gap-1">
              <CircleX className="size-3" aria-hidden="true" />
              <span>{t('forkUpstreamPrs.ci-failure')}</span>
            </Badge>
          );
        case 'PENDING':
        case 'EXPECTED':
          return (
            <Badge variant="outline" className="gap-1">
              <Clock className="size-3" aria-hidden="true" />
              <span>{t('forkUpstreamPrs.ci-pending')}</span>
            </Badge>
          );
        default:
          return null;
      }
    };

    return (
      <div
        className={`fork-card ui-card transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
          isWorkflowsExpanded ? 'bg-raised shadow-elev-1' : ''
        }`}
      >
        {/* Header */}
        <div className="relative px-3.5 py-3 sm:px-4">
          <div className="flex items-stretch justify-between gap-3">
            <div className="flex items-center min-w-0 flex-1">
              <span className="app-unread-marker-slot" aria-hidden="true">
                {isUnread && <span className="app-unread-marker" />}
              </span>
              <div className="app-list-row-icon flex items-center justify-center shrink-0">
                <GitFork aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1 ml-2.5">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <h2 className={`app-list-row-title min-w-0 ${isUnread ? '' : 'truncate'}`}>
                    {isUnread ? (
                      <CardPrimaryTrigger
                        onClick={onMarkAsRead}
                        aria-label={`${fork.name}, ${t('common:cardActions.mark-as-read')}`}
                        className="max-w-full truncate"
                      >
                        <span className="truncate">{fork.name}</span>
                      </CardPrimaryTrigger>
                    ) : (
                      fork.name
                    )}
                  </h2>
                  {fork.language && (
                    <span className="app-list-row-tag shrink-0">{fork.language}</span>
                  )}
                  {renderStatusBadge()}
                  {syncResult && syncResult.behindBy > 0 && (
                    <span className="text-label-sm text-secondary tabular-nums">
                      {t('forkCard.commits-behind', { count: syncResult.behindBy })}
                    </span>
                  )}
                  {syncResult && syncResult.aheadBy > 0 && (
                    <span className="text-label-sm text-secondary tabular-nums">
                      {t('forkCard.commits-ahead', { count: syncResult.aheadBy })}
                    </span>
                  )}
                  {riskSignals?.highDeletionRisk && (
                    <Badge variant="destructive" className="gap-1">
                      <TriangleAlert className="size-3" aria-hidden="true" />
                      <span>
                        {t('forkCard.risk-high-deletions', {
                          count: riskSignals.removedFilesCount,
                        })}
                      </span>
                    </Badge>
                  )}
                  {riskSignals?.workflowFilesChanged && (
                    <Badge variant="outline" className="gap-1">
                      <TriangleAlert className="size-3" aria-hidden="true" />
                      <span>{t('forkCard.risk-workflow-changes')}</span>
                    </Badge>
                  )}
                  {riskSignals?.hasActiveWorkflows && (
                    <Badge variant="outline">{t('forkCard.risk-active-workflows')}</Badge>
                  )}
                  {isForkArchived && (
                    <Badge variant="outline">{t('forkHygiene.badge-fork-archived')}</Badge>
                  )}
                  {isParentArchived && (
                    <Badge variant="outline">{t('forkHygiene.badge-parent-archived')}</Badge>
                  )}
                  {isCloudSyncInstalled && (
                    <button
                      type="button"
                      data-testid="fork-card-cloud-sync-badge"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsCloudSyncOpen(true);
                        onMarkAsRead();
                      }}
                      className={`relative z-10 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-caption font-medium transition-colors cursor-pointer ${
                        isCloudSyncActive
                          ? 'border-status-green/35 bg-status-green/10 text-status-green hover:bg-status-green/15'
                          : 'border-warning/35 bg-warning-tint text-warning hover:bg-warning-tint/80'
                      }`}
                    >
                      {isCloudSyncActive ? (
                        <CircleCheck className="size-3" aria-hidden="true" />
                      ) : (
                        <CloudCog className="size-3" aria-hidden="true" />
                      )}
                      <span>
                        {isCloudSyncActive
                          ? t('services:forkCloudSync.badge-enabled')
                          : t('services:forkCloudSync.badge-disabled')}
                      </span>
                    </button>
                  )}
                  {upstreamPrs.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsPrsExpanded((previous) => !previous);
                        onMarkAsRead();
                      }}
                      aria-expanded={isPrsExpanded}
                      className="relative z-10 inline-flex items-center gap-1 rounded-full border border-accent-text/25 bg-accent-tint px-2 py-0.5 text-caption font-medium text-accent-text hover:bg-accent-tint/80 transition-colors cursor-pointer"
                    >
                      <GitPullRequest className="size-3" aria-hidden="true" />
                      <span className="tabular-nums">
                        {t('forkUpstreamPrs.summary-badge', { count: upstreamPrs.length })}
                      </span>
                      {isPrsExpanded ? (
                        <ChevronUp className="size-3" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="size-3" aria-hidden="true" />
                      )}
                    </button>
                  )}
                </div>
                <p className="app-list-row-meta font-mono truncate mt-0.5">{fork.full_name}</p>
                <div className="app-list-row-meta mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  {sourceFullName && (
                    <span className="inline-flex items-center gap-1 min-w-0">
                      <span>{t('forkCard.forked-from')}</span>
                      {parentUrl ? (
                        <a
                          href={parentUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="relative z-10 text-accent-text hover:underline font-mono truncate"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMarkAsRead();
                          }}
                        >
                          {sourceFullName}
                        </a>
                      ) : (
                        <span className="text-accent-text font-mono truncate">
                          {sourceFullName}
                        </span>
                      )}
                    </span>
                  )}
                  {syncResult?.compareUrl && (
                    <a
                      href={syncResult.compareUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="relative z-10 inline-flex items-center gap-1 text-accent-text hover:underline shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMarkAsRead();
                      }}
                    >
                      <GitCompare className="size-3" aria-hidden="true" />
                      <span>{t('forkCard.compare-changes')}</span>
                    </a>
                  )}
                  {status === 'check_failed' && syncResult?.errorReason && (
                    <span
                      className="text-destructive truncate max-w-md"
                      title={syncResult.errorReason}
                    >
                      {syncResult.errorReason}
                    </span>
                  )}
                  {checkedAtDate && status !== 'unchecked' && (
                    <span className="text-tertiary tabular-nums">
                      {t('services:forkCard.last-checked', {
                        time: formatDistanceToNow(checkedAtDate, {
                          addSuffix: true,
                          locale: getDateFnsLocale(language),
                        }),
                      })}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-4 shrink-0 self-stretch">
              <div className="hidden md:flex md:w-[168px] shrink-0 flex-col justify-center gap-1.5 text-label-sm text-tertiary tabular-nums">
                <div className="flex min-w-0 items-center gap-1.5">
                  <RefreshCw className="size-3.5 shrink-0" />
                  <span className="truncate">
                    {fork.updated_at
                      ? formatDistanceToNow(new Date(fork.updated_at), {
                          addSuffix: true,
                          locale: getDateFnsLocale(language),
                        })
                      : '-'}
                  </span>
                </div>
                {fork.source?.updated_at && (
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GitFork className="size-3.5 shrink-0" />
                    <span className="truncate">
                      {formatDistanceToNow(new Date(fork.source.updated_at), {
                        addSuffix: true,
                        locale: getDateFnsLocale(language),
                      })}
                    </span>
                  </div>
                )}
              </div>
              <div className="app-row-actions relative z-10 flex items-center shrink-0 xl:grid xl:w-auto xl:grid-cols-[2rem_7.75rem_9.5rem_8.75rem_2rem] xl:items-center xl:justify-items-end">
                <div className="flex items-center justify-center xl:w-8">
                  {(status === 'check_failed' || status === 'unchecked') && onRetryCheck && (
                    <Button
                      variant="ghost"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRetryCheck();
                        onMarkAsRead();
                      }}
                      disabled={isRetryingCheck}
                      className="app-row-action"
                      title={
                        status === 'check_failed'
                          ? t('forkCard.retry-check')
                          : t('services:forkCard.check-status')
                      }
                      aria-label={
                        status === 'check_failed'
                          ? t('forkCard.retry-check')
                          : t('services:forkCard.check-status')
                      }
                    >
                      {isRetryingCheck ? (
                        <LoaderCircle className="size-3.5 animate-spin" />
                      ) : status === 'check_failed' ? (
                        <RotateCcw className="size-3.5" />
                      ) : (
                        <GitCompare className="size-3.5" />
                      )}
                    </Button>
                  )}
                </div>

                {/* Workflows dropdown */}
                <div className="flex items-center justify-end xl:w-full">
                  <Button
                    variant={isWorkflowsExpanded ? 'secondary' : 'ghost'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleWorkflows();
                      onMarkAsRead();
                    }}
                    className="app-row-action app-row-action--label min-w-0 max-w-full shrink-0 whitespace-nowrap"
                    title={
                      isWorkflowsExpanded
                        ? t('forkCard.hide-workflows')
                        : t('forkCard.show-workflows')
                    }
                    aria-label={
                      isWorkflowsExpanded
                        ? t('forkCard.hide-workflows')
                        : t('forkCard.show-workflows')
                    }
                    data-fork-action-label
                    aria-expanded={isWorkflowsExpanded}
                  >
                    {isWorkflowsExpanded ? (
                      <FolderOpen className="size-3.5 shrink-0" />
                    ) : (
                      <Folder className="size-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 truncate text-label-sm font-medium">
                      {t('forkCard.workflows')}
                    </span>
                    {isWorkflowsExpanded ? (
                      <ChevronUp className="size-3 shrink-0" />
                    ) : (
                      <ChevronDown className="size-3 shrink-0" />
                    )}
                  </Button>
                </div>

                {/* Standalone Manage Branches button — always enabled when not archived or syncing */}
                <div className="flex items-center justify-end xl:w-full">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (onManageBranches) {
                        onManageBranches();
                      } else {
                        onSyncUpstream();
                      }
                      onMarkAsRead();
                    }}
                    disabled={isSyncing || isArchived}
                    className="app-row-action app-row-action--label min-w-0 max-w-full whitespace-nowrap disabled:cursor-not-allowed"
                    title={
                      isArchived
                        ? fork.archived
                          ? t('forkHygiene.badge-fork-archived')
                          : t('forkHygiene.badge-parent-archived')
                        : t('forkCard.manage-branches')
                    }
                    aria-label={t('forkCard.manage-branches')}
                    data-fork-action-label
                  >
                    <GitBranch className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate text-label-sm font-medium">
                      {t('forkCard.manage-branches')}
                    </span>
                  </Button>
                </div>

                {/* Sync Upstream / Create Sync PR button */}
                <div className="flex items-center justify-end xl:w-full">
                  <Button
                    variant={canSync && isDiverged ? 'secondary' : 'ghost'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSyncUpstream();
                      onMarkAsRead();
                    }}
                    disabled={isSyncing || !canSync}
                    className={`app-row-action ${canSync && isDiverged ? 'app-row-action--label min-w-0 max-w-full whitespace-nowrap' : ''} disabled:cursor-not-allowed ${
                      canSync ? '' : 'opacity-45'
                    } ${isSyncing ? 'opacity-50' : ''}`}
                    title={syncButtonLabel}
                    aria-label={syncButtonLabel}
                    data-fork-action-label
                  >
                    {isSyncing ? (
                      <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
                    ) : isDiverged && canSync ? (
                      <>
                        <GitPullRequest className="size-3.5 shrink-0" />
                        <span className="min-w-0 truncate text-label-sm font-medium">
                          {t('forkSyncPr.create-sync-pr')}
                        </span>
                      </>
                    ) : (
                      <RefreshCw className="size-3.5" />
                    )}
                  </Button>
                </div>

                {/* View on GitHub link */}
                <div className="flex items-center justify-center xl:w-8">
                  <a
                    href={fork.html_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="app-row-action"
                    title={t('forkCard.view-on-github')}
                    aria-label={t('forkCard.view-on-github')}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMarkAsRead();
                    }}
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Inline Pinned Branches Strip */}
        {trackedBranches.length > 0 && (
          <div className="relative z-10 px-3.5 sm:px-4 pb-3">
            <div className="ui-inset-surface divide-y divide-subtle">
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-caption text-tertiary">
                <span className="inline-flex items-center gap-1.5 font-medium text-secondary">
                  <Pin className="size-3" aria-hidden="true" />
                  <span>{t('forkPinnedBranches.strip-title')}</span>
                </span>
                <span className="tabular-nums">
                  {t('forkPinnedBranches.branch-count', { count: trackedBranches.length + 1 })}
                </span>
              </div>
              {[defaultBranch, ...trackedBranches].map((branchName) => {
                const isDefaultBranchRow = branchName === defaultBranch;
                const rowSnapshot = isDefaultBranchRow ? syncResult : branchSnapshots?.[branchName];
                const rowStatus = rowSnapshot?.status ?? 'unchecked';
                const rowCanSync =
                  (rowStatus === 'behind' || rowStatus === 'diverged') && !isArchived;
                return (
                  <div
                    key={branchName}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-label-sm"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <GitBranch className="size-3.5 text-tertiary shrink-0" aria-hidden="true" />
                      <span className="font-mono font-medium text-foreground truncate">
                        {branchName}
                      </span>
                      <Badge variant="outline" className="text-caption">
                        {isDefaultBranchRow
                          ? t('forkPinnedBranches.default-badge')
                          : t('forkPinnedBranches.pinned-badge')}
                      </Badge>
                      {renderStatusBadge(rowStatus, rowSnapshot?.errorReason)}
                      {rowSnapshot && rowSnapshot.behindBy > 0 && (
                        <span className="text-caption text-secondary tabular-nums">
                          {t('forkCard.commits-behind', { count: rowSnapshot.behindBy })}
                        </span>
                      )}
                      {rowSnapshot && rowSnapshot.aheadBy > 0 && (
                        <span className="text-caption text-secondary tabular-nums">
                          {t('forkCard.commits-ahead', { count: rowSnapshot.aheadBy })}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {rowSnapshot?.compareUrl && (
                        <a
                          href={rowSnapshot.compareUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-caption text-accent-text hover:underline"
                          title={t('forkCard.compare-changes')}
                        >
                          <GitCompare className="size-3" aria-hidden="true" />
                        </a>
                      )}
                      {onSyncBranch && (
                        <Button
                          type="button"
                          variant={rowCanSync ? 'secondary' : 'ghost'}
                          size="sm"
                          disabled={isSyncing || !rowCanSync}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSyncBranch(branchName);
                            onMarkAsRead();
                          }}
                          title={
                            rowCanSync
                              ? rowStatus === 'diverged'
                                ? t('forkSyncPr.create-sync-pr')
                                : t('forkCard.update-branch')
                              : isArchived
                                ? fork.archived
                                  ? t('forkHygiene.badge-fork-archived')
                                  : t('forkHygiene.badge-parent-archived')
                                : rowStatus === 'identical' || rowStatus === 'ahead'
                                  ? t('forkCard.already-up-to-date')
                                  : rowStatus === 'upstream_missing'
                                    ? t('forkCard.status-upstream-missing')
                                    : rowStatus === 'detached'
                                      ? t('forkCard.status-detached')
                                      : rowStatus === 'check_failed'
                                        ? t('forkCard.status-check-failed')
                                        : t('forkTimeline.check-pending')
                          }
                          className={`h-6 px-2 text-caption gap-1 disabled:cursor-not-allowed ${
                            rowCanSync ? '' : 'opacity-45'
                          }`}
                        >
                          <RefreshCw className="size-3" aria-hidden="true" />
                          <span>
                            {rowStatus === 'diverged'
                              ? t('forkSyncPr.create-sync-pr')
                              : t('forkCard.update-branch')}
                          </span>
                        </Button>
                      )}
                      {!isDefaultBranchRow && onUnpinBranch && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUnpinBranch(branchName);
                          }}
                          title={t('forkPinnedBranches.unpin-branch', { branch: branchName })}
                          aria-label={t('forkPinnedBranches.unpin-branch', { branch: branchName })}
                          className="size-6 text-tertiary hover:text-destructive"
                        >
                          <PinOff className="size-3" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Upstream Contribution PRs Section */}
        {upstreamPrs.length > 0 && (
          <div
            className="relative z-10 grid transition-[grid-template-rows] duration-300 ease-in-out"
            style={{ gridTemplateRows: isPrsExpanded ? '1fr' : '0fr' }}
          >
            <div className="overflow-hidden min-h-0">
              <div className="px-3.5 sm:px-4 pb-3.5 pt-3 border-t border-subtle">
                <div className="flex items-center gap-1.5 mb-2.5">
                  <GitPullRequest className="size-3.5 text-tertiary" aria-hidden="true" />
                  <span className="text-label-sm font-medium text-secondary">
                    {t('forkUpstreamPrs.section-title')}
                  </span>
                  <span className="text-label-sm text-tertiary tabular-nums">
                    ({upstreamPrs.length})
                  </span>
                </div>
                <div className="ui-inset-surface divide-y divide-subtle">
                  {upstreamPrs.map((pr) => {
                    const isDefaultHead = pr.headRefName === defaultBranch;
                    const cleanKey = `${fork.id}:${pr.headRefName}`;
                    const isCleaning = Boolean(cleaningPrBranches?.has(cleanKey));
                    // headRef is null for every merged PR GitHub auto-deleted, so "branch gone"
                    // only means cleaned when this session deleted it; otherwise deletion (404)
                    // is an idempotent success.
                    const isCleaned = Boolean(pr.branchCleaned);
                    const canCleanBranch =
                      pr.state === 'MERGED' &&
                      !isDefaultHead &&
                      !isCleaned &&
                      Boolean(onCleanPrBranch);
                    return (
                      <div
                        key={pr.url || `${pr.baseRepoFullName}#${pr.number}`}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-label-sm text-tertiary tabular-nums">
                              #{pr.number}
                            </span>
                            <a
                              href={pr.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-label font-medium text-foreground hover:text-accent-text hover:underline truncate max-w-xl"
                            >
                              {pr.title}
                            </a>
                            {renderPrStateBadge(pr)}
                            {renderPrReviewBadge(pr)}
                            {renderPrCiBadge(pr)}
                          </div>
                          <div className="flex items-center gap-2 text-caption text-tertiary font-mono">
                            <span className="truncate">
                              {pr.headRefName} → {pr.baseRefName}
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {pr.state === 'MERGED' &&
                            !isDefaultHead &&
                            (isCleaned ? (
                              <Badge variant="secondary" className="text-caption">
                                {t('forkUpstreamPrs.branch-cleaned')}
                              </Badge>
                            ) : canCleanBranch ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={isCleaning}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCleanPrBranch?.(pr);
                                }}
                                className="h-7 px-2.5 text-caption gap-1 text-destructive border-destructive/30 hover:bg-destructive/10"
                              >
                                {isCleaning ? (
                                  <LoaderCircle
                                    className="size-3 animate-spin"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Trash2 className="size-3" aria-hidden="true" />
                                )}
                                <span>{t('forkUpstreamPrs.clean-branch')}</span>
                              </Button>
                            ) : null)}
                          <a
                            href={pr.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-caption font-medium text-accent-text hover:underline"
                          >
                            <span>{t('forkUpstreamPrs.open-on-github')}</span>
                            <ExternalLink className="size-3" aria-hidden="true" />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Expandable Workflows section */}
        <div
          className="relative z-10 grid transition-[grid-template-rows] duration-300 ease-in-out"
          style={{ gridTemplateRows: isWorkflowsExpanded ? '1fr' : '0fr' }}
        >
          <div className="overflow-hidden min-h-0">
            <div className="px-3.5 sm:px-4 pb-3.5 pt-3 border-t border-subtle">
              {isLoadingWorkflows ? (
                <div className="flex items-center justify-center py-5">
                  <LoaderCircle className="size-4 animate-spin text-tertiary" />
                  <span className="ml-2 text-label text-secondary">
                    {t('forkCard.loading-workflows')}
                  </span>
                </div>
              ) : workflowError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3.5 py-2.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <TriangleAlert
                      className="size-4 shrink-0 text-destructive mt-0.5"
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <p className="text-label font-medium text-destructive">
                        {t('forkCard.workflows-load-failed')}
                      </p>
                      <p className="text-label-sm text-secondary mt-0.5 wrap-break-word">
                        {workflowError}
                      </p>
                    </div>
                  </div>
                  {onRetryWorkflows && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRetryWorkflows();
                      }}
                      className="shrink-0 gap-1.5"
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      <span>{t('forkCard.retry-workflows')}</span>
                    </Button>
                  )}
                </div>
              ) : workflows.length === 0 ? (
                <div className="py-4 text-center space-y-2.5">
                  <div className="text-label text-tertiary">{t('forkCard.no-workflows')}</div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={Boolean(cloudSyncSkipReason)}
                    title={cloudSyncDisabledTitle}
                    data-testid="fork-card-cloud-sync-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsCloudSyncOpen(true);
                      onMarkAsRead();
                    }}
                    className="gap-1.5"
                  >
                    <CloudCog className="size-3.5" aria-hidden="true" />
                    <span>{t('services:forkCloudSync.card-configure')}</span>
                  </Button>
                </div>
              ) : (
                <div className="py-1.5">
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <div className="flex items-center gap-1.5">
                      <Folder className="size-3.5 text-tertiary" />
                      <span className="text-label-sm font-medium text-secondary">
                        {t('forkCard.workflows')}
                      </span>
                      <span className="text-label-sm text-tertiary tabular-nums">
                        ({workflows.length})
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={Boolean(cloudSyncSkipReason) && !isCloudSyncInstalled}
                      title={cloudSyncDisabledTitle}
                      data-testid="fork-card-cloud-sync-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsCloudSyncOpen(true);
                        onMarkAsRead();
                      }}
                      className="h-7 gap-1.5 px-2.5 text-caption"
                    >
                      <CloudCog className="size-3.5" aria-hidden="true" />
                      <span>
                        {isCloudSyncInstalled
                          ? t('services:forkCloudSync.card-edit')
                          : t('services:forkCloudSync.card-configure')}
                      </span>
                    </Button>
                  </div>

                  {workflowTriggerError && (
                    <div
                      role="alert"
                      className="mb-2.5 flex flex-wrap items-start justify-between gap-2.5 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-label-sm"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <TriangleAlert
                          className="size-4 shrink-0 text-destructive mt-0.5"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-destructive">
                            {t('services:forkWorkflow.trigger-failed-title', {
                              name: workflowTriggerError.workflowName,
                            })}
                          </p>
                          <p className="text-secondary mt-0.5 wrap-break-word">
                            {workflowTriggerError.message}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <a
                          href={`${fork.html_url}/actions`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-label-sm font-medium text-accent-text hover:underline"
                        >
                          <span>{t('services:forkWorkflow.open-github-actions')}</span>
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                        {onDismissWorkflowTriggerError && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDismissWorkflowTriggerError();
                            }}
                            aria-label={t('common:overlayLoading.close')}
                            title={t('common:overlayLoading.close')}
                          >
                            <X className="size-3.5" aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="ui-inset-surface max-h-72 overflow-y-auto divide-y divide-subtle">
                    {workflows.map((workflow) => {
                      const normalizedState = normalizeWorkflowState(workflow.state);
                      const isThisRunning = Boolean(
                        runningWorkflowPaths?.has(workflow.path) || isRunningWorkflow,
                      );
                      const getDisabledLabel = (reason?: WorkflowDisabledReason) => {
                        switch (reason) {
                          case 'disabled_fork':
                            return t('services:forkWorkflow.state-disabled-fork');
                          case 'disabled_manually':
                            return t('services:forkWorkflow.state-disabled-manually');
                          case 'disabled_inactivity':
                            return t('services:forkWorkflow.state-disabled-inactivity');
                          case 'deleted':
                            return t('services:forkWorkflow.state-deleted');
                          case 'disabled':
                            return t('forkCard.workflow-disabled');
                          default:
                            return t('services:forkWorkflow.state-inactive');
                        }
                      };
                      const getDisabledHint = (reason?: WorkflowDisabledReason) => {
                        switch (reason) {
                          case 'disabled_fork':
                            return t('services:forkWorkflow.hint-disabled-fork');
                          case 'disabled_manually':
                            return t('services:forkWorkflow.hint-disabled-manually');
                          case 'disabled_inactivity':
                            return t('services:forkWorkflow.hint-disabled-inactivity');
                          case 'deleted':
                            return t('services:forkWorkflow.hint-deleted');
                          default:
                            return t('forkCard.workflow-disabled');
                        }
                      };
                      const disabledLabel = !normalizedState.canRun
                        ? getDisabledLabel(normalizedState.reason)
                        : null;
                      const disabledHint = !normalizedState.canRun
                        ? getDisabledHint(normalizedState.reason)
                        : null;

                      return (
                        <div
                          key={workflow.id}
                          className="flex items-center justify-between px-3.5 py-2.5 hover:bg-fill-hover transition-[background-color] duration-micro ease-out-subtle hover:duration-instant"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span
                              className={`size-2 rounded-full shrink-0 ${
                                normalizedState.isActive
                                  ? 'bg-status-green'
                                  : normalizedState.reason === 'unknown_inactive'
                                    ? 'bg-status-amber'
                                    : 'bg-fill-pressed'
                              }`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 min-w-0">
                                <p className="text-label truncate text-foreground">
                                  {workflow.name}
                                </p>
                                {disabledLabel && (
                                  <Badge variant="outline" className="shrink-0 text-caption">
                                    {disabledLabel}
                                  </Badge>
                                )}
                              </div>
                              <p className="text-label-sm text-tertiary font-mono truncate">
                                {workflow.path}
                              </p>
                            </div>
                          </div>
                          <Button
                            onClick={(e) => {
                              e.stopPropagation();
                              onRunWorkflow(workflow.path, workflow.name);
                              onMarkAsRead();
                            }}
                            disabled={!normalizedState.canRun || isThisRunning}
                            variant="secondary"
                            size="icon-sm"
                            className="ml-2 shrink-0"
                            aria-label={
                              disabledHint ??
                              t('app:forkCard.run-workflow-named', { name: workflow.name })
                            }
                            title={disabledHint ?? t('forkCard.run-workflow')}
                          >
                            {isThisRunning ? (
                              <LoaderCircle className="size-3.5 animate-spin" />
                            ) : (
                              <Play className="size-3.5" />
                            )}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
        {isCloudSyncOpen && (
          <ForkCloudSyncModal
            isOpen={isCloudSyncOpen}
            onClose={() => setIsCloudSyncOpen(false)}
            initialMode="single"
            fork={fork}
            onWorkflowChanged={({ forkId, action }) => {
              if (forkId === fork.id) {
                setCloudSyncOverride(action === 'uninstalled' ? 'uninstalled' : 'installed');
              }
              onRetryWorkflows?.();
            }}
          />
        )}
      </div>
    );
  },
);

ForkCard.displayName = 'ForkCard';

export default ForkCard;
