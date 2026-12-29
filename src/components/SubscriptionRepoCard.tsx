import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  Star,
  StarOff,
  ExternalLink,
  Bot,
  GitFork,
  Sparkles,
  BookOpen,
  FileText,
  Calendar,
  Users,
  X,
} from 'lucide-react';
import { getPlatformIcon as getSharedPlatformIcon } from './platformMeta';
import type { DiscoveryRepo } from '../types';
import { useAppStore } from '../store/useAppStore';
import { getAllCategories } from '../store/helpers/categoryHelpers';
import { findIdentityMatch } from '../utils/repositoryIdentity';
import { formatNumber, getLanguageColor } from '../utils/repositoryDisplay';
import { useDiscoveryRepoActions } from '../features/discovery/hooks/useDiscoveryRepoActions';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useTranslatedDescription } from '../hooks/useTranslatedDescription';
import { isArchivedRepository } from '../utils/repositoryHealth';
import { ReadmeModal } from './ReadmeModal';
import { WeeklyIssueModal } from './WeeklyIssueModal';
import { XTweetModal } from './XTweetModal';
import { TelegramMessageModal } from './TelegramMessageModal';
import { useDialog } from '../hooks/useDialog';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { CardPrimaryTrigger } from './ui/card';
import { Avatar } from './ui/avatar';
import type { AppLanguage } from '../i18n/languages';

const NO_CATEGORY_VALUE = '__none__';

interface StarTriagePopoverBodyProps {
  repo: DiscoveryRepo;
  language: AppLanguage;
  onSave: (categoryId: string | undefined, tags: string[]) => Promise<void>;
  onOpenInRepositories: () => void;
  onClose: () => void;
  isAddingTagRef: React.RefObject<boolean>;
}

