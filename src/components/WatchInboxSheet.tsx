import React, { useEffect, useMemo, useRef } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  CircleDot,
  ExternalLink,
  GitPullRequest,
  Inbox,
  KeyRound,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  Tag,
  X,
} from 'lucide-react';
import type { GitHubNotificationThread } from '../types';
import type { AppLanguage } from '../i18n/languages';
import { formatDate, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { LiveStatusRegion } from './ui/live-status-region';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { CLASSIC_TOKEN_URL } from './GitHubTokenPermissions';
import {
  filterNotifications,
  groupNotificationsByRepo,
  listNotificationRepos,
  type WatchInboxReasonFilter,
} from '../features/notifications/application/watchInboxFilters';
import {
  getNotificationOpenUrl,
  useWatchInbox,
} from '../features/notifications/hooks/useWatchInbox';

const ALL_REPOS_VALUE = '__all__';

const REASON_FILTERS: Array<{
  id: WatchInboxReasonFilter;
  labelKey: string;
}> = [
  { id: 'all', labelKey: 'watchInbox.reason-all' },
  { id: 'mention', labelKey: 'watchInbox.reason-mention' },
  { id: 'review_requested', labelKey: 'watchInbox.reason-review-requested' },
  { id: 'assign', labelKey: 'watchInbox.reason-assign' },
  { id: 'security_alert', labelKey: 'watchInbox.reason-security-alert' },
  { id: 'subscribed', labelKey: 'watchInbox.reason-subscribed' },
];

function getReasonMeta(reason: string): { labelKey: string; pillClass: string } {
  switch (reason) {
    case 'review_requested':
      return {
        labelKey: 'watchInbox.reason-review-requested',
        pillClass: 'bg-accent-tint text-accent-text',
      };
    case 'mention':
    case 'team_mention':
      return {
        labelKey: 'watchInbox.reason-mention',
        pillClass: 'border border-subtle bg-sunken text-secondary',
      };
    case 'assign':
      return {
        labelKey: 'watchInbox.reason-assign',
        pillClass: 'border border-subtle bg-sunken text-secondary',
      };
    case 'security_alert':
    case 'security_advisory_credit':
      return {
        labelKey: 'watchInbox.reason-security-alert',
        pillClass: 'bg-destructive-tint text-destructive',
      };
    case 'subscribed':
      return {
        labelKey: 'watchInbox.reason-subscribed',
        pillClass: 'border border-subtle bg-sunken text-tertiary',
      };
    default:
      return {
        labelKey: 'watchInbox.reason-other',
        pillClass: 'border border-subtle bg-sunken text-tertiary',
      };
  }
}

function renderSubjectIcon(thread: GitHubNotificationThread): React.ReactNode {
  if (thread.reason === 'security_alert' || thread.reason === 'security_advisory_credit') {
    return <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />;
  }
  switch (thread.subject?.type) {
    case 'PullRequest':
      return (
        <GitPullRequest className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden="true" />
      );
    case 'Issue':
      return <CircleDot className="mt-0.5 size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'Release':
      return <Tag className="mt-0.5 size-4 shrink-0 text-secondary" aria-hidden="true" />;
    case 'Discussion':
      return <MessageSquare className="mt-0.5 size-4 shrink-0 text-secondary" aria-hidden="true" />;
    default:
      return <Bell className="mt-0.5 size-4 shrink-0 text-tertiary" aria-hidden="true" />;
  }
}

function formatRelativeTime(
  timestamp: string,
  language: AppLanguage,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const date = parseValidDate(timestamp);
  if (!date) return '';
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return t('watchInbox.just-now');
  if (diffMin < 60) return t('watchInbox.minutes-ago', { count: diffMin });
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return t('watchInbox.hours-ago', { count: diffHours });
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return t('watchInbox.days-ago', { count: diffDays });
  return formatDate(date, language);
}

export const WatchInboxSheet: React.FC = () => {
  const t = useT('common');
  const language = useAppStore((s) => s.language);
  const {
    isOpen,
    setOpen,
    threads,
    unreadCount,
    isLoading,
    isRefreshing,
    isMutating,
    permissionMissing,
    error,
    readFilter,
    reasonFilter,
    repoFilter,
    highlightedThreadId,
    setReadFilter,
    setReasonFilter,
    setRepoFilter,
    setHighlightedThreadId,
    clearError,
    refresh,
    markThreadRead,
    markThreadDone,
    markRepoGroupRead,
    markAllRead,
  } = useWatchInbox();

  const threadRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastScrolledThreadIdRef = useRef<string | null>(null);
  const unreadTabRef = useRef<HTMLButtonElement>(null);
  const allTabRef = useRef<HTMLButtonElement>(null);

  const repoOptions = useMemo(() => listNotificationRepos(threads), [threads]);

  const filteredThreads = useMemo(
    () =>
      filterNotifications(threads, {
        readFilter,
        reasonFilter,
        repoFilter,
      }),
    [threads, readFilter, reasonFilter, repoFilter],
  );

  const repoGroups = useMemo(() => groupNotificationsByRepo(filteredThreads), [filteredThreads]);

  useEffect(() => {
    if (!isOpen || !highlightedThreadId) {
      lastScrolledThreadIdRef.current = null;
      return;
    }
    if (lastScrolledThreadIdRef.current === highlightedThreadId) return;
    const node = threadRefs.current.get(highlightedThreadId);
    if (node && typeof node.scrollIntoView === 'function') {
      lastScrolledThreadIdRef.current = highlightedThreadId;
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isOpen, highlightedThreadId, repoGroups]);

  useEffect(() => {
    if (!isOpen || !highlightedThreadId) return undefined;
    const timer = setTimeout(() => {
      setHighlightedThreadId(null);
    }, 3500);
    return () => clearTimeout(timer);
  }, [isOpen, highlightedThreadId, setHighlightedThreadId]);

  const canonicalRepoFilter = useMemo(() => {
    if (!repoFilter) return null;
    return repoOptions.find((repo) => repo.toLowerCase() === repoFilter.toLowerCase()) ?? null;
  }, [repoFilter, repoOptions]);

  useEffect(() => {
    if (!repoFilter || isLoading) return;
    if (!canonicalRepoFilter) {
      setRepoFilter(null);
    }
  }, [repoFilter, canonicalRepoFilter, isLoading, setRepoFilter]);

  const selectRepoOptions = useMemo(() => {
    if (!repoFilter || canonicalRepoFilter !== null) return repoOptions;
    return [repoFilter, ...repoOptions];
  }, [repoFilter, repoOptions, canonicalRepoFilter]);

  const selectRepoValue = canonicalRepoFilter ?? repoFilter ?? ALL_REPOS_VALUE;

  const isFilteredEmpty =
    repoGroups.length === 0 && (reasonFilter !== 'all' || repoFilter !== null);

  const handleResetFilters = () => {
    setReasonFilter('all');
    setRepoFilter(null);
  };

  const handleOpenThread = (thread: GitHubNotificationThread) => {
    const url = getNotificationOpenUrl(thread);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const unreadAnnouncement = isOpen ? t('watchInbox.unread-count', { count: unreadCount }) : '';

  const assertiveAnnouncement = useMemo(() => {
    if (!isOpen) return '';
    if (permissionMissing) {
      return `${t('watchInbox.permission-missing-title')}. ${t('watchInbox.permission-missing-desc')}`;
    }
    if (error) {
      return threads.length > 0
        ? t('watchInbox.inline-error', { message: error })
        : `${t('watchInbox.load-failed')}: ${error}`;
    }
    return '';
  }, [isOpen, permissionMissing, error, threads.length, t]);

  const statusAnnouncement = useMemo(() => {
    if (!isOpen || permissionMissing || (error && threads.length === 0)) return '';
    if (isLoading && threads.length === 0) {
      return t('watchInbox.loading');
    }
    if (repoGroups.length === 0) {
      return isFilteredEmpty
        ? `${t('watchInbox.filtered-empty-title')}. ${t('watchInbox.filtered-empty-desc')}`
        : `${t('watchInbox.empty-title')}. ${t('watchInbox.empty-desc')}`;
    }
    return '';
  }, [
    isOpen,
    permissionMissing,
    error,
    threads.length,
    isLoading,
    repoGroups.length,
    isFilteredEmpty,
    t,
  ]);

  return (
    <Sheet open={isOpen} onOpenChange={setOpen}>
      <SheetContent
        side="right"
        closeClassName="top-2.5 right-3"
        className="w-[460px] max-w-[460px] gap-0 p-0"
        data-testid="watch-inbox-sheet"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const target = readFilter === 'all' ? allTabRef.current : unreadTabRef.current;
          target?.focus();
        }}
      >
        <LiveStatusRegion message={unreadAnnouncement} silentOnMount />
        <LiveStatusRegion message={statusAnnouncement} />
        <LiveStatusRegion message={assertiveAnnouncement} politeness="assertive" />
        {/* Header */}
        <SheetHeader className="flex-row items-center justify-between gap-2 border-b border-subtle px-4 py-3 pr-11">
          <div className="flex min-w-0 items-center gap-2">
            <SheetTitle className="truncate text-label-lg font-semibold text-foreground">
              {t('watchInbox.title')}
            </SheetTitle>
            <span
              data-testid="watch-inbox-unread-pill"
              className="inline-flex h-[22px] shrink-0 items-center rounded-md bg-accent-tint px-2 text-caption font-medium text-accent-text tabular-nums"
            >
              {t('watchInbox.unread-count', { count: unreadCount })}
            </span>
          </div>
          <SheetDescription className="sr-only">{t('watchInbox.description')}</SheetDescription>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void refresh()}
                  disabled={isLoading || isRefreshing}
                  aria-label={t('watchInbox.refresh')}
                  className="size-7 rounded-md text-secondary hover:bg-fill-hover hover:text-foreground"
                >
                  <RefreshCw
                    className={`size-3.5 ${isRefreshing || isLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('watchInbox.refresh')}</TooltipContent>
            </Tooltip>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void markAllRead()}
              disabled={unreadCount === 0 || isMutating || permissionMissing}
              className="h-7 px-2.5 text-caption font-medium"
              data-testid="watch-inbox-mark-all-read"
            >
              {t('watchInbox.mark-all-read')}
            </Button>
          </div>
        </SheetHeader>

        <Tabs
          value={readFilter}
          onValueChange={(value) => {
            if (value === 'unread' || value === 'all') {
              setReadFilter(value);
            }
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          {/* Filter bar */}
          <div className="shrink-0 space-y-2 border-b border-subtle bg-sunken/50 px-4 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <TabsList
                aria-label={t('watchInbox.read-filter-label')}
                className="h-auto gap-0 rounded-md border border-subtle bg-sunken p-0.5"
              >
                <TabsTrigger
                  ref={unreadTabRef}
                  value="unread"
                  className="h-auto rounded-sm px-2.5 py-0.5 text-caption font-medium data-[state=active]:bg-floating data-[state=active]:text-foreground data-[state=active]:shadow-elev-0"
                >
                  {t('watchInbox.tab-unread')}
                </TabsTrigger>
                <TabsTrigger
                  ref={allTabRef}
                  value="all"
                  className="h-auto rounded-sm px-2.5 py-0.5 text-caption font-medium data-[state=active]:bg-floating data-[state=active]:text-foreground data-[state=active]:shadow-elev-0"
                >
                  {t('watchInbox.tab-all')}
                </TabsTrigger>
              </TabsList>

              {repoOptions.length > 1 || repoFilter !== null ? (
                <Select
                  value={selectRepoValue}
                  onValueChange={(val) => setRepoFilter(val === ALL_REPOS_VALUE ? null : val)}
                >
                  <SelectTrigger
                    aria-label={t('watchInbox.filter-by-repo')}
                    className="h-7 w-44 px-2 text-caption"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_REPOS_VALUE}>{t('watchInbox.all-repos')}</SelectItem>
                    {selectRepoOptions.map((repoName) => (
                      <SelectItem key={repoName} value={repoName}>
                        {repoName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="text-caption text-tertiary">
                  {t('watchInbox.grouped-by-repo')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {REASON_FILTERS.map((reason) => {
                const active = reasonFilter === reason.id;
                return (
                  <button
                    key={reason.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setReasonFilter(reason.id)}
                    className={`h-[22px] rounded-md border px-2 text-caption font-medium transition-colors ${
                      active
                        ? 'border-accent-solid/35 bg-accent-tint text-accent-text'
                        : 'border-subtle bg-floating text-secondary hover:bg-fill-hover hover:text-foreground'
                    }`}
                  >
                    {t(reason.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Inline non-blocking error banner when list already has items */}
          {!permissionMissing && error && threads.length > 0 && (
            <div
              data-testid="watch-inbox-inline-error"
              className="mx-4 mt-3 flex shrink-0 items-center justify-between gap-2.5 rounded-lg border border-destructive/30 bg-destructive-tint px-3 py-2"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />
                <span className="break-words text-caption leading-snug text-destructive">
                  {t('watchInbox.inline-error', { message: error })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refresh()}
                  disabled={isLoading || isRefreshing}
                  className="h-6 border-destructive/30 bg-floating px-2 text-caption text-destructive hover:bg-destructive-tint"
                >
                  {t('watchInbox.retry')}
                </Button>
                <button
                  type="button"
                  onClick={() => clearError()}
                  aria-label={t('watchInbox.dismiss-error')}
                  title={t('watchInbox.dismiss-error')}
                  className="flex size-6 items-center justify-center rounded-md text-destructive hover:bg-destructive/10"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          {/* Body */}
          <TabsContent
            value={readFilter}
            className="mt-0 min-h-0 flex-1 overflow-y-auto focus-visible:ring-inset"
          >
            {permissionMissing ? (
              <div
                data-testid="watch-inbox-permission-guide"
                className="m-4 rounded-lg border border-warning/30 bg-warning-tint p-4 text-label-sm"
              >
                <div className="flex items-start gap-2.5">
                  <KeyRound className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <h3 className="font-semibold text-foreground">
                      {t('watchInbox.permission-missing-title')}
                    </h3>
                    <p className="leading-relaxed text-secondary">
                      {t('watchInbox.permission-missing-desc')}
                    </p>
                    <p className="text-caption leading-relaxed text-tertiary">
                      {t('watchInbox.permission-missing-radar-note')}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href={CLASSIC_TOKEN_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-7 items-center gap-1.5 rounded-md bg-accent-solid px-2.5 text-caption font-medium text-on-accent hover:opacity-90"
                      >
                        <span>{t('watchInbox.permission-missing-action')}</span>
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void refresh()}
                        className="h-7 px-2.5 text-caption"
                      >
                        {t('watchInbox.retry')}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            ) : error && threads.length === 0 ? (
              <div className="m-4 rounded-lg border border-destructive/30 bg-destructive-tint p-4 text-label-sm">
                <p className="font-medium text-destructive">{t('watchInbox.load-failed')}</p>
                <p className="mt-1 text-caption text-secondary">{error}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refresh()}
                  className="mt-3 h-7 px-2.5 text-caption"
                >
                  {t('watchInbox.retry')}
                </Button>
              </div>
            ) : isLoading && threads.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-secondary">
                <LoaderCircle className="size-5 animate-spin text-accent-text" aria-hidden="true" />
                <span className="text-label-sm">{t('watchInbox.loading')}</span>
              </div>
            ) : repoGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
                <Inbox className="size-9 stroke-[1.5] text-tertiary" aria-hidden="true" />
                <p className="text-label font-medium text-foreground">
                  {isFilteredEmpty
                    ? t('watchInbox.filtered-empty-title')
                    : t('watchInbox.empty-title')}
                </p>
                <p className="text-caption text-secondary">
                  {isFilteredEmpty
                    ? t('watchInbox.filtered-empty-desc')
                    : t('watchInbox.empty-desc')}
                </p>
                {isFilteredEmpty && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResetFilters}
                    data-testid="watch-inbox-reset-filters"
                    className="mt-2 h-7 px-3 text-caption"
                  >
                    {t('watchInbox.reset-filters')}
                  </Button>
                )}
              </div>
            ) : (
              <div className="divide-y divide-subtle">
                {repoGroups.map((group) => (
                  <section key={group.repoFullName} aria-label={group.repoFullName}>
                    <div className="flex items-center justify-between gap-2 border-b border-subtle bg-sunken/70 px-4 py-2">
                      <span className="min-w-0 truncate text-caption font-semibold text-foreground">
                        {group.repoFullName}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {group.unreadCount > 0 && (
                          <button
                            type="button"
                            onClick={() => void markRepoGroupRead(group.repoFullName)}
                            disabled={isMutating}
                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium text-secondary hover:bg-fill-hover hover:text-foreground disabled:opacity-50"
                            title={t('watchInbox.mark-group-read')}
                          >
                            <CheckCheck className="size-3" aria-hidden="true" />
                            <span>{t('watchInbox.mark-group-read')}</span>
                          </button>
                        )}
                        <span className="text-caption text-tertiary tabular-nums">
                          {group.threads.length}
                        </span>
                      </div>
                    </div>
                    <div className="divide-y divide-subtle">
                      {group.threads.map((thread) => {
                        const reasonMeta = getReasonMeta(thread.reason);
                        const isHighlighted = highlightedThreadId === thread.id;
                        return (
                          <div
                            key={thread.id}
                            ref={(el) => {
                              if (el) threadRefs.current.set(thread.id, el);
                              else threadRefs.current.delete(thread.id);
                            }}
                            data-thread-id={thread.id}
                            className={`group flex items-start gap-3 px-4 py-3 transition-colors ${
                              isHighlighted
                                ? 'bg-accent-tint/60 ring-1 ring-inset ring-accent-solid/40'
                                : thread.unread
                                  ? 'bg-floating hover:bg-sunken/60'
                                  : 'bg-sunken hover:bg-sunken/80'
                            }`}
                          >
                            {renderSubjectIcon(thread)}
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenThread(thread)}
                                className={`block w-full text-left text-label-sm font-medium leading-snug hover:text-accent-text hover:underline ${
                                  thread.unread ? 'text-foreground' : 'text-secondary'
                                }`}
                              >
                                {thread.subject?.title}
                              </button>
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span
                                    className={`inline-flex h-5 items-center rounded px-1.5 text-caption font-medium ${reasonMeta.pillClass}`}
                                  >
                                    {t(reasonMeta.labelKey)}
                                  </span>
                                  <span className="truncate text-caption text-tertiary">
                                    {formatRelativeTime(thread.updated_at, language, t)}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1 opacity-85 transition-opacity group-hover:opacity-100">
                                  {thread.unread && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <button
                                          type="button"
                                          onClick={() => void markThreadRead(thread.id)}
                                          disabled={isMutating}
                                          aria-label={t('watchInbox.mark-read')}
                                          className="flex size-6 items-center justify-center rounded border border-transparent text-secondary hover:border-subtle hover:bg-floating hover:text-accent-text disabled:opacity-50"
                                        >
                                          <Check className="size-3.5" aria-hidden="true" />
                                        </button>
                                      </TooltipTrigger>
                                      <TooltipContent side="top">
                                        {t('watchInbox.mark-read')}
                                      </TooltipContent>
                                    </Tooltip>
                                  )}
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        onClick={() => void markThreadDone(thread.id)}
                                        disabled={isMutating}
                                        aria-label={t('watchInbox.mark-done')}
                                        className="flex size-6 items-center justify-center rounded border border-transparent text-secondary hover:border-subtle hover:bg-floating hover:text-accent-text disabled:opacity-50"
                                      >
                                        <CheckCircle2 className="size-3.5" aria-hidden="true" />
                                      </button>
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                      {t('watchInbox.mark-done')}
                                    </TooltipContent>
                                  </Tooltip>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <button
                                        type="button"
                                        onClick={() => handleOpenThread(thread)}
                                        aria-label={t('watchInbox.open-in-github')}
                                        className="flex size-6 items-center justify-center rounded border border-transparent text-secondary hover:border-subtle hover:bg-floating hover:text-foreground"
                                      >
                                        <ExternalLink className="size-3.5" aria-hidden="true" />
                                      </button>
                                    </TooltipTrigger>
                                    <TooltipContent side="top">
                                      {t('watchInbox.open-in-github')}
                                    </TooltipContent>
                                  </Tooltip>
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
};
