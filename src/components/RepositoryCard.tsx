import { formatDate, getDateFnsLocale, getIntlLocale, parseValidDate } from '../i18n/format';
import { getRepositoryDocsUrl } from '../i18n/externalLinks';
import { ensureDeferredTierLoaded } from '../i18n';
import { useT, type TranslateFn } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import React, { Suspense, useId, useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { getPlatformDisplayName, getPlatformIcon } from './platformMeta';
import { useRepositoryPlatforms } from '../hooks/useRepositoryPlatforms';
import {
  GripVertical,
  Star,
  StarOff,
  ExternalLink,
  Calendar,
  Bell,
  BellOff,
  Bot,
  Sparkles,
  Terminal,
  PenLine,
  BookOpen,
  Square,
  SquareCheckBig,
  LoaderCircle,
  Search,
  Scale,
  Ellipsis,
  PackageOpen,
  MessageSquareText,
  RefreshCw,
  StickyNote,
  Link2,
  Check,
  FolderGit2,
  FolderOpen,
  GitFork,
  Download,
  Copy,
} from 'lucide-react';
import { Repository, Category, type AdoptionStatus, type ReleaseSourceId } from '../types';
import type { VersionEvolutionSinceStar } from '../types/health';
import { AdoptionStatusPill } from './AdoptionStatusPill';
import { applyAdoptionStatus } from '../features/repositories/application/repositoryPatches';
import { useCategorySyncActions } from '../features/repositories/hooks/useCategorySyncActions';
import { formatReleaseSourceLabels } from '../utils/releaseSources';
import { useAppStore } from '../store/useAppStore';
import { isRepositoryCardFieldVisible } from '../utils/repositoryCardFields';
import {
  normalizeRepositoryCardActions,
  resolveRepositoryUrl,
} from '../utils/repositoryCardActions';
import {
  isPluginActionId,
  makePluginActionId,
  type BuiltinRepositoryCardActionId,
  type RepositoryCardActionId,
  type RepositoryCardActionPreference,
} from '../types/repositoryCardActions';
import { PluginIcon } from '../plugins/pluginIcons';
import { useRepositoryDragStore } from '../store/useRepositoryDragStore';
import { isRepoCustomized } from '../utils/repoUtils';
import { formatDistanceToNow } from 'date-fns';
import { ErrorBoundary } from './ErrorBoundary';
import type { DialogContent } from './ui/dialog';
import { Avatar } from './ui/avatar';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../utils/licenseFilter';
import { isArchivedRepository } from '../utils/repositoryHealth';
import { formatNumber, getLanguageColor } from '../utils/repositoryDisplay';
import { useRepositoryCardActions } from '../features/repositories/hooks/useRepositoryCardActions';
import { openAheadForkExplorer } from '../features/repositories/hooks/aheadForkExplorerBus';
import { useLocalWorkspaceActions } from '../features/repositories/hooks/useLocalWorkspacePlugin';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import type { AIConfigStatus } from '../utils/configGuards';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useTranslatedDescription } from '../hooks/useTranslatedDescription';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { getViewportMetrics, subscribeViewportMetrics } from '../hooks/useViewportMetrics';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { usePluginActions } from '../plugins/hooks/usePluginActions';
import { applyPluginActionResult } from '../plugins/applyPluginActionResult';
import { useOptionalDialog } from '../hooks/useDialog';
import { pluginClient } from '../plugins/pluginClient';
import { pluginPageSession } from '../plugins/pluginPageSession';
import type { RegisteredPluginAction } from '../plugins/types';

type DialogContentPointerDownOutsideHandler = NonNullable<
  React.ComponentProps<typeof DialogContent>['onPointerDownOutside']
>;

const LazyRepositoryEditModal = React.lazy(() =>
  import('./RepositoryEditModal').then((module) => ({ default: module.RepositoryEditModal })),
);

const LazyReadmeModal = React.lazy(() =>
  import('./ReadmeModal').then((module) => ({ default: module.ReadmeModal })),
);

const loadDeferredLocaleForActiveLanguage = () => {
  const activeLanguage =
    typeof useAppStore.getState === 'function' ? useAppStore.getState()?.language : undefined;
  return ensureDeferredTierLoaded(activeLanguage).catch(() => undefined);
};

const LazyRepositoryReleaseSheet = React.lazy(() =>
  Promise.all([import('./RepositoryReleaseSheet'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.RepositoryReleaseSheet }),
  ),
);

interface AnalysisFailedPopoverProps {
  align: 'start' | 'end';
  triggerLabel: string;
  triggerAriaLabel: string;
  errorMessage: string;
  retryLabel: string;
  isAnalyzing: boolean;
  onRetry: () => void;
  triggerClassName?: string;
  selectionMode?: boolean;
}

const AnalysisFailedPopover: React.FC<AnalysisFailedPopoverProps> = ({
  align,
  triggerLabel,
  triggerAriaLabel,
  errorMessage,
  retryLabel,
  isAnalyzing,
  onRetry,
  triggerClassName,
  selectionMode = false,
}) => {
  if (selectionMode) {
    return (
      <span
        className={`inline-flex h-5 items-center gap-1 rounded-xs bg-destructive-tint px-1.5 text-label-sm font-medium text-destructive${triggerClassName ? ` ${triggerClassName}` : ''}`}
      >
        <Bot className="size-3" aria-hidden="true" />
        <span>{triggerLabel}</span>
      </span>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          aria-label={triggerAriaLabel}
          className={`inline-flex h-5 items-center gap-1 rounded-xs bg-destructive-tint px-1.5 text-label-sm font-medium text-destructive transition-colors hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50${triggerClassName ? ` ${triggerClassName}` : ''}`}
        >
          <Bot className="size-3" aria-hidden="true" />
          <span>{triggerLabel}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align={align}
        onClick={(e) => e.stopPropagation()}
        className="w-72 max-w-xs p-2.5 text-label-sm text-secondary"
      >
        <p className="leading-relaxed whitespace-normal wrap-break-word">{errorMessage}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isAnalyzing}
          onClick={(e) => {
            e.stopPropagation();
            onRetry();
          }}
          className="mt-2 h-7 w-full gap-1.5 text-label-sm"
        >
          <RefreshCw
            className={isAnalyzing ? 'size-3 animate-spin' : 'size-3'}
            aria-hidden="true"
          />
          <span>{retryLabel}</span>
        </Button>
      </PopoverContent>
    </Popover>
  );
};

const ReadmeModalLoadingFallback: React.FC<{
  label: string;
  closeLabel: string;
  onClose: () => void;
  onCloseAutoFocus: () => void;
}> = ({ label, closeLabel, onClose, onCloseAutoFocus }) => (
  <LazyOverlayFallback
    variant="dialog"
    fullscreen
    contentVariant="document"
    title={label}
    statusText={label}
    closeLabel={closeLabel}
    onClose={onClose}
    onCloseAutoFocus={onCloseAutoFocus}
  />
);

const ReleaseSheetLoadingFallback: React.FC<{
  label: string;
  closeLabel: string;
  onClose: () => void;
  onCloseAutoFocus: () => void;
  onPointerDownOutside: DialogContentPointerDownOutsideHandler;
}> = ({ label, closeLabel, onClose, onCloseAutoFocus, onPointerDownOutside }) => (
  <LazyOverlayFallback
    variant="dialog"
    contentVariant="list"
    title={label}
    statusText={label}
    closeLabel={closeLabel}
    className="max-w-sm"
    onClose={onClose}
    onCloseAutoFocus={onCloseAutoFocus}
    onPointerDownOutside={onPointerDownOutside}
  />
);

// Selection-aware button component to centralize selectionMode disable logic
interface SelectionAwareButtonProps extends React.ComponentProps<'button'> {
  selectionMode?: boolean;
  children: React.ReactNode;
  variant?: 'default' | 'ai' | 'subscribe' | 'edit' | 'unstar';
}

const SelectionAwareButton: React.FC<SelectionAwareButtonProps> = ({
  selectionMode,
  children,
  variant = 'default',
  className = '',
  disabled,
  onClick,
  ref,
  ...props
}) => {
  const baseClasses =
    'size-control p-0 rounded-sm transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant disabled:opacity-50';
  const selectionClasses = selectionMode ? 'pointer-events-none' : '';

  const variantClasses = {
    default: '',
    ai: '', // AI variant uses dynamic classes based on state
    subscribe: '', // Subscribe variant uses dynamic classes based on state
    edit: 'bg-transparent text-tertiary hover:bg-fill-hover hover:text-foreground',
    unstar:
      'bg-transparent text-tertiary hover:bg-fill-hover hover:text-foreground disabled:cursor-not-allowed',
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    // 阻止事件冒泡，防止触发卡片的点击事件
    e.stopPropagation();
    onClick?.(e);
  };

  return (
    <Button
      {...props}
      ref={ref}
      variant="ghost"
      size="icon"
      onClick={handleClick}
      disabled={disabled || selectionMode}
      className={`${baseClasses} ${variantClasses[variant]} ${selectionClasses} ${className}`}
    >
      {children}
    </Button>
  );
};

interface RepositoryCardProps {
  repository: Repository;
  showAISummary?: boolean;
  searchQuery?: string;
  matchReason?: string;
  isSelected?: boolean;
  onSelect?: (id: number) => void;
  selectionMode?: boolean;
  isExitingSelection?: boolean;
  allCategories: Category[];
  viewMode?: 'grid' | 'list';
  onAskRepository?: (repository: Repository) => void;
  versionEvolution?: VersionEvolutionSinceStar | null;
}

const MAX_CACHE_SIZE = 500;
// Must match --app-card-action-size (1.75rem) + --app-sidebar-action-gap (0.125rem) in index.css.
// The root font size scales these values, so resolve them at measure time instead of caching px.
const DEFAULT_ROOT_FONT_SIZE = 16;
const ACTION_SLOT_WIDTH_REM = 1.75;
const ACTION_SLOT_GAP_REM = 0.125;
const PLUGIN_ACTION_TIMEOUT_MS = 30_000;

interface PluginActionRun {
  token: symbol;
  timeoutId: number;
}

const resolveActionSlotMetrics = () => {
  const rootFontSize = getViewportMetrics().rootFontSize || DEFAULT_ROOT_FONT_SIZE;
  return {
    width: ACTION_SLOT_WIDTH_REM * rootFontSize,
    gap: ACTION_SLOT_GAP_REM * rootFontSize,
  };
};

const areStringArraysEqual = (a?: string[], b?: string[]): boolean => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
};

const highlightCache = new Map<string, React.ReactNode>();

/**
 * Counts quick actions that fit beside the persistent More actions button.
 * A zero width means the row has not been measured yet, so all primary actions
 * remain visible until layout supplies a usable width.
 *
 * @param width - Available action-row width in pixels.
 * @param primaryActionCount - Number of primary quick actions.
 * @param slotWidth - Resolved action slot width in pixels.
 * @param slotGap - Resolved gap between action slots in pixels.
 * @returns Number of primary actions to render outside the menu.
 */
