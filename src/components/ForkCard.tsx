import { getDateFnsLocale, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import React, { memo } from 'react';
import {
  ExternalLink,
  GitFork,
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
  RotateCcw,
  X,
} from 'lucide-react';
import type { ForkRepo, ForkSyncCheckResult, WorkflowDefinition } from '../types';
import type { ForkSyncSnapshot } from '../store/slices/timelineSlice';
import type { WorkflowTriggerErrorState } from '../features/forks/hooks/useForkTimelineActions';
import {
  normalizeWorkflowState,
  type WorkflowDisabledReason,
} from '../features/forks/application/forkWorkflowStatus';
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
    language,
  }) => {
    const t = useT('releases');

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
              : status === 'check_failed'
                ? t('forkCard.status-check-failed')
                : t('forkTimeline.check-pending');

    const renderStatusBadge = () => {
      switch (status) {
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
        case 'check_failed':
          return (
            <Badge variant="destructive" title={syncResult?.errorReason}>
              {t('forkCard.status-check-failed')}
            </Badge>
          );
        default:
          return <Badge variant="secondary">{t('forkCard.status-check-pending')}</Badge>;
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
              <div className="hidden md:flex min-w-[140px] flex-col justify-center gap-1.5 text-label-sm text-tertiary tabular-nums">
                <div className="flex items-center gap-1.5">
                  <RefreshCw className="size-3.5 shrink-0" />
                  <span>
                    {fork.updated_at
                      ? formatDistanceToNow(new Date(fork.updated_at), {
                          addSuffix: true,
                          locale: getDateFnsLocale(language),
                        })
                      : '-'}
                  </span>
                </div>
                {fork.source?.updated_at && (
                  <div className="flex items-center gap-1.5">
                    <GitFork className="size-3.5 shrink-0" />
                    <span>
                      {formatDistanceToNow(new Date(fork.source.updated_at), {
                        addSuffix: true,
                        locale: getDateFnsLocale(language),
                      })}
                    </span>
                  </div>
                )}
              </div>
              <div className="app-row-actions relative z-10 flex items-center shrink-0">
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

                {/* Workflows dropdown */}
                <Button
                  variant={isWorkflowsExpanded ? 'secondary' : 'ghost'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleWorkflows();
                    onMarkAsRead();
                  }}
                  className="app-row-action app-row-action--label shrink-0"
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
                  aria-expanded={isWorkflowsExpanded}
                >
                  {isWorkflowsExpanded ? (
                    <FolderOpen className="size-3.5" />
                  ) : (
                    <Folder className="size-3.5" />
                  )}
                  <span className="text-label-sm font-medium">{t('forkCard.workflows')}</span>
                  {isWorkflowsExpanded ? (
                    <ChevronUp className="size-3" />
                  ) : (
                    <ChevronDown className="size-3" />
                  )}
                </Button>

                {/* Sync Upstream / Create Sync PR button */}
                <Button
                  variant={canSync && isDiverged ? 'secondary' : 'ghost'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSyncUpstream();
                    onMarkAsRead();
                  }}
                  disabled={isSyncing || !canSync}
                  className={`app-row-action ${canSync && isDiverged ? 'app-row-action--label' : ''} disabled:cursor-not-allowed ${
                    canSync ? '' : 'opacity-45'
                  } ${isSyncing ? 'opacity-50' : ''}`}
                  title={syncButtonLabel}
                  aria-label={syncButtonLabel}
                >
                  {isSyncing ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : isDiverged && canSync ? (
                    <>
                      <GitPullRequest className="size-3.5" />
                      <span className="text-label-sm font-medium">
                        {t('forkSyncPr.create-sync-pr')}
                      </span>
                    </>
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                </Button>

                {/* View on GitHub link */}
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
                <div className="py-4 text-center text-label text-tertiary">
                  {t('forkCard.no-workflows')}
                </div>
              ) : (
                <div className="py-1.5">
                  <div className="flex items-center gap-1.5 mb-2.5">
                    <Folder className="size-3.5 text-tertiary" />
                    <span className="text-label-sm font-medium text-secondary">
                      {t('forkCard.workflows')}
                    </span>
                    <span className="text-label-sm text-tertiary tabular-nums">
                      ({workflows.length})
                    </span>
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
      </div>
    );
  },
);

ForkCard.displayName = 'ForkCard';

export default ForkCard;
