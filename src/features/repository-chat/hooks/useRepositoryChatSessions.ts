import { useT } from '../../../i18n/useT';
import type { AppLanguage } from '../../../i18n/languages';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { resolveRepositoryChatHeadSha } from '../../../services/repositoryChatService';
import {
  GLOBAL_CHAT_REPO_FULL_NAME,
  GLOBAL_CHAT_REPO_ID,
  type RepositoryChatMessage,
  type RepositoryChatScope,
  type RepositoryChatSession,
} from '../../../types/repositoryChat';
import { repositoryChatStorage } from '../../../services/repositoryChatStorage';
import { createSecureId } from '../../../utils/cryptoRandom';
import { accountIdKey } from '../../../store/helpers/accountWorkspace';
import { toUserFacingError } from '../../../utils/userFacingError';

/**
 * Generates a unique repository chat session ID.
 *
 * @returns A cryptographically secure session ID prefixed with 'repository-chat'.
 */
const createId = (): string => createSecureId('repository-chat');

/** 会话默认标题集合：历史会话可能以任意语言创建，判断是否默认标题用集合比较 */
export const DEFAULT_CHAT_TITLES = new Set([
  '新对话',
  'New conversation',
  '新しい会話',
  'Nueva conversación',
  'Nova conversa',
  'Новый диалог',
  '新對話',
  'Nouvelle conversation',
  'Neue Unterhaltung',
  '새 대화',
  'محادثة جديدة',
]);
const DEFAULT_TITLE_BY_LANGUAGE: Record<AppLanguage, string> = {
  zh: '新对话',
  en: 'New conversation',
  ja: '新しい会話',
  es: 'Nueva conversación',
  'pt-BR': 'Nova conversa',
  ru: 'Новый диалог',
  'zh-TW': '新對話',
  fr: 'Nouvelle conversation',
  de: 'Neue Unterhaltung',
  ko: '새 대화',
  ar: 'محادثة جديدة',
};
const defaultTitle = (language: AppLanguage) =>
  DEFAULT_TITLE_BY_LANGUAGE[language] ?? 'New conversation';

/** 通知全局问答历史入口（SearchBar 徽标、历史抽屉）刷新。 */
const notifyGlobalHistoryChanged = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gsm:global-chat-history-changed'));
  }
};

export const permanentlyDeleteSoftDeletedChatSession = async (
  sessionId: string,
  scope: { accountId: string | null; accountLogin: string | null },
): Promise<void> => {
  try {
    await repositoryChatStorage.permanentlyDeleteSession(sessionId, scope, { onlyIfDeleted: true });
  } catch (error) {
    console.warn('[repository-chat] deferred permanent deletion failed', error);
  }
};

export const softDeleteChatSessionWithGrace = async (
  sessionId: string,
  scope: { accountId: string | null; accountLogin: string | null },
): Promise<void> => {
  await repositoryChatStorage.softDeleteSession(sessionId, scope);
  notifyGlobalHistoryChanged();
};

export const restoreSoftDeletedChatSession = async (
  sessionId: string,
  scope: { accountId: string | null; accountLogin: string | null },
): Promise<RepositoryChatSession | null> => {
  const restored = await repositoryChatStorage.restoreSession(sessionId, scope);
  if (!restored) return null;
  notifyGlobalHistoryChanged();
  return restored;
};

export interface UseRepositoryChatSessionsOptions {
  repository: Repository | null;
  scope?: RepositoryChatScope;
  language: AppLanguage;
  /** 初始加载完成后保持空白草稿态，不自动选中最近会话（用于「新建全库问答」入口）。 */
  initialDraft?: boolean;
  resolveSourceRefSha?: (repository: Repository, signal?: AbortSignal) => Promise<string>;
}

