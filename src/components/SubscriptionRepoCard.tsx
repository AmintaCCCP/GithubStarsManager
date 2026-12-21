import { getIntlLocale } from '../i18n/format';
import { useT } from "../i18n/useT";
import React, { useState, useMemo, useCallback } from 'react';
import { Star, StarOff, ExternalLink, Bot, GitFork, Sparkles, BookOpen, TriangleAlert, FileText, Calendar } from 'lucide-react';
import { getPlatformIcon as getSharedPlatformIcon } from './platformMeta';
import type { DiscoveryRepo } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useDiscoveryRepoActions } from '../features/discovery/hooks/useDiscoveryRepoActions';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useTranslatedDescription } from '../hooks/useTranslatedDescription';
import { isArchivedRepository } from '../utils/repositoryHealth';
import { ReadmeModal } from './ReadmeModal';
import { WeeklyIssueModal } from './WeeklyIssueModal';
import { XTweetModal } from './XTweetModal';
import { TelegramMessageModal } from './TelegramMessageModal';
import { Modal } from './Modal';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Button } from './ui/button';
import { Avatar } from './ui/avatar';

interface SubscriptionRepoCardProps {
  repo: DiscoveryRepo;
  onStar?: (repo: DiscoveryRepo) => void;
  onAnalyze?: (repo: DiscoveryRepo) => void;
  desktopSafeMode?: boolean;
}

