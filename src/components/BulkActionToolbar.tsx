import { useT } from "../i18n/useT";
import type { AppLanguage } from '../i18n/languages';
import React, { useState, useRef } from 'react';
import { X, Star, FolderOpen, Bot, Bell, BellOff, SquareCheckBig, Square, LoaderCircle, Lock, LockOpen, RotateCcw, Plug, type LucideIcon } from 'lucide-react';
import { Repository } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { Button } from './ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { usePluginActions } from '../plugins/hooks/usePluginActions';
import { applyPluginActionResult } from '../plugins/applyPluginActionResult';
import { useDialog } from '../hooks/useDialog';
import { useBulkToolbarOffset, useToastBottomObstacle } from '../hooks/useToastViewportOffset';
import { usePluginExporters } from '../plugins/hooks/usePluginExporters';
import { pluginClient } from '../plugins/pluginClient';
import { PluginIcon } from '../plugins/pluginIcons';
import type { RegisteredPluginAction } from '../plugins/types';
import { isArchivedRepository } from '../utils/repositoryHealth';

interface BulkActionToolbarProps {
  selectedCount: number;
  repositories: Repository[];
  allSelectedArchived?: boolean;
  unstarProgress?: { current: number; total: number } | null;
  onStopUnstar?: () => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  onBulkAction: (action: string, repos: Repository[]) => Promise<void>;
  onClose: () => void;
  isVisible?: boolean;
}

interface TooltipState {
  action: string;
  message: string;
  x: number;
  y: number;
}

interface RegisteredExporter {
  id: string;
  title: string;
  fileExtension: string;
  mimeType: string;
  pluginId: string;
  pluginName: string;
}

