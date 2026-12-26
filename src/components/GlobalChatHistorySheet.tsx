import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, Search, Sparkles, Trash2, X } from 'lucide-react';
import type { Repository } from '../types';
import {
  GLOBAL_CHAT_NEW_SESSION_SENTINEL,
  GLOBAL_CHAT_REPO_FULL_NAME,
  GLOBAL_CHAT_REPO_ID,
  type RepositoryChatSession,
} from '../types/repositoryChat';
import { useAppStore } from '../store/useAppStore';
import { repositoryChatStorage } from '../services/repositoryChatStorage';
import {
  permanentlyDeleteSoftDeletedChatSession,
  restoreSoftDeletedChatSession,
  softDeleteChatSessionWithGrace,
} from '../features/repository-chat/hooks/useRepositoryChatSessions';
import { useDialog } from '../hooks/useDialog';
import { accountIdKey } from '../store/helpers/accountWorkspace';
import { Button } from './ui/button';
import { Avatar } from './ui/avatar';
import { InlineErrorState } from './ui/inline-error-state';
import { Input } from './ui/input';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './ui/sheet';

interface GlobalChatHistorySheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectSession: (repository: Repository, sessionId: string) => void;
}

const PAGE_SIZE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

type DateGroupKey = 'today' | 'yesterday' | 'last-7-days' | 'last-30-days' | 'earlier';

const DATE_GROUP_KEYS: DateGroupKey[] = [
  'today',
  'yesterday',
  'last-7-days',
  'last-30-days',
  'earlier',
];

const dateGroupKey = (value: string, now: number): DateGroupKey => {
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return 'earlier';
  const startOfDay = (timestamp: number) => {
    const date = new Date(timestamp);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
  };
  const dayDiff = Math.round((startOfDay(now) - startOfDay(time)) / DAY_MS);
  if (dayDiff <= 0) return 'today';
  if (dayDiff === 1) return 'yesterday';
  if (dayDiff < 7) return 'last-7-days';
  if (dayDiff < 30) return 'last-30-days';
  return 'earlier';
};

const msUntilNextLocalMidnight = (): number => {
  const now = new Date();
  const next = new Date(now);
  next.setHours(24, 0, 0, 0);
  return next.getTime() - now.getTime();
};

