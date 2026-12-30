import { useT } from '../i18n/useT';
import React, { useState, useRef } from 'react';
import {
  X,
  Star,
  FolderOpen,
  Bot,
  Bell,
  BellOff,
  SquareCheckBig,
  Square,
  LoaderCircle,
  Lock,
  LockOpen,
  RotateCcw,
  Ellipsis,
  Info,
  Scale,
  Tag,
  type LucideIcon,
} from 'lucide-react';
import { ADOPTION_STATUSES, Repository } from '../types';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { IconTooltipButton } from './ui/icon-tooltip';
import { usePluginActions } from '../plugins/hooks/usePluginActions';
import { applyPluginActionResult } from '../plugins/applyPluginActionResult';
import { useDialog } from '../hooks/useDialog';
import { useBulkToolbarOffset } from '../hooks/useToastViewportOffset';
import { usePluginExporters } from '../plugins/hooks/usePluginExporters';
import { pluginClient } from '../plugins/pluginClient';
import { PluginIcon } from '../plugins/pluginIcons';
import type { RegisteredPluginAction } from '../plugins/types';
import { isArchivedRepository } from '../utils/repositoryHealth';
import {
  deliverPluginExporterResult,
  pluginExporterBridge,
  resolvePluginExportErrorKey,
  type PluginExportDeliveryMode,
} from '../services/electronProxy';

interface BulkActionToolbarProps {
  selectedCount: number;
  repositories: Repository[];
  allSelectedArchived?: boolean;
  prunedSelectionCount?: number;
  onDismissPrunedNotice?: () => void;
  unstarProgress?: { current: number; total: number } | null;
  onStopUnstar?: () => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onBulkAction: (action: string, repos: Repository[]) => Promise<void>;
  onClose: () => void;
  isVisible?: boolean;
}

interface RegisteredExporter {
  id: string;
  title: string;
  fileExtension: string;
  mimeType: string;
  pluginId: string;
  pluginName: string;
}

interface SecondaryBulkActionDescriptor {
  action: string;
  labelKey: string;
  Icon: LucideIcon;
}

const SECONDARY_BULK_ACTIONS: readonly SecondaryBulkActionDescriptor[] = [
  { action: 'subscribe', labelKey: 'bulkActionToolbar.subscribe-to-releases', Icon: Bell },
  { action: 'unsubscribe', labelKey: 'bulkActionToolbar.unsubscribe-from-releases', Icon: BellOff },
  { action: 'lock-category', labelKey: 'bulkActionToolbar.lock-categories', Icon: Lock },
  { action: 'unlock-category', labelKey: 'bulkActionToolbar.unlock-categories', Icon: LockOpen },
  { action: 'restore', labelKey: 'bulkActionToolbar.bulk-restore', Icon: RotateCcw },
];