const countVisibleOverflowActions = (
  width: number,
  primaryActionCount: number,
  slotWidth: number,
  slotGap: number,
): number => {
  if (width === 0) return primaryActionCount;
  const capacity = Math.max(1, Math.floor((width + slotGap) / (slotWidth + slotGap)));
  return Math.max(0, Math.min(primaryActionCount, capacity - 1));
};

const mutedIconButtonClass =
  'bg-transparent text-tertiary transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant hover:bg-fill-hover hover:text-foreground';

interface OverflowActionRowProps {
  actionRowRef: React.Ref<HTMLDivElement>;
  testId: string;
  className: string;
  visibleActionCount: number;
  actionPreferences: RepositoryCardActionPreference[];
  selectionMode: boolean;
  onAskRepository?: (repository: Repository) => void;
  repository: Repository;
  language: AppLanguage;
  docsUrl: string;
  githubUrl: string;
  aiButtonTitle: string;
  isAnalyzing: boolean;
  isSubscribed: boolean;
  isStarredSubscribed?: boolean;
  isStarredSourceEnabled?: boolean;
  activeReleaseSources?: ReleaseSourceId[];
  externalReleaseSources?: ReleaseSourceId[];
  unstarring: boolean;
  isArchived?: boolean;
  vectorSearchAvailable?: boolean;
  isFindingSimilar?: boolean;
  onFindSimilar?: () => void;
  onExploreForks?: () => void;
  pluginActions: RegisteredPluginAction[];
  pluginActionRunsRef: React.RefObject<Map<string, PluginActionRun>>;
  runningPluginActionIds: Set<string>;
  setRunningPluginActionIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  isActionsMenuOpen?: boolean;
  onActionsMenuOpenChange?: (open: boolean) => void;
  onAnalyze: () => void;
  aiConfigStatus: AIConfigStatus;
  onAsk?: () => void;
  onToggleReleaseSubscription: () => void;
  onEdit: () => void;
  editButtonTitle: string;
  onViewReleases: () => void;
  onCopyLink?: () => void | Promise<unknown>;
  isLinkCopied?: boolean;
  onUnstar: () => void;
  menuAlign?: 'start' | 'end';
  onMenuPointerDownOutside?: (target: Node) => void;
  t: TranslateFn;
}

