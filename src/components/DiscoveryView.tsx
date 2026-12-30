import { discoveryChannelName, discoveryPlatformName } from '../i18n/discoveryNames';
import { formatDate, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import { composeAccessibleName } from '../utils/accessibleName';
import type { AppLanguage } from '../i18n/languages';
import { Button } from './ui/button';
import { InlineErrorState } from './ui/inline-error-state';
import { DiscoveryCardSkeletonList } from './ui/skeleton';
import React, { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import {
  RefreshCw,
  TrendingUp,
  Bot,
  Check,
  LoaderCircle,
  Rocket,
  Radar,
  Tag,
  Search,
  Crown,
  Funnel,
  ChevronDown,
  Globe,
  X,
  Calendar,
  Newspaper,
  Users,
  TriangleAlert,
  Pause,
  Play,
  Square,
  Info,
} from 'lucide-react';
import { SiAndroid, SiApple, SiLinux, SiX, SiTelegram } from '@icons-pack/react-simple-icons';
import { SiWindows } from './SiWindows';
import { useAppStore } from '../store/useAppStore';
import {
  EMPTY_STARRED_REPOSITORY_IDENTITIES,
  selectStarredRepositoryIdentities,
} from '../store/selectors';
import { findIdentityMatch, getDiscoveryRepoKeys } from '../utils/repositoryIdentity';
import {
  buildDiscoverySearchKey,
  getLastSettledSearchKey,
  useDiscoveryActions,
} from '../features/discovery/hooks/useDiscoveryActions';
import {
  buildChannelFilterSignature,
  doCachedReposMatchPlatform,
  isPlatformFilteredDiscoveryChannel,
  type PlatformFilteredDiscoveryChannelId,
} from '../features/discovery/application/channelFilterSignature';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useWebScrapeSupport } from '../hooks/useWebScrapeSupport';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { DiscoverySidebar } from './DiscoverySidebar';
import { DiscoveryChannelMenu } from './DiscoveryChannelMenu';
import { TrendingHistoryPanel } from '../features/discovery/components/TrendingHistoryPanel';
import { useTrendingSnapshotCapture } from '../features/discovery/hooks/useTrendingSnapshotCapture';
import { useFollowingRadarPrefs } from '../features/discovery/hooks/useFollowingRadarPrefs';
import { SubscriptionRepoCard } from './SubscriptionRepoCard';
import { CodeSearchView } from './CodeSearchView';
import { SortAlgorithmTooltip } from './SortAlgorithmTooltip';
import { ScrollToBottom } from './ScrollToBottom';
import { XTweetSettingsModal } from './XTweetSettingsModal';
import { TelegramSettingsModal } from './TelegramSettingsModal';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import type {
  DiscoveryChannel,
  DiscoveryChannelId,
  DiscoveryChannelIcon,
  DiscoveryPlatform,
  DiscoveryRepo,
  FollowingRadarSortBy,
  FollowingRadarWindowDays,
  ProgrammingLanguage,
  SortBy,
  SortOrder,
  TopicCategory,
  TrendingTimeRange,
} from '../types';

const discoveryChannelIconMap: Record<DiscoveryChannelIcon, React.ReactNode> = {
  trending: <TrendingUp className="size-4 text-tertiary" />,
  rocket: <Rocket className="size-4 text-tertiary" />,
  radar: <Radar className="size-4 text-tertiary" />,
  star: <Crown className="size-4 text-tertiary" />,
  tag: <Tag className="size-4 text-tertiary" />,
  tweet: <SiX className="size-4 text-tertiary" />,
  telegram: <SiTelegram className="size-4 text-tertiary" />,
  weekly: <Newspaper className="size-4 text-tertiary" />,
  search: <Search className="size-4 text-tertiary" />,
};

const discoveryChannelEmptyIconMap: Record<DiscoveryChannelIcon, React.ReactNode> = {
  trending: <TrendingUp className="size-10 stroke-[1.5] text-tertiary" />,
  rocket: <Rocket className="size-10 stroke-[1.5] text-tertiary" />,
  radar: <Radar className="size-10 stroke-[1.5] text-tertiary" />,
  star: <Crown className="size-10 stroke-[1.5] text-tertiary" />,
  tag: <Tag className="size-10 stroke-[1.5] text-tertiary" />,
  tweet: <SiX className="size-9 text-tertiary" />,
  telegram: <SiTelegram className="size-9 text-tertiary" />,
  weekly: <Newspaper className="size-10 stroke-[1.5] text-tertiary" />,
  search: <Search className="size-10 stroke-[1.5] text-tertiary" />,
};

interface MobileTabNavProps {
  channels: { id: DiscoveryChannelId; name: string; nameEn: string; icon: React.ReactNode }[];
  allChannels: DiscoveryChannel[];
  selectedChannel: DiscoveryChannelId;
  onChannelSelect: (channel: DiscoveryChannelId) => void;
  onToggleChannel: (channel: DiscoveryChannelId) => void;
  language: AppLanguage;
}

const MobileTabNav: React.FC<MobileTabNavProps> = ({
  channels,
  allChannels,
  selectedChannel,
  onChannelSelect,
  onToggleChannel,
  language,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<DiscoveryChannelId, HTMLButtonElement>>(new Map());
  const [indicatorStyle, setIndicatorStyle] = useState({ translateX: 0, width: 0 });
  const isScrollingRef = useRef(false);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);

  const updateIndicator = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
    }

    rafRef.current = requestAnimationFrame(() => {
      const activeButton = tabRefs.current.get(selectedChannel);
      if (activeButton && scrollContainerRef.current) {
        const container = scrollContainerRef.current;
        const translateX = activeButton.offsetLeft - container.scrollLeft;
        const width = activeButton.offsetWidth;

        setIndicatorStyle({ translateX, width });
      }
    });
  }, [selectedChannel]);

  const scrollToActiveTab = useCallback(() => {
    const activeButton = tabRefs.current.get(selectedChannel);
    if (activeButton && scrollContainerRef.current) {
      const container = scrollContainerRef.current;
      const scrollLeft =
        activeButton.offsetLeft - container.offsetWidth / 2 + activeButton.offsetWidth / 2;

      container.scrollTo({
        left: Math.max(0, scrollLeft),
        behavior: 'smooth',
      });
    }
  }, [selectedChannel]);

  useEffect(() => {
    updateIndicator();
  }, [updateIndicator, channels]);

  useEffect(() => {
    scrollToActiveTab();
    const timer = setTimeout(() => {
      updateIndicator();
    }, 350);
    return () => clearTimeout(timer);
  }, [selectedChannel, scrollToActiveTab, updateIndicator]);

  const handleScroll = useCallback(() => {
    if (!isScrollingRef.current) {
      isScrollingRef.current = true;
    }

    updateIndicator();

    if (scrollTimeoutRef.current) {
      clearTimeout(scrollTimeoutRef.current);
    }

    scrollTimeoutRef.current = setTimeout(() => {
      isScrollingRef.current = false;
    }, 150);
  }, [updateIndicator]);

  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  return (
    <div className="relative w-full border-b border-subtle bg-navigator/95 backdrop-blur-sm lg:hidden">
      <div className="flex min-w-0 items-center">
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          role="tablist"
          className="flex min-w-0 flex-1 overflow-x-auto scrollbar-hide py-2 px-2 gap-1 snap-x snap-mandatory"
          style={{
            scrollbarWidth: 'none',
            msOverflowStyle: 'none',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          {channels.map((channel) => (
            <Button
              key={channel.id}
              ref={(el) => {
                if (el) {
                  tabRefs.current.set(channel.id, el);
                } else {
                  tabRefs.current.delete(channel.id);
                }
              }}
              onClick={() => onChannelSelect(channel.id)}
              variant="ghost"
              role="tab"
              aria-selected={selectedChannel === channel.id}
              className={`
                relative shrink-0 px-3 snap-start
                ${
                  selectedChannel === channel.id
                    ? 'text-foreground'
                    : 'text-secondary hover:text-foreground hover:bg-fill-hover'
                }
              `}
            >
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                {channel.icon}
                {discoveryChannelName(channel, language)}
              </span>
            </Button>
          ))}
        </div>
        <DiscoveryChannelMenu
          channels={allChannels}
          language={language}
          onToggleChannel={onToggleChannel}
          triggerClassName="size-9 shrink-0 mr-1"
        />
      </div>

      {/* Active indicator */}
      <div
        className="absolute bottom-0 h-0.5 bg-accent-solid rounded-full transition-transform duration-base ease-out will-change-transform"
        style={{
          width: indicatorStyle.width,
          transform: `translateX(${indicatorStyle.translateX}px)`,
        }}
      />
    </div>
  );
};

interface PlatformFilterProps {
  platform: DiscoveryPlatform;
  onPlatformChange: (platform: DiscoveryPlatform) => void;
  language: AppLanguage;
  disabled?: boolean;
  disabledTooltip?: string;
}

const PlatformFilter: React.FC<PlatformFilterProps> = ({
  platform,
  onPlatformChange,
  language,
  disabled = false,
  disabledTooltip,
}) => {
  const t = useT('discovery');
  const platforms: {
    id: DiscoveryPlatform;
    name: string;
    nameEn: string;
    icon: React.ReactNode;
  }[] = [
    { id: 'All', name: '全部平台', nameEn: 'All Platforms', icon: <Globe className="size-3.5" /> },
    { id: 'Android', name: 'Android', nameEn: 'Android', icon: <SiAndroid className="size-3.5" /> },
    { id: 'Macos', name: 'macOS', nameEn: 'macOS', icon: <SiApple className="size-3.5" /> },
    { id: 'Windows', name: 'Windows', nameEn: 'Windows', icon: <SiWindows className="size-3.5" /> },
    { id: 'Linux', name: 'Linux', nameEn: 'Linux', icon: <SiLinux className="size-3.5" /> },
  ];

  const selectedPlatform = platforms.find((p) => p.id === platform);
  const isPlatformActive = Boolean(selectedPlatform && selectedPlatform.id !== 'All');
  const platformLabel = discoveryPlatformName(
    selectedPlatform ?? { id: 'All', name: '全部平台', nameEn: 'All Platforms' },
    language,
  );
  const platformFilterLabel = t('discoveryView.platform-filter-v1', {
    v1: platformLabel,
  });

  if (disabled) {
    const disabledButton = (
      <Button
        type="button"
        variant="outline"
        aria-disabled="true"
        aria-label={platformFilterLabel}
        onClick={(event) => {
          event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
          }
        }}
        className="gap-1.5 opacity-50 cursor-not-allowed hover:bg-raised active:bg-raised"
      >
        <Funnel className="size-3.5 text-tertiary" />
        <span>{platformLabel}</span>
        <ChevronDown className="size-3.5 text-tertiary" />
      </Button>
    );

    if (!disabledTooltip) {
      return disabledButton;
    }

    return (
      <Tooltip>
        <TooltipTrigger asChild>{disabledButton}</TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="start"
          className="pointer-events-none max-w-64 whitespace-normal text-left leading-snug"
        >
          <span>{disabledTooltip}</span>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={platformFilterLabel}
          title={platformFilterLabel}
          data-active={isPlatformActive ? 'true' : undefined}
          className={`gap-1.5 ${
            isPlatformActive
              ? 'border border-(--accent-tint-strong) bg-accent-tint text-accent-text shadow-none hover:bg-accent-tint-strong hover:text-accent-text'
              : ''
          }`}
        >
          {isPlatformActive && selectedPlatform ? (
            selectedPlatform.icon
          ) : (
            <Funnel className="size-3.5 text-tertiary" />
          )}
          <span>{platformLabel}</span>
          <ChevronDown
            className={`size-3.5 ${isPlatformActive ? 'text-accent-text' : 'text-tertiary'}`}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuRadioGroup
          value={platform}
          onValueChange={(value) => onPlatformChange(value as DiscoveryPlatform)}
        >
          {platforms.map((p) => (
            <DropdownMenuRadioItem
              key={p.id}
              value={p.id}
              className={`app-platform-menu-item flex items-center gap-2 ${platform === p.id ? 'bg-fill-selected text-foreground font-medium' : ''}`}
            >
              {p.icon}
              <span>{discoveryPlatformName(p, language)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface ToolbarFilterToggleProps {
  pressed: boolean;
  onToggle: () => void;
  label: string;
  icon?: React.ReactNode;
  title?: string;
}

const ToolbarFilterToggle: React.FC<ToolbarFilterToggleProps> = ({
  pressed,
  onToggle,
  label,
  icon,
  title,
}) => (
  <button
    type="button"
    onClick={onToggle}
    aria-pressed={pressed}
    title={title}
    className={`inline-flex h-control items-center gap-1.5 rounded-md border px-2.5 text-label font-medium transition-[background-color,color,border-color] duration-micro ease-out-subtle hover:duration-instant focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      pressed
        ? 'border-(--accent-tint-strong) bg-accent-tint text-accent-text hover:bg-accent-tint-strong'
        : 'border-default bg-transparent text-secondary hover:bg-fill-hover hover:text-foreground'
    }`}
  >
    {icon}
    <span>{label}</span>
  </button>
);

interface CustomSelectOption {
  value: string;
  label: string;
  icon?: React.ReactNode;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  className?: string;
  dropdownClassName?: string;
  ariaLabel?: string;
  /** 禁用整个下拉（语义搜索模式下排序无意义时使用） */
  disabled?: boolean;
}

const CustomSelect: React.FC<CustomSelectProps> = ({
  value,
  onChange,
  options,
  className = '',
  dropdownClassName = '',
  ariaLabel,
  disabled = false,
}) => {
  const selectedOption = options.find((o) => o.value === value);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={composeAccessibleName(selectedOption?.label, ariaLabel)}
          className={`gap-1.5 ${className}`}
        >
          {selectedOption?.icon && (
            <span className="size-3.5 text-tertiary">{selectedOption.icon}</span>
          )}
          <span>{selectedOption?.label}</span>
          <ChevronDown className="size-3.5 text-tertiary" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={`w-48 ${dropdownClassName}`}>
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              className={`gap-2 ${value === option.value ? 'bg-fill-selected text-foreground font-medium' : ''}`}
            >
              {option.icon && (
                <span className="size-3.5 shrink-0 text-tertiary">{option.icon}</span>
              )}
              <span>{option.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface LoadMoreButtonProps {
  onLoadMore: () => void;
  isLoading: boolean;
  hasMore: boolean;
}

/** 语义搜索四阶段（顺序即管道顺序），UI 据此渲染进度指示。 */
const SEMANTIC_PHASE_ORDER = ['expanding', 'recalling', 'enriching', 'reranking'] as const;

/** 语义搜索过程状态：已完成打勾、当前阶段旋转 + 脉冲 + 明细（如补全计数）、未到阶段弱化。 */
const SemanticSearchProgress: React.FC<{ phase: string; detail: string | null }> = ({
  phase,
  detail,
}) => {
  const t = useT('discovery');
  const currentIndex = SEMANTIC_PHASE_ORDER.indexOf(phase as (typeof SEMANTIC_PHASE_ORDER)[number]);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-label-sm text-tertiary">
      {SEMANTIC_PHASE_ORDER.map((step, index) => {
        const done = currentIndex > index;
        const active = currentIndex === index;
        return (
          <span
            key={step}
            className={`flex items-center gap-1.5 ${active ? 'font-medium text-accent-text' : !done ? 'text-tertiary' : ''}`}
          >
            {done ? (
              <Check className="size-3 text-status-green" aria-hidden="true" />
            ) : active ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full border border-current bg-transparent"
              />
            )}
            <span>{t(`discoveryView.search-phase-${step}`)}</span>
            {active && detail && <span className="tabular-nums">({detail})</span>}
          </span>
        );
      })}
    </div>
  );
};

const LoadMoreButton: React.FC<LoadMoreButtonProps> = ({ onLoadMore, isLoading, hasMore }) => {
  const t = useT('discovery');

  if (!hasMore) {
    return (
      <div className="flex flex-col items-center gap-1.5 py-6">
        <div className="flex items-center gap-2 text-tertiary">
          <div className="w-8 h-px bg-separator" />
          <span className="text-label-sm">{t('discoveryView.all-loaded')}</span>
          <div className="w-8 h-px bg-separator" />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-stretch pt-2 pb-6">
      <Button
        variant="secondary"
        size="lg"
        onClick={onLoadMore}
        disabled={isLoading}
        className="w-full gap-2"
      >
        {isLoading ? (
          <>
            <LoaderCircle className="size-4 animate-spin text-accent-text" />
            <span>{t('discoveryView.loading')}</span>
          </>
        ) : (
          <>
            <RefreshCw className="size-3.5 text-tertiary" />
            <span>{t('discoveryView.load-more')}</span>
          </>
        )}
      </Button>
    </div>
  );
};

const REFRESH_ALL_CONCURRENCY = 3;
const GRACE_EXIT_DURATION_MS = 200;

function getDiscoveryRepoGraceKey(repo: DiscoveryRepo): string {
  return repo.id > 0 ? String(repo.id) : repo.full_name.toLowerCase();
}

function prefersReducedMotion(): boolean {
  const storeReduce =
    typeof useAppStore.getState === 'function'
      ? useAppStore.getState()?.themeTokens?.animation === 'reduced'
      : false;
  if (storeReduce) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

export const DiscoveryView: React.FC = React.memo(() => {
  const isViewActive = useKeepAliveViewActive();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const toggleDiscoveryChannel = useAppStore((state) => state.toggleDiscoveryChannel);
  const { supported: scrapeSupport, settled: scrapeSupportSettled } = useWebScrapeSupport();
  const {
    githubToken,
    language,
    discoveryChannels,
    discoveryRepos,
    discoveryLastRefresh,
    discoveryIsLoading,
    discoveryIsLoadingMore,
    discoveryError,
    discoveryLoadMoreError,
    discoveryHydrationState,
    selectedDiscoveryChannel,
    setSelectedDiscoveryChannel,
    analysisProgress,
    discoveryPlatform,
    setDiscoveryPlatform,
    discoveryLanguage,
    setDiscoveryLanguage,
    discoverySortBy,
    setDiscoverySortBy,
    discoverySortOrder,
    setDiscoverySortOrder,
    discoverySearchQuery,
    setDiscoverySearchQuery,
    discoverySearchMode,
    setDiscoverySearchMode,
    discoverySearchPhase,
    discoverySearchPhaseDetail,
    discoverySearchEmptyReason,
    discoverySelectedTopic,
    setDiscoverySelectedTopic,
    discoveryHasMore,
    discoveryNextPage,
    discoveryTotalCount,
    trendingTimeRange,
    setTrendingTimeRange,
    weeklyOnlyCollected,
    setWeeklyOnlyCollected,
    weeklySyncStatus,
    xTweetFollows,
    xTweetAuth,
    xTweetAuthRevision,
    xTweetSyncStatus,
    telegramFollows,
    telegramSyncStatus,
    t,
    isAnalyzing,
    isAnalysisPaused = false,
    aiConfigStatus: hookAIConfigStatus,
    refreshChannel,
    handleAnalyzePage,
    handleTogglePauseAnalysis,
    handleAbortAnalysis,
    handleAbortSearch,
    handleAbortChannel,
  } = useDiscoveryActions(scrollContainerRef);
  const [hideStarred, setHideStarred] = useState(false);
  const shouldSubscribeStarredIdentities = isViewActive && hideStarred;
  const safeStarredRepos = useAppStore((state) =>
    shouldSubscribeStarredIdentities
      ? selectStarredRepositoryIdentities(state)
      : EMPTY_STARRED_REPOSITORY_IDENTITIES,
  );
  const fallbackAIConfigStatus = useAIConfigStatus();
  const aiConfigStatus = hookAIConfigStatus ?? fallbackAIConfigStatus;

  const [searchInput, setSearchInput] = useState(discoverySearchQuery);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [localKeyword, setLocalKeyword] = useState('');
  const [localLanguage, setLocalLanguage] = useState('All');
  const [graceRetainedKeys, setGraceRetainedKeys] = useState<Set<string>>(() => new Set());
  const [graceExitingKeys, setGraceExitingKeys] = useState<Set<string>>(() => new Set());
  const graceExitTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const clearGraceState = useCallback(() => {
    for (const timer of graceExitTimersRef.current.values()) {
      clearTimeout(timer);
    }
    graceExitTimersRef.current.clear();
    setGraceRetainedKeys((prev) => (prev.size === 0 ? prev : new Set()));
    setGraceExitingKeys((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  useEffect(() => {
    const timers = graceExitTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const removeGraceKeyImmediately = useCallback((key: string) => {
    const existingTimer = graceExitTimersRef.current.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
      graceExitTimersRef.current.delete(key);
    }
    setGraceExitingKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setGraceRetainedKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const handleCardStarStart = useCallback(
    (repo: DiscoveryRepo) => {
      if (!hideStarred) return;
      const key = getDiscoveryRepoGraceKey(repo);
      const existingTimer = graceExitTimersRef.current.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
        graceExitTimersRef.current.delete(key);
      }
      setGraceExitingKeys((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      setGraceRetainedKeys((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    },
    [hideStarred],
  );

  const handleCardStarFailed = useCallback(
    (repo: DiscoveryRepo) => {
      removeGraceKeyImmediately(getDiscoveryRepoGraceKey(repo));
    },
    [removeGraceKeyImmediately],
  );

  const handleCardUnstarConfirmed = useCallback(
    (repo: DiscoveryRepo) => {
      removeGraceKeyImmediately(getDiscoveryRepoGraceKey(repo));
    },
    [removeGraceKeyImmediately],
  );

  const handleCardTriageEnd = useCallback(
    (repo: DiscoveryRepo) => {
      const key = getDiscoveryRepoGraceKey(repo);
      if (!graceRetainedKeys.has(key)) return;
      if (prefersReducedMotion()) {
        removeGraceKeyImmediately(key);
        return;
      }
      const existingTimer = graceExitTimersRef.current.get(key);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      setGraceExitingKeys((prev) => {
        if (prev.has(key)) return prev;
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      const timer = setTimeout(() => {
        graceExitTimersRef.current.delete(key);
        setGraceExitingKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        setGraceRetainedKeys((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }, GRACE_EXIT_DURATION_MS);
      graceExitTimersRef.current.set(key, timer);
    },
    [graceRetainedKeys, removeGraceKeyImmediately],
  );

  useSearchShortcuts({
    inputRef: searchInputRef,
    enabled: selectedDiscoveryChannel === 'search',
    onFocusSearch: () => {
      searchInputRef.current?.focus();
    },
    onClearSearch: () => {
      setSearchInput('');
      setDiscoverySearchQuery('');
    },
  });

  const sidebarRef = useRef<HTMLDivElement>(null);
  // X 推文频道：关注列表设置弹窗
  const [tweetSettingsOpen, setTweetSettingsOpen] = useState(false);
  // Telegram 频道：关注频道设置弹窗
  const [telegramSettingsOpen, setTelegramSettingsOpen] = useState(false);
  // 用于在频道切换时直接读取最新滚动位置，避免订阅整个 map 导致 effect 重跑
  const discoveryScrollPositionsRef = useRef<Record<string, number>>({});
  const lastRestoredChannelRef = useRef<DiscoveryChannelId | null>(null);
  // 用于记录最近一次自动拉取的非榜单频道，防止空频道无限循环拉取
  const autoFetchChannelRef = useRef<string | null>(null);
  // 统一记录各榜单频道（trending / hot-release / most-popular / topic）上次生效的筛选签名
  const appliedChannelSignaturesRef = useRef<
    Partial<Record<PlatformFilteredDiscoveryChannelId, string>>
  >({});
  const latestChannelSnapshotRef = useRef({
    discoveryRepos,
    discoveryIsLoading,
    discoveryError,
  });
  useEffect(() => {
    latestChannelSnapshotRef.current = {
      discoveryRepos,
      discoveryIsLoading,
      discoveryError,
    };
  }, [discoveryRepos, discoveryIsLoading, discoveryError]);

  const isAnalyzingThisChannel = isAnalyzing && analysisProgress.total > 0;
  const isDesktopSafeMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return window.location.protocol === 'file:' || navigator.userAgent.includes('Electron');
  }, []);
  const safeDiscoveryChannels = useMemo(() => {
    if (!Array.isArray(discoveryChannels)) return [];
    // 可用性未确定（启动探测中）先全部显示，避免 Web+后端用户的可用频道闪烁；
    // 纯浏览器模式（无桌面壳、无后端）无法抓取 X 推文与 Telegram，落定后直接隐藏
    if (!scrapeSupportSettled || scrapeSupport) return discoveryChannels.filter(Boolean);
    return discoveryChannels.filter(
      (channel) => Boolean(channel) && channel.id !== 'x-tweet' && channel.id !== 'telegram',
    );
  }, [discoveryChannels, scrapeSupport, scrapeSupportSettled]);

  // 抓取支持落定后（纯浏览器模式）：隐藏频道移出列表，确保仍有一个可见启用
  // 频道（水合期间不做该决策，必要时在此恢复「趋势」），并把选中的被隐藏频
  // 道回退到可见频道
  useEffect(() => {
    if (!scrapeSupportSettled || scrapeSupport) return;
    const visibleEnabledExists = safeDiscoveryChannels.some(
      (ch) => ch.enabled && ch.id !== 'code-search',
    );
    if (!visibleEnabledExists) {
      if (!safeDiscoveryChannels.find((ch) => ch.id === 'trending')?.enabled)
        toggleDiscoveryChannel('trending');
      setSelectedDiscoveryChannel('trending');
      return;
    }
    if (selectedDiscoveryChannel === 'x-tweet' || selectedDiscoveryChannel === 'telegram') {
      const fallback =
        safeDiscoveryChannels.find((ch) => ch.enabled && ch.id !== 'code-search')?.id ?? 'trending';
      setSelectedDiscoveryChannel(fallback);
    }
  }, [
    scrapeSupport,
    scrapeSupportSettled,
    selectedDiscoveryChannel,
    safeDiscoveryChannels,
    toggleDiscoveryChannel,
    setSelectedDiscoveryChannel,
  ]);

  // 获取当前频道的所有仓库
  const allRepos = useMemo(
    () => (discoveryRepos && discoveryRepos[selectedDiscoveryChannel]) || [],
    [discoveryRepos, selectedDiscoveryChannel],
  );

  // 客户端本地筛选：语言列表 + 关键词 + 隐藏已收藏
  const availableLocalLanguages = useMemo(() => {
    const languages = new Set<string>();
    for (const repo of allRepos) {
      if (repo.language && repo.language.trim()) {
        languages.add(repo.language.trim());
      }
    }
    return Array.from(languages).sort((a, b) => a.localeCompare(b));
  }, [allRepos]);

  const isSearchChannel = selectedDiscoveryChannel === 'search';
  const effectiveLocalKeyword = isSearchChannel ? '' : localKeyword.trim().toLowerCase();
  const effectiveLocalLanguage = isSearchChannel ? 'All' : localLanguage;
  const hasLocalFilters =
    effectiveLocalKeyword.length > 0 || effectiveLocalLanguage !== 'All' || hideStarred;

  const filteredRepos = useMemo(() => {
    if (!hasLocalFilters) return allRepos;
    return allRepos.filter((repo) => {
      if (
        effectiveLocalLanguage !== 'All' &&
        (repo.language ?? '').toLowerCase() !== effectiveLocalLanguage.toLowerCase()
      ) {
        return false;
      }
      if (
        hideStarred &&
        findIdentityMatch(repo, safeStarredRepos) &&
        !graceRetainedKeys.has(getDiscoveryRepoGraceKey(repo))
      ) {
        return false;
      }
      if (effectiveLocalKeyword) {
        const haystack = [
          repo.full_name,
          repo.name,
          repo.description,
          repo.ai_summary,
          repo.language,
          ...(repo.topics ?? []),
          ...(repo.ai_tags ?? []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(effectiveLocalKeyword)) {
          return false;
        }
      }
      return true;
    });
  }, [
    allRepos,
    hasLocalFilters,
    effectiveLocalLanguage,
    hideStarred,
    safeStarredRepos,
    graceRetainedKeys,
    effectiveLocalKeyword,
  ]);

  // 同一列表理论上不应有重复仓库，但分页结果漂移 / 外部 feed 仍可能带入副本；
  // 对重复的 full_name 追加序号，保证 React key 在列表内唯一。
  const repoKeys = useMemo(() => getDiscoveryRepoKeys(filteredRepos), [filteredRepos]);

  const currentLastRefresh = discoveryLastRefresh?.[selectedDiscoveryChannel] ?? null;

  // Trending 快照（开发守则 §7）：只记 trending 频道，每天同一「周期 × 平台」保留一份
  useTrendingSnapshotCapture(
    discoveryRepos?.trending ?? [],
    selectedDiscoveryChannel === 'trending',
    trendingTimeRange,
    discoveryPlatform,
    discoveryLastRefresh?.trending ?? null,
    Boolean(discoveryIsLoading?.trending),
  );

  // 从 store 获取当前频道的总数量
  const currentTotalCount = discoveryTotalCount?.[selectedDiscoveryChannel] ?? 0;

  const currentIsLoading = discoveryIsLoading?.[selectedDiscoveryChannel] ?? false;
  const currentIsLoadingMore = discoveryIsLoadingMore?.[selectedDiscoveryChannel] ?? false;
  const currentError = discoveryError?.[selectedDiscoveryChannel] ?? null;
  const currentLoadMoreError = discoveryLoadMoreError?.[selectedDiscoveryChannel] ?? null;
  const currentChannel = safeDiscoveryChannels.find((ch) => ch.id === selectedDiscoveryChannel);
  const currentChannelDisplayName = currentChannel
    ? discoveryChannelName(currentChannel, language)
    : selectedDiscoveryChannel;
  const currentChannelIcon = currentChannel?.icon || 'trending';
  const currentChannelEmptyIcon =
    discoveryChannelEmptyIconMap[currentChannelIcon] || discoveryChannelEmptyIconMap.trending;
  // 周刊同步/补全进度文案（工具栏与空态加载两处共用）
  const weeklyStatusText = weeklySyncStatus
    ? weeklySyncStatus.phase === 'syncing'
      ? t('discoveryView.syncing-weekly-submissions-v1-scanned', { v1: weeklySyncStatus.current })
      : t('discoveryView.fetching-repo-details-v1-v2', {
          v1: weeklySyncStatus.current,
          v2: weeklySyncStatus.total,
        })
    : null;
  // X 推文同步/补全进度文案
  const xTweetStatusText = xTweetSyncStatus
    ? xTweetSyncStatus.phase === 'syncing'
      ? t('discoveryView.fetching-timelines-v1-v2', {
          v1: xTweetSyncStatus.current,
          v2: xTweetSyncStatus.total,
        })
      : t('discoveryView.fetching-repo-details-v1-v2', {
          v1: xTweetSyncStatus.current,
          v2: xTweetSyncStatus.total,
        })
    : null;
  // Telegram 频道同步/补全进度文案
  const telegramStatusText = telegramSyncStatus
    ? telegramSyncStatus.phase === 'syncing'
      ? t('discoveryView.fetching-channel-messages-v1-v2', {
          v1: telegramSyncStatus.current,
          v2: telegramSyncStatus.total,
        })
      : t('discoveryView.fetching-repo-details-v1-v2', {
          v1: telegramSyncStatus.current,
          v2: telegramSyncStatus.total,
        })
    : null;

  // 切换频道时重置本地筛选并自动加载空数据
  useEffect(() => {
    clearGraceState();
    setLocalKeyword('');
    setLocalLanguage('All');
    setHideStarred(false);

    // 取消持久化后，首次打开或切换到空频道时自动加载（榜单频道由统一筛选签名 effect 管理，代码搜索与搜索不参与空态自动拉取）
    const storeState = useAppStore.getState();
    const hasRepos = (storeState.discoveryRepos?.[selectedDiscoveryChannel]?.length ?? 0) > 0;
    const isLoading = Boolean(storeState.discoveryIsLoading?.[selectedDiscoveryChannel]);
    const hasError = Boolean(storeState.discoveryError?.[selectedDiscoveryChannel]);
    if (
      !isPlatformFilteredDiscoveryChannel(selectedDiscoveryChannel) &&
      selectedDiscoveryChannel !== 'code-search' &&
      selectedDiscoveryChannel !== 'search' &&
      !hasRepos &&
      !isLoading &&
      !hasError &&
      autoFetchChannelRef.current !== selectedDiscoveryChannel
    ) {
      autoFetchChannelRef.current = selectedDiscoveryChannel;
      refreshChannel(selectedDiscoveryChannel, 1, false);
    }
  }, [selectedDiscoveryChannel, refreshChannel, clearGraceState]);

  // 仅当 Discovery 视图处于 keep-alive 激活状态时才恢复频道滚动位置；
  // 后台隐藏期间频道变化会推迟到视图重新激活后再恢复，避免抢占其它视图的滚动位置。
  useEffect(() => {
    if (!isViewActive) {
      return;
    }
    if (lastRestoredChannelRef.current === selectedDiscoveryChannel) {
      return;
    }
    lastRestoredChannelRef.current = selectedDiscoveryChannel;
    const savedPosition = discoveryScrollPositionsRef.current[selectedDiscoveryChannel] || 0;
    window.scrollTo({ top: savedPosition, behavior: 'auto' });
  }, [isViewActive, selectedDiscoveryChannel]);

  // 只在查询/模式/有效筛选条件真正变化时触发搜索。语义模式下排除平台维度，
  // 避免平台状态变更中断在途语义搜索或触发冗余重跑。
  const effectiveSearchPlatform = discoverySearchMode === 'semantic' ? '' : discoveryPlatform;
  const lastAutoSearchKeyRef = useRef<string | null>(getLastSettledSearchKey());
  useEffect(() => {
    if (selectedDiscoveryChannel !== 'search') return;
    if (!discoverySearchQuery.trim()) return;
    const key = buildDiscoverySearchKey(discoverySearchQuery, discoverySearchMode, {
      owner: githubToken,
      platform: effectiveSearchPlatform,
      language: discoveryLanguage,
      sortBy: discoverySortBy,
      sortOrder: discoverySortOrder,
    });
    if (lastAutoSearchKeyRef.current === key) return;
    lastAutoSearchKeyRef.current = key;
    refreshChannel('search', 1, false);
    // StrictMode replays effects after cleanup; restore the last settled key
    // so the aborted replay can restart without repeating a completed search.
    return () => {
      lastAutoSearchKeyRef.current = getLastSettledSearchKey();
    };
  }, [
    selectedDiscoveryChannel,
    discoverySearchQuery,
    discoverySearchMode,
    githubToken,
    effectiveSearchPlatform,
    discoveryLanguage,
    discoverySortBy,
    discoverySortOrder,
    refreshChannel,
  ]);

  // 统一驱动 trending / hot-release / most-popular / topic 频道的筛选签名刷新与跨频道缓存失效
  useEffect(() => {
    if (!isPlatformFilteredDiscoveryChannel(selectedDiscoveryChannel)) return;
    if (!githubToken) return;

    const channelId = selectedDiscoveryChannel;
    const nextSignature = buildChannelFilterSignature(channelId, {
      discoveryPlatform,
      trendingTimeRange,
      discoverySelectedTopic,
    });

    const storeState = useAppStore.getState();
    const latestSnapshot = latestChannelSnapshotRef.current;
    const storeRepos = storeState.discoveryRepos?.[channelId];
    const cachedRepos =
      storeRepos && storeRepos.length > 0
        ? storeRepos
        : (latestSnapshot.discoveryRepos?.[channelId] ?? []);
    const hasRepos = cachedRepos.length > 0;
    const isLoading = Boolean(
      storeState.discoveryIsLoading?.[channelId] || latestSnapshot.discoveryIsLoading?.[channelId],
    );
    const hasError = Boolean(
      storeState.discoveryError?.[channelId] || latestSnapshot.discoveryError?.[channelId],
    );

    const appliedSignature = appliedChannelSignaturesRef.current[channelId];

    // 已有缓存且尚未记录组件内签名时：仅当缓存仓库与当前平台一致时视为已生效，否则跳过旧缓存并刷新
    if (!appliedSignature && hasRepos) {
      if (doCachedReposMatchPlatform(cachedRepos, discoveryPlatform)) {
        appliedChannelSignaturesRef.current[channelId] = nextSignature;
        return;
      }
    }

    // 签名一致时，有缓存、正在加载或已有错误均不重复触发
    if (appliedSignature === nextSignature && (hasRepos || isLoading || hasError)) {
      return;
    }

    // 首次进入空频道但已有错误或正在加载时不自动重拉
    if (!appliedSignature && !hasRepos && (isLoading || hasError)) {
      return;
    }

    appliedChannelSignaturesRef.current[channelId] = nextSignature;
    refreshChannel(channelId, 1, false);
  }, [
    selectedDiscoveryChannel,
    githubToken,
    discoveryPlatform,
    trendingTimeRange,
    discoverySelectedTopic,
    refreshChannel,
  ]);

  // 周刊收录过滤器切换时重建列表：只在偏好值真正变化时触发（挂载/切频道不触发，
  // 避免与空频道自动加载 effect 双重调用导致增量同步被中止重启）
  const prevWeeklyOnlyCollectedRef = useRef(weeklyOnlyCollected);
  useEffect(() => {
    if (prevWeeklyOnlyCollectedRef.current === weeklyOnlyCollected) return;
    prevWeeklyOnlyCollectedRef.current = weeklyOnlyCollected;
    if (selectedDiscoveryChannel === 'weekly') {
      refreshChannel('weekly', 1, false);
    }
  }, [weeklyOnlyCollected, selectedDiscoveryChannel, refreshChannel]);

  // X 推文关注列表/鉴权变化时重建列表：只在集合真正变化时触发（挂载/切频道
  // 不触发，避免与空频道自动加载 effect 双重调用导致同步被中止重启）
  // 修订号区分"不同 Cookie 之间的切换"，布尔值做不到
  const xTweetFollowsSignature = `${xTweetFollows
    .map((follow) => follow.handle.toLowerCase())
    .sort()
    .join(',')}|${xTweetAuth !== null}|${xTweetAuthRevision ?? 0}`;
  const prevXTweetFollowsRef = useRef(xTweetFollowsSignature);
  useEffect(() => {
    if (prevXTweetFollowsRef.current === xTweetFollowsSignature) return;
    prevXTweetFollowsRef.current = xTweetFollowsSignature;
    if (selectedDiscoveryChannel === 'x-tweet') {
      refreshChannel('x-tweet', 1, false);
    }
  }, [xTweetFollowsSignature, selectedDiscoveryChannel, refreshChannel]);

  // Telegram 关注列表变化时重建列表：只在关注集真正变化时触发（挂载/切频道
  // 不触发，避免与空频道自动加载 effect 双重调用导致同步被中止重启）
  const telegramFollowsSignature = telegramFollows
    .map((follow) => follow.channel.toLowerCase())
    .sort()
    .join(',');
  const prevTelegramFollowsRef = useRef(telegramFollowsSignature);
  useEffect(() => {
    if (prevTelegramFollowsRef.current === telegramFollowsSignature) return;
    prevTelegramFollowsRef.current = telegramFollowsSignature;
    if (selectedDiscoveryChannel === 'telegram') {
      refreshChannel('telegram', 1, false);
    }
  }, [telegramFollowsSignature, selectedDiscoveryChannel, refreshChannel]);

  const radarWindowDays = useFollowingRadarPrefs((s) => s.windowDays);
  const radarSortBy = useFollowingRadarPrefs((s) => s.sortBy);
  const radarFollowedCount = useFollowingRadarPrefs((s) => s.followedCount);
  const radarCoveredCount = useFollowingRadarPrefs((s) => s.coveredCount);
  const radarBudgetExhausted = useFollowingRadarPrefs((s) => s.budgetExhausted);
  const radarStopReason = useFollowingRadarPrefs((s) => s.stopReason);
  const setRadarWindowDays = useFollowingRadarPrefs((s) => s.setWindowDays);
  const setRadarSortBy = useFollowingRadarPrefs((s) => s.setSortBy);

  const radarPrefsSignature = `${radarWindowDays}|${radarSortBy}`;
  const prevRadarPrefsRef = useRef(radarPrefsSignature);
  useEffect(() => {
    if (prevRadarPrefsRef.current === radarPrefsSignature) return;
    prevRadarPrefsRef.current = radarPrefsSignature;
    if (selectedDiscoveryChannel === 'following-radar') {
      refreshChannel('following-radar', 1, false);
    }
  }, [radarPrefsSignature, selectedDiscoveryChannel, refreshChannel]);

  const formatLastRefresh = useCallback(
    (timestamp: string | null) => {
      const date = parseValidDate(timestamp);
      if (!date) return '';
      const now = new Date();
      const diffMs = now.getTime() - date.getTime();
      const diffMin = Math.floor(diffMs / (1000 * 60));
      if (diffMin < 1) return t('discoveryView.just-now');
      if (diffMin < 60) return t('discoveryView.diffmin-m-ago', { diffMin: diffMin });
      const diffHours = Math.floor(diffMin / 60);
      if (diffHours < 24) return t('discoveryView.diffhours-h-ago', { diffHours: diffHours });
      return formatDate(date, language);
    },
    [language, t],
  );

  const handleSearch = useCallback(() => {
    if (selectedDiscoveryChannel === 'search') {
      const query = searchInput.trim();
      if (!query) return;
      if (query === discoverySearchQuery) refreshChannel('search', 1, false);
      else setDiscoverySearchQuery(query);
    }
  }, [
    selectedDiscoveryChannel,
    discoverySearchQuery,
    searchInput,
    setDiscoverySearchQuery,
    refreshChannel,
  ]);

  // 搜索模式切换：关键词 ↔ AI 语义。这里只写 store；查询/模式变化的自动搜索
  // 统一由下方 key 守卫 effect 触发，避免重复请求。
  const handleSearchModeChange = useCallback(
    (value: string) => {
      setDiscoverySearchMode(value as 'keyword' | 'semantic');
    },
    [setDiscoverySearchMode],
  );

  const handleLoadMore = useCallback(async () => {
    if (!discoveryHasMore[selectedDiscoveryChannel]) {
      return;
    }

    if (currentIsLoading) {
      return;
    }

    const nextPage = discoveryNextPage[selectedDiscoveryChannel];
    if (!nextPage) {
      return;
    }

    await refreshChannel(selectedDiscoveryChannel, nextPage, true);
  }, [
    discoveryHasMore,
    discoveryNextPage,
    selectedDiscoveryChannel,
    currentIsLoading,
    refreshChannel,
  ]);

  const triggerExplicitRefresh = useCallback(
    (channelId: DiscoveryChannelId) => {
      if (channelId === 'following-radar') {
        return refreshChannel(channelId, 1, false, { forceRefresh: true });
      }
      return refreshChannel(channelId, 1, false);
    },
    [refreshChannel],
  );

  const refreshAll = useCallback(async () => {
    const enabledChannels = safeDiscoveryChannels.filter(
      (ch) => ch.enabled && ch.id !== 'code-search',
    );
    if (enabledChannels.length === 0) return;
    const filterContext = { discoveryPlatform, trendingTimeRange, discoverySelectedTopic };
    for (const channel of enabledChannels) {
      if (isPlatformFilteredDiscoveryChannel(channel.id)) {
        appliedChannelSignaturesRef.current[channel.id] = buildChannelFilterSignature(
          channel.id,
          filterContext,
        );
      }
    }
    let nextIndex = 0;
    const workerCount = Math.min(REFRESH_ALL_CONCURRENCY, enabledChannels.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < enabledChannels.length) {
          const channel = enabledChannels[nextIndex++];
          if (!channel) break;
          await triggerExplicitRefresh(channel.id);
        }
      }),
    );
  }, [
    safeDiscoveryChannels,
    triggerExplicitRefresh,
    discoveryPlatform,
    trendingTimeRange,
    discoverySelectedTopic,
  ]);

  const mobileChannels = useMemo(() => {
    return safeDiscoveryChannels
      .filter((ch) => ch.enabled)
      .map((ch) => ({
        ...ch,
        icon: discoveryChannelIconMap[ch.icon] || <Crown className="w-4 h-4" />,
      }));
  }, [safeDiscoveryChannels]);

  return (
    <div className="flex flex-col">
      {/* Mobile Tab Navigation */}
      <MobileTabNav
        channels={mobileChannels}
        allChannels={safeDiscoveryChannels}
        selectedChannel={selectedDiscoveryChannel}
        onToggleChannel={toggleDiscoveryChannel}
        onChannelSelect={(channel) => {
          if (channel === selectedDiscoveryChannel) {
            return;
          }
          const scrollTop = window.scrollY;
          discoveryScrollPositionsRef.current[selectedDiscoveryChannel] = scrollTop;
          setSelectedDiscoveryChannel(channel);
        }}
        language={language}
      />

      <div className="route-workspace flex-1 min-h-0 min-w-0">
        <aside
          ref={sidebarRef}
          data-context-sidebar="discovery"
          aria-label={t('discoverySidebar.discovery-channels')}
          className="context-sidebar hidden shrink-0 lg:flex lg:w-(--app-sidebar-width)"
        >
          <DiscoverySidebar
            channels={safeDiscoveryChannels}
            onToggleChannel={toggleDiscoveryChannel}
            selectedChannel={selectedDiscoveryChannel}
            onChannelSelect={(channel) => {
              if (channel === selectedDiscoveryChannel) {
                return;
              }
              const scrollTop = window.scrollY;
              discoveryScrollPositionsRef.current[selectedDiscoveryChannel] = scrollTop;
              setSelectedDiscoveryChannel(channel);
            }}
            onRefreshAll={refreshAll}
            totalCount={discoveryTotalCount}
            isLoading={discoveryIsLoading}
            lastRefresh={discoveryLastRefresh}
            isAnalyzing={isAnalyzing}
            language={language}
            showFooter={false}
          />
        </aside>

        <div className="workspace-content app-workspace-content flex flex-col gap-0! min-h-0 min-w-0 relative">
          <WorkspacePageHeader
            eyebrow={t('discoverySidebar.channels-section')}
            section={t('app:header.menu-subscription')}
            title={
              currentChannel
                ? discoveryChannelName(currentChannel, language)
                : t('discoveryView.repo-search')
            }
            description={
              currentLastRefresh
                ? `${t('discoveryView.updated')} ${formatLastRefresh(currentLastRefresh)}`
                : undefined
            }
            meta={
              selectedDiscoveryChannel !== 'code-search' ? (
                <span
                  className="app-workspace-meta-pill tabular-nums"
                  data-testid="discovery-header-count"
                >
                  {hasLocalFilters
                    ? t('discoveryView.items-count-with-total', {
                        currentCount: filteredRepos.length,
                        totalCount: allRepos.length,
                      })
                    : currentTotalCount > 0 && allRepos.length < currentTotalCount
                      ? t('discoveryView.items-count-with-total', {
                          currentCount: allRepos.length,
                          totalCount: currentTotalCount,
                        })
                      : t('discoveryView.items-count', { currentCount: allRepos.length })}
                </span>
              ) : undefined
            }
            actions={
              selectedDiscoveryChannel !== 'code-search' ? (
                selectedDiscoveryChannel !== 'search' &&
                (currentIsLoading || currentIsLoadingMore) &&
                !isAnalyzing ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex shrink-0">
                        <Button
                          variant="danger"
                          onClick={() => {
                            if (handleAbortChannel) {
                              handleAbortChannel(selectedDiscoveryChannel);
                            }
                          }}
                          className="gap-1.5 border border-destructive/40 bg-paper"
                          aria-label={t('discoveryView.stop-refresh')}
                        >
                          <Square className="size-3.5 fill-current" />
                          <span>{t('discoveryView.stop-refresh')}</span>
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" align="end">
                      <span>{t('discoveryView.stop-refresh')}</span>
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            clearGraceState();
                            void triggerExplicitRefresh(selectedDiscoveryChannel);
                          }}
                          disabled={currentIsLoading || currentIsLoadingMore || isAnalyzing}
                          className="ui-icon-button"
                          aria-label={t('discoveryView.refresh')}
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${currentIsLoading ? 'animate-spin' : ''}`}
                          />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent
                      side="bottom"
                      align="end"
                      className={
                        selectedDiscoveryChannel === 'hot-release'
                          ? 'flex-col items-start gap-0.5 whitespace-normal text-left'
                          : undefined
                      }
                    >
                      <span
                        className={
                          selectedDiscoveryChannel === 'hot-release'
                            ? 'font-medium text-foreground'
                            : undefined
                        }
                      >
                        {t('discoveryView.refresh')}
                      </span>
                      {selectedDiscoveryChannel === 'hot-release' && (
                        <span className="text-secondary">
                          {t('discoveryView.each-refresh-shows-different-content')}
                        </span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                )
              ) : undefined
            }
          />
          {/* 顶部固定工具栏（始终可见） */}
          {selectedDiscoveryChannel !== 'code-search' && (
            <div className="shrink-0 pr-2 z-sticky">
              <div className="ui-toolbar app-page-toolbar app-discovery-toolbar mt-0! mb-3">
                {/* 筛选和操作按钮（代码搜索频道使用自有工具条，此处隐藏仓库维度控件） */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    {selectedDiscoveryChannel === 'trending' && (
                      <div className="app-discovery-time-filter">
                        <Select
                          value={trendingTimeRange}
                          onValueChange={(value) =>
                            setTrendingTimeRange(value as TrendingTimeRange)
                          }
                        >
                          <SelectTrigger
                            aria-label={t('discoveryView.time-range')}
                            className="app-discovery-time-select h-control w-auto min-w-28 px-2.5 text-label font-medium"
                          >
                            <span className="app-discovery-time-select-value">
                              <Calendar className="size-3.5 text-tertiary" />
                              <SelectValue />
                            </span>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="daily">{t('discoveryView.today')}</SelectItem>
                            <SelectItem value="weekly">{t('discoveryView.this-week')}</SelectItem>
                            <SelectItem value="monthly">{t('discoveryView.this-month')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                    {selectedDiscoveryChannel === 'topic' && (
                      <Select
                        value={discoverySelectedTopic || 'all'}
                        onValueChange={(value) =>
                          setDiscoverySelectedTopic(
                            value === 'all' ? null : (value as TopicCategory),
                          )
                        }
                      >
                        <SelectTrigger
                          aria-label={t('discoveryView.topic-filter')}
                          className="h-control w-auto min-w-28 px-2.5 text-label font-medium"
                        >
                          <SelectValue placeholder={t('discoveryView.topic')} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">{t('discoveryView.topic')}</SelectItem>
                          <SelectItem value="ai">{t('discoveryView.ai')}</SelectItem>
                          <SelectItem value="ml">{t('discoveryView.ml')}</SelectItem>
                          <SelectItem value="database">{t('discoveryView.db')}</SelectItem>
                          <SelectItem value="web">{t('discoveryView.web')}</SelectItem>
                          <SelectItem value="mobile">{t('discoveryView.mobile')}</SelectItem>
                          <SelectItem value="devtools">{t('discoveryView.devtools')}</SelectItem>
                          <SelectItem value="security">{t('discoveryView.security')}</SelectItem>
                          <SelectItem value="game">{t('discoveryView.game')}</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                    {selectedDiscoveryChannel === 'weekly' && (
                      <ToolbarFilterToggle
                        pressed={weeklyOnlyCollected}
                        onToggle={() => setWeeklyOnlyCollected(!weeklyOnlyCollected)}
                        icon={<Newspaper className="size-3.5" />}
                        label={t('discoveryView.in-weekly')}
                        title={t('discoveryView.only-show-submissions-included-in-the-weekly-iss')}
                      />
                    )}
                    {selectedDiscoveryChannel === 'weekly' && weeklyStatusText && (
                      <span
                        className="flex items-center gap-1.5 text-label-sm text-tertiary tabular-nums"
                        aria-live="polite"
                      >
                        <LoaderCircle className="size-3.5 animate-spin" />
                        {weeklyStatusText}
                      </span>
                    )}
                    {selectedDiscoveryChannel === 'x-tweet' && xTweetStatusText && (
                      <span
                        className="flex items-center gap-1.5 text-label-sm text-tertiary tabular-nums"
                        aria-live="polite"
                      >
                        <LoaderCircle className="size-3.5 animate-spin" />
                        {xTweetStatusText}
                      </span>
                    )}
                    {selectedDiscoveryChannel === 'x-tweet' && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setTweetSettingsOpen(true)}
                        className="gap-1.5"
                        title={t('discoveryView.manage-the-follow-list')}
                      >
                        <Users className="size-3.5 text-tertiary" />
                        {t('discoveryView.follow-list')}
                      </Button>
                    )}
                    {selectedDiscoveryChannel === 'telegram' && telegramStatusText && (
                      <span
                        className="flex items-center gap-1.5 text-label-sm text-tertiary tabular-nums"
                        aria-live="polite"
                      >
                        <LoaderCircle className="size-3.5 animate-spin" />
                        {telegramStatusText}
                      </span>
                    )}
                    {selectedDiscoveryChannel === 'telegram' && (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setTelegramSettingsOpen(true)}
                        className="gap-1.5"
                        title={t('discoveryView.manage-the-channel-list')}
                      >
                        <Users className="size-3.5 text-tertiary" />
                        {t('discoveryView.channel-list')}
                      </Button>
                    )}
                    {selectedDiscoveryChannel === 'following-radar' && (
                      <>
                        <div
                          role="group"
                          aria-label={t('followingRadar.window-label')}
                          data-testid="following-radar-window-group"
                          className="inline-flex h-control items-center rounded-md border border-subtle bg-sunken p-0.5"
                        >
                          {([30, 60, 90] as FollowingRadarWindowDays[]).map((days) => {
                            const active = radarWindowDays === days;
                            return (
                              <button
                                key={days}
                                type="button"
                                aria-pressed={active}
                                onClick={() => setRadarWindowDays(days)}
                                className={`h-control-sm rounded-sm px-2.5 text-label-sm font-medium transition-colors ${
                                  active
                                    ? 'bg-floating text-foreground shadow-elev-0'
                                    : 'text-secondary hover:text-foreground'
                                }`}
                              >
                                {t(`followingRadar.window-${days}d`)}
                              </button>
                            );
                          })}
                        </div>
                        <Select
                          value={radarSortBy}
                          onValueChange={(value) => setRadarSortBy(value as FollowingRadarSortBy)}
                        >
                          <SelectTrigger
                            aria-label={t('followingRadar.sort-label')}
                            data-testid="following-radar-sort-select"
                            className="h-control w-auto min-w-32 px-2.5 text-label font-medium"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="resonance">
                              {t('followingRadar.sort-resonance')}
                            </SelectItem>
                            <SelectItem value="recent">
                              {t('followingRadar.sort-recent')}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                        {radarFollowedCount > 0 && (
                          <span
                            data-testid="following-radar-followed-count"
                            className="inline-flex items-center gap-1 rounded-md border border-subtle bg-sunken/70 px-2 py-1 text-caption text-secondary tabular-nums"
                          >
                            <Users className="size-3 text-tertiary" aria-hidden="true" />
                            <span>
                              {t('followingRadar.tracking-count', { count: radarFollowedCount })}
                            </span>
                          </span>
                        )}
                      </>
                    )}
                    {!currentChannel?.sourceUrl &&
                      selectedDiscoveryChannel !== 'following-radar' &&
                      selectedDiscoveryChannel !== 'weekly' &&
                      selectedDiscoveryChannel !== 'x-tweet' &&
                      selectedDiscoveryChannel !== 'telegram' && (
                        <PlatformFilter
                          platform={discoveryPlatform}
                          onPlatformChange={setDiscoveryPlatform}
                          language={language}
                          disabled={
                            selectedDiscoveryChannel === 'search' &&
                            discoverySearchMode === 'semantic'
                          }
                          disabledTooltip={t('discoveryView.platform-filter-semantic-disabled')}
                        />
                      )}
                    {selectedDiscoveryChannel !== 'search' && (
                      <>
                        <Select value={localLanguage} onValueChange={setLocalLanguage}>
                          <SelectTrigger
                            aria-label={t('discoveryView.programming-language')}
                            className="h-control w-auto min-w-28 px-2.5 text-label font-medium"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="All">{t('discoveryView.all-languages')}</SelectItem>
                            {availableLocalLanguages.map((lang) => (
                              <SelectItem key={lang} value={lang}>
                                {lang}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <div className="relative flex items-center">
                          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-tertiary" />
                          <Input
                            type="text"
                            value={localKeyword}
                            onChange={(event) => setLocalKeyword(event.target.value)}
                            placeholder={t('discoveryView.local-filter-placeholder')}
                            aria-label={t('discoveryView.local-filter-label')}
                            className="h-control w-48 pl-8 pr-7 text-label"
                          />
                          {localKeyword && (
                            <button
                              type="button"
                              onClick={() => setLocalKeyword('')}
                              aria-label={t('discoveryView.clear-local-filter')}
                              title={t('discoveryView.clear-local-filter')}
                              className="absolute right-2 rounded-xs text-tertiary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <X className="size-3.5" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                    <ToolbarFilterToggle
                      pressed={hideStarred}
                      onToggle={() => {
                        clearGraceState();
                        setHideStarred((prev) => !prev);
                      }}
                      icon={
                        hideStarred ? <Check className="size-3.5 text-accent-text" /> : undefined
                      }
                      label={t('discoveryView.hide-starred')}
                    />
                    <SortAlgorithmTooltip
                      channelId={selectedDiscoveryChannel}
                      language={language}
                    />
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isAnalyzingThisChannel ? (
                      <div className="flex items-center gap-1">
                        <div className="relative">
                          <div className="relative flex h-control items-center gap-1.5 overflow-hidden rounded-md bg-fill-hover px-2.5 text-secondary">
                            <div
                              className="absolute left-0 top-0 h-full bg-accent-tint-strong transition-[width] duration-slow ease-out"
                              style={{
                                width:
                                  analysisProgress.total > 0
                                    ? `${Math.min((analysisProgress.current / analysisProgress.total) * 100, 100)}%`
                                    : '0%',
                              }}
                            />
                            <div className="relative flex items-center gap-1.5 z-10 tabular-nums">
                              <Bot className="size-3.5 text-accent-text" />
                              <span className="text-label-sm font-medium text-foreground">
                                {analysisProgress.current}/{analysisProgress.total}
                              </span>
                              {isAnalysisPaused && (
                                <span className="text-caption font-medium text-secondary">
                                  {t('discoveryView.analysis-paused')}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={handleTogglePauseAnalysis}
                          aria-label={
                            isAnalysisPaused
                              ? t('discoveryView.resume-analysis')
                              : t('discoveryView.pause-analysis')
                          }
                          title={
                            isAnalysisPaused
                              ? t('discoveryView.resume-analysis')
                              : t('discoveryView.pause-analysis')
                          }
                        >
                          {isAnalysisPaused ? (
                            <Play className="size-3.5" />
                          ) : (
                            <Pause className="size-3.5" />
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={handleAbortAnalysis}
                          aria-label={t('discoveryView.stop-analysis')}
                          title={t('discoveryView.stop')}
                        >
                          <Square className="size-3.5" />
                        </Button>
                      </div>
                    ) : aiConfigStatus.isConfigured ? (
                      <Button
                        type="button"
                        variant="primary"
                        onClick={handleAnalyzePage}
                        disabled={isAnalyzing || currentIsLoading}
                        className="shrink-0 gap-1.5"
                        title={t('discoveryView.analyze-with-ai')}
                      >
                        <Bot className="size-3.5" />
                        <span className="hidden sm:inline">{t('discoveryView.ai-analyze')}</span>
                      </Button>
                    ) : (
                      <AISetupPopover reason={aiConfigStatus.reason}>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={currentIsLoading}
                          className="shrink-0 gap-1.5 text-secondary hover:text-foreground"
                          title={t('discoveryView.analyze-with-ai')}
                        >
                          <Bot className="size-3.5" />
                          <span className="hidden sm:inline">{t('discoveryView.ai-analyze')}</span>
                          <AISetupIndicatorDot />
                        </Button>
                      </AISetupPopover>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 内容区域 */}
          <div ref={scrollContainerRef} className="flex-1 overflow-y-auto space-y-4 pr-2">
            {selectedDiscoveryChannel === 'code-search' && <CodeSearchView />}
            {selectedDiscoveryChannel !== 'code-search' && (
              <>
                {selectedDiscoveryChannel === 'search' && (
                  <div className="ui-toolbar space-y-3">
                    <div className="flex flex-col sm:flex-row gap-2">
                      {/* 搜索模式下拉：关键词（默认，行为不变）/ AI 语义（全网仓库） */}
                      <CustomSelect
                        value={discoverySearchMode}
                        onChange={handleSearchModeChange}
                        ariaLabel={t('discoveryView.search-mode')}
                        className="h-control-lg"
                        options={[
                          {
                            value: 'keyword',
                            label: t('discoveryView.search-mode-keyword'),
                            icon: <Search className="size-3.5" />,
                          },
                          {
                            value: 'semantic',
                            label: t('discoveryView.search-mode-semantic'),
                            icon: <Bot className="size-3.5" />,
                          },
                        ]}
                      />
                      <div className="flex-1 relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-tertiary" />
                        <Input
                          ref={searchInputRef}
                          type="text"
                          aria-label={
                            discoverySearchMode === 'semantic'
                              ? t('discoveryView.search-mode-semantic-placeholder')
                              : t('discoveryView.search-repositories')
                          }
                          value={searchInput}
                          onChange={(e) => setSearchInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleSearch();
                          }}
                          placeholder={
                            discoverySearchMode === 'semantic'
                              ? t('discoveryView.search-mode-semantic-placeholder')
                              : t('discoveryView.search-repositories-2')
                          }
                          className="w-full pl-8 pr-4"
                        />
                      </div>
                      {currentIsLoading || currentIsLoadingMore ? (
                        <Button
                          variant="danger"
                          size="lg"
                          onClick={handleAbortSearch}
                          aria-label={t('discoveryView.stop-search')}
                          title={t('discoveryView.stop-search')}
                          className="gap-1.5 border border-destructive/40 bg-paper"
                        >
                          <Square className="size-3.5 fill-current" />
                          <span className="hidden sm:inline">{t('discoveryView.stop-search')}</span>
                        </Button>
                      ) : (
                        <Button
                          variant="primary"
                          size="lg"
                          onClick={handleSearch}
                          aria-label={t('discoveryView.search')}
                          disabled={!searchInput.trim()}
                          className="gap-1.5"
                        >
                          <Search className="size-3.5" />
                          <span className="hidden sm:inline">{t('discoveryView.search')}</span>
                        </Button>
                      )}
                    </div>
                    {discoverySearchMode === 'semantic' && (
                      <p className="text-label-sm text-tertiary">
                        {t('discoveryView.search-mode-hint')}
                      </p>
                    )}
                    {discoverySearchPhase && (
                      <SemanticSearchProgress
                        phase={discoverySearchPhase}
                        detail={discoverySearchPhaseDetail}
                      />
                    )}

                    <div className="flex flex-wrap gap-2">
                      <Select
                        value={discoveryLanguage}
                        onValueChange={(value) =>
                          setDiscoveryLanguage(value as ProgrammingLanguage)
                        }
                      >
                        <SelectTrigger
                          aria-label={t('discoveryView.programming-language')}
                          className="h-control w-auto min-w-32 px-2.5 text-label font-medium"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="All">{t('discoveryView.all-languages')}</SelectItem>
                          <SelectItem value="JavaScript">JavaScript</SelectItem>
                          <SelectItem value="TypeScript">TypeScript</SelectItem>
                          <SelectItem value="Python">Python</SelectItem>
                          <SelectItem value="Java">Java</SelectItem>
                          <SelectItem value="Kotlin">Kotlin</SelectItem>
                          <SelectItem value="Go">Go</SelectItem>
                          <SelectItem value="Rust">Rust</SelectItem>
                          <SelectItem value="CSharp">C#</SelectItem>
                          <SelectItem value="CPlusPlus">C++</SelectItem>
                          <SelectItem value="C">C</SelectItem>
                          <SelectItem value="Swift">Swift</SelectItem>
                          <SelectItem value="Dart">Dart</SelectItem>
                          <SelectItem value="Ruby">Ruby</SelectItem>
                          <SelectItem value="PHP">PHP</SelectItem>
                        </SelectContent>
                      </Select>

                      {/* 语义模式由 AI 按相关性排序，收敛无效排序下拉为可聚焦说明标签 */}
                      {discoverySearchMode === 'semantic' ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button
                              type="button"
                              data-testid="semantic-sort-badge"
                              className="inline-flex h-control items-center gap-1.5 rounded-full border border-default bg-raised px-3 text-label font-medium text-secondary cursor-default focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <span>{t('discoveryView.semantic-sort-by-relevance')}</span>
                              <Info className="size-3.5 text-tertiary" aria-hidden="true" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent
                            side="bottom"
                            align="start"
                            className="pointer-events-none max-w-64 whitespace-normal text-left leading-snug"
                          >
                            <span>{t('discoveryView.semantic-sort-by-relevance-tooltip')}</span>
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        <>
                          <CustomSelect
                            value={discoverySortBy}
                            onChange={(value) => setDiscoverySortBy(value as SortBy)}
                            ariaLabel={t('discoveryView.discovery-sort-field')}
                            options={[
                              { value: 'BestMatch', label: t('discoveryView.best-match') },
                              { value: 'MostStars', label: t('discoveryView.most-stars') },
                              { value: 'MostForks', label: t('discoveryView.most-forks') },
                            ]}
                          />

                          <CustomSelect
                            value={discoverySortOrder}
                            onChange={(value) => setDiscoverySortOrder(value as SortOrder)}
                            ariaLabel={t('discoveryView.discovery-sort-order')}
                            options={[
                              { value: 'Descending', label: t('discoveryView.descending') },
                              { value: 'Ascending', label: t('discoveryView.ascending') },
                            ]}
                          />
                        </>
                      )}
                    </div>
                  </div>
                )}

                {currentIsLoading && allRepos.length === 0 && (
                  <DiscoveryCardSkeletonList
                    primaryStatus={t('discoveryView.fetching-data')}
                    secondaryStatus={
                      selectedDiscoveryChannel === 'weekly' && weeklyStatusText
                        ? weeklyStatusText
                        : selectedDiscoveryChannel === 'x-tweet' && xTweetStatusText
                          ? xTweetStatusText
                          : selectedDiscoveryChannel === 'telegram' && telegramStatusText
                            ? telegramStatusText
                            : t('discoveryView.waiting-for-github-api-response')
                    }
                  />
                )}

                {!currentIsLoading && currentError && allRepos.length === 0 && (
                  <InlineErrorState
                    variant="panel"
                    data-testid="discovery-channel-error"
                    title={t('discoveryView.channel-load-error-title', {
                      channel: currentChannelDisplayName,
                    })}
                    message={currentError}
                    retryLabel={t('discoveryView.retry')}
                    onRetry={() => void triggerExplicitRefresh(selectedDiscoveryChannel)}
                    retrying={currentIsLoading}
                  />
                )}

                {!currentIsLoading && !currentError && allRepos.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-14 px-6 gap-3 text-center">
                    {currentChannelEmptyIcon}
                    {selectedDiscoveryChannel === 'search' ? (
                      <div className="space-y-1.5 max-w-sm">
                        <p className="text-label-lg font-medium text-foreground">
                          {discoverySearchMode === 'semantic' && !discoverySearchQuery.trim()
                            ? t('discoveryView.semantic-empty-title')
                            : t('discoveryView.repo-search')}
                        </p>
                        <p className="text-label text-secondary">
                          {/* 仅当语义搜索真的给出了空态原因（召回为空/AI 判空）才显示语义空态文案：
                          语义模式但回退到关键词搜索（如 AI 配置不完整）时 reason 为 null，
                          此时显示通用关键词文案，不能宣称"语义召回为空" */}
                          {discoverySearchMode === 'semantic' &&
                          discoverySearchQuery.trim() &&
                          discoverySearchEmptyReason
                            ? discoverySearchEmptyReason === 'ai_empty'
                              ? t('discoveryView.semantic-empty-ai')
                              : t('discoveryView.semantic-empty-recall')
                            : discoverySearchMode === 'semantic' && !discoverySearchQuery.trim()
                              ? t('discoveryView.semantic-empty-initial')
                              : t('discoveryView.enter-keywords-to-search-github-repositories')}
                        </p>
                      </div>
                    ) : selectedDiscoveryChannel === 'x-tweet' ? (
                      <>
                        <div className="space-y-1.5 max-w-sm">
                          <p className="text-label-lg font-medium text-foreground">
                            {t('discoveryView.x-tweets')}
                          </p>
                          <p className="text-label text-secondary">
                            {t('discoveryView.fetches-github-projects-from-followed-accounts-l')}
                          </p>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                          <Button
                            variant="secondary"
                            onClick={() => refreshChannel('x-tweet', 1, false)}
                            disabled={currentIsLoading}
                            className="gap-1.5"
                          >
                            <RefreshCw className="size-3.5" />
                            {t('discoveryView.start-sync')}
                          </Button>
                          <Button
                            variant="outline"
                            onClick={() => setTweetSettingsOpen(true)}
                            disabled={currentIsLoading}
                            className="gap-1.5"
                          >
                            <Users className="size-3.5" />
                            {t('discoveryView.follow-list')}
                          </Button>
                        </div>
                      </>
                    ) : selectedDiscoveryChannel === 'telegram' ? (
                      <>
                        <div className="space-y-1.5 max-w-sm">
                          <p className="text-label-lg font-medium text-foreground">
                            {t('discoveryView.telegram-channels')}
                          </p>
                          <p className="text-label text-secondary">
                            {t('discoveryView.fetches-github-projects-from-followed-channels-m')}
                          </p>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                          <Button
                            variant="secondary"
                            onClick={() => refreshChannel('telegram', 1, false)}
                            disabled={currentIsLoading}
                            className="gap-1.5"
                          >
                            <RefreshCw className="size-3.5" />
                            {t('discoveryView.start-sync')}
                          </Button>
                          <Button
                            variant="outline"
                            onClick={() => setTelegramSettingsOpen(true)}
                            disabled={currentIsLoading}
                            className="gap-1.5"
                          >
                            <Users className="size-3.5" />
                            {t('discoveryView.channel-list')}
                          </Button>
                        </div>
                      </>
                    ) : selectedDiscoveryChannel === 'weekly' ? (
                      <>
                        <div className="space-y-1.5 max-w-sm">
                          <p className="text-label-lg font-medium text-foreground">
                            {t('discoveryView.ruanyifeng-weekly')}
                          </p>
                          <p className="text-label text-secondary">
                            {t('discoveryView.sync-open-source-submissions-from-the-weekly-ear')}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          onClick={() => refreshChannel('weekly', 1, false)}
                          disabled={currentIsLoading}
                          className="mt-2 gap-1.5"
                        >
                          <RefreshCw className="size-3.5" />
                          {t('discoveryView.start-sync')}
                        </Button>
                      </>
                    ) : (
                      <>
                        <div className="space-y-1.5 max-w-sm">
                          <p className="text-label-lg font-medium text-foreground">
                            {t('discoveryView.no-data-yet')}
                          </p>
                          <p className="text-label text-secondary">
                            {t('discoveryView.click-refresh-to-fetch-latest-rankings')}
                          </p>
                        </div>
                        <Button
                          variant="secondary"
                          onClick={() => triggerExplicitRefresh(selectedDiscoveryChannel)}
                          disabled={currentIsLoading}
                          className="mt-2 gap-1.5"
                        >
                          <RefreshCw className="size-3.5" />
                          {t('discoveryView.refresh-now')}
                        </Button>
                      </>
                    )}
                  </div>
                )}

                {selectedDiscoveryChannel === 'trending' && (
                  <TrendingHistoryPanel period={trendingTimeRange} platform={discoveryPlatform} />
                )}

                {(() => {
                  const currentHydrationState =
                    discoveryHydrationState?.[selectedDiscoveryChannel] ?? null;
                  if (
                    selectedDiscoveryChannel !== 'trending' ||
                    allRepos.length === 0 ||
                    !currentHydrationState ||
                    (currentHydrationState.status !== 'partial' &&
                      currentHydrationState.status !== 'degraded')
                  ) {
                    return null;
                  }
                  return (
                    <div
                      role="status"
                      data-testid="trending-hydration-banner"
                      className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-tint px-3.5 py-2 text-foreground"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <TriangleAlert
                          className="size-4 shrink-0 text-warning"
                          aria-hidden="true"
                        />
                        <p className="text-label-sm leading-snug">
                          {currentHydrationState.status === 'partial'
                            ? t('discoveryView.hydration-partial')
                            : currentHydrationState.reason === 'rate-limit'
                              ? t('discoveryView.hydration-degraded-rate-limit')
                              : t('discoveryView.hydration-degraded-api-error')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => refreshChannel('trending', 1, false)}
                        disabled={currentIsLoading}
                        className="h-7 shrink-0 gap-1.5 border border-warning/30 bg-paper px-2.5 text-label-sm font-medium text-foreground hover:bg-fill-hover"
                      >
                        <RefreshCw className={`size-3 ${currentIsLoading ? 'animate-spin' : ''}`} />
                        <span>{t('discoveryView.retry')}</span>
                      </Button>
                    </div>
                  );
                })()}

                {selectedDiscoveryChannel === 'following-radar' &&
                  radarBudgetExhausted &&
                  radarFollowedCount > 0 && (
                    <div
                      role="status"
                      data-testid="following-radar-partial-banner"
                      className="flex items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning-tint px-3.5 py-2 text-foreground"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <TriangleAlert
                          className="size-4 shrink-0 text-warning"
                          aria-hidden="true"
                        />
                        <p className="text-label-sm leading-snug">
                          {radarStopReason === 'low-quota'
                            ? t('followingRadar.partial-scan-low-quota', {
                                covered: radarCoveredCount,
                                total: radarFollowedCount,
                              })
                            : t('followingRadar.partial-scan-budget', {
                                covered: radarCoveredCount,
                                total: radarFollowedCount,
                              })}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          void refreshChannel('following-radar', 1, false, { forceRefresh: false })
                        }
                        disabled={currentIsLoading}
                        data-testid="following-radar-continue-scan"
                        className="h-7 shrink-0 gap-1.5 border border-warning/30 bg-paper px-2.5 text-label-sm font-medium text-foreground hover:bg-fill-hover"
                      >
                        <RefreshCw className={`size-3 ${currentIsLoading ? 'animate-spin' : ''}`} />
                        <span>{t('followingRadar.continue-scan')}</span>
                      </Button>
                    </div>
                  )}

                {currentError && allRepos.length > 0 && (
                  <InlineErrorState
                    variant="compact"
                    data-testid="discovery-channel-error"
                    message={currentError}
                    retryLabel={t('discoveryView.retry')}
                    onRetry={() => void triggerExplicitRefresh(selectedDiscoveryChannel)}
                    retrying={currentIsLoading}
                  />
                )}

                {allRepos.length > 0 && filteredRepos.length === 0 && (
                  <div className="flex flex-col items-center justify-center rounded-lg border border-subtle bg-paper py-10 px-6 gap-2.5 text-center">
                    <p className="text-label text-secondary">
                      {t('discoveryView.no-filtered-repos')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        clearGraceState();
                        setLocalKeyword('');
                        setLocalLanguage('All');
                        setHideStarred(false);
                      }}
                    >
                      {t('discoveryView.clear-filters')}
                    </Button>
                  </div>
                )}

                {currentIsLoading && allRepos.length > 0 && (
                  <div className="space-y-1.5">
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="discovery-list-refreshing"
                      className="flex items-center gap-2 px-1 text-label-sm text-secondary"
                    >
                      <LoaderCircle
                        className="size-3.5 animate-spin text-accent-text"
                        aria-hidden="true"
                      />
                      <span>{t('discoveryView.fetching-data')}</span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="h-0.5 w-full overflow-hidden rounded-full bg-fill-hover"
                    >
                      <div className="h-full w-1/3 animate-pulse rounded-full bg-accent-solid" />
                    </div>
                  </div>
                )}

                {filteredRepos.length > 0 && (
                  <div
                    aria-busy={currentIsLoading || undefined}
                    className={`app-flat-list app-discovery-list ${
                      currentIsLoading ? 'pointer-events-none' : ''
                    }`}
                  >
                    {filteredRepos.map((repo, index) => {
                      const graceKey = getDiscoveryRepoGraceKey(repo);
                      const isGraceRetained = hideStarred && graceRetainedKeys.has(graceKey);
                      const isGraceExiting = hideStarred && graceExitingKeys.has(graceKey);
                      return (
                        <div key={repoKeys[index]} data-repo-index={index}>
                          <SubscriptionRepoCard
                            repo={repo}
                            onStarStart={handleCardStarStart}
                            onStarFailed={handleCardStarFailed}
                            onTriageEnd={handleCardTriageEnd}
                            onUnstarConfirmed={handleCardUnstarConfirmed}
                            isGraceRetained={isGraceRetained}
                            isGraceExiting={isGraceExiting}
                            desktopSafeMode={isDesktopSafeMode}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}

                {currentIsLoadingMore && (
                  <div className="flex items-center justify-center py-6 gap-2.5">
                    <LoaderCircle className="size-4 animate-spin text-accent-text" />
                    <span className="text-label-sm text-secondary">
                      {t('discoveryView.loading-more')}
                    </span>
                  </div>
                )}

                {currentLoadMoreError && (
                  <InlineErrorState
                    variant="compact"
                    message={currentLoadMoreError}
                    retryLabel={t('discoveryView.retry')}
                    retrying={currentIsLoadingMore}
                    onRetry={() => {
                      const nextPage = discoveryNextPage[selectedDiscoveryChannel];
                      if (nextPage) {
                        refreshChannel(selectedDiscoveryChannel, nextPage, true);
                      }
                    }}
                  />
                )}

                {/* Load More Button */}
                {!currentIsLoading && !currentIsLoadingMore && allRepos.length > 0 && (
                  <LoadMoreButton
                    onLoadMore={handleLoadMore}
                    isLoading={false}
                    hasMore={discoveryHasMore[selectedDiscoveryChannel] ?? false}
                  />
                )}
              </>
            )}
          </div>

          {/* 滚动到底部按钮 */}
          <ScrollToBottom scrollContainerRef={scrollContainerRef} />

          {/* X 推文频道关注列表设置 */}
          <XTweetSettingsModal
            isOpen={tweetSettingsOpen}
            onClose={() => setTweetSettingsOpen(false)}
          />

          {/* Telegram 频道关注列表设置 */}
          <TelegramSettingsModal
            isOpen={telegramSettingsOpen}
            onClose={() => setTelegramSettingsOpen(false)}
          />
        </div>
      </div>
    </div>
  );
});

DiscoveryView.displayName = 'DiscoveryView';