const PluginBulkMenu: React.FC<{
  actions: RegisteredPluginAction[];
  exporters: RegisteredExporter[];
  repositories: Repository[];
  language: AppLanguage;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
}> = ({ actions, exporters, repositories, language, disabled, onBusyChange }) => {
  const { toast } = useDialog();
  const t = useT('app');

  const runAction = async (action: RegisteredPluginAction) => {
    onBusyChange(true);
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
      onBusyChange(false);
    }
  };

  const runExporter = async (exporter: RegisteredExporter) => {
    onBusyChange(true);
    try {
      const operation = await pluginClient.runExporter({
        pluginId: exporter.pluginId,
        exporterId: exporter.id,
        repositories,
      });
      if (!operation.success) return toast(operation.error.message, 'error');
      const url = URL.createObjectURL(new Blob([operation.result.content], { type: operation.result.mimeType }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = operation.result.fileName;
      anchor.click();
      URL.revokeObjectURL(url);
      toast(t('bulkActionToolbar.export-complete'), 'success');
    } catch {
      toast(t('bulkActionToolbar.plugin-export-failed'), 'error');
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-label={t('bulkActionToolbar.plugin-actions')}
              className="size-control shrink-0 rounded-md bg-fill-hover text-secondary hover:bg-fill-pressed hover:text-foreground"
            >
              <Plug className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">
          {t('bulkActionToolbar.plugin-actions')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end">
        {actions.map((action) => (
          <DropdownMenuItem key={`${action.pluginId}:${action.id}`} onSelect={() => void runAction(action)}>
            <PluginIcon pluginId={action.pluginId} icon={action.icon} className="mr-2 size-4" />
            {action.title}
          </DropdownMenuItem>
        ))}
        {exporters.map((exporter) => (
          <DropdownMenuItem key={`${exporter.pluginId}:export:${exporter.id}`} onSelect={() => void runExporter(exporter)}>
            <FolderOpen className="mr-2 size-4" />
            {exporter.title}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface StandardBulkActionDescriptor {
  action: string;
  labelKey: string;
  Icon: LucideIcon;
}

const STANDARD_BULK_ACTIONS: readonly StandardBulkActionDescriptor[] = [
  { action: 'categorize', labelKey: 'bulkActionToolbar.categorize-selected-repositories', Icon: FolderOpen },
  { action: 'ai-summary', labelKey: 'bulkActionToolbar.generate-ai-summaries', Icon: Bot },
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
  unstarProgress,
  onStopUnstar,
  onSelectAll,
  onDeselectAll,
  onBulkAction,
  onClose,
  isVisible = true
}) => {
  const { language, currentView } = useAppStore(useShallow((state) => ({
    language: state.language,
    currentView: state.currentView,
  })));
  const isRepositoriesViewActive = currentView === undefined || currentView === 'repositories';
  const pluginActions = usePluginActions('bulk-toolbar');
  const pluginExporters = usePluginExporters();
  const [isProcessing, setIsProcessing] = useState(false);
  const [showConfirm, setShowConfirm] = useState<string | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const [shouldRender, setShouldRender] = useState(isVisible);
  const [isShaking, setIsShaking] = useState(false);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const confirmTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tooltipTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  useToastBottomObstacle('bulk-toolbar', shouldRender && !isClosing && isRepositoriesViewActive, toolbarRef, 72, 16);
  useBulkToolbarOffset(shouldRender && !isClosing && isRepositoriesViewActive, toolbarRef, 72);

  // 处理可见性变化，播放动画后再卸载
  React.useEffect(() => {
    if (isVisible) {
      setShouldRender(true);
      setIsClosing(false);
    } else {
      setIsClosing(true);
      const timer = setTimeout(() => {
        setShouldRender(false);
      }, 300); // 动画持续时间
      return () => clearTimeout(timer);
    }
  }, [isVisible]);

  // 清理 shake timeout 和 confirm timeout on unmount
  React.useEffect(() => {
    return () => {
      if (shakeTimeoutRef.current) {
        clearTimeout(shakeTimeoutRef.current);
      }
      if (confirmTimeoutRef.current) {
        clearTimeout(confirmTimeoutRef.current);
      }
      if (tooltipTimeoutRef.current) {
        clearTimeout(tooltipTimeoutRef.current);
      }
    };
  }, []);

  // 触发抖动动画
  const triggerShake = () => {
    setIsShaking(true);
    if (shakeTimeoutRef.current) {
      clearTimeout(shakeTimeoutRef.current);
    }
    shakeTimeoutRef.current = setTimeout(() => {
      setIsShaking(false);
    }, 500);
  };

  const handleAction = async (action: string, e?: React.MouseEvent) => {
    if (showConfirm === action) {
      setIsProcessing(true);
      if (confirmTimeoutRef.current) {
        clearTimeout(confirmTimeoutRef.current);
        confirmTimeoutRef.current = null;
      }
      if (tooltipTimeoutRef.current) {
        clearTimeout(tooltipTimeoutRef.current);
        tooltipTimeoutRef.current = null;
      }
      setTooltip(null);
      try {
        await onBulkAction(action, repositories);
      } finally {
        setIsProcessing(false);
        setShowConfirm(null);
      }
    } else {
      if (confirmTimeoutRef.current) {
        clearTimeout(confirmTimeoutRef.current);
      }
      if (tooltipTimeoutRef.current) {
        clearTimeout(tooltipTimeoutRef.current);
      }
      setShowConfirm(action);

      // 显示弱气泡提示
      if (e) {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const getActionLabel = (actionId: string): string => {
          switch (actionId) {
            case 'unstar': return t('bulkActionToolbar.action-unstar');
            case 'categorize': return t('bulkActionToolbar.action-categorize');
            case 'ai-summary': return t('bulkActionToolbar.action-ai-summary');
            case 'subscribe': return t('bulkActionToolbar.action-subscribe');
            case 'unsubscribe': return t('bulkActionToolbar.action-unsubscribe');
            case 'lock-category': return t('bulkActionToolbar.action-lock-category');
            case 'unlock-category': return t('bulkActionToolbar.action-unlock-category');
            case 'restore': return t('bulkActionToolbar.action-restore');
            default: return '';
          }
        };
        const message = t('bulkActionToolbar.click-again-to-confirm-v1', { v1: getActionLabel(action) });
        setTooltip({
          action,
          message,
          x: rect.left + rect.width / 2,
          y: rect.top - 40,
        });
        tooltipTimeoutRef.current = setTimeout(() => setTooltip(null), 3000);
      }

      confirmTimeoutRef.current = setTimeout(() => setShowConfirm(null), 3000);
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

  // 处理点击工具栏背景（非按钮区域）
  const handleToolbarClick = (e: React.MouseEvent) => {
    // 如果点击的是工具栏背景本身（不是按钮），触发抖动提示
    if (e.target === e.currentTarget) {
      triggerShake();
    }
  };

  const t = useT('app');
  const isUnstarring = Boolean(unstarProgress && unstarProgress.total > 0);
  const isBusy = isProcessing || isUnstarring;
  const unstarPercent = isUnstarring && unstarProgress
    ? Math.min(100, Math.round((unstarProgress.current / unstarProgress.total) * 100))
    : 0;
  const isUnstarDisabledByArchive = allSelectedArchived ?? (
    repositories.length > 0 && repositories.every((repo) => isArchivedRepository(repo) === true)
  );
  const unstarLabel = isUnstarDisabledByArchive
    ? t('repositories:bulkActionToolbar.all-selected-archived-unstar-disabled')
    : t('bulkActionToolbar.unstar-selected-repositories');

  React.useEffect(() => {
    if (isUnstarDisabledByArchive && showConfirm === 'unstar') {
      setShowConfirm(null);
    }
  }, [isUnstarDisabledByArchive, showConfirm]);

  if (!shouldRender) return null;

  return (
    <div
      ref={toolbarRef}
      data-bulk-action-toolbar="true"
      className={`fixed bottom-0 left-0 right-0 z-toolbar border-t border-subtle bg-floating shadow-elev-3 ${
        isClosing ? 'animate-slide-down' : 'animate-slide-up'
      } ${isShaking ? 'animate-shake' : ''}`}
      onClick={handleToolbarClick}
    >
      <div className="mx-auto max-w-7xl px-4 py-2.5 sm:px-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          {/* Selection Info */}
          <div className="flex items-center justify-between gap-3 sm:justify-start">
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
                      <SquareCheckBig className="size-3.5" />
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
                      <Square className="size-3.5" />
                      <span>{t('bulkActionToolbar.deselect-all-2')}</span>
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {t('bulkActionToolbar.deselect-all')}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* Action Buttons or Active Unstar Progress */}
          {isUnstarring && unstarProgress ? (
            <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-end">
              <div className="flex flex-wrap items-center gap-2.5">
                <LoaderCircle className="size-4 shrink-0 animate-spin text-accent-text" aria-hidden="true" />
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
                <span className="text-label-sm text-secondary tabular-nums">
                  {unstarPercent}%
                </span>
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
            <div className="-mx-1 flex items-center justify-between gap-1 overflow-x-auto px-1 pb-0.5 sm:mx-0 sm:justify-start sm:px-0 sm:pb-0">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={unstarLabel}
                      onClick={(e) => {
                        if (isUnstarDisabledByArchive) return;
                        void handleAction('unstar', e);
                      }}
                      disabled={isBusy || isUnstarDisabledByArchive}
                      className={`size-control shrink-0 rounded-md p-0 ${
                        showConfirm === 'unstar'
                          ? 'bg-destructive-solid text-on-destructive hover:bg-destructive-solid'
                          : 'bg-fill-hover text-secondary hover:bg-fill-pressed hover:text-foreground'
                      }`}
                    >
                      {isProcessing && showConfirm === 'unstar' ? (
                        <LoaderCircle className="size-4 animate-spin" />
                      ) : (
                        <Star className="size-4" />
                      )}
                    </Button>
                  </span>
                </TooltipTrigger>
                {showConfirm !== 'unstar' && (
                  <TooltipContent side="top">
                    {unstarLabel}
                  </TooltipContent>
                )}
              </Tooltip>

              {STANDARD_BULK_ACTIONS.map(({ action, labelKey, Icon }) => {
                const label = t(labelKey);
                return (
                  <Tooltip key={action}>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={label}
                        onClick={(e) => handleAction(action, e)}
                        disabled={isBusy}
                        className={`size-control shrink-0 rounded-md p-0 ${
                          showConfirm === action
                            ? 'bg-accent-solid text-on-accent hover:bg-accent-solid'
                            : 'bg-fill-hover text-secondary hover:bg-fill-pressed hover:text-foreground'
                        }`}
                      >
                        {isProcessing && showConfirm === action ? (
                          <LoaderCircle className="size-4 animate-spin" />
                        ) : (
                          <Icon className="size-4" />
                        )}
                      </Button>
                    </TooltipTrigger>
                    {showConfirm !== action && (
                      <TooltipContent side="top">
                        {label}
                      </TooltipContent>
                    )}
                  </Tooltip>
                );
              })}

              {(pluginActions.actions.length > 0 || pluginExporters.exporters.length > 0) && (
                <PluginBulkMenu
                  actions={pluginActions.actions}
                  exporters={pluginExporters.exporters}
                  repositories={repositories}
                  language={language}
                  disabled={isBusy}
                  onBusyChange={setIsProcessing}
                />
              )}

              <div className="mx-1.5 hidden h-5 w-px bg-separator sm:block" />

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
                    <X className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {t('bulkActionToolbar.close-toolbar')}
                </TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>
      </div>

      {/* 弱气泡提示 */}
      {tooltip && (
        <div
          role="status"
          aria-live="polite"
          className="popover-styled motion-popover pointer-events-none fixed z-tooltip px-2.5 py-1 text-label-sm text-foreground"
          style={{
            left: tooltip.x,
            top: tooltip.y,
            transform: 'translateX(-50%)',
          }}
        >
          {tooltip.message}
        </div>
      )}
    </div>
  );
};