export const BulkActionToolbar: React.FC<BulkActionToolbarProps> = ({
  selectedCount,
  repositories,
  allSelectedArchived,
  prunedSelectionCount = 0,
  onDismissPrunedNotice,
  unstarProgress,
  onStopUnstar,
  onSelectAll,
  onDeselectAll,
  onBulkAction,
  onClose,
  isVisible = true,
}) => {
  const { language, currentView } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      currentView: state.currentView,
    })),
  );
  const isRepositoriesViewActive = currentView === undefined || currentView === 'repositories';
  const pluginActions = usePluginActions('bulk-toolbar');
  const pluginExporters = usePluginExporters();
  const { toast } = useDialog();
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [unstarConfirmOpen, setUnstarConfirmOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [shouldRender, setShouldRender] = useState(isVisible);
  const [isShaking, setIsShaking] = useState(false);
  const shakeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  useBulkToolbarOffset(shouldRender && !isClosing && isRepositoriesViewActive, toolbarRef, 72);

  // 处理可见性变化，播放动画后再卸载
  React.useEffect(() => {
    if (isVisible) {
      setShouldRender(true);
      setIsClosing(false);
    } else {
      setIsClosing(true);
      setUnstarConfirmOpen(false);
      const timer = setTimeout(() => {
        setShouldRender(false);
      }, 300); // 动画持续时间
      return () => clearTimeout(timer);
    }
  }, [isVisible]);

  React.useEffect(() => {
    return () => {
      if (shakeTimeoutRef.current) {
        clearTimeout(shakeTimeoutRef.current);
      }
    };
  }, []);

  const triggerShake = () => {
    setIsShaking(true);
    if (shakeTimeoutRef.current) {
      clearTimeout(shakeTimeoutRef.current);
    }
    shakeTimeoutRef.current = setTimeout(() => {
      setIsShaking(false);
    }, 500);
  };

  const executeAction = async (action: string) => {
    setIsProcessing(true);
    setActiveAction(action);
    try {
      await onBulkAction(action, repositories);
    } finally {
      setIsProcessing(false);
      setActiveAction(null);
    }
  };

  const runPluginAction = async (action: RegisteredPluginAction) => {
    setIsProcessing(true);
    try {
      const operation = await pluginClient.runAction({
        pluginId: action.pluginId,
        actionId: action.id,
        repositories,
      });
      if (!operation.success) return toast(operation.error.message, 'error');
      await applyPluginActionResult(operation.result, toast, language);
    } catch {
      toast(t('bulkActionToolbar.plugin-action-failed'), 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const canWriteDirectory = pluginExporterBridge.canWriteDirectory();

  const runPluginExporter = async (
    exporter: RegisteredExporter,
    mode: PluginExportDeliveryMode = 'zip',
  ) => {
    setIsProcessing(true);
    try {
      const operation = await pluginClient.runExporter({
        pluginId: exporter.pluginId,
        exporterId: exporter.id,
        repositories,
      });
      if (!operation.success) {
        toast(t(resolvePluginExportErrorKey(operation.error.code)), 'error');
        return;
      }
      const delivery = await deliverPluginExporterResult(operation.result, mode);
      if (delivery.status === 'canceled') return;
      if (delivery.status === 'error') {
        toast(t(resolvePluginExportErrorKey(delivery.errorCode)), 'error');
        return;
      }
      if (delivery.status === 'saved-directory') {
        toast(
          t('plugins:knowledgeBaseExport.export-directory-success', {
            count: delivery.fileCount,
            targetDir: delivery.targetDir,
          }),
          'success',
        );
        return;
      }
      if (delivery.status === 'downloaded-zip') {
        toast(
          t('plugins:knowledgeBaseExport.export-zip-success', {
            fileName: delivery.fileName,
            count: delivery.fileCount,
          }),
          'success',
        );
        return;
      }
      toast(t('bulkActionToolbar.export-complete'), 'success');
    } catch {
      toast(t('bulkActionToolbar.plugin-export-failed'), 'error');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleClose = () => {
    setIsClosing(true);
    setTimeout(() => {
      onClose();
      setIsClosing(false);
    }, 300);
  };

  const handleDeselectAll = () => {
    setIsClosing(true);
    setTimeout(() => {
      onDeselectAll();
      setIsClosing(false);
    }, 300);
  };

  const handleToolbarClick = (e: React.MouseEvent) => {
    if (e.target === e.currentTarget) {
      triggerShake();
    }
  };

  const t = useT('app');
  const isUnstarring = Boolean(unstarProgress && unstarProgress.total > 0);
  const isBusy = isProcessing || isUnstarring;
  const unstarPercent =
    isUnstarring && unstarProgress
      ? Math.min(100, Math.round((unstarProgress.current / unstarProgress.total) * 100))
      : 0;
  const isCompareEnabled = selectedCount >= 2 && selectedCount <= 5;
  const compareTooltip = isCompareEnabled
    ? t('repositories:bulkActionToolbar.compare-selected-tooltip')
    : t('repositories:bulkActionToolbar.compare-limit-tooltip');
  const archivedCount =
    repositories.length > 0
      ? repositories.filter((repo) => isArchivedRepository(repo) === true).length
      : 0;
  const unstarTargetCount =
    repositories.length > 0 ? Math.max(0, repositories.length - archivedCount) : selectedCount;
  const isUnstarDisabledByArchive =
    allSelectedArchived ?? (repositories.length > 0 && unstarTargetCount === 0);
  const unstarLabel = isUnstarDisabledByArchive
    ? t('repositories:bulkActionToolbar.all-selected-archived-unstar-disabled')
    : t('bulkActionToolbar.unstar-selected-repositories');

  React.useEffect(() => {
    if (isUnstarDisabledByArchive && unstarConfirmOpen) {
      setUnstarConfirmOpen(false);
    }
  }, [isUnstarDisabledByArchive, unstarConfirmOpen]);

  if (!shouldRender) return null;

  const hasPluginMenuItems =
    pluginActions.actions.length > 0 || pluginExporters.exporters.length > 0;

  return (
    <div
      ref={toolbarRef}
      data-bulk-action-toolbar="true"
      className={`bulk-action-toolbar-dock fixed bottom-0 z-toolbar border-t border-subtle bg-floating shadow-elev-3 lg:border-s lg:border-subtle ${
        isClosing ? 'animate-slide-down' : 'animate-slide-up'
      } ${isShaking ? 'animate-shake' : ''}`}
      onClick={handleToolbarClick}
    >
      <div className="mx-auto w-full max-w-7xl px-4 py-2.5 sm:px-6 lg:mx-0 lg:max-w-none lg:ps-5 lg:pe-7">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {/* Selection Info */}
          <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-start">
            <span className="text-label font-semibold text-foreground tabular-nums">
              {t('bulkActionToolbar.selected-selectedcount', { selectedCount: selectedCount })}
            </span>

            {/* Quick Actions */}
            <div className="flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={onSelectAll}
                      disabled={isBusy}
                      className="h-control-sm gap-1 rounded-sm px-2 text-label-sm text-secondary hover:text-foreground"
                    >
                      <SquareCheckBig className="size-3.5" aria-hidden="true" />
                      <span>{t('bulkActionToolbar.select-all')}</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {t('bulkActionToolbar.select-all-on-page')}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleDeselectAll}
                      disabled={isBusy}
                      className="h-control-sm gap-1 rounded-sm px-2 text-label-sm text-secondary hover:text-foreground"
                    >
                      <Square className="size-3.5" aria-hidden="true" />
                      <span>{t('bulkActionToolbar.deselect-all-2')}</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{t('bulkActionToolbar.deselect-all')}</TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* Action Buttons or Active Unstar Progress */}
          {isUnstarring && unstarProgress ? (
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 sm:justify-end">
              <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                <LoaderCircle
                  className="size-4 shrink-0 animate-spin text-accent-text"
                  aria-hidden="true"
                />
                <span className="text-label font-medium text-foreground tabular-nums">
                  {t('repositories:bulkActionToolbar.unstarring-progress', {
                    current: unstarProgress.current,
                    total: unstarProgress.total,
                  })}
                </span>
                <div
                  role="progressbar"
                  aria-label={t('repositories:bulkActionToolbar.unstarring-progress', {
                    current: unstarProgress.current,
                    total: unstarProgress.total,
                  })}
                  aria-valuenow={unstarProgress.current}
                  aria-valuemin={0}
                  aria-valuemax={unstarProgress.total}
                  className="h-1.5 w-24 overflow-hidden rounded-full bg-fill-hover sm:w-32"
                >
                  <div
                    className="h-full rounded-full bg-accent-solid transition-[width] duration-300"
                    style={{ width: `${unstarPercent}%` }}
                  />
                </div>
                <span className="text-label-sm text-secondary tabular-nums">{unstarPercent}%</span>
                <span className="text-label-sm text-tertiary">
                  {t('repositories:repositoryList.foreground-keep-tab-open-hint')}
                </span>
              </div>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => onStopUnstar?.()}
                className="h-control-sm shrink-0 rounded-sm px-2.5 text-label-sm"
              >
                {t('repositories:repositoryList.stop')}
              </Button>
            </div>
          ) : (
            <div
              data-testid="bulk-action-buttons"
              className="-m-1 flex min-w-0 items-center justify-between gap-1.5 overflow-x-auto p-1 sm:justify-end lg:overflow-visible"
            >
              {/* Primary Action 1: Categorize (single-click) */}
              <Button
                type="button"
                variant="outline"
                size="md"
                aria-label={t('bulkActionToolbar.categorize-selected-repositories')}
                onClick={() => void executeAction('categorize')}
                disabled={isBusy}
                className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary hover:text-foreground"
              >
                {isProcessing && activeAction === 'categorize' ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FolderOpen className="size-3.5" aria-hidden="true" />
                )}
                <span>{t('repositories:bulkActionToolbar.categorize')}</span>
              </Button>

              {/* Primary Action 1.5: Bulk Set Adoption Status */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={isBusy}
                    aria-label={t('repositories:adoption.bulk-set-status')}
                    data-testid="bulk-adoption-status-trigger"
                    className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary hover:text-foreground"
                  >
                    {isProcessing && activeAction?.startsWith('adoption:') ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Tag className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('repositories:adoption.bulk-set-status')}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="w-48">
                  {ADOPTION_STATUSES.map((statusOption) => {
                    const meta = ADOPTION_STATUS_META[statusOption];
                    return (
                      <DropdownMenuItem
                        key={statusOption}
                        disabled={isBusy}
                        data-testid={`bulk-adoption-option-${statusOption}`}
                        onSelect={() => void executeAction(`adoption:${statusOption}`)}
                      >
                        <span
                          className={`mr-2 size-2 shrink-0 rounded-full ${meta.dotClassName}`}
                          aria-hidden="true"
                        />
                        <span>{t(`repositories:adoption.status-${statusOption}`)}</span>
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Primary Action 2: AI Summary (single-click) */}
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={() => void executeAction('ai-summary')}
                disabled={isBusy}
                className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary hover:text-foreground"
              >
                {isProcessing && activeAction === 'ai-summary' ? (
                  <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Bot className="size-3.5" aria-hidden="true" />
                )}
                <span>{t('repositories:bulkActionToolbar.ai-summary')}</span>
              </Button>

              {/* Primary Action 2.5: Compare Selected (2-5 repos only) */}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      aria-label={t('repositories:bulkActionToolbar.compare-selected')}
                      onClick={() => void executeAction('compare')}
                      disabled={isBusy || !isCompareEnabled}
                      className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary hover:text-foreground"
                    >
                      <Scale className="size-3.5" aria-hidden="true" />
                      <span>{t('repositories:bulkActionToolbar.compare-selected')}</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">{compareTooltip}</TooltipContent>
              </Tooltip>

              {/* Primary Action 3: Unstar (explicit confirmation popover) */}
              {isUnstarDisabledByArchive ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="md"
                        aria-label={unstarLabel}
                        disabled
                        className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary"
                      >
                        <Star className="size-3.5" aria-hidden="true" />
                        <span>{t('repositories:bulkActionToolbar.unstar')}</span>
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{unstarLabel}</TooltipContent>
                </Tooltip>
              ) : (
                <Popover open={unstarConfirmOpen} onOpenChange={setUnstarConfirmOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="md"
                      aria-label={unstarLabel}
                      disabled={isBusy}
                      className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-destructive hover:bg-destructive/10 hover:text-destructive"
                    >
                      {isProcessing && activeAction === 'unstar' ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Star className="size-3.5" aria-hidden="true" />
                      )}
                      <span>{t('repositories:bulkActionToolbar.unstar')}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent side="top" align="end" className="w-80 p-3">
                    <p className="text-label font-medium text-foreground">
                      {t('repositories:bulkActionToolbar.confirm-unstar-title', {
                        count: unstarTargetCount,
                      })}
                    </p>
                    <p className="mt-1 text-caption text-secondary">
                      {t('repositories:bulkActionToolbar.confirm-unstar-irrevocable')}
                    </p>
                    {archivedCount > 0 && (
                      <p
                        className="mt-1 text-caption text-tertiary"
                        data-testid="bulk-unstar-archived-skip-notice"
                      >
                        {t('repositories:bulkActionToolbar.confirm-unstar-skip-archived', {
                          count: archivedCount,
                        })}
                      </p>
                    )}
                    <div className="mt-3 flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setUnstarConfirmOpen(false)}
                      >
                        {t('repositories:bulkActionToolbar.cancel')}
                      </Button>
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => {
                          setUnstarConfirmOpen(false);
                          void executeAction('unstar');
                        }}
                      >
                        {t('repositories:bulkActionToolbar.confirm-unstar-action')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
              )}

              {/* Secondary Actions & Plugin Actions Menu */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    disabled={isBusy}
                    aria-label={t('repositories:bulkActionToolbar.more')}
                    className="h-control shrink-0 gap-1.5 rounded-md px-2.5 text-label text-secondary hover:text-foreground"
                  >
                    <Ellipsis className="size-3.5" aria-hidden="true" />
                    <span>{t('repositories:bulkActionToolbar.more')}</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="w-56">
                  {SECONDARY_BULK_ACTIONS.map(({ action, labelKey, Icon }) => (
                    <DropdownMenuItem
                      key={action}
                      disabled={isBusy}
                      onSelect={() => void executeAction(action)}
                    >
                      <Icon className="mr-2 size-4" aria-hidden="true" />
                      <span>{t(labelKey)}</span>
                    </DropdownMenuItem>
                  ))}
                  {hasPluginMenuItems && (
                    <>
                      <DropdownMenuSeparator />
                      {pluginActions.actions.map((action) => (
                        <DropdownMenuItem
                          key={`${action.pluginId}:${action.id}`}
                          disabled={isBusy}
                          onSelect={() => void runPluginAction(action)}
                        >
                          <PluginIcon
                            pluginId={action.pluginId}
                            icon={action.icon}
                            className="mr-2 size-4"
                          />
                          <span>{action.title}</span>
                        </DropdownMenuItem>
                      ))}
                      {pluginExporters.exporters.map((exporter) => (
                        <React.Fragment key={`${exporter.pluginId}:export:${exporter.id}`}>
                          <DropdownMenuItem
                            disabled={isBusy}
                            onSelect={() => void runPluginExporter(exporter, 'zip')}
                          >
                            <FolderOpen className="mr-2 size-4" aria-hidden="true" />
                            <span>{exporter.title}</span>
                          </DropdownMenuItem>
                          {canWriteDirectory && (
                            <DropdownMenuItem
                              disabled={isBusy}
                              onSelect={() => void runPluginExporter(exporter, 'directory')}
                            >
                              <FolderOpen className="mr-2 size-4" aria-hidden="true" />
                              <span>
                                {t('plugins:knowledgeBaseExport.bulk-write-directory', {
                                  title: exporter.title,
                                })}
                              </span>
                            </DropdownMenuItem>
                          )}
                        </React.Fragment>
                      ))}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>

              <div className="mx-1 hidden h-5 w-px bg-separator sm:block" />

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('bulkActionToolbar.close-toolbar')}
                    onClick={handleClose}
                    disabled={isBusy}
                    className="size-control shrink-0 rounded-md p-0 text-tertiary hover:text-foreground"
                  >
                    <X className="size-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">{t('bulkActionToolbar.close-toolbar')}</TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>
      </div>

      {prunedSelectionCount > 0 && !isClosing && (
        <div
          role="status"
          aria-live="polite"
          data-testid="bulk-selection-pruned-notice"
          className="absolute bottom-full end-5 mb-3 flex max-w-md items-center gap-2 rounded-xl border border-subtle bg-floating px-3.5 py-2 text-label-sm text-foreground shadow-elev-2 lg:end-7"
        >
          <Info className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
          <span>
            {t('repositories:bulkActionToolbar.pruned-selection-notice', {
              count: prunedSelectionCount,
            })}
          </span>
          {onDismissPrunedNotice && (
            <IconTooltipButton
              label={t('repositories:bulkActionToolbar.dismiss-notice')}
              side="top"
              onClick={onDismissPrunedNotice}
              className="ms-1 size-5 shrink-0 rounded-sm p-0 text-tertiary hover:bg-fill-hover hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </IconTooltipButton>
          )}
        </div>
      )}
    </div>
  );
};