const StarTriagePopoverBody: React.FC<StarTriagePopoverBodyProps> = ({
  repo,
  language,
  onSave,
  onOpenInRepositories,
  onClose,
  isAddingTagRef,
}) => {
  const t = useT('discovery');
  const storeState =
    typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
  const matchedLocalRepo = storeState?.repositories
    ? findIdentityMatch(repo, storeState.repositories)
    : undefined;

  const categories = useMemo(
    () =>
      getAllCategories(
        storeState?.customCategories ?? [],
        language,
        storeState?.hiddenDefaultCategoryIds ?? [],
        storeState?.defaultCategoryOverrides ?? {},
      ).filter((cat) => cat.id !== 'all' && cat.id !== 'uncategorized'),
    [
      language,
      storeState?.customCategories,
      storeState?.defaultCategoryOverrides,
      storeState?.hiddenDefaultCategoryIds,
    ],
  );

  const [selectedCategory, setSelectedCategory] = useState<string>(
    matchedLocalRepo?.custom_category ?? '',
  );
  const [tags, setTags] = useState<string[]>(() => {
    const initial = matchedLocalRepo?.custom_tags?.length
      ? matchedLocalRepo.custom_tags
      : repo.ai_tags?.length
        ? repo.ai_tags.slice(0, 3)
        : (repo.topics?.slice(0, 3) ?? []);
    return Array.from(new Set(initial.map((tag) => tag.trim()).filter(Boolean)));
  });
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [tagDraft, setTagDraft] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    isAddingTagRef.current = isAddingTag;
    return () => {
      isAddingTagRef.current = false;
    };
  }, [isAddingTag, isAddingTagRef]);

  const commitTagDraft = () => {
    const next = tagDraft.trim();
    if (next && !tags.some((existing) => existing.toLowerCase() === next.toLowerCase())) {
      setTags((prev) => [...prev, next]);
    }
    setTagDraft('');
    setIsAddingTag(false);
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const pendingTag = tagDraft.trim();
      const finalTags =
        pendingTag && !tags.some((existing) => existing.toLowerCase() === pendingTag.toLowerCase())
          ? [...tags, pendingTag]
          : tags;
      await onSave(selectedCategory || undefined, finalTags);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenInRepos = () => {
    onClose();
    onOpenInRepositories();
  };

  return (
    <div className="flex flex-col gap-3" onClick={(event) => event.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-label-lg font-semibold text-foreground">{t('starTriage.title')}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t('starTriage.close')}
          className="size-6 text-tertiary hover:text-foreground"
        >
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-label-sm font-medium text-secondary">
          {t('starTriage.category')}
        </label>
        <Select
          value={selectedCategory || NO_CATEGORY_VALUE}
          onValueChange={(value) => setSelectedCategory(value === NO_CATEGORY_VALUE ? '' : value)}
        >
          <SelectTrigger
            aria-label={t('starTriage.category')}
            className="h-control w-full px-2.5 text-label"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_CATEGORY_VALUE}>{t('starTriage.uncategorized')}</SelectItem>
            {categories.map((category) => (
              <SelectItem key={category.id} value={category.id}>
                {category.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-label-sm font-medium text-secondary">{t('starTriage.tags')}</label>
        <div className="flex flex-wrap items-center gap-1.5">
          {tags.map((tag) => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-xs bg-fill-hover px-2 py-0.5 text-label-sm font-medium text-foreground"
            >
              <span>{tag}</span>
              <button
                type="button"
                aria-label={t('starTriage.remove-tag', { tag })}
                onClick={() => setTags((prev) => prev.filter((item) => item !== tag))}
                className="text-tertiary hover:text-foreground leading-none"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {isAddingTag ? (
            <Input
              ref={tagInputRef}
              type="text"
              autoFocus
              value={tagDraft}
              onChange={(event) => setTagDraft(event.target.value)}
              onBlur={commitTagDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  commitTagDraft();
                } else if (event.key === 'Escape') {
                  event.stopPropagation();
                  setTagDraft('');
                  setIsAddingTag(false);
                }
              }}
              placeholder={t('starTriage.tag-placeholder')}
              aria-label={t('starTriage.tag-placeholder')}
              className="h-6 w-28 px-2 text-label-sm"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsAddingTag(true)}
              className="inline-flex items-center gap-1 rounded-xs border border-dashed border-default px-2 py-0.5 text-label-sm font-medium text-secondary hover:border-strong hover:text-foreground transition-colors"
            >
              <span>{t('starTriage.add-tag')}</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-subtle pt-2.5">
        <button
          type="button"
          onClick={handleOpenInRepos}
          className="text-label-sm font-medium text-accent-text hover:underline"
        >
          {t('starTriage.open-in-repositories')}
        </button>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={isSaving}
          onClick={() => {
            void handleSave();
          }}
        >
          {t('starTriage.save')}
        </Button>
      </div>
    </div>
  );
};

interface SubscriptionRepoCardProps {
  repo: DiscoveryRepo;
  onStar?: (repo: DiscoveryRepo) => void;
  onAnalyze?: (repo: DiscoveryRepo) => void;
  onStarStart?: (repo: DiscoveryRepo) => void;
  onStarFailed?: (repo: DiscoveryRepo) => void;
  onTriageEnd?: (repo: DiscoveryRepo) => void;
  onUnstarConfirmed?: (repo: DiscoveryRepo) => void;
  isGraceRetained?: boolean;
  isGraceExiting?: boolean;
  desktopSafeMode?: boolean;
}

export const SubscriptionRepoCard: React.FC<SubscriptionRepoCardProps> = React.memo(
  ({
    repo,
    onStar,
    onAnalyze,
    onStarStart,
    onStarFailed,
    onTriageEnd,
    onUnstarConfirmed,
    isGraceRetained = false,
    isGraceExiting = false,
    desktopSafeMode = false,
  }) => {
    const language = useAppStore((state) => state.language);
    const githubToken = useAppStore((state) => state.githubToken);

    const tDiscovery = useT('discovery');
    const t = useT('releases');
    const { confirm } = useDialog();
    const isViewActive = useKeepAliveViewActive();
    const isViewActiveRef = useRef(isViewActive);
    isViewActiveRef.current = isViewActive;
    const mountedRef = useRef(true);
    const isAddingTagRef = useRef(false);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
      };
    }, []);

    // 「自动翻译仓库描述」：发现页卡片原始描述与 AI 总结同时展示，有描述即翻译；
    // 翻译中/失败/同语言时回退原文。
    const translatedDescription = useTranslatedDescription(repo.description);
    const displayDescription = translatedDescription ?? repo.description ?? null;

    const {
      analyze,
      star,
      executeUnstar,
      saveTriage,
      openInRepositories,
      isAnalyzing,
      isStarring,
      isStarred,
      isArchived: isArchivedFromActions,
      aiConfigStatus: hookAIConfigStatus,
    } = useDiscoveryRepoActions({ repo });
    const fallbackAIConfigStatus = useAIConfigStatus();
    const aiConfigStatus = hookAIConfigStatus ?? fallbackAIConfigStatus;
    const isArchived = isArchivedFromActions ?? isArchivedRepository(repo) === true;

    const [readmeModalOpen, setReadmeModalOpen] = useState(false);
    const [triageOpen, setTriageOpen] = useState(false);
    const triageOpenRef = useRef(false);

    const openTriage = useCallback(() => {
      triageOpenRef.current = true;
      setTriageOpen(true);
    }, []);

    const closeTriage = useCallback(() => {
      const wasOpen = triageOpenRef.current;
      triageOpenRef.current = false;
      setTriageOpen(false);
      if (wasOpen) {
        onTriageEnd?.(repo);
      }
    }, [onTriageEnd, repo]);

    useEffect(() => {
      if (!isViewActive && triageOpenRef.current) {
        closeTriage();
      }
    }, [closeTriage, isViewActive]);
    // 周刊频道："查看原贴"弹窗
    const [issueModalOpen, setIssueModalOpen] = useState(false);
    // X 推文频道："查看原贴"弹窗
    const [tweetModalOpen, setTweetModalOpen] = useState(false);
    // Telegram 频道："查看消息原文"弹窗
    const [telegramModalOpen, setTelegramModalOpen] = useState(false);

    const rankBadgeClass = useMemo(() => {
      return 'bg-fill-hover text-secondary';
    }, []);

    // 平台图标统一由 platformMeta 模块提供
    const getPlatformIcon = (platform: string) => {
      const Icon = getSharedPlatformIcon(platform);
      return <Icon className="size-3" />;
    };

    // 处理添加/取消Star：已 Star 时通过共享 ConfirmDialog 确认，否则执行添加
    const handleStar = (e: React.MouseEvent) => {
      e.stopPropagation();
      if (!githubToken || isStarring || isArchived) return;
      if (isStarred) {
        void confirm(
          t('subscriptionRepoCard.confirm-unstar'),
          t('subscriptionRepoCard.are-you-sure-you-want-to-unstar-v1-this-will-rem', {
            v1: repo.full_name,
          }),
          {
            type: 'danger',
            confirmText: t('subscriptionRepoCard.unstar'),
            cancelText: t('subscriptionRepoCard.cancel'),
          },
        ).then((confirmed) => {
          if (confirmed) {
            onUnstarConfirmed?.(repo);
            void executeUnstar();
          }
        });
        return;
      }
      onStarStart?.(repo);
      void Promise.resolve(star(onStar))
        .then((starred) => {
          if (!starred) {
            onStarFailed?.(repo);
          } else if (mountedRef.current && isViewActiveRef.current) {
            openTriage();
          } else {
            // Star succeeded after leaving the view: release the grace-retained card.
            onTriageEnd?.(repo);
          }
        })
        .catch(() => {
          onStarFailed?.(repo);
        });
    };

    // 处理在ZRead打开
    const handleOpenInZRead = useCallback(
      (e: React.MouseEvent) => {
        e.stopPropagation();
        const zreadUrl = `https://zread.ai/${repo.full_name}`;
        window.open(zreadUrl, '_blank');
      },
      [repo.full_name],
    );

    // 处理单个项目AI分析（校验/中止/patch/toast 均在 hook）
    const handleAnalyze = (e: React.MouseEvent) => {
      e.stopPropagation();
      void analyze(onAnalyze);
    };

    // 判断是否已分析
    const isAnalyzed = !!repo.analyzed_at && !repo.analysis_failed;
    const isFailed = !!repo.analysis_failed;

    // 点击卡片打开 README
    const handleCardClick = useCallback(() => {
      setReadmeModalOpen(true);
    }, []);

    // 周刊频道：查看原贴（GitHub 渲染样式的投稿 issue）
    const handleOpenIssue = useCallback((e: React.MouseEvent) => {
      e.stopPropagation();
      setIssueModalOpen(true);
    }, []);

    // X 推文频道：查看原贴（抓取到的推文正文）
    const handleOpenTweet = useCallback((e: React.MouseEvent) => {
      e.stopPropagation();
      setTweetModalOpen(true);
    }, []);

    // Telegram 频道：查看消息原文（抓取到的频道消息正文）
    const handleOpenTelegramMessage = useCallback((e: React.MouseEvent) => {
      e.stopPropagation();
      setTelegramModalOpen(true);
    }, []);

    const weeklyIssueLabels = repo.weeklyIssue?.labels ?? [];
    const isWeeklyCollected = weeklyIssueLabels.some((label) => label.toLowerCase() === 'weekly');
    const weeklyIssueNumberLabel = weeklyIssueLabels.find((label) => /^issue-\d+$/i.test(label));
    const weeklyIssueNumber = weeklyIssueNumberLabel
      ? Number(weeklyIssueNumberLabel.replace(/^\D+/i, ''))
      : null;
    const weeklySubmittedDate =
      repo.weeklyIssue?.createdAt && Number.isFinite(Date.parse(repo.weeklyIssue.createdAt))
        ? new Date(repo.weeklyIssue.createdAt).toLocaleDateString(getIntlLocale(language))
        : '';
    const tweetDate =
      repo.xTweet?.createdAt && Number.isFinite(Date.parse(repo.xTweet.createdAt))
        ? new Date(repo.xTweet.createdAt).toLocaleDateString(getIntlLocale(language))
        : '';

    const cardTitle = repo.full_name || `${repo.owner?.login || ''}/${repo.name || ''}`;
    const isMetadataUnhydrated = repo.metadataHydrated === false;
    const showStatsRow =
      !isMetadataUnhydrated || Boolean(repo.language || weeklySubmittedDate || tweetDate);

    return (
      <>
        <div
          data-grace-retained={isGraceRetained ? 'true' : undefined}
          data-grace-exiting={isGraceExiting ? 'true' : undefined}
          className={`app-list-row app-discovery-card ui-card relative transition-[color,background-color,border-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant ${
            isGraceRetained ? 'border-accent-solid/40! ring-1 ring-accent-solid/20' : ''
          } ${isGraceExiting ? 'discovery-card-grace-exiting' : ''}`}
          style={{ userSelect: 'none' }}
          onCopy={(e) => e.preventDefault()}
          onCut={(e) => e.preventDefault()}
          onSelect={(e) => e.preventDefault()}
        >
          <div className="flex items-start gap-3">
            {/* Rank badge */}
            <div
              className={`app-discovery-rank shrink-0 rounded-full flex items-center justify-center font-semibold tabular-nums ${rankBadgeClass}`}
            >
              {repo.rank}
            </div>

            {/* Main content */}
            <div className="flex-1 min-w-0">
              {/* Header */}
              <div className="flex items-start justify-between gap-3 mb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  {!desktopSafeMode && (
                    <Avatar
                      src={repo.owner?.avatar_url}
                      alt={repo.owner?.login || ''}
                      fallbackName={repo.owner?.login || repo.full_name}
                      fallbackTestId="owner-avatar-monogram"
                      className="size-5 rounded-sm"
                    />
                  )}
                  <CardPrimaryTrigger
                    onClick={handleCardClick}
                    className="font-semibold text-label-lg text-foreground truncate"
                  >
                    <span className="truncate">{cardTitle}</span>
                  </CardPrimaryTrigger>
                  {repo.followingRadar && repo.followingRadar.resonanceCount > 0 && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span
                          data-testid="following-radar-resonance-badge"
                          className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-md bg-accent-tint px-2 text-caption font-medium text-accent-text"
                        >
                          <Users className="size-3" aria-hidden="true" />
                          <span>
                            {tDiscovery('followingRadar.stargazers-badge', {
                              count: repo.followingRadar.resonanceCount,
                            })}
                          </span>
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="max-w-xs">
                        {tDiscovery('followingRadar.stargazers-tooltip', {
                          users: repo.followingRadar.stargazers
                            .slice(0, 6)
                            .map((u) => `@${u.login}`)
                            .join(', '),
                        })}
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {isGraceRetained && !isGraceExiting && (
                    <span className="shrink-0 rounded-full border border-(--accent-tint-strong) bg-accent-tint px-2 py-0.5 text-caption font-medium text-accent-text">
                      {tDiscovery('discoveryView.grace-retained-badge')}
                    </span>
                  )}
                </div>

                {/* Action buttons */}
                <div className="app-row-actions relative z-10 flex items-center shrink-0">
                  {/* AI Analyze button */}
                  {(() => {
                    const analyzeLabel =
                      isAnalyzed || isFailed
                        ? t('subscriptionRepoCard.re-analyze')
                        : t('subscriptionRepoCard.ai-analyze');
                    if (!aiConfigStatus.isConfigured) {
                      return (
                        <AISetupPopover reason={aiConfigStatus.reason} stopPropagation>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={(e) => e.stopPropagation()}
                            disabled={!githubToken}
                            className="app-row-action relative"
                            aria-label={analyzeLabel}
                            title={analyzeLabel}
                          >
                            <Bot className="size-3.5" />
                            <AISetupIndicatorDot className="absolute right-1 top-1" />
                          </Button>
                        </AISetupPopover>
                      );
                    }
                    return (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex shrink-0">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={handleAnalyze}
                              disabled={!githubToken || isAnalyzing}
                              className="app-row-action"
                              aria-label={analyzeLabel}
                            >
                              {isAnalyzing ? (
                                <div className="size-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                              ) : isAnalyzed ? (
                                <Sparkles className="size-3.5" />
                              ) : (
                                <Bot className="size-3.5" />
                              )}
                            </Button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="top">{analyzeLabel}</TooltipContent>
                      </Tooltip>
                    );
                  })()}

                  {/* ZRead button - hidden on small screens */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleOpenInZRead}
                        className="app-row-action hidden! sm:inline-flex!"
                        aria-label={t('subscriptionRepoCard.open-in-zread')}
                      >
                        <BookOpen className="size-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {t('subscriptionRepoCard.open-in-zread')}
                    </TooltipContent>
                  </Tooltip>

                  {/* 周刊/推文/频道消息：查看原贴按钮 */}
                  {(repo.weeklyIssue || repo.xTweet || repo.telegram) &&
                    (repo.telegram ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={handleOpenTelegramMessage}
                            className="app-row-action"
                            aria-label={t('subscriptionRepoCard.view-original-channel-message')}
                          >
                            <FileText className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">
                          {t('subscriptionRepoCard.view-original-channel-message')}
                        </TooltipContent>
                      </Tooltip>
                    ) : repo.xTweet ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={handleOpenTweet}
                            className="app-row-action"
                            aria-label={t('subscriptionRepoCard.view-original-post')}
                          >
                            <FileText className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">
                          {t('subscriptionRepoCard.view-original-post')}
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={handleOpenIssue}
                            className="app-row-action"
                            aria-label={t('subscriptionRepoCard.view-original-post')}
                          >
                            <FileText className="size-3.5" />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top">
                          {t('subscriptionRepoCard.view-original-post')}
                        </TooltipContent>
                      </Tooltip>
                    ))}

                  {/* GitHub button - hidden on small screens */}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <a
                        href={repo.html_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => event.stopPropagation()}
                        className="app-row-action hidden! sm:inline-flex!"
                        aria-label={t('subscriptionRepoCard.open-on-github')}
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {t('subscriptionRepoCard.open-on-github')}
                    </TooltipContent>
                  </Tooltip>

                  {/* Star button + non-blocking post-star triage popover */}
                  {(() => {
                    const starLabel = isArchived
                      ? t('subscriptionRepoCard.archived-star-disabled-hint')
                      : isStarred
                        ? t('subscriptionRepoCard.unstar')
                        : t('subscriptionRepoCard.add-star');
                    return (
                      <Popover
                        open={triageOpen && isViewActive}
                        onOpenChange={(nextOpen) => {
                          if (!isViewActive || !nextOpen) {
                            closeTriage();
                          } else {
                            openTriage();
                          }
                        }}
                      >
                        <Tooltip>
                          <PopoverAnchor asChild>
                            <TooltipTrigger asChild>
                              <span className="inline-flex shrink-0">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={handleStar}
                                  disabled={!githubToken || isStarring || isArchived}
                                  className={`app-row-action ${
                                    isStarred ? 'text-accent-text' : ''
                                  }`}
                                  aria-label={starLabel}
                                >
                                  {isStarring ? (
                                    <div className="size-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                                  ) : isStarred ? (
                                    <StarOff className="size-3.5" />
                                  ) : (
                                    <Star className="size-3.5" />
                                  )}
                                </Button>
                              </span>
                            </TooltipTrigger>
                          </PopoverAnchor>
                          <TooltipContent side="top">{starLabel}</TooltipContent>
                        </Tooltip>
                        {triageOpen && isViewActive && (
                          <PopoverContent
                            side="bottom"
                            align="end"
                            className="w-72 p-3.5"
                            onEscapeKeyDown={(event) => {
                              if (isAddingTagRef.current) {
                                event.preventDefault();
                                return;
                              }
                              closeTriage();
                            }}
                            onPointerDownOutside={() => closeTriage()}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <StarTriagePopoverBody
                              repo={repo}
                              language={language}
                              onSave={(categoryId, tags) =>
                                saveTriage ? saveTriage(categoryId, tags) : Promise.resolve()
                              }
                              onOpenInRepositories={() => openInRepositories?.()}
                              onClose={closeTriage}
                              isAddingTagRef={isAddingTagRef}
                            />
                          </PopoverContent>
                        )}
                      </Popover>
                    );
                  })()}
                </div>
              </div>

              {/* Description */}
              {repo.description ? (
                <Popover>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          onClick={(event) => event.stopPropagation()}
                          className="relative z-10 mb-2.5 block w-full cursor-text text-left"
                        >
                          <span className="block text-label text-secondary line-clamp-2 rounded-xs px-1 -mx-1 hover:bg-fill-hover transition-[background-color] duration-micro ease-out-subtle hover:duration-instant">
                            {displayDescription}
                          </span>
                        </button>
                      </PopoverTrigger>
                    </TooltipTrigger>
                    <TooltipContent
                      side="top"
                      align="start"
                      className="max-w-lg whitespace-pre-wrap wrap-break-word"
                    >
                      {displayDescription}
                    </TooltipContent>
                  </Tooltip>
                  <PopoverContent
                    side="top"
                    align="start"
                    className="max-w-lg whitespace-pre-wrap wrap-break-word"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {displayDescription}
                  </PopoverContent>
                </Popover>
              ) : (
                <p className="mb-2.5 text-label text-tertiary">
                  {isMetadataUnhydrated
                    ? t('subscriptionRepoCard.metadata-unavailable')
                    : t('subscriptionRepoCard.no-description')}
                </p>
              )}

              {/* AI Summary */}
              {repo.ai_summary && (
                <Popover>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          onClick={(event) => event.stopPropagation()}
                          className="relative z-10 mb-2.5 flex w-full cursor-text items-start gap-1.5 text-left"
                        >
                          <Bot
                            className="mt-0.5 size-3.5 shrink-0 text-tertiary"
                            aria-hidden="true"
                          />
                          <span className="block text-label text-secondary line-clamp-2 rounded-xs px-1 -mx-1 hover:bg-fill-hover transition-[background-color] duration-micro ease-out-subtle hover:duration-instant">
                            {repo.ai_summary}
                          </span>
                        </button>
                      </PopoverTrigger>
                    </TooltipTrigger>
                    <TooltipContent
                      side="top"
                      align="start"
                      className="max-w-lg whitespace-pre-wrap wrap-break-word"
                    >
                      {repo.ai_summary}
                    </TooltipContent>
                  </Tooltip>
                  <PopoverContent
                    side="top"
                    align="start"
                    className="max-w-lg whitespace-pre-wrap wrap-break-word"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {repo.ai_summary}
                  </PopoverContent>
                </Popover>
              )}

              {/* Tags */}
              {((repo.ai_tags && repo.ai_tags.length > 0) ||
                (repo.topics && repo.topics.length > 0) ||
                repo.weeklyIssue ||
                repo.xTweet ||
                repo.telegram) && (
                <div className="flex flex-wrap gap-1.5 mb-2.5">
                  {repo.telegram && (
                    <span className="rounded-xs bg-accent-tint px-1.5 py-0.5 text-caption font-medium text-accent-text">
                      @{repo.telegram.channel}
                    </span>
                  )}
                  {repo.xTweet && (
                    <span className="rounded-xs bg-accent-tint px-1.5 py-0.5 text-caption font-medium text-accent-text">
                      @{repo.xTweet.handle}
                    </span>
                  )}
                  {repo.weeklyIssue && (
                    <>
                      {isWeeklyCollected && (
                        <span className="rounded-xs bg-accent-tint px-1.5 py-0.5 text-caption font-medium text-accent-text">
                          {t('subscriptionRepoCard.in-weekly')}
                        </span>
                      )}
                      {weeklyIssueNumber != null && (
                        <span className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption font-medium text-secondary tabular-nums">
                          {t('subscriptionRepoCard.issue-weeklyissuenumber', {
                            weeklyIssueNumber: weeklyIssueNumber,
                          })}
                        </span>
                      )}
                    </>
                  )}
                  {(repo.ai_tags || repo.topics || []).slice(0, 5).map((tag) => (
                    <span
                      key={tag}
                      className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption font-medium text-secondary"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              {/* Platform icons */}
              {repo.ai_platforms && repo.ai_platforms.length > 0 && (
                <div className="flex items-center gap-2 mb-2.5">
                  <span className="text-label-sm text-tertiary">
                    {t('subscriptionRepoCard.platforms')}
                  </span>
                  <div className="relative z-10 flex items-center gap-1.5">
                    {repo.ai_platforms.slice(0, 5).map((platform) => (
                      <Tooltip key={platform}>
                        <TooltipTrigger asChild>
                          <span className="inline-flex text-secondary" aria-label={platform}>
                            {getPlatformIcon(platform)}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="top">{platform}</TooltipContent>
                      </Tooltip>
                    ))}
                  </div>
                </div>
              )}

              {/* Stats */}
              {showStatsRow && (
                <div className="flex items-center gap-3.5 text-label-sm text-tertiary tabular-nums">
                  {repo.language && (
                    <div className="flex items-center gap-1.5">
                      <div
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: getLanguageColor(repo.language) }}
                      />
                      <span className="truncate max-w-24">{repo.language}</span>
                    </div>
                  )}
                  {!isMetadataUnhydrated && (
                    <>
                      <div className="flex items-center gap-1">
                        <Star className="size-3.5" />
                        <span>{formatNumber(repo.stargazers_count)}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <GitFork className="size-3.5" />
                        <span>{formatNumber(repo.forks_count ?? repo.forks ?? 0)}</span>
                      </div>
                    </>
                  )}
                  {(weeklySubmittedDate || tweetDate) && (
                    <div className="flex items-center gap-1">
                      <Calendar className="size-3.5" />
                      <span>{weeklySubmittedDate || tweetDate}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* README Modal */}
        <ReadmeModal
          isOpen={readmeModalOpen}
          onClose={() => setReadmeModalOpen(false)}
          repository={repo}
        />

        {/* 周刊原贴 Modal */}
        {repo.weeklyIssue && (
          <WeeklyIssueModal
            isOpen={issueModalOpen}
            onClose={() => setIssueModalOpen(false)}
            issue={repo.weeklyIssue}
          />
        )}

        {/* X 推文原贴 Modal */}
        {repo.xTweet && (
          <XTweetModal
            isOpen={tweetModalOpen}
            onClose={() => setTweetModalOpen(false)}
            tweet={repo.xTweet}
          />
        )}

        {/* Telegram 频道消息原文 Modal */}
        {repo.telegram && (
          <TelegramMessageModal
            isOpen={telegramModalOpen}
            onClose={() => setTelegramModalOpen(false)}
            message={repo.telegram}
          />
        )}
      </>
    );
  },
);
SubscriptionRepoCard.displayName = 'SubscriptionRepoCard';