export const useRepositoryChatSessions = ({
  repository,
  scope: chatScope = 'repository',
  language,
  initialDraft = false,
  resolveSourceRefSha,
}: UseRepositoryChatSessionsOptions) => {
  const t = useT('chat');
  const githubToken = useAppStore((state) => state.githubToken);
  const user = useAppStore((state) => state.user);
  const retainSessionDays = useAppStore((state) => state.repositoryChatSettings.retainSessionDays);
  const accountId = accountIdKey(user);
  const accountLogin = user?.login ?? null;
  const scope = useMemo(() => ({ accountId, accountLogin }), [accountId, accountLogin]);
  const isGlobalScope = chatScope === 'global' || repository?.id === GLOBAL_CHAT_REPO_ID;
  const targetRepoId = isGlobalScope ? GLOBAL_CHAT_REPO_ID : (repository?.id ?? null);
  const [sessions, setSessions] = useState<RepositoryChatSession[]>([]);
  const [activeSession, setActiveSession] = useState<RepositoryChatSession | null>(null);
  const [messages, setMessages] = useState<RepositoryChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(() => targetRepoId !== null && Boolean(accountId));
  const [error, setError] = useState<string | null>(null);
  const operationIdRef = useRef(0);
  const mountedRef = useRef(true);
  const initialDraftRef = useRef(initialDraft);
  const pendingInitialDraftRef = useRef(initialDraft);
  const previousTargetRef = useRef({ targetRepoId, scope });

  useEffect(() => {
    initialDraftRef.current = initialDraft;
  }, [initialDraft]);

  useEffect(() => {
    const previous = previousTargetRef.current;
    if (previous.targetRepoId !== targetRepoId || previous.scope !== scope) {
      previousTargetRef.current = { targetRepoId, scope };
      pendingInitialDraftRef.current = initialDraftRef.current;
    }
  }, [targetRepoId, scope]);

  const loadSessionMessages = useCallback(
    async (session: RepositoryChatSession | null, operationId: number) => {
      if (!session) {
        if (operationId === operationIdRef.current) setMessages([]);
        return;
      }
      const nextMessages = await repositoryChatStorage.listMessages(session.id, scope);
      if (operationId === operationIdRef.current) setMessages(nextMessages);
    },
    [scope],
  );

  const refresh = useCallback(async () => {
    const operationId = ++operationIdRef.current;
    // Never leave a previous account's transcript mounted while a scoped read
    // is in flight or after it fails.
    setSessions([]);
    setActiveSession(null);
    setMessages([]);
    setError(null);
    if (targetRepoId === null || !scope.accountId) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      try {
        await repositoryChatStorage.purgeExpiredSessions(targetRepoId, retainSessionDays, scope);
        await repositoryChatStorage.purgeDeletedSessions(scope);
        await repositoryChatStorage.purgeEmptySessions(scope);
      } catch (cleanupError) {
        console.warn('[repository-chat] session cleanup failed', cleanupError);
      }
      const nextSessions = await repositoryChatStorage.listSessionsByRepository(
        targetRepoId,
        scope,
      );
      if (operationId !== operationIdRef.current) return;
      // Login-only rows are claimed without replacing fields that may have been
      // updated after the scoped list read.
      try {
        await repositoryChatStorage.claimLegacySessions(
          nextSessions.map((session) => session.id),
          scope,
        );
      } catch (persistenceError) {
        console.warn('[repository-chat] unable to persist legacy session claim', persistenceError);
      }
      if (operationId !== operationIdRef.current) return;
      const shouldStartInDraft = pendingInitialDraftRef.current;
      pendingInitialDraftRef.current = false;
      setSessions(nextSessions);
      const mostRecent = shouldStartInDraft ? null : (nextSessions[0] ?? null);
      setActiveSession(mostRecent);
      await loadSessionMessages(mostRecent, operationId);
    } catch (unknownError) {
      console.error('[repository-chat] failed to load sessions:', unknownError);
      if (operationId === operationIdRef.current) {
        setError(
          toUserFacingError(unknownError, language, {
            fallback: t('useRepositoryChatSessions.load-sessions-failed'),
          }),
        );
      }
    } finally {
      if (operationId === operationIdRef.current) setIsLoading(false);
    }
  }, [language, loadSessionMessages, retainSessionDays, scope, t, targetRepoId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const createSession = useCallback(async () => {
    const operationId = ++operationIdRef.current;
    if (!scope.accountId) return null;
    if (!isGlobalScope && !repository) return null;
    setIsLoading(true);
    setError(null);
    try {
      const accountLogin = scope.accountLogin ?? undefined;
      if (isGlobalScope) {
        const now = new Date().toISOString();
        const session: RepositoryChatSession = {
          id: createId(),
          repoId: GLOBAL_CHAT_REPO_ID,
          scope: 'global',
          accountId: scope.accountId,
          accountLogin,
          repoFullName: GLOBAL_CHAT_REPO_FULL_NAME,
          sourceRefSha: 'global',
          title: defaultTitle(language),
          createdAt: now,
          updatedAt: now,
        };
        await repositoryChatStorage.saveSession(session);
        if (operationId !== operationIdRef.current) return null;
        pendingInitialDraftRef.current = false;
        setSessions((previous) => [session, ...previous]);
        setActiveSession(session);
        setMessages([]);
        notifyGlobalHistoryChanged();
        return session;
      }
      if (!resolveSourceRefSha && !githubToken) {
        if (operationId === operationIdRef.current) {
          setError(t('useRepositoryChatSessions.configure-a-github-token-before-starting-a-conve'));
        }
        return null;
      }
      const resolveSha =
        resolveSourceRefSha ??
        ((targetRepository: Repository) =>
          resolveRepositoryChatHeadSha(targetRepository, githubToken!));
      const sourceRefSha = await resolveSha(repository!);
      if (operationId !== operationIdRef.current) return null;
      const now = new Date().toISOString();
      const session: RepositoryChatSession = {
        id: createId(),
        repoId: repository!.id,
        scope: 'repository',
        accountId: scope.accountId,
        accountLogin,
        repoFullName: repository!.full_name,
        sourceRefSha,
        title: defaultTitle(language),
        createdAt: now,
        updatedAt: now,
        repoSnapshot: {
          ownerLogin: repository!.owner.login,
          ownerAvatarUrl: repository!.owner.avatar_url,
          htmlUrl: repository!.html_url,
          ...(repository!.description ? { description: repository!.description } : {}),
          ...(repository!.language ? { language: repository!.language } : {}),
        },
      };
      await repositoryChatStorage.saveSession(session);
      if (operationId !== operationIdRef.current) return null;
      pendingInitialDraftRef.current = false;
      setSessions((previous) => [session, ...previous]);
      setActiveSession(session);
      setMessages([]);
      notifyGlobalHistoryChanged();
      return session;
    } catch (unknownError) {
      console.error('[repository-chat] failed to create session:', unknownError);
      if (operationId === operationIdRef.current) {
        setError(
          toUserFacingError(unknownError, language, {
            fallback: t('useRepositoryChatSessions.create-session-failed'),
          }),
        );
      }
      return null;
    } finally {
      if (operationId === operationIdRef.current) setIsLoading(false);
    }
  }, [
    githubToken,
    isGlobalScope,
    language,
    repository,
    resolveSourceRefSha,
    scope.accountId,
    scope.accountLogin,
    t,
  ]);

  const selectSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      const operationId = ++operationIdRef.current;
      const session = sessions.find((item) => item.id === sessionId) ?? null;
      setActiveSession(session);
      setMessages([]);
      setError(null);
      if (!session) {
        setIsLoading(false);
        return false;
      }
      setIsLoading(true);
      try {
        try {
          await loadSessionMessages(session, operationId);
        } catch {
          if (operationId !== operationIdRef.current) return false;
          // IndexedDB failures normally transition storage to the fallback path;
          // retry once immediately so a completed transition is not lost.
          await loadSessionMessages(session, operationId);
        }
        if (operationId === operationIdRef.current) {
          pendingInitialDraftRef.current = false;
        }
        return true;
      } catch (unknownError) {
        console.error('[repository-chat] failed to load session messages:', unknownError);
        if (operationId === operationIdRef.current) {
          setError(
            toUserFacingError(unknownError, language, {
              fallback: t('useRepositoryChatSessions.load-messages-failed'),
            }),
          );
        }
        return false;
      } finally {
        if (operationId === operationIdRef.current) setIsLoading(false);
      }
    },
    [language, loadSessionMessages, sessions, t],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      const operationId = ++operationIdRef.current;
      setIsLoading(true);
      setError(null);
      try {
        await softDeleteChatSessionWithGrace(sessionId, scope);
        if (!mountedRef.current || operationId !== operationIdRef.current) return true;
        const nextSessions = sessions.filter((session) => session.id !== sessionId);
        setSessions(nextSessions);
        const nextActive =
          activeSession?.id === sessionId ? (nextSessions[0] ?? null) : activeSession;
        setActiveSession(nextActive);
        try {
          await loadSessionMessages(nextActive, operationId);
        } catch (loadError) {
          console.error(
            '[repository-chat] failed to load next session messages after delete:',
            loadError,
          );
          if (mountedRef.current && operationId === operationIdRef.current) {
            setError(
              toUserFacingError(loadError, language, {
                fallback: t('useRepositoryChatSessions.load-messages-failed'),
              }),
            );
          }
        }
        return true;
      } catch (unknownError) {
        console.error('[repository-chat] failed to delete session:', unknownError);
        if (mountedRef.current && operationId === operationIdRef.current) {
          setError(
            toUserFacingError(unknownError, language, {
              fallback: t('useRepositoryChatSessions.delete-session-failed'),
            }),
          );
        }
        return false;
      } finally {
        if (mountedRef.current && operationId === operationIdRef.current) setIsLoading(false);
      }
    },
    [activeSession, language, loadSessionMessages, scope, sessions, t],
  );

  const finalizeDeletedSession = useCallback(
    async (sessionId: string) => {
      await permanentlyDeleteSoftDeletedChatSession(sessionId, scope);
    },
    [scope],
  );

  const restoreSession = useCallback(
    async (session: RepositoryChatSession) => {
      const operationId = ++operationIdRef.current;
      try {
        const restored = await restoreSoftDeletedChatSession(session.id, scope);
        if (!restored) return false;
        if (!mountedRef.current || operationId !== operationIdRef.current) return true;
        setSessions((previous) =>
          [restored, ...previous.filter((item) => item.id !== restored.id)].sort((left, right) =>
            right.updatedAt.localeCompare(left.updatedAt),
          ),
        );
        setActiveSession(restored);
        setMessages([]);
        setError(null);
        setIsLoading(true);
        await loadSessionMessages(restored, operationId);
        if (operationId === operationIdRef.current) {
          pendingInitialDraftRef.current = false;
        }
        return true;
      } catch (unknownError) {
        console.error('[repository-chat] failed to restore session:', unknownError);
        if (mountedRef.current && operationId === operationIdRef.current) {
          setError(
            toUserFacingError(unknownError, language, {
              fallback: t('useRepositoryChatSessions.restore-session-failed'),
            }),
          );
        }
        return false;
      } finally {
        if (mountedRef.current && operationId === operationIdRef.current) setIsLoading(false);
      }
    },
    [language, loadSessionMessages, scope, t],
  );

  const renameSession = useCallback(
    async (sessionId: string, title: string) => {
      const normalized = title.trim().slice(0, 72);
      if (!normalized) return;
      try {
        const updated = await repositoryChatStorage.renameSession(sessionId, normalized, scope);
        if (!updated) return;
        setSessions((previous) => previous.map((item) => (item.id === sessionId ? updated : item)));
        setActiveSession((previous) => (previous?.id === sessionId ? updated : previous));
        notifyGlobalHistoryChanged();
      } catch (unknownError) {
        console.error('[repository-chat] failed to rename session:', unknownError);
        setError(
          toUserFacingError(unknownError, language, {
            fallback: t('useRepositoryChatSessions.rename-session-failed'),
          }),
        );
      }
    },
    [language, scope, t],
  );

  const startDraft = useCallback(() => {
    operationIdRef.current += 1;
    setIsLoading(false);
    setActiveSession(null);
    setMessages([]);
    setError(null);
  }, []);

  const updateSession = useCallback(
    async (session: RepositoryChatSession, options?: { titleIfCurrent?: string }) => {
      const updated = await repositoryChatStorage.updateSessionMetadata(session, scope, options);
      if (!updated) return;
      setSessions((previous) =>
        previous
          .map((item) => (item.id === updated.id ? updated : item))
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
      );
      setActiveSession((previous) => (previous?.id === updated.id ? updated : previous));
    },
    [scope],
  );

  return {
    sessions,
    activeSession,
    messages,
    isLoading,
    error,
    refresh,
    createSession,
    selectSession,
    deleteSession,
    finalizeDeletedSession,
    restoreSession,
    renameSession,
    startDraft,
    updateSession,
    setMessages,
  };
};