export const GlobalChatHistorySheet: React.FC<GlobalChatHistorySheetProps> = ({
  isOpen,
  onClose,
  onSelectSession,
}) => {
  const language = useAppStore((state) => state.language);
  const allRepositories = useAppStore((state) => state.repositories ?? []);
  const user = useAppStore((state) => state.user);
  const accountId = accountIdKey(user);
  const accountLogin = user?.login ?? null;
  const scope = useMemo(
    () => ({
      accountId,
      accountLogin,
    }),
    [accountId, accountLogin],
  );
  const t = useT('chat');
  const { toast, toastUndo } = useDialog();
  const [sessions, setSessions] = useState<RepositoryChatSession[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [dateNow, setDateNow] = useState(() => Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // 重叠刷新只允许最新请求提交，避免旧结果覆盖新状态。
  const requestIdRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  // 分页偏移跟随已加载数量，删除会话后下一页仍从列表末尾继续。
  const loadedCountRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const repositoryById = useMemo(() => {
    const map = new Map<number, Repository>();
    allRepositories.forEach((repository) => map.set(repository.id, repository));
    return map;
  }, [allRepositories]);

  const buildGlobalSentinelRepository = useCallback((): Repository => {
    const nowIso = new Date().toISOString();
    return {
      id: GLOBAL_CHAT_REPO_ID,
      name: 'global-starred-library',
      full_name: GLOBAL_CHAT_REPO_FULL_NAME,
      description: t('globalChat.empty-description'),
      html_url: 'https://github.com',
      stargazers_count: 0,
      forks_count: 0,
      forks: 0,
      language: null,
      topics: [],
      created_at: nowIso,
      updated_at: nowIso,
      pushed_at: nowIso,
      owner: {
        login: 'global',
        avatar_url: '',
      },
    };
  }, [t]);

  const buildFallbackRepository = useCallback((session: RepositoryChatSession): Repository => {
    const [ownerLogin = 'github', repoName = session.repoFullName] =
      session.repoFullName.split('/');
    return {
      id: session.repoId,
      name: repoName,
      full_name: session.repoFullName,
      description: session.repoSnapshot?.description ?? null,
      html_url: session.repoSnapshot?.htmlUrl ?? `https://github.com/${session.repoFullName}`,
      stargazers_count: 0,
      forks_count: 0,
      forks: 0,
      language: session.repoSnapshot?.language ?? null,
      topics: [],
      created_at: session.createdAt,
      updated_at: session.updatedAt,
      pushed_at: session.updatedAt,
      owner: {
        login: session.repoSnapshot?.ownerLogin ?? ownerLogin,
        avatar_url:
          session.repoSnapshot?.ownerAvatarUrl ?? `https://github.com/${ownerLogin}.png?size=64`,
      },
    };
  }, []);

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setIsLoading(true);
    setLoadError(null);
    setLoadMoreError(null);
    setIsLoadingMore(false);
    setSessions([]);
    setHasMore(false);
    try {
      try {
        await repositoryChatStorage.purgeDeletedSessions(scope);
        await repositoryChatStorage.purgeEmptySessions(scope);
      } catch (cleanupError) {
        console.warn('[repository-chat] history cleanup failed', cleanupError);
      }
      const nextSessions = await repositoryChatStorage.listRecentSessions(scope, PAGE_SIZE + 1);
      if (requestId !== requestIdRef.current) return;
      setHasMore(nextSessions.length > PAGE_SIZE);
      setSessions(nextSessions.slice(0, PAGE_SIZE));
    } catch {
      if (requestId !== requestIdRef.current) return;
      setLoadError(t('globalChatHistorySheet.failed-to-load-history-please-retry'));
    } finally {
      if (requestId === requestIdRef.current) setIsLoading(false);
    }
  }, [scope, t]);

  const loadMore = useCallback(async () => {
    if (isLoadingMore || !hasMore) return;
    const generation = requestIdRef.current;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const nextSessions = await repositoryChatStorage.listRecentSessions(
        scope,
        PAGE_SIZE + 1,
        loadedCountRef.current,
      );
      if (generation !== requestIdRef.current) return;
      setHasMore(nextSessions.length > PAGE_SIZE);
      setSessions((previous) => [...previous, ...nextSessions.slice(0, PAGE_SIZE)]);
    } catch {
      if (generation !== requestIdRef.current) return;
      setLoadMoreError(t('globalChatHistorySheet.failed-to-load-more-history-please-retry'));
    } finally {
      if (generation === requestIdRef.current) setIsLoadingMore(false);
    }
  }, [hasMore, isLoadingMore, scope, t]);

  useEffect(() => {
    loadedCountRef.current = sessions.length;
  }, [sessions]);

  useEffect(() => {
    if (!isOpen) return;
    setDateNow(Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleMidnightRefresh = () => {
      timer = setTimeout(
        () => {
          setDateNow(Date.now());
          scheduleMidnightRefresh();
        },
        Math.max(1000, msUntilNextLocalMidnight()),
      );
    };
    scheduleMidnightRefresh();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      void refresh();
    }
  }, [isOpen, refresh]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || loadMoreError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: '80px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadMore, loadMoreError]);

  const handleDelete = useCallback(
    async (session: RepositoryChatSession) => {
      try {
        await softDeleteChatSessionWithGrace(session.id, scope);
      } catch (deleteError) {
        console.warn('[repository-chat] failed to delete session', deleteError);
        toast(t('useRepositoryChatSessions.delete-session-failed'), 'error');
        return;
      }
      if (mountedRef.current) {
        setSessions((previous) => previous.filter((item) => item.id !== session.id));
      }
      toastUndo(
        t('repositoryChatSheet.conversation-deleted'),
        async () => {
          try {
            const restored = await restoreSoftDeletedChatSession(session.id, scope);
            if (restored && mountedRef.current) {
              setSessions((previous) =>
                [restored, ...previous.filter((item) => item.id !== restored.id)].sort(
                  (left, right) => right.updatedAt.localeCompare(left.updatedAt),
                ),
              );
            }
          } catch (error) {
            console.warn('[repository-chat] failed to restore deleted session', error);
          }
        },
        {
          undoLabel: t('repositoryChatSheet.undo'),
          onDismiss: () => {
            void permanentlyDeleteSoftDeletedChatSession(session.id, scope);
          },
        },
      );
    },
    [scope, t, toast, toastUndo],
  );

  const visibleSessions = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return sessions;
    const globalTitle = t('globalChat.title').toLocaleLowerCase();
    return sessions.filter((session) => {
      const isGlobal = session.scope === 'global' || session.repoId === GLOBAL_CHAT_REPO_ID;
      return (
        session.title.toLocaleLowerCase().includes(normalizedQuery) ||
        session.repoFullName.toLocaleLowerCase().includes(normalizedQuery) ||
        (isGlobal && globalTitle.includes(normalizedQuery))
      );
    });
  }, [query, sessions, t]);

  const formatTime = useCallback(
    (value: string) => {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return value;
      return date.toLocaleString(getIntlLocale(language), {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    },
    [language],
  );

  const groupedSessions = useMemo(() => {
    const groups = new Map<DateGroupKey, RepositoryChatSession[]>();
    visibleSessions.forEach((session) => {
      const key = dateGroupKey(session.updatedAt, dateNow);
      const group = groups.get(key);
      if (group) group.push(session);
      else groups.set(key, [session]);
    });
    return DATE_GROUP_KEYS.filter((key) => groups.has(key)).map((key) => ({
      key,
      sessions: groups.get(key) as RepositoryChatSession[],
    }));
  }, [visibleSessions, dateNow]);

  const dateGroupLabel = useCallback(
    (key: DateGroupKey) => t(`globalChatHistorySheet.group-${key}`),
    [t],
  );

  const hasActiveQuery = query.trim().length > 0;
  const totalCountLabel = hasMore ? `${sessions.length}+` : `${sessions.length}`;
  const headerCountLabel = hasActiveQuery
    ? `${visibleSessions.length}/${totalCountLabel}`
    : totalCountLabel;

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="w-[min(100vw-1rem,32rem)] sm:max-w-none"
        closeLabel={t('globalChatHistorySheet.close-chat-history')}
        onPointerDownOutside={(event) => {
          event.preventDefault();
          window.setTimeout(onClose, 0);
        }}
      >
        <SheetHeader>
          <div className="flex items-center justify-between gap-2 pr-8">
            <SheetTitle className="flex items-center gap-2 text-label-lg font-semibold">
              <History className="size-4 shrink-0 text-tertiary" aria-hidden="true" />
              {t('globalChatHistorySheet.chat-history')}
              {!isLoading && !loadError && (
                <span className="text-label font-normal text-tertiary tabular-nums">
                  ({headerCountLabel})
                </span>
              )}
            </SheetTitle>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-7 shrink-0 gap-1.5 px-2.5 text-label-sm"
              onClick={() =>
                onSelectSession(buildGlobalSentinelRepository(), GLOBAL_CHAT_NEW_SESSION_SENTINEL)
              }
            >
              <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
              {t('globalChat.new-global-chat')}
            </Button>
          </div>
          <SheetDescription>
            {t('globalChatHistorySheet.conversations-across-repositories-select-one-to')}
          </SheetDescription>
        </SheetHeader>

        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-tertiary"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="h-control-lg pl-8 pr-8 text-label"
            placeholder={t('globalChatHistorySheet.search-title-or-repository')}
            aria-label={t('globalChatHistorySheet.search-chat-history')}
          />
          {query && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label={t('globalChatHistorySheet.clear-search')}
              className="absolute right-1 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>

        <section
          aria-label={t('globalChatHistorySheet.chat-history-list')}
          className="min-h-0 flex-1 overflow-y-auto pr-1"
        >
          {isLoading ? (
            <div
              className="space-y-1.5 py-2"
              role="status"
              aria-label={t('globalChatHistorySheet.loading-history')}
            >
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="flex items-center gap-2.5 px-2 py-2">
                  <div className="size-7 shrink-0 animate-pulse rounded-sm bg-fill-hover" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3.5 w-3/4 animate-pulse rounded-xs bg-fill-hover" />
                    <div className="h-3 w-1/2 animate-pulse rounded-xs bg-fill-hover" />
                  </div>
                </div>
              ))}
            </div>
          ) : loadError && visibleSessions.length === 0 ? (
            <div
              className="flex min-h-28 flex-col items-center justify-center gap-3 rounded-lg bg-destructive-tint px-4 text-center text-label"
              role="alert"
            >
              <p className="text-destructive">{loadError}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => void refresh()}>
                {t('globalChatHistorySheet.retry')}
              </Button>
            </div>
          ) : visibleSessions.length === 0 && sessions.length > 0 && hasMore ? (
            loadMoreError ? (
              <div className="py-3">
                <InlineErrorState
                  variant="compact"
                  message={loadMoreError}
                  retryLabel={t('globalChatHistorySheet.retry')}
                  onRetry={() => void loadMore()}
                />
              </div>
            ) : (
              <div
                ref={sentinelRef}
                className="py-3 text-center text-label-sm text-tertiary"
                role="status"
              >
                {isLoadingMore ? t('globalChatHistorySheet.loading-history') : ''}
              </div>
            )
          ) : visibleSessions.length === 0 ? (
            <div className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg bg-sunken px-4 text-center text-label-sm text-tertiary">
              <History className="size-6 stroke-[1.5]" aria-hidden="true" />
              <p>
                {sessions.length === 0
                  ? t('globalChatHistorySheet.no-saved-conversations-yet')
                  : t('globalChatHistorySheet.no-matching-conversations-found')}
              </p>
            </div>
          ) : (
            <>
              <ul className="space-y-4">
                {groupedSessions.map((group) => (
                  <li key={group.key} className="list-none">
                    <p className="mb-2 px-2 pt-1 text-label-sm font-medium text-tertiary">
                      {dateGroupLabel(group.key)}
                    </p>
                    <ul className="space-y-1.5">
                      {group.sessions.map((session) => {
                        const isGlobalSession =
                          session.scope === 'global' || session.repoId === GLOBAL_CHAT_REPO_ID;
                        const repository = isGlobalSession
                          ? undefined
                          : repositoryById.get(session.repoId);
                        const isUnstarred = !isGlobalSession && !repository;
                        const targetRepository = isGlobalSession
                          ? buildGlobalSentinelRepository()
                          : (repository ?? buildFallbackRepository(session));
                        const displayRepoName = isGlobalSession
                          ? t('globalChat.title')
                          : session.repoFullName;
                        const avatarUrl =
                          session.repoSnapshot?.ownerAvatarUrl ??
                          repository?.owner.avatar_url ??
                          `https://github.com/${session.repoFullName.split('/')[0]}.png?size=64`;
                        return (
                          <li
                            key={session.id}
                            className="flex items-center gap-1.5 rounded-md transition-colors hover:bg-fill-hover"
                          >
                            <button
                              type="button"
                              className="motion-press flex h-auto min-h-[56px] min-w-0 flex-1 items-center justify-start gap-2.5 rounded-md px-2.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              onClick={() => onSelectSession(targetRepository, session.id)}
                              title={t('globalChatHistorySheet.open-conversation-in-v1', {
                                v1: displayRepoName,
                              })}
                            >
                              {isGlobalSession ? (
                                <span className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-primary/25 bg-primary/10 text-primary">
                                  <Sparkles className="size-3.5" aria-hidden="true" />
                                </span>
                              ) : (
                                <Avatar
                                  src={avatarUrl}
                                  alt=""
                                  fallbackName={
                                    session.repoFullName.split('/')[0] || session.repoFullName
                                  }
                                  className="size-7 rounded-sm shadow-elev-0"
                                />
                              )}
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="block truncate text-label font-medium text-foreground">
                                  {session.title}
                                </span>
                                <span className="block truncate text-label-sm text-tertiary tabular-nums">
                                  {displayRepoName} · {formatTime(session.updatedAt)}
                                </span>
                              </span>
                            </button>
                            {isGlobalSession && (
                              <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-primary/10 px-1.5 text-caption font-medium text-primary">
                                {t('globalChat.scope-global')}
                              </span>
                            )}
                            {isUnstarred && (
                              <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-fill-hover px-1.5 text-caption text-tertiary">
                                {t('globalChatHistorySheet.unstarred-repository')}
                              </span>
                            )}
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="mr-1 size-control-sm shrink-0 rounded-sm text-tertiary hover:bg-destructive-tint hover:text-destructive"
                              onClick={() => void handleDelete(session)}
                              aria-label={t('globalChatHistorySheet.delete-conversation-v1', {
                                v1: session.title,
                              })}
                            >
                              <Trash2 className="size-3.5" aria-hidden="true" />
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
              {hasMore &&
                (loadMoreError ? (
                  <div className="py-3">
                    <InlineErrorState
                      variant="compact"
                      message={loadMoreError}
                      retryLabel={t('globalChatHistorySheet.retry')}
                      onRetry={() => void loadMore()}
                    />
                  </div>
                ) : (
                  <div
                    ref={sentinelRef}
                    className="py-3 text-center text-label-sm text-tertiary"
                    role="status"
                  >
                    {isLoadingMore ? t('globalChatHistorySheet.loading-history') : ''}
                  </div>
                ))}
            </>
          )}
        </section>
      </SheetContent>
    </Sheet>
  );
};