const OverflowActionRow: React.FC<OverflowActionRowProps> = ({
  actionRowRef,
  testId,
  className,
  visibleActionCount,
  actionPreferences,
  selectionMode,
  onAskRepository,
  repository,
  language,
  docsUrl,
  githubUrl,
  aiButtonTitle,
  isAnalyzing,
  isSubscribed,
  isStarredSubscribed = isSubscribed,
  isStarredSourceEnabled = true,
  activeReleaseSources = [],
  externalReleaseSources = [],
  unstarring,
  isArchived = false,
  vectorSearchAvailable = false,
  isFindingSimilar = false,
  onFindSimilar,
  onExploreForks,
  pluginActions,
  pluginActionRunsRef,
  runningPluginActionIds,
  setRunningPluginActionIds,
  isActionsMenuOpen,
  onActionsMenuOpenChange,
  onAnalyze,
  aiConfigStatus,
  onAsk,
  onToggleReleaseSubscription,
  onEdit,
  editButtonTitle,
  onViewReleases,
  onCopyLink,
  isLinkCopied = false,
  onUnstar,
  menuAlign = 'start',
  onMenuPointerDownOutside,
  t,
}) => {
  const dialog = useOptionalDialog();
  const toast = dialog?.toast;
  const localWorkspaceSupported = useAppStore((state) => state.localWorkspace?.supported ?? false);
  const localRepo = useAppStore(
    (state) => state.localWorkspace?.repoPathMap?.[repository.full_name.toLowerCase()] ?? null,
  );
  const syncingRepoFullName = useAppStore(
    (state) => state.localWorkspace?.syncingRepoFullName ?? null,
  );
  const {
    openInEditor,
    openInTerminal,
    revealInFolder,
    cloneRepo,
    copyCloneCommand,
    refreshGitStatus,
    pullLocalRepo,
  } = useLocalWorkspaceActions();
  const isPullingThisRepo =
    Boolean(localRepo) &&
    syncingRepoFullName?.toLowerCase() === localRepo?.repoFullName.toLowerCase();
  const pluginActionMap = useMemo(() => {
    const map = new Map<string, RegisteredPluginAction>();
    for (const action of pluginActions) {
      map.set(makePluginActionId(action.pluginId, action.id), action);
    }
    return map;
  }, [pluginActions]);
  const runPluginAction = async (action: RegisteredPluginAction) => {
    if (action.opensPage) {
      pluginPageSession.open({
        pluginId: action.pluginId,
        pluginName: action.pluginName,
        pageId: action.opensPage,
        pageTitle: action.title,
        repository,
        display: action.display,
      });
      return;
    }
    const actionId = makePluginActionId(action.pluginId, action.id);
    if (pluginActionRunsRef.current.has(actionId)) return;
    const runToken = Symbol(actionId);
    setRunningPluginActionIds((previous) => new Set(previous).add(actionId));
    const isCurrentRun = () => pluginActionRunsRef.current.get(actionId)?.token === runToken;
    const timeoutId = window.setTimeout(() => {
      if (!isCurrentRun()) return;
      pluginActionRunsRef.current.delete(actionId);
      setRunningPluginActionIds((previous) => {
        const next = new Set(previous);
        next.delete(actionId);
        return next;
      });
      toast?.(t('repositoryCard.plugin-action-timed-out'), 'error');
    }, PLUGIN_ACTION_TIMEOUT_MS);
    pluginActionRunsRef.current.set(actionId, { token: runToken, timeoutId });
    try {
      const operation = await pluginClient.runAction({
        pluginId: action.pluginId,
        actionId: action.id,
        repositories: [repository],
      });
      if (!isCurrentRun()) return;
      if (!operation.success) {
        toast?.(operation.error.message, 'error');
        return;
      }
      if (toast) {
        await applyPluginActionResult(operation.result, toast, language, () => !isCurrentRun());
      }
    } catch {
      if (isCurrentRun()) toast?.(t('repositoryCard.failed-to-apply-plugin-result'), 'error');
    } finally {
      clearTimeout(timeoutId);
      if (isCurrentRun()) {
        pluginActionRunsRef.current.delete(actionId);
        setRunningPluginActionIds((previous) => {
          const next = new Set(previous);
          next.delete(actionId);
          return next;
        });
      }
    }
  };

  const availableActions = actionPreferences.filter(
    (item) =>
      (item.id !== 'ask' || Boolean(onAskRepository)) &&
      (item.id !== 'findSimilar' || Boolean(vectorSearchAvailable && onFindSimilar)),
  );
  const inlineCandidates = availableActions.filter((item) => item.visible);
  const inlineActionIds = inlineCandidates.slice(0, visibleActionCount).map((item) => item.id);
  const inlineActionSet = new Set(inlineActionIds);
  const overflowActionIds = availableActions
    .filter((item) => !inlineActionSet.has(item.id))
    .map((item) => item.id);
  const hasActionsAboveUnstar = overflowActionIds.length > 0;
  const showMoreButtonFindingSpinner =
    isFindingSimilar && overflowActionIds.includes('findSimilar');
  const menuOpenProps = onActionsMenuOpenChange
    ? { open: isActionsMenuOpen, onOpenChange: onActionsMenuOpenChange }
    : {};

  const subscribePresentation = (() => {
    if (!isStarredSourceEnabled) {
      if (externalReleaseSources.length > 0) {
        const label = t('repositoryCard.tracked-by-external-release-sources-starred-disabled', {
          sources: formatReleaseSourceLabels(externalReleaseSources, language),
        });
        return {
          buttonClass: 'bg-accent-tint/70 text-accent-text hover:bg-accent-tint',
          title: label,
          menuLabel: label,
          isBellActive: true,
          isPressed: false,
        };
      }
      const label = t('repositoryCard.starred-release-source-disabled');
      return {
        buttonClass: mutedIconButtonClass,
        title: label,
        menuLabel: label,
        isBellActive: false,
        isPressed: false,
      };
    }
    if (isStarredSubscribed && externalReleaseSources.length > 0) {
      const label = t('repositoryCard.unsubscribe-from-releases-multi-source', {
        sources: formatReleaseSourceLabels(activeReleaseSources, language),
      });
      return {
        buttonClass: 'bg-accent-tint text-accent-text hover:bg-accent-tint-strong',
        title: label,
        menuLabel: label,
        isBellActive: true,
        isPressed: true,
      };
    }
    if (!isStarredSubscribed && externalReleaseSources.length > 0) {
      const label = t('repositoryCard.tracked-by-external-release-sources', {
        sources: formatReleaseSourceLabels(externalReleaseSources, language),
      });
      return {
        buttonClass: 'bg-accent-tint/70 text-accent-text hover:bg-accent-tint',
        title: label,
        menuLabel: label,
        isBellActive: true,
        isPressed: false,
      };
    }
    if (isStarredSubscribed) {
      return {
        buttonClass: 'bg-accent-tint text-accent-text hover:bg-accent-tint-strong',
        title: t('repositoryCard.unsubscribe-from-releases-2'),
        menuLabel: t('repositoryCard.unsubscribe-from-releases'),
        isBellActive: true,
        isPressed: true,
      };
    }
    return {
      buttonClass: mutedIconButtonClass,
      title: t('repositoryCard.subscribe-to-releases-2'),
      menuLabel: t('repositoryCard.subscribe-to-releases'),
      isBellActive: false,
      isPressed: false,
    };
  })();

  const [menuAISetupOpen, setMenuAISetupOpen] = useState(false);

  const inlineActionNodes: Record<BuiltinRepositoryCardActionId, React.ReactNode> = {
    analyze: aiConfigStatus.isConfigured ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={onAnalyze}
              disabled={isAnalyzing}
              selectionMode={selectionMode}
              className={mutedIconButtonClass}
              aria-label={aiButtonTitle}
            >
              {isAnalyzing ? (
                <LoaderCircle className="w-4 h-4 animate-spin" />
              ) : (
                <Bot className="w-4 h-4" />
              )}
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{aiButtonTitle}</TooltipContent>
      </Tooltip>
    ) : (
      <AISetupPopover reason={aiConfigStatus.reason} stopPropagation>
        <SelectionAwareButton
          selectionMode={selectionMode}
          className={`${mutedIconButtonClass} relative`}
          aria-label={aiButtonTitle}
          title={aiButtonTitle}
        >
          <Bot className="w-4 h-4" />
          <AISetupIndicatorDot className="absolute right-1 top-1" />
        </SelectionAwareButton>
      </AISetupPopover>
    ),
    ask: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={onAsk}
              selectionMode={selectionMode}
              className={mutedIconButtonClass}
              aria-label={t('repositoryCard.ask-this-repository')}
            >
              <MessageSquareText className="w-4 h-4" />
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{t('repositoryCard.ask-this-repository')}</TooltipContent>
      </Tooltip>
    ),
    subscribe: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={onToggleReleaseSubscription}
              selectionMode={selectionMode}
              className={subscribePresentation.buttonClass}
              aria-label={subscribePresentation.title}
              aria-pressed={subscribePresentation.isPressed}
            >
              {subscribePresentation.isBellActive ? (
                <Bell className="size-3.5" />
              ) : (
                <BellOff className="size-3.5" />
              )}
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{subscribePresentation.title}</TooltipContent>
      </Tooltip>
    ),
    edit: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={onEdit}
              selectionMode={selectionMode}
              variant="edit"
              aria-label={editButtonTitle}
            >
              <PenLine className="size-3.5" />
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{editButtonTitle}</TooltipContent>
      </Tooltip>
    ),
    releases: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={onViewReleases}
              selectionMode={selectionMode}
              className={mutedIconButtonClass}
              aria-label={t('repositoryCard.view-releases')}
            >
              <PackageOpen className="size-3.5" />
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{t('repositoryCard.view-releases')}</TooltipContent>
      </Tooltip>
    ),
    docs: (
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={docsUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => selectionMode && event.preventDefault()}
            className={`flex size-control shrink-0 items-center justify-center rounded-sm ${mutedIconButtonClass} ${selectionMode ? 'pointer-events-none opacity-50' : ''}`}
            aria-label={t('repositoryCard.view-on-deepwiki-2')}
          >
            <BookOpen className="size-3.5" />
          </a>
        </TooltipTrigger>
        <TooltipContent side="top">{t('repositoryCard.view-on-deepwiki-2')}</TooltipContent>
      </Tooltip>
    ),
    github: (
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => selectionMode && event.preventDefault()}
            className={`flex size-control shrink-0 items-center justify-center rounded-sm ${mutedIconButtonClass} ${selectionMode ? 'pointer-events-none opacity-50' : ''}`}
            aria-label={t('repositoryCard.view-on-github-2')}
          >
            <ExternalLink className="size-3.5" />
          </a>
        </TooltipTrigger>
        <TooltipContent side="top">{t('repositoryCard.view-on-github-2')}</TooltipContent>
      </Tooltip>
    ),
    copyLink: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={() => void onCopyLink?.()}
              selectionMode={selectionMode}
              className={
                isLinkCopied
                  ? 'bg-accent-tint text-accent-text hover:bg-accent-tint-strong'
                  : mutedIconButtonClass
              }
              aria-label={
                isLinkCopied
                  ? t('repositoryCard.repository-link-copied')
                  : t('repositoryCard.copy-repository-link')
              }
            >
              {isLinkCopied ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : (
                <Link2 className="size-3.5" aria-hidden="true" />
              )}
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          {isLinkCopied
            ? t('repositoryCard.repository-link-copied')
            : t('repositoryCard.copy-repository-link')}
        </TooltipContent>
      </Tooltip>
    ),
    findSimilar: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={() => void onFindSimilar?.()}
              disabled={isFindingSimilar}
              aria-busy={isFindingSimilar || undefined}
              selectionMode={selectionMode}
              className={mutedIconButtonClass}
              aria-label={
                isFindingSimilar
                  ? t('repositoryCard.finding-similar-repositories')
                  : t('repositoryCard.find-similar-repositories')
              }
            >
              {isFindingSimilar ? (
                <LoaderCircle
                  className="size-3.5 animate-spin text-accent-text"
                  aria-hidden="true"
                />
              ) : (
                <Search className="size-3.5" aria-hidden="true" />
              )}
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">
          {isFindingSimilar
            ? t('repositoryCard.finding-similar-repositories')
            : t('repositoryCard.find-similar-repositories')}
        </TooltipContent>
      </Tooltip>
    ),
    exploreForks: (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <SelectionAwareButton
              onClick={() => onExploreForks?.()}
              selectionMode={selectionMode}
              className={mutedIconButtonClass}
              aria-label={t('repositoryCard.explore-active-forks')}
            >
              <GitFork className="size-3.5" aria-hidden="true" />
            </SelectionAwareButton>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{t('repositoryCard.explore-active-forks')}</TooltipContent>
      </Tooltip>
    ),
  };
  const menuActionNodes: Record<BuiltinRepositoryCardActionId, React.ReactNode> = {
    analyze: aiConfigStatus.isConfigured ? (
      <DropdownMenuItem disabled={isAnalyzing} onSelect={() => void onAnalyze()}>
        {isAnalyzing ? (
          <LoaderCircle className="mr-2 h-3.5 w-3.5 animate-spin" />
        ) : (
          <Bot className="mr-2 h-3.5 w-3.5" />
        )}
        {t('repositoryCard.analyze-with-ai-2')}
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem onSelect={() => setMenuAISetupOpen(true)}>
        <Bot className="mr-2 h-3.5 w-3.5" />
        <span>{t('repositoryCard.analyze-with-ai-2')}</span>
        <AISetupIndicatorDot className="ml-auto" />
      </DropdownMenuItem>
    ),
    ask: (
      <DropdownMenuItem onSelect={() => onAsk?.()}>
        <MessageSquareText className="mr-2 h-3.5 w-3.5" />
        {t('repositoryCard.ask-this-repository')}
      </DropdownMenuItem>
    ),
    subscribe: (
      <DropdownMenuItem onSelect={onToggleReleaseSubscription}>
        {subscribePresentation.isBellActive ? (
          <Bell className="mr-2 h-3.5 w-3.5" />
        ) : (
          <BellOff className="mr-2 h-3.5 w-3.5" />
        )}
        {subscribePresentation.menuLabel}
      </DropdownMenuItem>
    ),
    edit: (
      <DropdownMenuItem onSelect={onEdit}>
        <PenLine className="mr-2 h-3.5 w-3.5" />
        {t('repositoryCard.edit-repository-info')}
      </DropdownMenuItem>
    ),
    releases: (
      <DropdownMenuItem onSelect={onViewReleases}>
        <PackageOpen className="mr-2 h-3.5 w-3.5" />
        {t('repositoryCard.view-releases')}
      </DropdownMenuItem>
    ),
    docs: (
      <DropdownMenuItem asChild>
        <a href={docsUrl} target="_blank" rel="noopener noreferrer">
          <BookOpen className="mr-2 h-3.5 w-3.5" />
          {t('repositoryCard.view-on-deepwiki')}
        </a>
      </DropdownMenuItem>
    ),
    github: (
      <DropdownMenuItem asChild>
        <a href={githubUrl} target="_blank" rel="noopener noreferrer">
          <ExternalLink className="mr-2 h-3.5 w-3.5" />
          {t('repositoryCard.view-on-github')}
        </a>
      </DropdownMenuItem>
    ),
    copyLink: (
      <DropdownMenuItem onSelect={() => void onCopyLink?.()}>
        {isLinkCopied ? (
          <Check className="mr-2 h-3.5 w-3.5 text-accent-text" aria-hidden="true" />
        ) : (
          <Link2 className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
        )}
        {isLinkCopied
          ? t('repositoryCard.repository-link-copied')
          : t('repositoryCard.copy-repository-link')}
      </DropdownMenuItem>
    ),
    findSimilar: (
      <DropdownMenuItem disabled={isFindingSimilar} onSelect={() => void onFindSimilar?.()}>
        {isFindingSimilar ? (
          <LoaderCircle className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Search className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
        )}
        {isFindingSimilar
          ? t('repositoryCard.finding-similar-repositories')
          : t('repositoryCard.find-similar-repositories')}
      </DropdownMenuItem>
    ),
    exploreForks: (
      <DropdownMenuItem onSelect={() => onExploreForks?.()}>
        <GitFork className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
        {t('repositoryCard.explore-active-forks')}
      </DropdownMenuItem>
    ),
  };

  const renderInlineActionNode = (id: RepositoryCardActionId): React.ReactNode => {
    if (isPluginActionId(id)) {
      const action = pluginActionMap.get(id);
      if (!action) return null;
      const isRunning = runningPluginActionIds.has(id);
      return (
        <Tooltip key={id}>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <SelectionAwareButton
                onClick={() => void runPluginAction(action)}
                disabled={isRunning}
                aria-busy={isRunning}
                selectionMode={selectionMode}
                className={mutedIconButtonClass}
                aria-label={action.title}
              >
                {isRunning ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <PluginIcon pluginId={action.pluginId} icon={action.icon} className="w-4 h-4" />
                )}
              </SelectionAwareButton>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{action.title}</TooltipContent>
        </Tooltip>
      );
    }
    return inlineActionNodes[id as BuiltinRepositoryCardActionId];
  };

  const renderMenuActionNode = (id: RepositoryCardActionId): React.ReactNode => {
    if (isPluginActionId(id)) {
      const action = pluginActionMap.get(id);
      if (!action) return null;
      const isRunning = runningPluginActionIds.has(id);
      return (
        <DropdownMenuItem
          key={id}
          disabled={isRunning}
          onSelect={() => void runPluginAction(action)}
        >
          {isRunning ? (
            <LoaderCircle className="mr-2 h-3.5 w-3.5 animate-spin" />
          ) : (
            <PluginIcon
              pluginId={action.pluginId}
              icon={action.icon}
              className="mr-2 h-3.5 w-3.5"
            />
          )}
          {action.title}
        </DropdownMenuItem>
      );
    }
    return menuActionNodes[id as BuiltinRepositoryCardActionId];
  };

  return (
    <div ref={actionRowRef} data-testid={testId} className={className}>
      {inlineActionIds.map((id) => (
        <React.Fragment key={id}>{renderInlineActionNode(id)}</React.Fragment>
      ))}
      {!aiConfigStatus.isConfigured && menuAISetupOpen ? (
        <AISetupPopover
          reason={aiConfigStatus.reason}
          open={menuAISetupOpen}
          onOpenChange={setMenuAISetupOpen}
          align={menuAlign}
          stopPropagation
        >
          <span className="sr-only" aria-hidden="true" />
        </AISetupPopover>
      ) : null}
      <DropdownMenu {...menuOpenProps}>
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={selectionMode}
                  aria-busy={showMoreButtonFindingSpinner || undefined}
                  className={`size-control shrink-0 rounded-sm ${mutedIconButtonClass}`}
                  aria-label={t('repositoryCard.more-repository-actions')}
                  onClick={(event) => event.stopPropagation()}
                >
                  {showMoreButtonFindingSpinner ? (
                    <LoaderCircle
                      className="size-3.5 animate-spin text-accent-text"
                      aria-hidden="true"
                    />
                  ) : (
                    <Ellipsis className="size-3.5" />
                  )}
                </Button>
              </DropdownMenuTrigger>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">{t('repositoryCard.more-repository-actions')}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align={menuAlign}
          className="w-52"
          onClick={(event) => event.stopPropagation()}
          onPointerDownOutside={(event) => {
            if (onMenuPointerDownOutside) {
              onMenuPointerDownOutside(event.target as Node);
            }
          }}
        >
          {overflowActionIds.map((id) => (
            <React.Fragment key={id}>{renderMenuActionNode(id)}</React.Fragment>
          ))}
          {(localRepo || localWorkspaceSupported) && (
            <>
              <DropdownMenuSeparator />
              {localRepo ? (
                <>
                  <DropdownMenuItem onSelect={() => void openInEditor(localRepo.path)}>
                    <FolderGit2 className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                    {t('localWorkspace.open-in-editor')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void openInTerminal(localRepo.path)}>
                    <Terminal className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                    {t('localWorkspace.open-in-terminal')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void revealInFolder(localRepo.path)}>
                    <FolderOpen className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                    {t('localWorkspace.reveal-in-folder')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={isPullingThisRepo}
                    onSelect={() => void refreshGitStatus(localRepo)}
                  >
                    <RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                    {t('localWorkspace.refresh-git-status')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={isPullingThisRepo}
                    onSelect={() => void pullLocalRepo(localRepo)}
                  >
                    {isPullingThisRepo ? (
                      <LoaderCircle className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {isPullingThisRepo
                      ? t('localWorkspace.pulling-latest')
                      : t('localWorkspace.pull-latest')}
                  </DropdownMenuItem>
                </>
              ) : (
                <DropdownMenuItem
                  onSelect={() =>
                    void cloneRepo({
                      htmlUrl: repository.html_url,
                      repoName: repository.name,
                      fullName: repository.full_name,
                    })
                  }
                >
                  <Download className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                  {t('localWorkspace.clone-to-local')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void copyCloneCommand(repository.html_url)}>
                <Copy className="mr-2 h-3.5 w-3.5" aria-hidden="true" />
                {t('localWorkspace.copy-clone-command')}
              </DropdownMenuItem>
            </>
          )}
          {hasActionsAboveUnstar ? <DropdownMenuSeparator /> : null}
          {isArchived ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="block">
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    disabled={unstarring || isArchived}
                    onSelect={() => void onUnstar()}
                  >
                    <StarOff className={`mr-2 h-3.5 w-3.5 ${unstarring ? 'animate-pulse' : ''}`} />
                    {t('repositoryCard.unstar')}
                  </DropdownMenuItem>
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs whitespace-normal">
                {t('repositoryCard.archived-unstar-disabled-hint')}
              </TooltipContent>
            </Tooltip>
          ) : (
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              disabled={unstarring}
              onSelect={() => void onUnstar()}
            >
              <StarOff className={`mr-2 h-3.5 w-3.5 ${unstarring ? 'animate-pulse' : ''}`} />
              {t('repositoryCard.unstar')}
            </DropdownMenuItem>
          )}
          {isArchived ? (
            <p className="px-2 pb-1 text-caption leading-snug text-tertiary">
              {t('repositoryCard.archived-unstar-disabled-hint')}
            </p>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};

const escapeRegExp = (string: string): string => {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const RepositoryCardComponent: React.FC<RepositoryCardProps> = ({
  repository,
  showAISummary = true,
  searchQuery = '',
  matchReason,
  isSelected = false,
  onSelect,
  selectionMode = false,
  isExitingSelection = false,
  allCategories,
  viewMode = 'grid',
  onAskRepository,
  versionEvolution = null,
}) => {
  const t = useT('repositories');
  const isViewActive = useKeepAliveViewActive();
  const language = useAppStore((state) => state.language);
  const updateRepository = useAppStore((state) => state.updateRepository);
  const { forceSyncToBackend } = useCategorySyncActions();
  // 卡片可见字段（开发守则 §14）：未提供时按默认（显示）处理
  const cardFields = useAppStore((state) => state.repositoryCardFields);
  const savedActionPreferences = useAppStore((state) => state.repositoryCardActions);
  const localRepo = useAppStore(
    (state) => state.localWorkspace?.repoPathMap?.[repository.full_name.toLowerCase()] ?? null,
  );
  const { openInEditor: openLocalRepoInEditor } = useLocalWorkspaceActions();
  const pluginActions = usePluginActions('repository-card');
  const actionPreferences = useMemo(
    () => normalizeRepositoryCardActions(savedActionPreferences, pluginActions.actions),
    [savedActionPreferences, pluginActions.actions],
  );
  const showDescription = isRepositoryCardFieldVisible(cardFields, 'description');
  const showAdoptionStatus = isRepositoryCardFieldVisible(cardFields, 'adoptionStatus');
  const showVersionDelta =
    isRepositoryCardFieldVisible(cardFields, 'versionDelta') && Boolean(versionEvolution);
  const handleAdoptionStatusChange = useCallback(
    (nextStatus: AdoptionStatus) => {
      if ((repository.adoption_status ?? 'inbox') === nextStatus) return;
      const updated = applyAdoptionStatus(repository, nextStatus, new Date().toISOString());
      updateRepository(updated);
      void forceSyncToBackend();
    },
    [repository, updateRepository, forceSyncToBackend],
  );
  // 「自动翻译仓库描述」：仅当卡片实际展示原始描述时才翻译
  // （字段开关关闭 / 自定义描述 / AI 总结优先级更高时不发起翻译），翻译中/失败回退原文。
  const descriptionDisplay = repository.description_display ?? 'follow';
  const showsAiDescription =
    !!repository.ai_summary &&
    !repository.analysis_failed &&
    (descriptionDisplay === 'ai' || (descriptionDisplay === 'follow' && showAISummary));
  const showsOriginalDescription =
    showDescription &&
    !!repository.description &&
    repository.custom_description === undefined &&
    !showsAiDescription;
  const translatedDescription = useTranslatedDescription(
    showsOriginalDescription ? repository.description : null,
  );
  const {
    analyze: handleAIAnalyze,
    findSimilar: handleFindSimilar,
    copyLink: handleCopyLink,
    unstar: handleUnstar,
    toggleReleaseSubscription,
    isSubscribed,
    isStarredSubscribed,
    isStarredSourceEnabled,
    activeReleaseSources,
    externalReleaseSources,
    isAnalyzing,
    isFindingSimilar,
    isLinkCopied = false,
    isUnstarring: unstarring,
    isArchived: isArchivedFromActions,
    vectorSearchAvailable,
    aiConfigStatus: hookAIConfigStatus,
  } = useRepositoryCardActions({ repository, allCategories });
  const fallbackAIConfigStatus = useAIConfigStatus();
  const aiConfigStatus = hookAIConfigStatus ?? fallbackAIConfigStatus;
  const isArchived = isArchivedFromActions ?? isArchivedRepository(repository) === true;

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editInitialSection, setEditInitialSection] = useState<'notes' | undefined>(undefined);
  const [readmeModalOpen, setReadmeModalOpen] = useState(false);
  const [releaseSheetOpen, setReleaseSheetOpen] = useState(false);
  const [releaseSheetInitialTab, setReleaseSheetInitialTab] = useState<'overview' | 'releases'>(
    'overview',
  );
  const openReleaseSheet = useCallback((tab: 'overview' | 'releases') => {
    setReleaseSheetInitialTab(tab);
    setReleaseSheetOpen(true);
  }, []);
  const [showDragHint, setShowDragHint] = useState(false);
  const dragHintTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false);
  const pluginActionRunsRef = useRef(new Map<string, PluginActionRun>());
  const [runningPluginActionIds, setRunningPluginActionIds] = useState<Set<string>>(new Set());
  const cardRef = useRef<HTMLElement>(null);
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const headingId = useId();
  const menuDismissedByPointerDownRef = useRef(false);
  const releaseSheetOutsideDismissedAtRef = useRef<number | null>(null);
  const editModalOutsideDismissedAtRef = useRef<number | null>(null);
  const overflowActionRowRef = useRef<HTMLDivElement>(null);
  const availableActionPreferences = actionPreferences.filter(
    (item) =>
      (item.id !== 'ask' || Boolean(onAskRepository)) &&
      (item.id !== 'findSimilar' || Boolean(vectorSearchAvailable && handleFindSimilar)),
  );
  const primaryOverflowActionCount = availableActionPreferences.filter(
    (item) => item.visible,
  ).length;
  const [visibleOverflowActionCount, setVisibleOverflowActionCount] = useState(
    primaryOverflowActionCount,
  );

  const suppressReadmeFocusRestoreRef = useRef(false);

  const restoreReadmeTriggerFocus = useCallback(() => {
    if (suppressReadmeFocusRestoreRef.current) {
      suppressReadmeFocusRestoreRef.current = false;
      return;
    }
    primaryActionRef.current?.focus();
  }, []);

  useEffect(
    () => () => {
      for (const run of pluginActionRunsRef.current.values()) {
        window.clearTimeout(run.timeoutId);
      }
      pluginActionRunsRef.current.clear();
    },
    [],
  );

  useEffect(() => {
    setIsActionsMenuOpen(false);
  }, [viewMode, selectionMode]);

  useEffect(() => {
    if (!isViewActive) return;

    const updateVisibleActionCount = () => {
      const width = overflowActionRowRef.current?.clientWidth ?? 0;
      // A zero width occurs during hidden/JSDOM rendering; retain all actions
      // until a real layout measurement is available.
      if (width === 0) {
        setVisibleOverflowActionCount(primaryOverflowActionCount);
        return;
      }
      const { width: slotWidth, gap } = resolveActionSlotMetrics();
      setVisibleOverflowActionCount(
        countVisibleOverflowActions(width, primaryOverflowActionCount, slotWidth, gap),
      );
    };

    updateVisibleActionCount();
    const observer = new ResizeObserver(updateVisibleActionCount);
    if (overflowActionRowRef.current) observer.observe(overflowActionRowRef.current);
    // Font scale writes an inline font-size on <html>; subscribe to the shared
    // viewport metrics manager (single MutationObserver + resize listener).
    const unsubscribeViewport = subscribeViewportMetrics(updateVisibleActionCount);
    return () => {
      observer.disconnect();
      unsubscribeViewport();
    };
  }, [viewMode, primaryOverflowActionCount, selectionMode, isViewActive]);

  // 高亮搜索关键词的工具函数 - 使用缓存优化
  const highlightSearchTerm = useCallback((text: string, searchTerm: string): React.ReactNode => {
    if (!searchTerm.trim() || !text) return text;

    const cacheKey = `${text}::${searchTerm}`;
    const cached = highlightCache.get(cacheKey);
    if (cached) return cached;

    const escapedTerm = escapeRegExp(searchTerm);
    const regex = new RegExp(`(${escapedTerm})`, 'gi');
    const parts = text.split(regex);

    const result = parts.map((part, index) => {
      if (part.toLowerCase() === searchTerm.toLowerCase()) {
        return (
          <mark key={index} className="search-result-highlight px-1">
            {part}
          </mark>
        );
      }
      return part;
    });

    if (highlightCache.size > MAX_CACHE_SIZE) {
      const firstKey = highlightCache.keys().next().value;
      if (firstKey) highlightCache.delete(firstKey);
    }
    highlightCache.set(cacheKey, result);
    return result;
  }, []);

  // Cleanup timeouts on unmount
  useEffect(() => {
    return () => {
      if (dragHintTimeoutRef.current) {
        clearTimeout(dragHintTimeoutRef.current);
      }
      if (touchSuppressTimeoutRef.current) {
        clearTimeout(touchSuppressTimeoutRef.current);
      }
    };
  }, []);

  // 展示平台：优先 release 资产/仓库元数据的确定性识别，无信号时回退 ai_platforms
  const displayPlatforms = useRepositoryPlatforms(repository);
  const docsUrl = getRepositoryDocsUrl(repository, language);

  // 使用 useMemo 缓存显示内容计算
  // 方案一：分离内容与状态指示，同时显示多个状态标签
  const displayContent = useMemo(() => {
    // 确定显示的内容（按优先级）
    // custom_description === '' 表示用户明确清空，应显示为空
    // custom_description === undefined 表示无自定义，回退到AI/原始
    let content: string;
    let contentSource: 'custom' | 'ai' | 'original' | 'empty';

    // 每仓库显示偏好：follow=跟随列表页"显示内容"开关；ai/original=固定显示对应来源
    const descriptionDisplay = repository.description_display ?? 'follow';
    const aiAvailable = !!repository.ai_summary && !repository.analysis_failed;
    const preferAi =
      aiAvailable &&
      (descriptionDisplay === 'ai' || (descriptionDisplay === 'follow' && showAISummary));

    // 检查是否有明确的自定义描述（包括空标记）
    const hasExplicitCustomDesc = repository.custom_description !== undefined;
    const isExplicitlyCleared = repository.custom_description === '';

    if (isExplicitlyCleared) {
      // 用户明确清空描述
      content = t('repositoryCard.no-description');
      contentSource = 'empty';
    } else if (repository.custom_description) {
      // 有自定义描述
      content = repository.custom_description;
      contentSource = 'custom';
    } else if (preferAi) {
      // 显示AI总结
      content = repository.ai_summary!;
      contentSource = 'ai';
    } else if (repository.description) {
      // 显示原始描述（开启自动翻译时为译文，未完成/失败回退原文）
      content = translatedDescription ?? repository.description;
      contentSource = 'original';
    } else {
      // 无可用描述
      content = t('repositoryCard.no-description-available');
      contentSource = 'empty';
    }

    // 判断仓库是否有任何自定义行为（与筛选器逻辑一致，复用 isRepoCustomized 短路优化）
    const isCustomized = isRepoCustomized(repository, allCategories);

    return {
      content,
      contentSource,
      hasCustomDescription: hasExplicitCustomDesc,
      hasAISummary: !!repository.ai_summary,
      isAnalysisFailed: !!repository.analysis_failed,
      isAnalyzed: !!repository.analyzed_at,
      analyzedAt: repository.analyzed_at,
      isExplicitlyCleared,
      isCustomized,
    };
  }, [repository, showAISummary, allCategories, t, translatedDescription]);

  // 使用 useMemo 缓存标签计算
  // 逻辑：优先显示自定义标签，如果没有则按AI分析状态显示AI标签或Topics
  const displayTags = useMemo(() => {
    // 每仓库标签显示偏好：follow=跟随列表页"显示内容"开关；ai/topics=固定显示对应来源
    const tagsDisplay = repository.tags_display ?? 'follow';
    const isAnalyzed = !!repository.analyzed_at && !repository.analysis_failed;
    const aiTagsUsable = isAnalyzed && !!repository.ai_tags && repository.ai_tags.length > 0;
    const preferAiTags =
      aiTagsUsable && (tagsDisplay === 'ai' || (tagsDisplay === 'follow' && showAISummary));

    // 检查是否有明确的自定义标签设置（包括空数组）
    const hasExplicitCustomTags = repository.custom_tags !== undefined;
    const isExplicitlyCleared = hasExplicitCustomTags && repository.custom_tags!.length === 0;

    // 优先显示自定义标签（如果非空）
    if (repository.custom_tags && repository.custom_tags.length > 0) {
      return {
        tags: repository.custom_tags.map((tag) => ({ tag, source: 'custom' as const })),
        tagType: 'custom' as const,
        hasExplicitCustomTags,
        isExplicitlyCleared,
      };
    }

    // 如果用户明确清空标签，显示空状态
    if (isExplicitlyCleared) {
      return {
        tags: [],
        tagType: 'empty' as const,
        hasExplicitCustomTags,
        isExplicitlyCleared,
      };
    }

    // 没有自定义标签时，按显示偏好决定AI标签或Topics
    if (preferAiTags && repository.ai_tags) {
      return {
        tags: repository.ai_tags.map((tag) => ({ tag, source: 'ai' as const })),
        tagType: 'ai' as const,
        hasExplicitCustomTags,
        isExplicitlyCleared,
      };
    } else {
      const topics = repository.topics || [];
      return {
        tags: topics.map((tag) => ({ tag, source: 'topic' as const })),
        tagType: 'topic' as const,
        hasExplicitCustomTags,
        isExplicitlyCleared,
      };
    }
  }, [
    repository.custom_tags,
    repository.tags_display,
    repository.analyzed_at,
    repository.analysis_failed,
    repository.ai_tags,
    repository.topics,
    showAISummary,
  ]);

  // 使用 useMemo 缓存AI分析按钮提示文本
  const aiButtonTitle = useMemo(() => {
    const analyzedDate = parseValidDate(repository.analyzed_at);
    if (repository.analysis_failed) {
      if (analyzedDate) {
        const analyzeTime = formatDate(analyzedDate, language, {
          dateStyle: 'medium',
          timeStyle: 'short',
        });
        return t('repositoryCard.analysis-failed-on-analyzetime-click-to-retry', { analyzeTime });
      }
      return t('repositoryCard.analysis-failed');
    } else if (analyzedDate) {
      const analyzeTime = formatDate(analyzedDate, language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      return t('repositoryCard.analyzed-on-analyzetime-click-to-re-analyze', { analyzeTime });
    } else {
      return t('repositoryCard.analyze-with-ai');
    }
  }, [repository.analysis_failed, repository.analyzed_at, language, t]);

  const dragStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const isDraggingRef = useRef(false);
  const dragHandleRef = useRef<HTMLButtonElement>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const isTouchDraggingRef = useRef(false);
  const touchSuppressTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleDragStart = (event: React.DragEvent<HTMLElement>) => {
    event.dataTransfer.setData('application/x-gsm-repository-id', String(repository.id));
    event.dataTransfer.effectAllowed = 'move';

    // 设置拖拽图片为整个卡片
    const cardElement = event.currentTarget.closest('.repository-card') as HTMLElement;
    if (cardElement) {
      const rect = cardElement.getBoundingClientRect();
      // offsetX/Y 使拖拽图片中心对准鼠标位置
      event.dataTransfer.setDragImage(
        cardElement,
        event.clientX - rect.left,
        event.clientY - rect.top,
      );
    }

    event.stopPropagation();
    isDraggingRef.current = true;
    // 标记正在拖拽，防止触发卡片点击
    // 全局状态走 dragStore：document 级兜底监听保证源卡片在 drop 时
    // 被卸载（如分类视图切换）后拖拽状态仍能可靠清除（issue #353）
    useRepositoryDragStore.getState().startDrag();
  };

  const handleDragEnd = () => {
    isDraggingRef.current = false;
    // document 兜底监听通常已先行复位；此处同步调用保持幂等一致
    useRepositoryDragStore.getState().endDrag();
  };

  const handleDragHandleMouseDown = (event: React.MouseEvent) => {
    dragStartPosRef.current = { x: event.clientX, y: event.clientY };
    event.stopPropagation();
  };

  const handleDragHandleClick = (event: React.MouseEvent) => {
    // 如果发生了拖拽，阻止点击事件
    if (isDraggingRef.current || useRepositoryDragStore.getState().isDragging) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  // 移动端触摸拖拽处理
  const handleTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    touchStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    isTouchDraggingRef.current = false;
    // 取消上一次拖拽的抑制定时器，避免其在本次拖拽的抑制窗口内提前清位
    if (touchSuppressTimeoutRef.current) {
      clearTimeout(touchSuppressTimeoutRef.current);
      touchSuppressTimeoutRef.current = null;
    }
  };

  const handleTouchMove = (event: React.TouchEvent) => {
    if (!touchStartPosRef.current) return;

    const touch = event.touches[0];
    const deltaX = Math.abs(touch.clientX - touchStartPosRef.current.x);
    const deltaY = Math.abs(touch.clientY - touchStartPosRef.current.y);

    // 如果移动距离超过阈值，认为是拖拽
    if (deltaX > 10 || deltaY > 10) {
      isTouchDraggingRef.current = true;
    }
  };

  const handleTouchEnd = () => {
    if (isTouchDraggingRef.current) {
      // 触摸拖拽后的兼容鼠标事件序列（touchend → mousemove → click）会让
      // dragStore 的 document 级 mousemove 兜底立即清位，因此触摸拖拽不能
      // 走全局拖拽状态；用实例级标志独立抑制 200ms 内补发的 click。
      // 重启窗口前先取消旧定时器，防止连续快速拖拽时旧定时器提前清位。
      if (touchSuppressTimeoutRef.current) {
        clearTimeout(touchSuppressTimeoutRef.current);
      }
      touchSuppressTimeoutRef.current = setTimeout(() => {
        isTouchDraggingRef.current = false;
        touchSuppressTimeoutRef.current = null;
      }, 200);
    }
    touchStartPosRef.current = null;
  };

  // 使用 ref 记录当前选中状态，避免闭包问题
  const isSelectedRef = useRef(isSelected);
  useEffect(() => {
    isSelectedRef.current = isSelected;
  }, [isSelected]);

  // 使用 ref 来跟踪是否已经处理了点击
  const isProcessingClickRef = useRef(false);

  const handleReleaseSheetOutsideDismiss = useCallback<DialogContentPointerDownOutsideHandler>(
    (event) => {
      // Keep the fallback overlay mounted through the current click sequence.
      // Otherwise, closing it on pointerdown can retarget the browser click to this card.
      event.preventDefault();
      releaseSheetOutsideDismissedAtRef.current = Date.now();
      window.setTimeout(() => setReleaseSheetOpen(false), 0);
    },
    [],
  );

  const handleEditModalOutsideDismiss = useCallback(() => {
    editModalOutsideDismissedAtRef.current = Date.now();
  }, []);

  // 使用 useCallback 优化事件处理函数
  const handleCardClick = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      // 点击目标是链接/按钮等交互元素时永不拦截：链接导航与按钮动作必须保留
      // 默认行为；时间窗防误触（弹窗关闭防抖/拖拽标志）只应作用于卡片空白区域。
      // 交互元素检查必须先于所有拦截分支，否则弹窗关闭防抖或拖拽标志一旦
      // 滞留，「在 GitHub 上查看」等链接会被 preventDefault 吞掉（issue #353）。
      const target = event.target as HTMLElement;
      // 排除卡片本身的 role="button"，只检查子元素的交互元素
      if (target.closest('button, a, input, textarea, select, [draggable="true"]')) return;

      const releaseSheetDismissedAt = releaseSheetOutsideDismissedAtRef.current;
      if (releaseSheetDismissedAt !== null) {
        releaseSheetOutsideDismissedAtRef.current = null;
        if (Date.now() - releaseSheetDismissedAt < 250) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      const editModalDismissedAt = editModalOutsideDismissedAtRef.current;
      if (editModalDismissedAt !== null) {
        editModalOutsideDismissedAtRef.current = null;
        if (Date.now() - editModalDismissedAt < 250) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      // 防止重复处理
      if (isProcessingClickRef.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // 如果正在拖拽，不处理点击（含触摸拖拽后的兼容 click 抑制窗口）
      if (
        isDraggingRef.current ||
        isTouchDraggingRef.current ||
        useRepositoryDragStore.getState().isDragging
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      const dismissedByPointerDown = menuDismissedByPointerDownRef.current;
      menuDismissedByPointerDownRef.current = false;
      if (dismissedByPointerDown) return;

      // 菜单展开时，点击卡片空白处仅收起菜单，不触发详情或选择。
      if (isActionsMenuOpen) {
        setIsActionsMenuOpen(false);
        return;
      }

      // 如果选择模式下，点击卡片切换选择状态
      if (selectionMode && onSelect) {
        // 阻止默认行为以防止焦点改变导致页面滚动
        event.preventDefault();
        event.stopPropagation();
        // 设置标志防止重复处理
        isProcessingClickRef.current = true;
        // 立即执行选择操作
        onSelect(repository.id);
        // 重置标志
        setTimeout(() => {
          isProcessingClickRef.current = false;
        }, 50);
        return;
      }

      setReadmeModalOpen(true);
    },
    [selectionMode, onSelect, repository.id, isActionsMenuOpen],
  );

  // 处理鼠标按下事件，阻止焦点变化导致页面滚动
  const handleMouseDown = useCallback(
    (event: React.MouseEvent<HTMLElement>) => {
      // 在选择模式下，阻止默认行为以防止焦点变化
      if (selectionMode && onSelect) {
        event.preventDefault();
      }
    },
    [selectionMode, onSelect],
  );

  // 当编辑模态框或README模态框打开时，禁用主标题按钮
  const isModalOpen = editModalOpen || readmeModalOpen || releaseSheetOpen;

  // 使用 useMemo 缓存卡片类名，避免重复计算
  const cardClassName = useMemo(() => {
    const baseClasses =
      viewMode === 'list'
        ? 'repository-card repository-card--list ui-card group relative min-w-0 px-4 py-3 transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant cursor-pointer'
        : 'repository-card group flex h-full min-w-0 flex-col rounded-lg bg-raised p-3.5 shadow-elev-0 transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant hover:shadow-elev-1 cursor-pointer';
    const selectedClasses = isSelected
      ? viewMode === 'list'
        ? 'bg-fill-selected'
        : 'bg-fill-selected shadow-[0_0_0_1px_var(--focus-ring)]'
      : '';
    const exitingClasses = isExitingSelection && isSelected ? 'animate-selection-exit' : '';
    return `${baseClasses} ${selectedClasses} ${exitingClasses}`.trim();
  }, [isSelected, isExitingSelection, viewMode]);

  const localGitStatus = localRepo?.gitStatus ?? null;
  const localBranchLabel = localRepo
    ? t('localWorkspace.cloned-branch-badge', {
        branch: localGitStatus?.branch || localRepo.branch || 'HEAD',
      })
    : '';
  const localGitStatusSuffix = (() => {
    if (!localGitStatus || localGitStatus.error) return '';
    const parts: string[] = [];
    if (localGitStatus.behind > 0) parts.push(`↓${localGitStatus.behind}`);
    if (localGitStatus.ahead > 0) parts.push(`↑${localGitStatus.ahead}`);
    if (localGitStatus.dirty) {
      const dirtyTotal =
        localGitStatus.stagedCount + localGitStatus.modifiedCount + localGitStatus.untrackedCount;
      parts.push(dirtyTotal > 0 ? `●${dirtyTotal}` : '●');
    }
    return parts.join(' ');
  })();
  const localGitStatusSummary = (() => {
    if (!localGitStatus || localGitStatus.error) return '';
    if (localGitStatus.dirty) {
      return t('localWorkspace.status-dirty-summary', {
        count:
          localGitStatus.stagedCount + localGitStatus.modifiedCount + localGitStatus.untrackedCount,
      });
    }
    if (localGitStatus.behind > 0) {
      return t('localWorkspace.status-behind-summary', { count: localGitStatus.behind });
    }
    if (localGitStatus.ahead > 0) {
      return t('localWorkspace.status-ahead-summary', { count: localGitStatus.ahead });
    }
    return t('localWorkspace.status-clean');
  })();
  const localBranchTitle = localRepo
    ? [localBranchLabel, localGitStatusSummary, localRepo.path].filter(Boolean).join('\n')
    : undefined;

  const renderLocalCloneBadge = (mode: 'list' | 'grid') => {
    if (!localRepo) return null;
    const layoutClassName = mode === 'list' ? 'max-w-[12rem] min-w-0 shrink' : 'max-w-full min-w-0';
    const toneClassName = localGitStatus?.dirty
      ? 'bg-warning-tint text-warning'
      : (localGitStatus?.behind ?? 0) > 0 || (localGitStatus?.ahead ?? 0) > 0
        ? 'bg-accent-tint text-accent-text'
        : 'bg-success-tint text-success';
    const baseBadgeClassName = `inline-flex h-5 ${layoutClassName} items-center gap-1 overflow-hidden rounded-xs px-1.5 text-label-sm font-medium ${toneClassName}`;
    const badgeContent = (
      <>
        <FolderGit2 className="size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{localBranchLabel}</span>
        {localGitStatusSuffix && (
          <span
            data-testid="local-clone-git-status"
            className="shrink-0 font-mono text-[11px] tabular-nums"
          >
            {localGitStatusSuffix}
          </span>
        )}
      </>
    );

    if (selectionMode) {
      return (
        <span
          data-testid="local-clone-badge"
          title={localBranchTitle}
          className={baseBadgeClassName}
        >
          {badgeContent}
        </span>
      );
    }

    return (
      <button
        type="button"
        data-testid="local-clone-badge"
        onClick={(event) => {
          event.stopPropagation();
          void openLocalRepoInEditor(localRepo.path);
        }}
        title={localBranchTitle}
        className={`${baseBadgeClassName} transition-colors hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
      >
        {badgeContent}
      </button>
    );
  };

  const renderVersionEvolutionBadge = () => {
    if (!showVersionDelta || !versionEvolution || !versionEvolution.latestVersion) return null;
    const baseLabel = versionEvolution.baselineVersion
      ? `${versionEvolution.baselineVersion} → ${versionEvolution.latestVersion}`
      : versionEvolution.latestVersion;
    const deltaLabel =
      versionEvolution.releasesSinceStarCount > 0
        ? t('versionEvolution.badge-with-count', {
            base: baseLabel,
            count: versionEvolution.releasesSinceStarCount,
          })
        : baseLabel;
    const tooltipText = versionEvolution.baselineVersion
      ? t('versionEvolution.tooltip-since-star', {
          starred: versionEvolution.baselineVersion,
          latest: versionEvolution.latestVersion,
          count: versionEvolution.releasesSinceStarCount,
        })
      : t('versionEvolution.tooltip-latest-only', {
          latest: versionEvolution.latestVersion,
          count: versionEvolution.releasesSinceStarCount,
        });

    const versionBadgeClassName =
      'inline-flex h-5 max-w-[14rem] min-w-0 shrink items-center gap-1 overflow-hidden rounded-xs bg-fill-hover px-1.5 font-mono text-[11px] font-medium text-secondary tabular-nums';

    if (selectionMode) {
      return (
        <span
          data-testid="version-evolution-badge"
          title={tooltipText}
          className={versionBadgeClassName}
        >
          <span className="min-w-0 truncate">{deltaLabel}</span>
        </span>
      );
    }

    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-testid="version-evolution-badge"
            title={tooltipText}
            onClick={(event) => {
              event.stopPropagation();
              openReleaseSheet('releases');
            }}
            className={`${versionBadgeClassName} transition-colors hover:bg-fill-selected hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
          >
            <span className="min-w-0 truncate">{deltaLabel}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs whitespace-normal">
          {tooltipText}
        </TooltipContent>
      </Tooltip>
    );
  };

  const sharedOverflowActionRowProps: Omit<
    OverflowActionRowProps,
    'testId' | 'className' | 'menuAlign'
  > = {
    actionRowRef: overflowActionRowRef,
    visibleActionCount: visibleOverflowActionCount,
    actionPreferences,
    selectionMode,
    onAskRepository,
    repository,
    language,
    docsUrl,
    githubUrl: resolveRepositoryUrl(repository),
    aiButtonTitle,
    isAnalyzing,
    isSubscribed,
    isStarredSubscribed,
    isStarredSourceEnabled,
    activeReleaseSources,
    externalReleaseSources,
    unstarring,
    isArchived,
    vectorSearchAvailable,
    isFindingSimilar,
    onFindSimilar: handleFindSimilar,
    onExploreForks: () => openAheadForkExplorer(repository),
    pluginActions: pluginActions.actions,
    pluginActionRunsRef,
    runningPluginActionIds,
    setRunningPluginActionIds,
    isActionsMenuOpen,
    onActionsMenuOpenChange: setIsActionsMenuOpen,
    onAnalyze: handleAIAnalyze,
    aiConfigStatus,
    onAsk: onAskRepository ? () => onAskRepository(repository) : undefined,
    onToggleReleaseSubscription: toggleReleaseSubscription,
    onEdit: () => {
      setEditInitialSection(undefined);
      setEditModalOpen(true);
    },
    editButtonTitle: displayContent.isCustomized
      ? t('repositoryCard.customized-edit-repository-info')
      : t('repositoryCard.edit-repository-info'),
    onViewReleases: () => openReleaseSheet('overview'),
    onCopyLink: handleCopyLink,
    isLinkCopied,
    onUnstar: handleUnstar,
    onMenuPointerDownOutside: (target) => {
      if (cardRef.current?.contains(target)) {
        menuDismissedByPointerDownRef.current = true;
      }
    },
    t,
  };

  return (
    <article
      ref={cardRef}
      aria-labelledby={headingId}
      className={cardClassName}
      onClick={handleCardClick}
      onPointerDown={() => {
        if (!isActionsMenuOpen) {
          menuDismissedByPointerDownRef.current = false;
        }
      }}
      onMouseDown={handleMouseDown}
      data-selection-mode={selectionMode}
    >
      {/* Header - Repository Info */}
      <div className="app-repository-card-header flex items-start gap-2.5">
        <Avatar
          src={repository.owner.avatar_url}
          alt={repository.owner.login}
          fallbackName={repository.owner.login}
          className="size-7 rounded-sm shadow-elev-0"
        />
        <div className="app-repository-card-identity min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2
              id={headingId}
              className="min-w-0 truncate text-label-lg font-medium text-foreground"
            >
              <button
                ref={primaryActionRef}
                type="button"
                tabIndex={isModalOpen ? -1 : 0}
                aria-pressed={selectionMode ? isSelected : undefined}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isModalOpen) return;
                  if (selectionMode && onSelect) {
                    onSelect(repository.id);
                  } else {
                    setReadmeModalOpen(true);
                  }
                }}
                className="block w-full truncate rounded-xs text-left font-inherit text-inherit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-raised"
              >
                {highlightSearchTerm(repository.name, searchQuery)}
              </button>
            </h2>
            {repository.custom_alias?.trim() && (
              <span
                className="inline-flex h-5 max-w-[10rem] shrink-0 items-center truncate rounded-xs bg-accent-tint/80 px-1.5 text-caption font-medium text-accent-text"
                title={repository.custom_alias}
              >
                {highlightSearchTerm(repository.custom_alias.trim(), searchQuery)}
              </span>
            )}
          </div>
          <p className="app-repository-card-owner font-mono text-label-sm text-tertiary truncate">
            {repository.owner.login}
          </p>
        </div>

        {/* 拖拽按钮 - 右上角 - 手机和平板端隐藏 */}
        {viewMode === 'list' && (
          <div className="ml-auto flex min-w-0 items-center justify-end gap-2">
            <div
              data-testid="list-status-badges"
              className="flex min-w-0 flex-wrap items-center justify-end gap-1.5"
            >
              {showAdoptionStatus && (
                <AdoptionStatusPill
                  status={repository.adoption_status}
                  onChange={handleAdoptionStatusChange}
                  disabled={selectionMode}
                  size="sm"
                  align="end"
                />
              )}
              {renderVersionEvolutionBadge()}
              {repository.custom_notes?.trim() &&
                (selectionMode ? (
                  <span
                    title={repository.custom_notes.trim().slice(0, 180)}
                    className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs bg-accent-tint/70 px-1.5 text-label-sm font-medium text-accent-text"
                  >
                    <StickyNote className="size-3" aria-hidden="true" />
                    <span>{t('repositoryCard.notes-badge')}</span>
                  </span>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditInitialSection('notes');
                          setEditModalOpen(true);
                        }}
                        className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs bg-accent-tint/70 px-1.5 text-label-sm font-medium text-accent-text transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                        aria-label={t('repositoryCard.open-personal-notes')}
                      >
                        <StickyNote className="size-3" aria-hidden="true" />
                        <span>{t('repositoryCard.notes-badge')}</span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-pre-wrap">
                      {repository.custom_notes.trim().slice(0, 180)}
                    </TooltipContent>
                  </Tooltip>
                ))}
              {renderLocalCloneBadge('list')}
              {displayContent.isCustomized && (
                <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs bg-fill-hover px-1.5 text-label-sm font-medium text-secondary">
                  <PenLine className="size-3" />
                  {t('repositoryCard.customized')}
                </span>
              )}
              {displayContent.isAnalysisFailed ? (
                <AnalysisFailedPopover
                  align="end"
                  triggerLabel={t('repositoryCard.analysis-failed')}
                  triggerAriaLabel={t('repositoryCard.ai-error-details')}
                  errorMessage={
                    repository.analysis_error ||
                    t('repositoryCard.ai-analysis-failed-please-check-ai-configuration')
                  }
                  retryLabel={t('repositoryCard.retry-analysis')}
                  isAnalyzing={isAnalyzing}
                  onRetry={() => {
                    void handleAIAnalyze();
                  }}
                  triggerClassName="shrink-0"
                  selectionMode={selectionMode}
                />
              ) : displayContent.isAnalyzed ? (
                <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs bg-accent-tint px-1.5 text-label-sm font-medium text-accent-text">
                  <Sparkles className="size-3" />
                  {t('repositoryCard.analyzed')}
                </span>
              ) : (
                <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-xs bg-fill-hover px-1.5 text-label-sm text-tertiary">
                  <Bot className="size-3" />
                  {t('repositoryCard.not-analyzed')}
                </span>
              )}
            </div>
            {!selectionMode ? (
              <OverflowActionRow
                {...sharedOverflowActionRowProps}
                testId="list-action-row"
                className="app-repository-actions flex shrink-0 items-center justify-end gap-0.5 overflow-hidden opacity-100"
                menuAlign="end"
              />
            ) : null}
          </div>
        )}

        {viewMode === 'grid' && !selectionMode && (
          <div className="hidden lg:block relative shrink-0 -mt-0.5 opacity-0 transition-opacity duration-micro group-hover:opacity-100 group-focus-within:opacity-100">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={dragHandleRef}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  draggable
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onMouseDown={handleDragHandleMouseDown}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDragHandleClick(e);
                    // 显示弱气泡提示
                    setShowDragHint(true);
                    if (dragHintTimeoutRef.current) {
                      clearTimeout(dragHintTimeoutRef.current);
                    }
                    dragHintTimeoutRef.current = setTimeout(() => {
                      setShowDragHint(false);
                    }, 2000);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      // 键盘等价的分类操作：打开编辑弹窗完成分类，
                      // 而不是仅显示拖拽提示气泡（拖拽本身无键盘等价物）。
                      setEditModalOpen(true);
                    }
                  }}
                  onTouchStart={handleTouchStart}
                  onTouchMove={handleTouchMove}
                  onTouchEnd={handleTouchEnd}
                  aria-label={t('repositoryCard.edit-repository-category')}
                  className="size-control-sm rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground cursor-grab active:cursor-grabbing touch-manipulation"
                >
                  <GripVertical className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top">
                {t('repositoryCard.drag-me-to-sidebar-to-categorize')}
              </TooltipContent>
            </Tooltip>
            {/* 弱气泡提示 */}
            {showDragHint && (
              <div className="popover-styled motion-popover absolute top-full right-0 z-dropdown mt-1.5 whitespace-nowrap px-2.5 py-1.5 text-label-sm text-foreground">
                {t('repositoryCard.drag-me-to-left-sidebar')}
              </div>
            )}
          </div>
        )}
      </div>

      {viewMode === 'grid' && !selectionMode && (
        <OverflowActionRow
          {...sharedOverflowActionRowProps}
          testId="grid-action-row"
          className="app-repository-actions flex w-full items-center justify-start gap-0.5 overflow-hidden opacity-100"
          menuAlign="start"
        />
      )}

      {/* Description with shared Tooltip. Keep analysis status visible independently. */}
      {(showDescription ||
        Boolean(matchReason) ||
        (viewMode === 'grid' &&
          (showAdoptionStatus ||
            showVersionDelta ||
            displayContent.isCustomized ||
            displayContent.isAnalysisFailed ||
            displayContent.isAnalyzed ||
            Boolean(repository.custom_notes?.trim()) ||
            Boolean(localRepo)))) && (
        <div className={viewMode === 'list' ? 'mb-2 min-w-0' : 'mt-2 mb-2 min-w-0'}>
          {showDescription && (
            <Tooltip>
              <TooltipTrigger asChild>
                <p
                  tabIndex={0}
                  className="app-repository-card-description text-label-sm leading-4.5 text-secondary line-clamp-2 [text-wrap:pretty] transition-colors duration-micro hover:text-foreground"
                >
                  {highlightSearchTerm(displayContent.content, searchQuery)}
                </p>
              </TooltipTrigger>
              <TooltipContent
                side="top"
                align="start"
                className="max-w-lg whitespace-pre-wrap wrap-break-word"
              >
                {displayContent.content}
              </TooltipContent>
            </Tooltip>
          )}

          {matchReason && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  data-testid="repo-match-reason"
                  className="mt-1.5 flex items-center gap-1.5 rounded-xs bg-accent-tint/50 px-2 py-0.5 text-caption text-accent-text"
                >
                  <Sparkles className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{matchReason}</span>
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" align="start" className="max-w-sm whitespace-normal">
                {matchReason}
              </TooltipContent>
            </Tooltip>
          )}

          {/* Restrained Status Indicators */}
          {viewMode === 'grid' &&
            (showAdoptionStatus ||
              showVersionDelta ||
              displayContent.isCustomized ||
              displayContent.isAnalysisFailed ||
              displayContent.isAnalyzed ||
              Boolean(repository.custom_notes?.trim()) ||
              Boolean(localRepo)) && (
              <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
                {showAdoptionStatus && (
                  <AdoptionStatusPill
                    status={repository.adoption_status}
                    onChange={handleAdoptionStatusChange}
                    disabled={selectionMode}
                    size="sm"
                    align="start"
                  />
                )}
                {renderVersionEvolutionBadge()}
                {repository.custom_notes?.trim() &&
                  (selectionMode ? (
                    <span
                      title={repository.custom_notes.trim().slice(0, 180)}
                      className="inline-flex h-5 items-center gap-1 rounded-xs bg-accent-tint/70 px-1.5 text-label-sm font-medium text-accent-text"
                    >
                      <StickyNote className="size-3" aria-hidden="true" />
                      <span>{t('repositoryCard.notes-badge')}</span>
                    </span>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditInitialSection('notes');
                            setEditModalOpen(true);
                          }}
                          className="inline-flex h-5 items-center gap-1 rounded-xs bg-accent-tint/70 px-1.5 text-label-sm font-medium text-accent-text transition-colors hover:bg-accent-tint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                          aria-label={t('repositoryCard.open-personal-notes')}
                        >
                          <StickyNote className="size-3" aria-hidden="true" />
                          <span>{t('repositoryCard.notes-badge')}</span>
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs whitespace-pre-wrap">
                        {repository.custom_notes.trim().slice(0, 180)}
                      </TooltipContent>
                    </Tooltip>
                  ))}
                {renderLocalCloneBadge('grid')}
                {displayContent.isCustomized && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-fill-hover px-1.5 text-label-sm text-secondary">
                        <PenLine className="size-3" />
                        <span>{t('repositoryCard.customized')}</span>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('repositoryCard.this-repository-has-been-customized-description')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {displayContent.isAnalysisFailed ? (
                  <AnalysisFailedPopover
                    align="start"
                    triggerLabel={t('repositoryCard.failed')}
                    triggerAriaLabel={t('repositoryCard.ai-error-details')}
                    errorMessage={
                      repository.analysis_error ||
                      t('repositoryCard.ai-analysis-failed-please-check-ai-configuration')
                    }
                    retryLabel={t('repositoryCard.retry-analysis')}
                    isAnalyzing={isAnalyzing}
                    onRetry={() => {
                      void handleAIAnalyze();
                    }}
                    selectionMode={selectionMode}
                  />
                ) : displayContent.isAnalyzed ? (
                  displayContent.analyzedAt ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-accent-tint px-1.5 text-label-sm font-medium text-accent-text">
                          <Sparkles className="size-3" />
                          <span>{t('repositoryCard.ai-analyzed')}</span>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {t('repositoryCard.analyzed-on-date', {
                          date: new Date(displayContent.analyzedAt).toLocaleString(
                            getIntlLocale(language),
                          ),
                        })}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-accent-tint px-1.5 text-label-sm font-medium text-accent-text">
                      <Sparkles className="size-3" />
                      <span>{t('repositoryCard.ai-analyzed')}</span>
                    </span>
                  )
                ) : null}
              </div>
            )}
        </div>
      )}

      {/* List mode keeps tags and repository metadata on one wrapping information row. */}
      <div
        className={
          viewMode === 'list' ? 'flex flex-wrap items-center gap-x-3 gap-y-1.5' : 'contents'
        }
      >
        {/* Tags - 未AI分析时显示Topics，AI分析后显示AI标签 */}
        {isRepositoryCardFieldVisible(cardFields, 'tags') && displayTags.tags.length > 0 && (
          <div
            className={`app-repository-card-tags flex flex-wrap ${viewMode === 'list' ? 'gap-1' : 'gap-1.5'}`}
          >
            {displayTags.tags.map((tagItem, index) => (
              <span
                key={`tag-${index}`}
                className="inline-flex h-5 items-center rounded-xs bg-fill-hover px-1.5 text-label-sm font-normal text-secondary"
              >
                {highlightSearchTerm(tagItem.tag, searchQuery)}
              </span>
            ))}
          </div>
        )}

        {/* Platform Chips */}
        {viewMode === 'grid' && displayPlatforms.length > 0 && (
          <div
            className="mt-2 flex flex-wrap items-center gap-1"
            aria-label={t('repositoryCard.platforms')}
          >
            {displayPlatforms.slice(0, 6).map((platform, index) => {
              const IconComponent = getPlatformIcon(platform);
              const displayName = getPlatformDisplayName(platform);

              return (
                <Tooltip key={index}>
                  <TooltipTrigger asChild>
                    <span className="inline-flex h-5 items-center gap-1 rounded-xs bg-fill-hover px-1.5 text-label-sm text-secondary cursor-default">
                      <IconComponent className="size-3 text-tertiary" />
                      <span className="text-caption">{displayName}</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top">{displayName}</TooltipContent>
                </Tooltip>
              );
            })}
          </div>
        )}

        {/* Stats */}
        <div
          className={
            viewMode === 'list'
              ? 'app-repository-list-stats'
              : 'app-repository-card-stats mt-auto pt-2.5'
          }
        >
          {/* Language and Stars */}
          <div
            className={`app-repository-card-meta flex items-center ${viewMode === 'list' ? 'flex-wrap gap-x-3 gap-y-1' : 'gap-3'} text-label-sm text-tertiary tabular-nums`}
          >
            {isRepositoryCardFieldVisible(cardFields, 'language') && repository.language && (
              <div className="flex min-w-0 items-center gap-1.5">
                <div
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: getLanguageColor(repository.language) }}
                />
                <span className="truncate max-w-20">{repository.language}</span>
              </div>
            )}
            {isRepositoryCardFieldVisible(cardFields, 'stars') && (
              <div className="flex shrink-0 items-center gap-1">
                <Star className="size-3.5" />
                <span className="truncate max-w-16">
                  {formatNumber(repository.stargazers_count)}
                </span>
              </div>
            )}
            {viewMode === 'list' && displayPlatforms.length > 0 && (
              <div className="flex min-w-0 items-center gap-1">
                <Terminal className="size-3.5 shrink-0" />
                <span className="truncate max-w-40">
                  {displayPlatforms.slice(0, 3).map(getPlatformDisplayName).join(' · ')}
                </span>
              </div>
            )}
            {isRepositoryCardFieldVisible(cardFields, 'license') &&
              (() => {
                // license：归一化后展示 SPDX id；无 license 不渲染
                const lic = normalizeLicense(repository.license);
                if (lic === NO_LICENSE_SENTINEL) return null;
                return (
                  <div className="flex min-w-0 items-center gap-1">
                    <Scale className="size-3.5 shrink-0" />
                    <span className="truncate max-w-24">{lic}</span>
                  </div>
                );
              })()}
          </div>

          {/* Update time is a compact footer in list mode and stays centered between divider and card edge. */}
          <div className={viewMode === 'list' ? 'app-repository-list-time flex-none' : 'mt-4'}>
            <div
              className={`app-repository-card-footer flex items-center justify-between border-t border-subtle text-tertiary tabular-nums ${viewMode === 'list' ? 'w-full text-label-sm' : 'pt-2 text-label-sm'}`}
            >
              <div className="relative flex min-w-0 items-center gap-1.5">
                {isRepositoryCardFieldVisible(cardFields, 'lastUpdated') && (
                  <>
                    <Calendar className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {t('repositoryCard.last-pushed-time', {
                        time: formatDistanceToNow(
                          new Date(repository.pushed_at || repository.updated_at),
                          { addSuffix: true, locale: getDateFnsLocale(language) },
                        ),
                      })}
                    </span>
                  </>
                )}
              </div>

              {/* 选择按钮 */}
              {onSelect && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(repository.id);
                      }}
                      className={`app-repository-select-toggle size-control-sm rounded-sm p-0 transition-colors ${
                        isSelected
                          ? 'bg-accent-tint text-accent-text'
                          : 'text-tertiary hover:bg-fill-hover hover:text-foreground'
                      }`}
                      aria-label={
                        isSelected ? t('repositoryCard.deselect') : t('repositoryCard.select')
                      }
                      aria-pressed={isSelected}
                    >
                      {isSelected ? (
                        <SquareCheckBig className="size-4" />
                      ) : (
                        <Square className="size-4" />
                      )}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">
                    {isSelected ? t('repositoryCard.deselect') : t('repositoryCard.select')}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Repository Edit Modal - Using portal to render outside card container */}
      {editModalOpen &&
        createPortal(
          <ErrorBoundary>
            <Suspense
              fallback={
                <LazyOverlayFallback
                  variant="dialog"
                  title={t('common:overlayLoading.loading-editor')}
                  onClose={() => {
                    setEditModalOpen(false);
                    setEditInitialSection(undefined);
                  }}
                  onPointerDownOutside={() => handleEditModalOutsideDismiss()}
                />
              }
            >
              <LazyRepositoryEditModal
                isOpen={editModalOpen}
                onClose={() => {
                  setEditModalOpen(false);
                  setEditInitialSection(undefined);
                }}
                onOutsideDismiss={handleEditModalOutsideDismiss}
                repository={repository}
                showAISummary={showAISummary}
                initialSection={editInitialSection}
              />
            </Suspense>
          </ErrorBoundary>,
          document.body,
        )}

      {/* README Modal - lazily loaded and rendered outside the card container */}
      {readmeModalOpen &&
        createPortal(
          <ErrorBoundary>
            <Suspense
              fallback={
                <ReadmeModalLoadingFallback
                  label={t('common:overlayLoading.loading-readme')}
                  closeLabel={t('common:overlayLoading.close')}
                  onClose={() => setReadmeModalOpen(false)}
                  onCloseAutoFocus={restoreReadmeTriggerFocus}
                />
              }
            >
              <LazyReadmeModal
                isOpen={readmeModalOpen}
                onClose={() => setReadmeModalOpen(false)}
                onCloseAutoFocus={restoreReadmeTriggerFocus}
                repository={repository}
                workspaceActions={{
                  isStarred: true,
                  isArchived,
                  isUnstarring: unstarring,
                  onUnstar: () => {
                    void handleUnstar();
                  },
                  isAnalyzing,
                  aiConfigStatus,
                  onAnalyze: () => {
                    void handleAIAnalyze();
                  },
                  onEdit: () => {
                    suppressReadmeFocusRestoreRef.current = true;
                    setReadmeModalOpen(false);
                    setEditModalOpen(true);
                  },
                  onViewReleases: () => {
                    suppressReadmeFocusRestoreRef.current = true;
                    setReadmeModalOpen(false);
                    openReleaseSheet('releases');
                  },
                  onAskAI: onAskRepository
                    ? () => {
                        suppressReadmeFocusRestoreRef.current = true;
                        setReadmeModalOpen(false);
                        onAskRepository(repository);
                      }
                    : undefined,
                }}
              />
            </Suspense>
          </ErrorBoundary>,
          document.body,
        )}

      {releaseSheetOpen &&
        createPortal(
          <ErrorBoundary>
            <Suspense
              fallback={
                <ReleaseSheetLoadingFallback
                  label={t('common:overlayLoading.loading-releases')}
                  closeLabel={t('common:overlayLoading.close')}
                  onClose={() => setReleaseSheetOpen(false)}
                  onCloseAutoFocus={restoreReadmeTriggerFocus}
                  onPointerDownOutside={handleReleaseSheetOutsideDismiss}
                />
              }
            >
              <LazyRepositoryReleaseSheet
                isOpen={releaseSheetOpen}
                onClose={() => setReleaseSheetOpen(false)}
                onCloseAutoFocus={restoreReadmeTriggerFocus}
                repository={repository}
                initialTab={releaseSheetInitialTab}
                onAdoptionStatusChange={handleAdoptionStatusChange}
              />
            </Suspense>
          </ErrorBoundary>,
          document.body,
        )}
    </article>
  );
};

