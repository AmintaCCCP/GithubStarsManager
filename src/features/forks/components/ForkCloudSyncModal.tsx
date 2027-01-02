import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  CircleCheck,
  CloudCog,
  Copy,
  Info,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import type { ForkRepo } from '../../../types';
import { useT } from '../../../i18n/useT';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { Modal } from '../../../components/Modal';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';
import { Checkbox } from '../../../components/ui/checkbox';
import { Input } from '../../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import {
  MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
  computeLineDiff,
  detectCronPreset,
  generateCloudSyncWorkflowYaml,
  getForkUpstreamFullName,
  parseCloudSyncWorkflowYaml,
  partitionForksForCloudSync,
  resolveCronExpression,
  validateCronExpression,
  type ClassifiedCloudSyncError,
  type CloudSyncConflictStrategy,
  type CloudSyncCronPreset,
  type CloudSyncSkipReason,
} from '../application/forkCloudSyncWorkflow';
import { useForkCloudSync, type BatchCloudSyncItemResult } from '../hooks/useForkCloudSync';

export type ForkCloudSyncModalMode = 'single' | 'batch';

export interface ForkCloudSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: ForkCloudSyncModalMode;
  fork?: ForkRepo | null;
  availableForks?: readonly ForkRepo[];
  preselectedForkIds?: readonly number[];
  onWorkflowChanged?: (change: {
    forkId: number;
    action: 'installed' | 'updated' | 'uninstalled';
  }) => void;
}

type PreviewTab = 'yaml' | 'diff';