export const SubscriptionRepoCard: React.FC<SubscriptionRepoCardProps> = React.memo(({ repo, onStar, onAnalyze, desktopSafeMode = false }) => {
  const language = useAppStore(state => state.language);
  const githubToken = useAppStore(state => state.githubToken);

  const t = useT('releases');

  // 「自动翻译仓库描述」：发现页卡片原始描述与 AI 总结同时展示，有描述即翻译；
  // 翻译中/失败/同语言时回退原文。
  const translatedDescription = useTranslatedDescription(repo.description);
  const displayDescription = translatedDescription ?? repo.description ?? null;

  const {
    analyze,
    star,
    executeUnstar,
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
  // 取消Star确认对话框状态（确认 UI 留 View；动作本体在 useDiscoveryRepoActions）
  const [unstarConfirmOpen, setUnstarConfirmOpen] = useState(false);
  // 周刊频道："查看原贴"弹窗
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  // X 推文频道："查看原贴"弹窗
  const [tweetModalOpen, setTweetModalOpen] = useState(false);
  // Telegram 频道："查看消息原文"弹窗
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);

  const formatNumber = (num: number) => {
    if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
    return num.toString();
  };

  const languageColors = useMemo(() => ({
    JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5',
    Java: '#b07219', 'C++': '#f34b7d', C: '#555555', 'C#': '#239120',
    Go: '#00ADD8', Rust: '#dea584', PHP: '#4F5D95', Ruby: '#701516',
    Swift: '#fa7343', Kotlin: '#A97BFF', Dart: '#00B4AB',
    Shell: '#89e051', HTML: '#e34c26', CSS: '#1572B6',
  }), []);

  const getLanguageColor = (lang: string | null) => {
    return languageColors[lang as keyof typeof languageColors] || '#6b7280';
  };

  const rankBadgeClass = useMemo(() => {
    return 'bg-fill-hover text-secondary';
  }, []);

  // 平台图标统一由 platformMeta 模块提供
  const getPlatformIcon = (platform: string) => {
    const Icon = getSharedPlatformIcon(platform);
    return <Icon className="size-3" />;
  };

  // 执行取消Star操作：确认 UI（自定义 Modal）留 View，动作本体在 hook。
  const confirmUnstar = () => {
    setUnstarConfirmOpen(false);
    void executeUnstar();
  };

  // 处理添加/取消Star：已 Star 时打开自定义确认 Modal，否则执行添加
  const handleStar = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!githubToken || isStarring || isArchived) return;
    if (isStarred) {
      setUnstarConfirmOpen(true);
      return;
    }
    void star(onStar);
  };

  // 处理在ZRead打开
  const handleOpenInZRead = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    const zreadUrl = `https://zread.ai/${repo.full_name}`;
    window.open(zreadUrl, '_blank');
  }, [repo.full_name]);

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
  const isWeeklyCollected = weeklyIssueLabels.some(label => label.toLowerCase() === 'weekly');
  const weeklyIssueNumberLabel = weeklyIssueLabels.find(label => /^issue-\d+$/i.test(label));
  const weeklyIssueNumber = weeklyIssueNumberLabel ? Number(weeklyIssueNumberLabel.replace(/^\D+/i, '')) : null;
  const weeklySubmittedDate = repo.weeklyIssue?.createdAt && Number.isFinite(Date.parse(repo.weeklyIssue.createdAt))
    ? new Date(repo.weeklyIssue.createdAt).toLocaleDateString(getIntlLocale(language))
    : '';
  const tweetDate = repo.xTweet?.createdAt && Number.isFinite(Date.parse(repo.xTweet.createdAt))
    ? new Date(repo.xTweet.createdAt).toLocaleDateString(getIntlLocale(language))
    : '';

  const cardTitle = repo.full_name || `${repo.owner?.login || ''}/${repo.name || ''}`;
  const isMetadataUnhydrated = repo.metadataHydrated === false;
  const showStatsRow = !isMetadataUnhydrated || Boolean(repo.language || weeklySubmittedDate || tweetDate);

  return (
    <>
    <div
      onClick={handleCardClick}
      className="app-list-row app-discovery-card ui-card transition-[color,background-color,border-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant cursor-pointer"
      style={{ userSelect: 'none' }}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onSelect={(e) => e.preventDefault()}
    >
      <div className="flex items-start gap-3">
        {/* Rank badge */}
        <div className={`app-discovery-rank shrink-0 rounded-full flex items-center justify-center font-semibold tabular-nums ${rankBadgeClass}`}>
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
              <span className="font-semibold text-label-lg text-foreground truncate">
                {cardTitle}
              </span>
            </div>

            {/* Action buttons */}
            <div className="app-row-actions flex items-center shrink-0">
              {/* AI Analyze button */}
              {(() => {
                const analyzeLabel = isAnalyzed || isFailed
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
                <TooltipContent side="top">{t('subscriptionRepoCard.open-in-zread')}</TooltipContent>
              </Tooltip>

              {/* 周刊/推文/频道消息：查看原贴按钮 */}
              {(repo.weeklyIssue || repo.xTweet || repo.telegram) && (
                repo.telegram ? (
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
                    <TooltipContent side="top">{t('subscriptionRepoCard.view-original-channel-message')}</TooltipContent>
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
                    <TooltipContent side="top">{t('subscriptionRepoCard.view-original-post')}</TooltipContent>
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
                    <TooltipContent side="top">{t('subscriptionRepoCard.view-original-post')}</TooltipContent>
                  </Tooltip>
                )
              )}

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
                <TooltipContent side="top">{t('subscriptionRepoCard.open-on-github')}</TooltipContent>
              </Tooltip>

              {/* Star button */}
              {(() => {
                const starLabel = isArchived
                  ? t('subscriptionRepoCard.archived-star-disabled-hint')
                  : (isStarred ? t('subscriptionRepoCard.unstar') : t('subscriptionRepoCard.add-star'));
                return (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={handleStar}
                          disabled={!githubToken || isStarring || isArchived}
                          className={`app-row-action ${
                            isStarred
                              ? 'text-accent-text'
                              : ''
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
                    <TooltipContent side="top">{starLabel}</TooltipContent>
                  </Tooltip>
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
                      className="relative mb-2.5 block w-full cursor-text text-left"
                    >
                      <span className="block text-label text-secondary line-clamp-2 rounded-xs px-1 -mx-1 hover:bg-fill-hover transition-[background-color] duration-micro ease-out-subtle hover:duration-instant">
                        {displayDescription}
                      </span>
                    </button>
                  </PopoverTrigger>
                </TooltipTrigger>
                <TooltipContent side="top" align="start" className="max-w-lg whitespace-pre-wrap break-words">
                  {displayDescription}
                </TooltipContent>
              </Tooltip>
              <PopoverContent side="top" align="start" className="max-w-lg whitespace-pre-wrap break-words" onClick={(event) => event.stopPropagation()}>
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
                      className="relative mb-2.5 flex w-full cursor-text items-start gap-1.5 text-left"
                    >
                      <Bot className="mt-0.5 size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                      <span className="block text-label text-secondary line-clamp-2 rounded-xs px-1 -mx-1 hover:bg-fill-hover transition-[background-color] duration-micro ease-out-subtle hover:duration-instant">
                        {repo.ai_summary}
                      </span>
                    </button>
                  </PopoverTrigger>
                </TooltipTrigger>
                <TooltipContent side="top" align="start" className="max-w-lg whitespace-pre-wrap break-words">
                  {repo.ai_summary}
                </TooltipContent>
              </Tooltip>
              <PopoverContent side="top" align="start" className="max-w-lg whitespace-pre-wrap break-words" onClick={(event) => event.stopPropagation()}>
                {repo.ai_summary}
              </PopoverContent>
            </Popover>
          )}

          {/* Tags */}
          {((repo.ai_tags && repo.ai_tags.length > 0) || (repo.topics && repo.topics.length > 0) || repo.weeklyIssue || repo.xTweet || repo.telegram) && (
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
                      {t('subscriptionRepoCard.issue-weeklyissuenumber', { weeklyIssueNumber: weeklyIssueNumber })}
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
              <div className="flex items-center gap-1.5">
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

    {/* Unstar Confirm Modal */}
    <Modal
      isOpen={unstarConfirmOpen}
      onClose={() => {
        setUnstarConfirmOpen(false);
      }}
      title={t('subscriptionRepoCard.confirm-unstar')}
      maxWidth="max-w-sm"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warning" />
          <p className="text-label text-secondary">
            {t('subscriptionRepoCard.are-you-sure-you-want-to-unstar-v1-this-will-rem', { v1: repo.full_name })}
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t border-subtle pt-3">
          <Button
            onClick={() => {
              setUnstarConfirmOpen(false);
            }}
            variant="ghost"
          >
            {t('subscriptionRepoCard.cancel')}
          </Button>
          <Button
            type="button"
            variant="danger-solid"
            onClick={confirmUnstar}
          >
            {t('subscriptionRepoCard.confirm-unstar-2')}
          </Button>
        </div>
      </div>
    </Modal>

    {/* README Modal */}
      <ReadmeModal
        isOpen={readmeModalOpen}
        onClose={() => setReadmeModalOpen(false)}
        repository={repo} />

    {/* 周刊原贴 Modal */}
      {repo.weeklyIssue && (
        <WeeklyIssueModal
          isOpen={issueModalOpen}
          onClose={() => setIssueModalOpen(false)}
          issue={repo.weeklyIssue} />
      )}

    {/* X 推文原贴 Modal */}
      {repo.xTweet && (
        <XTweetModal
          isOpen={tweetModalOpen}
          onClose={() => setTweetModalOpen(false)}
          tweet={repo.xTweet} />
      )}

    {/* Telegram 频道消息原文 Modal */}
      {repo.telegram && (
        <TelegramMessageModal
          isOpen={telegramModalOpen}
          onClose={() => setTelegramModalOpen(false)}
          message={repo.telegram} />
      )}
    </>
  );
});
SubscriptionRepoCard.displayName = 'SubscriptionRepoCard';