// 使用 React.memo 优化，避免不必要的重渲染
export const RepositoryCard = React.memo(RepositoryCardComponent, (prevProps, nextProps) => {
  const allCategoriesEqual =
    prevProps.allCategories === nextProps.allCategories ||
    (prevProps.allCategories.length === nextProps.allCategories.length &&
      prevProps.allCategories.every((cat, i) => {
        const nextCat = nextProps.allCategories[i];
        return (
          nextCat &&
          cat.id === nextCat.id &&
          cat.name === nextCat.name &&
          areStringArraysEqual(cat.keywords, nextCat.keywords)
        );
      }));

  return (
    prevProps.repository.id === nextProps.repository.id &&
    prevProps.repository.full_name === nextProps.repository.full_name &&
    prevProps.repository.html_url === nextProps.repository.html_url &&
    prevProps.repository.analyzed_at === nextProps.repository.analyzed_at &&
    prevProps.repository.analysis_failed === nextProps.repository.analysis_failed &&
    prevProps.repository.analysis_error === nextProps.repository.analysis_error &&
    prevProps.repository.ai_summary === nextProps.repository.ai_summary &&
    prevProps.repository.ai_tags === nextProps.repository.ai_tags &&
    prevProps.repository.ai_platforms === nextProps.repository.ai_platforms &&
    prevProps.repository.custom_description === nextProps.repository.custom_description &&
    prevProps.repository.custom_alias === nextProps.repository.custom_alias &&
    prevProps.repository.custom_notes === nextProps.repository.custom_notes &&
    prevProps.repository.custom_tags === nextProps.repository.custom_tags &&
    prevProps.repository.description_display === nextProps.repository.description_display &&
    prevProps.repository.tags_display === nextProps.repository.tags_display &&
    prevProps.repository.custom_category === nextProps.repository.custom_category &&
    prevProps.repository.category_locked === nextProps.repository.category_locked &&
    prevProps.repository.description === nextProps.repository.description &&
    prevProps.repository.topics === nextProps.repository.topics &&
    prevProps.repository.license === nextProps.repository.license &&
    prevProps.repository.stargazers_count === nextProps.repository.stargazers_count &&
    prevProps.repository.pushed_at === nextProps.repository.pushed_at &&
    prevProps.repository.language === nextProps.repository.language &&
    prevProps.repository.updated_at === nextProps.repository.updated_at &&
    prevProps.repository.archived === nextProps.repository.archived &&
    prevProps.repository.adoption_status === nextProps.repository.adoption_status &&
    prevProps.repository.starred_version === nextProps.repository.starred_version &&
    prevProps.versionEvolution?.baselineVersion === nextProps.versionEvolution?.baselineVersion &&
    prevProps.versionEvolution?.latestVersion === nextProps.versionEvolution?.latestVersion &&
    prevProps.versionEvolution?.releasesSinceStarCount ===
      nextProps.versionEvolution?.releasesSinceStarCount &&
    prevProps.showAISummary === nextProps.showAISummary &&
    prevProps.searchQuery === nextProps.searchQuery &&
    prevProps.matchReason === nextProps.matchReason &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.selectionMode === nextProps.selectionMode &&
    prevProps.isExitingSelection === nextProps.isExitingSelection &&
    prevProps.viewMode === nextProps.viewMode &&
    prevProps.onAskRepository === nextProps.onAskRepository &&
    allCategoriesEqual
  );
});