export const ForkCloudSyncModal: React.FC<ForkCloudSyncModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'single',
  fork = null,
  availableForks,
  preselectedForkIds,
  onWorkflowChanged,
}) => {
  const t = useT('services');
  const dialog = useOptionalDialog();
  const {
    storeForks,
    scopeCheck,
    remoteFile,
    branches,
    isLoadingBranches,
    isSubmitting,
    isUninstalling,
    submitError,
    batchState,
    checkScope,
    loadRemoteWorkflow,
    loadBranches,
    installOrUpdateSingle,
    uninstallSingle,
    runBatchInstall,
    resetState,
    clearSubmitError,
  } = useForkCloudSync();

  const allCandidateForks = useMemo<ForkRepo[]>(() => {
    const source =
      Array.isArray(availableForks) && availableForks.length > 0
        ? availableForks
        : Array.isArray(storeForks)
          ? storeForks
          : [];
    const byId = new Map<number, ForkRepo>();
    if (fork) {
      byId.set(fork.id, fork);
    }
    for (const item of source) {
      byId.set(item.id, item);
    }
    return Array.from(byId.values());
  }, [availableForks, storeForks, fork]);

  const forkPartition = useMemo(
    () => partitionForksForCloudSync(allCandidateForks),
    [allCandidateForks],
  );

  const canUseSingleMode = Boolean(fork);
  const effectiveInitialMode: ForkCloudSyncModalMode =
    initialMode === 'single' && canUseSingleMode ? 'single' : 'batch';

  const [mode, setMode] = useState<ForkCloudSyncModalMode>(effectiveInitialMode);
  const [cronPreset, setCronPreset] = useState<CloudSyncCronPreset>('daily');
  const [customCron, setCustomCron] = useState('0 0 * * *');
  const [targetBranch, setTargetBranch] = useState(fork?.default_branch || 'main');
  const [conflictStrategy, setConflictStrategy] = useState<CloudSyncConflictStrategy>('create_pr');
  const [previewTab, setPreviewTab] = useState<PreviewTab>('diff');
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<number>>(new Set());
  const [copiedYaml, setCopiedYaml] = useState(false);
  const [confirmingUninstall, setConfirmingUninstall] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const eligibleForksRef = React.useRef(forkPartition.eligible);
  eligibleForksRef.current = forkPartition.eligible;
  const preselectedForkIdsRef = React.useRef(preselectedForkIds);
  preselectedForkIdsRef.current = preselectedForkIds;
  const forkRef = React.useRef(fork);
  forkRef.current = fork;
  const forkId = fork?.id ?? null;
  const backfillSeqRef = useRef(0);
  const formTouchedRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      resetState();
      setConfirmingUninstall(null);
      setSuccessMessage(null);
      setCopiedYaml(false);
      return;
    }

    let cancelled = false;
    backfillSeqRef.current += 1;
    const backfillSeq = backfillSeqRef.current;
    formTouchedRef.current = false;

    const activeFork = forkRef.current;
    const nextMode: ForkCloudSyncModalMode =
      initialMode === 'single' && activeFork ? 'single' : 'batch';
    setMode(nextMode);
    setTargetBranch(activeFork?.default_branch || 'main');
    setCronPreset('daily');
    setCustomCron('0 0 * * *');
    setConflictStrategy('create_pr');
    setPreviewTab('diff');
    setConfirmingUninstall(null);
    setSuccessMessage(null);

    const eligibleIds = new Set(eligibleForksRef.current.map((item) => item.id));
    const initialPreselected = preselectedForkIdsRef.current;
    if (initialPreselected && initialPreselected.length > 0) {
      setSelectedBatchIds(new Set(initialPreselected.filter((id) => eligibleIds.has(id))));
    } else {
      setSelectedBatchIds(eligibleIds);
    }

    void checkScope();

    if (activeFork) {
      void loadBranches(activeFork);
      void loadRemoteWorkflow(activeFork, activeFork.default_branch || 'main').then((snapshot) => {
        if (cancelled || backfillSeqRef.current !== backfillSeq || formTouchedRef.current) {
          return;
        }
        if (snapshot.exists && snapshot.content) {
          const parsed = parseCloudSyncWorkflowYaml(snapshot.content);
          if (parsed.cron) {
            const detected = detectCronPreset(parsed.cron);
            setCronPreset(detected);
            setCustomCron(parsed.cron);
          }
          if (parsed.targetBranch) {
            setTargetBranch(parsed.targetBranch);
          }
          if (parsed.conflictStrategy) {
            setConflictStrategy(parsed.conflictStrategy);
          }
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, initialMode, forkId, checkScope, loadBranches, loadRemoteWorkflow, resetState]);

  const effectiveCron = resolveCronExpression(cronPreset, customCron);
  const cronValidation = useMemo(() => validateCronExpression(effectiveCron), [effectiveCron]);

  const previewFork = useMemo<ForkRepo | null>(() => {
    if (mode === 'single' && fork) return fork;
    const firstSelected = forkPartition.eligible.find((item) => selectedBatchIds.has(item.id));
    return firstSelected ?? forkPartition.eligible[0] ?? fork ?? null;
  }, [mode, fork, forkPartition.eligible, selectedBatchIds]);

  const previewUpstream = previewFork
    ? getForkUpstreamFullName(previewFork) || previewFork.full_name
    : 'owner/upstream';
  const previewBranch =
    mode === 'single'
      ? targetBranch || fork?.default_branch || 'main'
      : previewFork?.default_branch || 'main';

  const generatedYaml = useMemo(
    () =>
      generateCloudSyncWorkflowYaml({
        upstreamRepository: previewUpstream,
        targetBranch: previewBranch,
        cron: cronValidation.valid ? effectiveCron : '0 0 * * *',
        conflictStrategy,
      }),
    [previewUpstream, previewBranch, effectiveCron, cronValidation.valid, conflictStrategy],
  );

  const diffSummary = useMemo(
    () =>
      computeLineDiff(
        mode === 'single' && remoteFile.exists ? remoteFile.content : null,
        generatedYaml,
      ),
    [mode, remoteFile.exists, remoteFile.content, generatedYaml],
  );

  const branchOptions = useMemo(() => {
    const fallback = fork?.default_branch || 'main';
    return Array.from(new Set([fallback, targetBranch, ...branches].filter(Boolean)));
  }, [fork?.default_branch, targetBranch, branches]);

  const selectedBatchForks = useMemo(
    () => forkPartition.eligible.filter((item) => selectedBatchIds.has(item.id)),
    [forkPartition.eligible, selectedBatchIds],
  );

  const failedBatchForks = useMemo(() => {
    const failedIds = new Set(
      batchState.items
        .filter((item) => item.status === 'failed' || item.status === 'permission_denied')
        .map((item) => item.forkId),
    );
    return allCandidateForks.filter((item) => failedIds.has(item.id));
  }, [batchState.items, allCandidateForks]);

  const formatError = (error: ClassifiedCloudSyncError): string => {
    switch (error.kind) {
      case 'permission_missing':
        return t('forkCloudSync.error-permission');
      case 'archived':
        return t('forkCloudSync.error-archived');
      case 'conflict':
        return t('forkCloudSync.error-conflict');
      case 'not_found':
        return t('forkCloudSync.error-not-found');
      case 'rate_limit':
        return t('forkCloudSync.error-rate-limit');
      default:
        return t('forkCloudSync.error-generic', { message: error.message || 'Unknown error' });
    }
  };

  const formatSkipReason = (reason?: CloudSyncSkipReason): string => {
    switch (reason) {
      case 'fork_archived':
        return t('forkCloudSync.skip-reason-fork-archived');
      case 'parent_archived':
        return t('forkCloudSync.skip-reason-parent-archived');
      default:
        return t('forkCloudSync.skip-reason-no-upstream');
    }
  };

  const formatBatchItemError = (item: BatchCloudSyncItemResult): string | null => {
    if (item.status !== 'failed' && item.status !== 'permission_denied') return null;
    if (item.errorKind) {
      const localized = formatError({
        kind: item.errorKind,
        message: item.errorMessage || '',
      });
      const detail = (item.errorMessage ?? '').trim();
      if (detail && !localized.includes(detail)) {
        return `${localized}: ${detail}`;
      }
      return localized;
    }
    const detail = (item.errorMessage ?? '').trim();
    return detail || null;
  };

  const handleCopyYaml = async () => {
    try {
      await navigator.clipboard.writeText(generatedYaml);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      setCopiedYaml(true);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedYaml(false);
      }, 1800);
    } catch {
      dialog?.toast(t('repositories:forkCloudSync.copy-yaml-failed'), 'error');
    }
  };

  const handleBranchChange = (nextBranch: string) => {
    formTouchedRef.current = true;
    backfillSeqRef.current += 1;
    setTargetBranch(nextBranch);
    setConfirmingUninstall(null);
    setSuccessMessage(null);
    clearSubmitError();
    if (fork) {
      void loadRemoteWorkflow(fork, nextBranch);
    }
  };

  const handleSingleSubmit = async () => {
    if (!fork || !cronValidation.valid) return;
    setSuccessMessage(null);
    setConfirmingUninstall(null);
    const result = await installOrUpdateSingle(
      fork,
      {
        upstreamRepository: getForkUpstreamFullName(fork),
        targetBranch: targetBranch || fork.default_branch || 'main',
        cron: effectiveCron,
        conflictStrategy,
      },
      remoteFile.exists ? remoteFile.sha : null,
    );
    if (result.ok) {
      setSuccessMessage(
        result.updated ? t('forkCloudSync.update-success') : t('forkCloudSync.install-success'),
      );
      onWorkflowChanged?.({
        forkId: fork.id,
        action: result.updated ? 'updated' : 'installed',
      });
    }
  };

  const handleSingleUninstall = async () => {
    if (!fork || remoteFile.isLoading || !remoteFile.exists || !remoteFile.sha) return;
    const branch = targetBranch || fork.default_branch || 'main';
    // Confirmation is bound to the exact branch+sha shown when it was armed, so a
    // branch switch or a concurrent remote change always requires a fresh confirm.
    const confirmKey = `${branch}:${remoteFile.sha}`;
    if (confirmingUninstall !== confirmKey) {
      setConfirmingUninstall(confirmKey);
      return;
    }
    setSuccessMessage(null);
    const result = await uninstallSingle(fork, branch, remoteFile.sha);
    setConfirmingUninstall(null);
    if (result.ok) {
      setSuccessMessage(t('forkCloudSync.uninstall-success'));
      onWorkflowChanged?.({ forkId: fork.id, action: 'uninstalled' });
    }
  };

  const handleBatchSubmit = async (targets: readonly ForkRepo[] = selectedBatchForks) => {
    if (targets.length === 0 || !cronValidation.valid) return;
    setSuccessMessage(null);
    const results = await runBatchInstall(targets, {
      cron: effectiveCron,
      conflictStrategy,
    });
    for (const item of results) {
      if (item.status === 'installed' || item.status === 'updated') {
        onWorkflowChanged?.({
          forkId: item.forkId,
          action: item.status,
        });
      }
    }
  };

  const renderBatchStatusBadge = (item: BatchCloudSyncItemResult) => {
    switch (item.status) {
      case 'running':
        return (
          <Badge variant="default" className="gap-1">
            <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            <span>{t('forkCloudSync.batch-status-running')}</span>
          </Badge>
        );
      case 'installed':
        return (
          <Badge variant="success" className="gap-1">
            <CircleCheck className="size-3" aria-hidden="true" />
            <span>{t('forkCloudSync.batch-status-installed')}</span>
          </Badge>
        );
      case 'updated':
        return (
          <Badge variant="success" className="gap-1">
            <CircleCheck className="size-3" aria-hidden="true" />
            <span>{t('forkCloudSync.batch-status-updated')}</span>
          </Badge>
        );
      case 'skipped':
        return (
          <Badge variant="secondary">
            {t('forkCloudSync.batch-status-skipped')} · {formatSkipReason(item.skipReason)}
          </Badge>
        );
      case 'permission_denied':
        return (
          <Badge variant="destructive" className="gap-1">
            <TriangleAlert className="size-3" aria-hidden="true" />
            <span>{t('forkCloudSync.batch-status-permission-denied')}</span>
          </Badge>
        );
      case 'failed':
        return (
          <Badge variant="destructive" className="gap-1">
            <CircleAlert className="size-3" aria-hidden="true" />
            <span>{t('forkCloudSync.batch-status-failed')}</span>
          </Badge>
        );
      default:
        return <Badge variant="outline">{t('forkCloudSync.batch-status-pending')}</Badge>;
    }
  };

  const isBusy = isSubmitting || isUninstalling || batchState.isRunning;
  const isScopeMissing = scopeCheck.status === 'missing';
  const canSubmitSingle =
    mode === 'single' &&
    Boolean(fork) &&
    cronValidation.valid &&
    !isBusy &&
    !remoteFile.isLoading &&
    !remoteFile.error &&
    !isScopeMissing &&
    Boolean(fork && getForkUpstreamFullName(fork)) &&
    !fork?.archived;
  const uninstallConfirmKey =
    mode === 'single' && remoteFile.sha
      ? `${targetBranch || fork?.default_branch || 'main'}:${remoteFile.sha}`
      : null;
  const isUninstallArmed =
    uninstallConfirmKey !== null && confirmingUninstall === uninstallConfirmKey;
  const canSubmitBatch =
    mode === 'batch' &&
    selectedBatchForks.length > 0 &&
    cronValidation.valid &&
    !isBusy &&
    !isScopeMissing;

  const modalSubtitle =
    mode === 'single' && fork
      ? `${fork.full_name} · ${MANAGED_CLOUD_SYNC_WORKFLOW_PATH}`
      : t('forkCloudSync.modal-subtitle-batch', { count: selectedBatchForks.length });

  const footer = (
    <div className="flex items-center justify-between gap-3">
      <div>
        {mode === 'single' && remoteFile.exists && remoteFile.sha && (
          <Button
            type="button"
            variant="outline"
            disabled={isBusy || remoteFile.isLoading}
            onClick={() => void handleSingleUninstall()}
            className="gap-1.5 border-destructive/50 text-destructive hover:bg-destructive-tint hover:text-destructive"
            data-testid="cloud-sync-uninstall-btn"
          >
            {isUninstalling ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Trash2 className="size-3.5" aria-hidden="true" />
            )}
            <span>
              {isUninstalling
                ? t('forkCloudSync.uninstalling')
                : isUninstallArmed
                  ? t('forkCloudSync.uninstall-confirm')
                  : t('forkCloudSync.uninstall')}
            </span>
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2.5">
        <Button type="button" variant="outline" disabled={isBusy} onClick={onClose}>
          {t('forkCloudSync.cancel')}
        </Button>
        {mode === 'single' ? (
          <Button
            type="button"
            variant="primary"
            disabled={!canSubmitSingle}
            onClick={() => void handleSingleSubmit()}
            className="gap-1.5"
            data-testid="cloud-sync-submit-btn"
          >
            {isSubmitting ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CloudCog className="size-3.5" aria-hidden="true" />
            )}
            <span>
              {isSubmitting
                ? t('forkCloudSync.submitting')
                : remoteFile.exists
                  ? t('forkCloudSync.update-action')
                  : t('forkCloudSync.install-action')}
            </span>
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            disabled={!canSubmitBatch}
            onClick={() => void handleBatchSubmit()}
            className="gap-1.5"
            data-testid="cloud-sync-batch-submit-btn"
          >
            {batchState.isRunning ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CloudCog className="size-3.5" aria-hidden="true" />
            )}
            <span>
              {batchState.isRunning
                ? t('forkCloudSync.batch-progress', {
                    completed: batchState.completedCount,
                    total: batchState.totalCount,
                  })
                : t('forkCloudSync.batch-install-action', {
                    count: selectedBatchForks.length,
                  })}
            </span>
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('forkCloudSync.modal-title')}
      description={<span className="font-mono text-caption">{modalSubtitle}</span>}
      maxWidth="max-w-[1040px]"
      closeDisabled={isBusy}
      scrollable
      contentClassName="p-0 overflow-hidden flex flex-col"
      footer={footer}
      dialogTestId="fork-cloud-sync-modal"
    >
      <div className="grid flex-1 min-h-0 grid-cols-12">
        {/* Left Column: Configuration Panel */}
        <div className="col-span-5 min-h-0 border-r border-subtle p-5 overflow-y-auto space-y-4">
          {/* PAT Workflow Scope Preflight Banner */}
          {scopeCheck.status === 'checking' && (
            <div
              data-testid="cloud-sync-scope-checking"
              className="flex items-center gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2 text-label-sm text-secondary"
            >
              <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden="true" />
              <span>{t('forkCloudSync.scope-checking')}</span>
            </div>
          )}
          {scopeCheck.status === 'granted' && (
            <div
              data-testid="cloud-sync-scope-granted"
              className="flex items-center gap-2 rounded-lg border border-status-green/35 bg-status-green/10 px-3 py-2 text-label-sm text-status-green"
            >
              <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
              <span className="font-medium">{t('forkCloudSync.scope-granted')}</span>
            </div>
          )}
          {scopeCheck.status === 'missing' && (
            <div
              role="alert"
              data-testid="cloud-sync-scope-missing"
              className="space-y-2 rounded-lg border border-destructive/35 bg-destructive-tint px-3 py-2.5 text-label-sm text-destructive"
            >
              <div className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>{t('forkCloudSync.scope-missing')}</span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopyYaml()}
                className="h-7 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10"
              >
                {copiedYaml ? (
                  <Check className="size-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="size-3.5" aria-hidden="true" />
                )}
                <span>
                  {copiedYaml ? t('forkCloudSync.copied-yaml') : t('forkCloudSync.copy-yaml')}
                </span>
              </Button>
            </div>
          )}
          {scopeCheck.status === 'unknown' && (
            <div
              data-testid="cloud-sync-scope-unknown"
              className="flex items-start gap-2 rounded-lg border border-warning/35 bg-warning-tint px-3 py-2 text-label-sm text-warning"
            >
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{t('forkCloudSync.scope-unknown')}</span>
            </div>
          )}

          {/* Scope Segmented Toggle */}
          {canUseSingleMode && forkPartition.eligible.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-label-sm font-medium text-foreground">
                {t('forkCloudSync.scope-label')}
              </span>
              <div
                role="tablist"
                aria-label={t('forkCloudSync.scope-label')}
                className="grid grid-cols-2 rounded-lg border border-subtle bg-sunken p-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'single'}
                  disabled={isBusy}
                  onClick={() => {
                    setMode('single');
                    setConfirmingUninstall(null);
                    setSuccessMessage(null);
                    clearSubmitError();
                  }}
                  className={`rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                    mode === 'single'
                      ? 'bg-raised text-foreground shadow-sm border border-subtle'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  {t('forkCloudSync.scope-single')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'batch'}
                  disabled={isBusy}
                  onClick={() => {
                    setMode('batch');
                    setConfirmingUninstall(null);
                    setSuccessMessage(null);
                    clearSubmitError();
                  }}
                  className={`rounded-md px-3 py-1.5 text-label-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                    mode === 'batch'
                      ? 'bg-raised text-foreground shadow-sm border border-subtle'
                      : 'text-secondary hover:text-foreground'
                  }`}
                >
                  {t('forkCloudSync.scope-batch', { count: forkPartition.eligible.length })}
                </button>
              </div>
            </div>
          )}

          {/* Cron Schedule */}
          <div className="space-y-1.5">
            <span
              id="cloud-sync-cron-label"
              className="block text-label-sm font-medium text-foreground"
            >
              {t('forkCloudSync.cron-label')}
            </span>
            <Select
              value={cronPreset}
              disabled={isBusy}
              onValueChange={(value) => {
                formTouchedRef.current = true;
                const nextPreset = value as CloudSyncCronPreset;
                setCronPreset(nextPreset);
                if (nextPreset !== 'custom') {
                  setCustomCron(resolveCronExpression(nextPreset, customCron));
                }
                setSuccessMessage(null);
              }}
            >
              <SelectTrigger aria-labelledby="cloud-sync-cron-label" className="w-full text-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="daily">{t('forkCloudSync.cron-daily')}</SelectItem>
                <SelectItem value="every_6h">{t('forkCloudSync.cron-every-6h')}</SelectItem>
                <SelectItem value="every_12h">{t('forkCloudSync.cron-every-12h')}</SelectItem>
                <SelectItem value="weekly">{t('forkCloudSync.cron-weekly')}</SelectItem>
                <SelectItem value="custom">{t('forkCloudSync.cron-custom')}</SelectItem>
              </SelectContent>
            </Select>

            {cronPreset === 'custom' && (
              <div className="space-y-1 pt-1">
                <Input
                  value={customCron}
                  disabled={isBusy}
                  onChange={(e) => {
                    formTouchedRef.current = true;
                    setCustomCron(e.target.value);
                  }}
                  placeholder={t('forkCloudSync.cron-custom-placeholder')}
                  className="font-mono text-label-sm"
                  data-testid="cloud-sync-custom-cron-input"
                />
                {!cronValidation.valid && (
                  <p className="text-caption text-destructive" role="alert">
                    {cronValidation.reason === 'empty'
                      ? t('forkCloudSync.cron-invalid-empty')
                      : cronValidation.reason === 'field_count'
                        ? t('forkCloudSync.cron-invalid-field-count')
                        : t('forkCloudSync.cron-invalid-syntax')}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Target Branch */}
          <div className="space-y-1.5">
            <span
              id="cloud-sync-branch-label"
              className="block text-label-sm font-medium text-foreground"
            >
              {t('forkCloudSync.branch-label')}
            </span>
            {mode === 'single' ? (
              isLoadingBranches ? (
                <div className="flex items-center gap-2 rounded-lg border border-subtle bg-sunken px-3 py-2 text-label-sm text-secondary">
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  <span>{t('forkCloudSync.branch-loading')}</span>
                </div>
              ) : (
                <Select value={targetBranch} disabled={isBusy} onValueChange={handleBranchChange}>
                  <SelectTrigger
                    aria-labelledby="cloud-sync-branch-label"
                    className="w-full font-mono text-label"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {branchOptions.map((branch) => (
                      <SelectItem key={branch} value={branch} className="font-mono">
                        {branch}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )
            ) : (
              <div className="rounded-lg border border-subtle bg-sunken px-3 py-2 text-caption text-secondary">
                {t('forkCloudSync.branch-batch-note')}
              </div>
            )}
          </div>

          {/* Conflict Strategy Radio Cards */}
          <div className="space-y-2">
            <span className="block text-label-sm font-medium text-foreground">
              {t('forkCloudSync.conflict-label')}
            </span>
            <div className="space-y-2">
              <label
                className={`flex items-start gap-2.5 rounded-lg border-2 p-3 cursor-pointer transition-colors ${
                  conflictStrategy === 'skip_on_conflict'
                    ? 'border-accent-text bg-sunken'
                    : 'border-subtle bg-raised hover:bg-sunken/60'
                }`}
              >
                <input
                  type="radio"
                  name="cloud_sync_conflict_strategy"
                  value="skip_on_conflict"
                  checked={conflictStrategy === 'skip_on_conflict'}
                  disabled={isBusy}
                  onChange={() => {
                    formTouchedRef.current = true;
                    setConflictStrategy('skip_on_conflict');
                    setSuccessMessage(null);
                  }}
                  className="mt-0.5 size-4"
                />
                <div className="min-w-0">
                  <div className="text-label font-medium text-foreground">
                    {t('forkCloudSync.strategy-skip-title')}
                  </div>
                  <p className="mt-0.5 text-caption text-secondary">
                    {t('forkCloudSync.strategy-skip-desc')}
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-2.5 rounded-lg border-2 p-3 cursor-pointer transition-colors ${
                  conflictStrategy === 'create_pr'
                    ? 'border-accent-text bg-sunken'
                    : 'border-subtle bg-raised hover:bg-sunken/60'
                }`}
              >
                <input
                  type="radio"
                  name="cloud_sync_conflict_strategy"
                  value="create_pr"
                  checked={conflictStrategy === 'create_pr'}
                  disabled={isBusy}
                  onChange={() => {
                    formTouchedRef.current = true;
                    setConflictStrategy('create_pr');
                    setSuccessMessage(null);
                  }}
                  className="mt-0.5 size-4"
                />
                <div className="min-w-0">
                  <div className="text-label font-medium text-foreground">
                    {t('forkCloudSync.strategy-pr-title')}
                  </div>
                  <p className="mt-0.5 text-caption text-secondary">
                    {t('forkCloudSync.strategy-pr-desc')}
                  </p>
                </div>
              </label>
            </div>
          </div>

          {/* Batch Target Selection & Progress */}
          {mode === 'batch' && (
            <div className="space-y-2 border-t border-subtle pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-label-sm font-medium text-foreground">
                  {t('forkCloudSync.batch-select-label')}
                </span>
                {forkPartition.eligible.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        setSelectedBatchIds(new Set(forkPartition.eligible.map((item) => item.id)))
                      }
                      className="h-6 px-2 text-caption"
                    >
                      {t('forkCloudSync.batch-select-all')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      onClick={() => setSelectedBatchIds(new Set())}
                      className="h-6 px-2 text-caption"
                    >
                      {t('forkCloudSync.batch-clear')}
                    </Button>
                  </div>
                )}
              </div>

              {forkPartition.skipped.length > 0 && (
                <p className="text-caption text-tertiary">
                  {t('forkCloudSync.batch-skipped-notice', {
                    count: forkPartition.skipped.length,
                  })}
                </p>
              )}

              {forkPartition.eligible.length === 0 ? (
                <div className="rounded-lg border border-subtle bg-sunken px-3 py-4 text-center text-caption text-secondary">
                  {t('forkCloudSync.batch-empty')}
                </div>
              ) : (
                <div className="max-h-40 overflow-y-auto rounded-lg border border-subtle bg-sunken divide-y divide-subtle">
                  {forkPartition.eligible.map((item) => {
                    const checked = selectedBatchIds.has(item.id);
                    const batchItem = batchState.items.find((entry) => entry.forkId === item.id);
                    const batchErrorText = batchItem ? formatBatchItemError(batchItem) : null;
                    return (
                      <div key={item.id} className="space-y-1 px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <Checkbox
                              id={`cloud-sync-batch-${item.id}`}
                              checked={checked}
                              disabled={isBusy}
                              onCheckedChange={(next) => {
                                setSelectedBatchIds((prev) => {
                                  const updated = new Set(prev);
                                  if (next === true) updated.add(item.id);
                                  else updated.delete(item.id);
                                  return updated;
                                });
                              }}
                            />
                            <label
                              htmlFor={`cloud-sync-batch-${item.id}`}
                              className="truncate font-mono text-caption text-foreground cursor-pointer"
                            >
                              {item.full_name}
                            </label>
                          </div>
                          {batchItem && renderBatchStatusBadge(batchItem)}
                        </div>
                        {batchErrorText && (
                          <p
                            title={batchErrorText}
                            data-testid={`cloud-sync-batch-error-${item.id}`}
                            className="pl-6 break-words line-clamp-2 text-caption text-destructive"
                          >
                            {batchErrorText}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {!batchState.isRunning && failedBatchForks.length > 0 && (
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleBatchSubmit(failedBatchForks)}
                    className="h-7 gap-1.5"
                    data-testid="cloud-sync-batch-retry-btn"
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    <span>{t('forkCloudSync.batch-retry-failed')}</span>
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Inline Error & Success Feedback */}
          {submitError && (
            <div
              role="alert"
              data-testid="cloud-sync-submit-error"
              className="space-y-2 rounded-lg border border-destructive/35 bg-destructive-tint px-3 py-2.5 text-caption text-destructive"
            >
              <div className="flex items-start gap-2">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="wrap-break-word">{formatError(submitError)}</span>
              </div>
              {submitError.kind === 'conflict' && fork && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    clearSubmitError();
                    void loadRemoteWorkflow(fork, targetBranch);
                  }}
                  className="h-7 gap-1.5 border-destructive/40 text-destructive"
                >
                  <RefreshCw className="size-3" aria-hidden="true" />
                  <span>{t('forkCloudSync.reload-remote')}</span>
                </Button>
              )}
              {submitError.kind === 'permission_missing' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyYaml()}
                  className="h-7 gap-1.5 border-destructive/40 text-destructive"
                >
                  <Copy className="size-3" aria-hidden="true" />
                  <span>
                    {copiedYaml ? t('forkCloudSync.copied-yaml') : t('forkCloudSync.copy-yaml')}
                  </span>
                </Button>
              )}
            </div>
          )}

          {successMessage && (
            <div
              role="status"
              data-testid="cloud-sync-success"
              className="flex items-center gap-2 rounded-lg border border-status-green/35 bg-status-green/10 px-3 py-2 text-label-sm text-status-green"
            >
              <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
              <span>{successMessage}</span>
            </div>
          )}
        </div>

        {/* Right Column: Live YAML & Diff Preview */}
        <div className="col-span-7 min-h-0 flex flex-col bg-sunken/40 p-5 overflow-hidden">
          <div className="mb-3 flex items-center justify-between border-b border-subtle">
            <div
              role="tablist"
              aria-label={t('repositories:forkCloudSync.preview-tabs-label')}
              className="flex items-center gap-4"
            >
              <button
                type="button"
                role="tab"
                aria-selected={previewTab === 'yaml'}
                onClick={() => setPreviewTab('yaml')}
                className={`rounded-xs pb-2 text-label font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                  previewTab === 'yaml'
                    ? 'border-b-2 border-accent-text text-foreground'
                    : 'text-secondary hover:text-foreground'
                }`}
              >
                {t('forkCloudSync.tab-yaml')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={previewTab === 'diff'}
                onClick={() => setPreviewTab('diff')}
                className={`rounded-xs pb-2 text-label font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                  previewTab === 'diff'
                    ? 'border-b-2 border-accent-text text-foreground'
                    : 'text-secondary hover:text-foreground'
                }`}
              >
                {t('forkCloudSync.tab-diff')}
              </button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void handleCopyYaml()}
              className="mb-1 h-7 gap-1.5 text-caption"
              data-testid="cloud-sync-copy-yaml-btn"
            >
              {copiedYaml ? (
                <Check className="size-3.5 text-status-green" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {copiedYaml ? t('forkCloudSync.copied-yaml') : t('forkCloudSync.copy-yaml')}
              </span>
            </Button>
          </div>

          {mode === 'single' && remoteFile.isLoading && (
            <div className="mb-2 flex items-center gap-2 text-caption text-secondary">
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              <span>{t('forkCloudSync.remote-loading')}</span>
            </div>
          )}

          {mode === 'single' && !remoteFile.isLoading && remoteFile.exists && (
            <div className="mb-2 flex items-center gap-1.5 text-caption text-secondary">
              <Info className="size-3.5 text-accent-text shrink-0" aria-hidden="true" />
              <span>{t('forkCloudSync.remote-installed-hint')}</span>
            </div>
          )}

          {mode === 'single' && !remoteFile.isLoading && remoteFile.error && (
            <div
              role="alert"
              data-testid="cloud-sync-remote-error"
              className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/35 bg-destructive-tint px-3 py-2 text-caption text-destructive"
            >
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 wrap-break-word">
                {formatError(remoteFile.error)}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isBusy}
                onClick={() => {
                  if (fork) {
                    void loadRemoteWorkflow(fork, targetBranch || fork.default_branch || 'main');
                  }
                }}
                className="h-7 gap-1.5 border-destructive/40 text-destructive"
                data-testid="cloud-sync-remote-reload-btn"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                <span>{t('forkCloudSync.reload-remote')}</span>
              </Button>
            </div>
          )}

          <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-lg border border-subtle bg-sunken">
            <div className="flex items-center justify-between border-b border-subtle bg-raised/70 px-3.5 py-2 shrink-0">
              <span className="font-mono text-caption text-secondary">
                {MANAGED_CLOUD_SYNC_WORKFLOW_PATH}
              </span>
              {diffSummary.hasChanges ? (
                diffSummary.removedCount === 0 ? (
                  <Badge variant="success" className="tabular-nums">
                    {t('forkCloudSync.diff-added-only', { added: diffSummary.addedCount })}
                  </Badge>
                ) : (
                  <Badge variant="outline" className="font-mono tabular-nums">
                    {t('forkCloudSync.diff-summary', {
                      added: diffSummary.addedCount,
                      removed: diffSummary.removedCount,
                    })}
                  </Badge>
                )
              ) : (
                <Badge variant="secondary">{t('forkCloudSync.diff-no-changes')}</Badge>
              )}
            </div>

            {previewTab === 'yaml' ? (
              <div
                data-testid="cloud-sync-yaml-viewer"
                className="flex-1 overflow-y-auto p-3 font-mono text-caption leading-relaxed"
              >
                {generatedYaml
                  .trimEnd()
                  .split('\n')
                  .map((line, index) => (
                    <div key={index} className="flex">
                      <span className="w-8 shrink-0 select-none pr-3 text-right text-tertiary tabular-nums">
                        {index + 1}
                      </span>
                      <span className="whitespace-pre text-foreground">{line}</span>
                    </div>
                  ))}
              </div>
            ) : (
              <div
                data-testid="cloud-sync-diff-viewer"
                className="flex-1 overflow-y-auto p-3 font-mono text-caption leading-relaxed space-y-0.5"
              >
                {diffSummary.lines.map((line, index) => {
                  const rowClass =
                    line.type === 'added'
                      ? 'bg-status-green/12 text-foreground'
                      : line.type === 'removed'
                        ? 'bg-destructive/12 text-destructive'
                        : 'text-secondary';
                  const marker = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';
                  const markerClass =
                    line.type === 'added'
                      ? 'text-status-green'
                      : line.type === 'removed'
                        ? 'text-destructive'
                        : 'text-tertiary';
                  const lineNum = line.newLineNumber ?? line.oldLineNumber ?? '';
                  return (
                    <div key={index} className={`flex rounded-xs px-1 ${rowClass}`}>
                      <span className="w-8 shrink-0 select-none pr-3 text-right text-tertiary tabular-nums">
                        {lineNum}
                      </span>
                      <span className={`w-4 shrink-0 select-none font-semibold ${markerClass}`}>
                        {marker}
                      </span>
                      <span className="whitespace-pre">{line.content}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
