import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { initialSearchFilters } from '../../../store/schema';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { makeT } from '../../../i18n/useT';
import {
  deepLinkBridge,
  desktopBridge,
  type ClipboardDetectedLinkEvent,
  type DeepLinkAddRepoEvent,
  type DeepLinkEvent,
  type DeepLinkOpenRepoEvent,
  type DeepLinkWatchReleaseEvent,
} from '../../../services/electronProxy';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import {
  GITHUB_TOKEN_INVALID_ERROR,
  GitHubTokenPermissionError,
  isGitHubArchivedRepositoryError,
} from '../../../services/githubApi';
import { forceSyncToBackend } from '../../../services/autoSync';
import { logger } from '../../../services/logger';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { findIdentityMatch } from '../../../utils/repositoryIdentity';
import { SEARCH_FILTERS_RESET_EVENT } from '../../../utils/repoSearch';
import { createClipboardLinkDedupeStore } from '../application/clipboardLinkDedupe';
import type { Repository } from '../../../types';

const MAX_HANDLED_IDS = 500;

let pendingEventsBuffer: DeepLinkEvent[] = [];
let activeEventHandler: ((event: DeepLinkEvent) => void) | null = null;
let consumePendingInFlight: Promise<void> | null = null;

function flushBufferedEvents(): void {
  if (!activeEventHandler || pendingEventsBuffer.length === 0) return;
  const events = pendingEventsBuffer;
  pendingEventsBuffer = [];
  for (const event of events) {
    activeEventHandler(event);
  }
}

export function resetDesktopDeepLinkBufferForTests(): void {
  pendingEventsBuffer = [];
  activeEventHandler = null;
  consumePendingInFlight = null;
}

export interface DeepLinkPreviewRequest {
  id: string;
  text: string;
}

export interface DeepLinkSnippetRequest {
  id: string;
  gistUrl: string | null;
  gistId: string | null;
  title: string;
  filename: string;
  content: string;
  isPublic: boolean;
}

export interface QuickSnippetSavePayload {
  description: string;
  filename: string;
  content: string;
  isPublic: boolean;
}

export interface QuickSnippetFileSummary {
  filename: string;
  content: string;
  truncated: boolean;
}

export type QuickSnippetPrefillErrorCode =
  'unauthenticated' | 'permission' | 'not-found' | 'rate-limit' | 'network' | 'unknown';

export type QuickSnippetPrefillResult =
  | {
      ok: true;
      description: string;
      filename: string;
      content: string;
      isPublic: boolean;
      files: QuickSnippetFileSummary[];
      totalFiles: number;
    }
  | {
      ok: false;
      errorCode: QuickSnippetPrefillErrorCode;
      errorMessage: string;
      /** i18n key for the localized message so UI can re-translate on locale load. */
      errorKey?: string;
    };

export interface ClipboardRepoContext {
  isStarred: boolean;
  isSubscribed: boolean;
}

export type ActiveLinkBanner =
  | {
      mode: 'clipboard';
      event: ClipboardDetectedLinkEvent;
      repoContext?: ClipboardRepoContext;
    }
  | {
      mode: 'unstarred-repo';
      id: string;
      repositoryFullName: string;
      repoUrl: string;
    };

interface InitiatingSession {
  token: string;
  userId: number | null;
}

export interface UseDesktopDeepLinkOptions {
  hasHydrated: boolean;
}

export interface UseDesktopDeepLinkResult {
  previewRequest: DeepLinkPreviewRequest | null;
  closePreview: () => void;
  snippetRequest: DeepLinkSnippetRequest | null;
  closeSnippet: () => void;
  fetchGistForSnippet: (gistId: string) => Promise<QuickSnippetPrefillResult>;
  saveQuickSnippet: (payload: QuickSnippetSavePayload) => Promise<boolean>;
  activeBanner: ActiveLinkBanner | null;
  dismissBanner: () => void;
  handleBannerStarRepo: (repositoryFullName: string, repoUrl: string) => void;
  handleBannerWatchRelease: (repositoryFullName: string, repoUrl: string) => void;
  handleBannerOpenRepo: (repositoryFullName: string, repoUrl: string) => void;
  handleBannerSaveSnippet: (gistUrl: string, gistId: string) => void;
}

function formatDeepLinkStarError(error: unknown, language: string): string {
  const t = makeT(language, 'repositories');
  if (error instanceof GitHubTokenPermissionError) {
    return t('batchStar.token-permission-error');
  }
  if (isGitHubArchivedRepositoryError(error)) {
    return t('useRepositoryCardActions.archived-repository-star-restricted');
  }
  return error instanceof Error ? error.message : String(error);
}

export function formatDeepLinkGistError(
  error: unknown,
  language: string,
): { errorCode: QuickSnippetPrefillErrorCode; message: string; messageKey?: string } {
  const t = makeT(language, 'gists');
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : undefined;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const lower = rawMessage.toLowerCase();

  if (
    error instanceof GitHubTokenPermissionError ||
    (error instanceof Error && error.name === 'GitHubTokenPermissionError') ||
    status === 403 ||
    lower.includes('resource not accessible by personal access token')
  ) {
    return {
      errorCode: 'permission',
      message: t('quickSnippetError.token-permission-error'),
      messageKey: 'quickSnippetError.token-permission-error',
    };
  }
  if (status === 401 || rawMessage === GITHUB_TOKEN_INVALID_ERROR || lower.includes('401')) {
    return {
      errorCode: 'unauthenticated',
      message: t('quickSnippetError.unauthorized'),
      messageKey: 'quickSnippetError.unauthorized',
    };
  }
  if (status === 404 || lower.includes('404') || lower.includes('not found')) {
    return {
      errorCode: 'not-found',
      message: t('quickSnippetError.not-found'),
      messageKey: 'quickSnippetError.not-found',
    };
  }
  if (status === 429 || lower.includes('rate limit')) {
    return {
      errorCode: 'rate-limit',
      message: t('quickSnippetError.rate-limit'),
      messageKey: 'quickSnippetError.rate-limit',
    };
  }
  if (
    error instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return {
      errorCode: 'network',
      message: t('quickSnippetError.network'),
      messageKey: 'quickSnippetError.network',
    };
  }
  return {
    errorCode: 'unknown',
    message: rawMessage || t('quickSnippetError.network'),
  };
}

/**
 * Subscribes to desktop URL scheme (`github-stars-manager://`) events and
 * opt-in window-focus clipboard link detections once the store has hydrated.
 */
export function useDesktopDeepLink({
  hasHydrated,
}: UseDesktopDeepLinkOptions): UseDesktopDeepLinkResult {
  const dialog = useOptionalDialog();
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;

  const [previewRequest, setPreviewRequest] = useState<DeepLinkPreviewRequest | null>(null);
  const [snippetRequest, setSnippetRequest] = useState<DeepLinkSnippetRequest | null>(null);
  const [activeBanner, setActiveBanner] = useState<ActiveLinkBanner | null>(null);

  const isAuthenticated = useAppStore((state) => state.isAuthenticated);
  const githubToken = useAppStore((state) => state.githubToken);
  const userId = useAppStore((state) => state.user?.id ?? null);
  const repositories = useAppStore((state) => state.repositories);
  const releaseSubscriptions = useAppStore((state) => state.releaseSubscriptions);

  const handledIdsRef = useRef<Set<string>>(new Set());
  const clipboardDedupeRef = useRef(createClipboardLinkDedupeStore(500));
  const starQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  const prevSessionKeyRef = useRef<string>(
    `${isAuthenticated ? '1' : '0'}:${githubToken ?? ''}:${userId ?? ''}`,
  );

  // Isolate deep-link & clipboard state across logout and account switches.
  useEffect(() => {
    const nextSessionKey = `${isAuthenticated ? '1' : '0'}:${githubToken ?? ''}:${userId ?? ''}`;
    const sessionChanged = prevSessionKeyRef.current !== nextSessionKey;
    prevSessionKeyRef.current = nextSessionKey;

    if (!isAuthenticated || !githubToken || sessionChanged) {
      setActiveBanner(null);
      setPreviewRequest(null);
      setSnippetRequest(null);
      handledIdsRef.current.clear();
      clipboardDedupeRef.current = createClipboardLinkDedupeStore(500);
    }
  }, [isAuthenticated, githubToken, userId]);

  const closePreview = useCallback(() => {
    setPreviewRequest(null);
  }, []);

  const closeSnippet = useCallback(() => {
    setSnippetRequest(null);
  }, []);

  const markBannerConsumed = useCallback((banner: ActiveLinkBanner | null) => {
    if (banner?.mode === 'clipboard') {
      clipboardDedupeRef.current.markHandled({
        normalizedUrl: banner.event.normalizedUrl,
        contentHash: banner.event.contentHash,
      });
    }
  }, []);

  const dismissBanner = useCallback(() => {
    setActiveBanner((current) => {
      if (current?.mode === 'clipboard') {
        clipboardDedupeRef.current.markIgnored({
          normalizedUrl: current.event.normalizedUrl,
          contentHash: current.event.contentHash,
        });
      }
      return null;
    });
  }, []);

  const notify = useCallback((language: string, body: string) => {
    const t = makeT(language, 'repositories');
    void deepLinkBridge.notifyResult({
      title: t('deepLink.notification-title'),
      body,
    });
  }, []);

  const processStarEvent = useCallback(
    async (event: DeepLinkAddRepoEvent, session: InitiatingSession) => {
      const initial = useAppStore.getState();
      const activeLanguage = initial.language || 'en';
      const t = makeT(activeLanguage, 'repositories');

      const isSessionActive = (): boolean => {
        if (!mountedRef.current) return false;
        const current = useAppStore.getState();
        return (
          current.isAuthenticated &&
          current.githubToken === session.token &&
          (current.user?.id ?? null) === session.userId
        );
      };

      if (!isSessionActive()) {
        return;
      }

      const parts = event.repositoryFullName.split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        const message = t('deepLink.invalid-repo');
        dialogRef.current?.toast(message, 'error');
        notify(activeLanguage, message);
        return;
      }
      const [owner, repo] = parts;

      try {
        const api = createGitHubApiService(session.token);
        const detail = await api.getRepositoryDetails(owner, repo);
        if (!isSessionActive()) return;

        const alreadyStarred = await api.isRepositoryStarred(detail.owner.login, detail.name);
        if (!isSessionActive()) return;

        if (alreadyStarred) {
          const current = useAppStore.getState();
          const existing = findIdentityMatch(
            { id: detail.id, full_name: detail.full_name },
            current.repositories,
          );
          current.addRepository({
            ...detail,
            starred_at: existing?.starred_at ?? new Date().toISOString(),
          } as Repository);
          const body = t('deepLink.already-starred', { repo: detail.full_name });
          dialogRef.current?.toast(body, 'info');
          notify(activeLanguage, body);
          return;
        }

        if (isArchivedRepository(detail) === true) {
          const body = t('useRepositoryCardActions.archived-repository-star-restricted');
          dialogRef.current?.toast(body, 'error');
          notify(activeLanguage, body);
          return;
        }

        await api.starRepository(detail.owner.login, detail.name);
        if (!isSessionActive()) return;

        useAppStore.getState().addRepository({
          ...detail,
          starred_at: new Date().toISOString(),
        } as Repository);

        try {
          await forceSyncToBackend({ reportFailures: true });
          if (!isSessionActive()) return;
          const body = t('deepLink.starred-success', { repo: detail.full_name });
          dialogRef.current?.toast(body, 'success');
          notify(activeLanguage, body);
        } catch (syncError) {
          if (!isSessionActive()) return;
          logger.warn('deepLink', 'Starred repository via deep link, but backend sync failed', {
            repo: detail.full_name,
            error: syncError instanceof Error ? syncError.message : String(syncError),
          });
          const errorMessage = syncError instanceof Error ? syncError.message : String(syncError);
          const body = t('deepLink.sync-failed', { repo: detail.full_name, error: errorMessage });
          dialogRef.current?.toast(body, 'warning');
          notify(activeLanguage, body);
        }
      } catch (error) {
        if (!isSessionActive()) return;
        logger.errorFromError('deepLink', 'Failed to star repository from deep link', error, {
          repo: event.repositoryFullName,
        });
        const errorMessage = formatDeepLinkStarError(error, activeLanguage);
        const body = t('deepLink.star-failed', {
          repo: event.repositoryFullName,
          error: errorMessage,
        });
        dialogRef.current?.toast(body, 'error');
        notify(activeLanguage, body);
      }
    },
    [notify],
  );

  const processWatchReleaseEvent = useCallback(
    async (event: DeepLinkWatchReleaseEvent, session: InitiatingSession) => {
      const initial = useAppStore.getState();
      const activeLanguage = initial.language || 'en';
      const t = makeT(activeLanguage, 'repositories');

      const isSessionActive = (): boolean => {
        if (!mountedRef.current) return false;
        const current = useAppStore.getState();
        return (
          current.isAuthenticated &&
          current.githubToken === session.token &&
          (current.user?.id ?? null) === session.userId
        );
      };

      if (!isSessionActive()) return;

      const currentBefore = useAppStore.getState();
      const targetLower = event.repositoryFullName.toLowerCase();
      const existing = currentBefore.repositories.find(
        (repo) => repo.full_name.toLowerCase() === targetLower,
      );

      if (existing) {
        const alreadySubscribed =
          Boolean(currentBefore.releaseSubscriptions?.has(existing.id)) ||
          Boolean(existing.subscribed_to_releases);
        if (alreadySubscribed) {
          const body = t('app:deepLinkActions.release-already-subscribed', {
            repo: existing.full_name,
          });
          dialogRef.current?.toast(body, 'info');
          notify(activeLanguage, body);
          return;
        }
        currentBefore.toggleReleaseSubscription?.(existing.id);
        void forceSyncToBackend().catch((err: unknown) => {
          logger.warn('deepLink', 'Backend sync failed after watch-release subscription', {
            repo: existing.full_name,
            error: err instanceof Error ? err.message : String(err),
          });
        });
        const body = t('app:deepLinkActions.release-subscribed', { repo: existing.full_name });
        dialogRef.current?.toast(body, 'success');
        notify(activeLanguage, body);
        return;
      }

      const parts = event.repositoryFullName.split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        const message = t('deepLink.invalid-repo');
        dialogRef.current?.toast(message, 'error');
        notify(activeLanguage, message);
        return;
      }
      const [owner, repo] = parts;

      try {
        const api = createGitHubApiService(session.token);
        const detail = await api.getRepositoryDetails(owner, repo);
        if (!isSessionActive()) return;

        const alreadyStarred = await api.isRepositoryStarred(detail.owner.login, detail.name);
        if (!isSessionActive()) return;

        if (!alreadyStarred) {
          if (isArchivedRepository(detail) === true) {
            const body = t('useRepositoryCardActions.archived-repository-star-restricted');
            dialogRef.current?.toast(body, 'error');
            notify(activeLanguage, body);
            return;
          }
          await api.starRepository(detail.owner.login, detail.name);
          if (!isSessionActive()) return;
        }

        const store = useAppStore.getState();
        store.addRepository({
          ...detail,
          starred_at: new Date().toISOString(),
        } as Repository);
        const stillNotSubscribed = !store.releaseSubscriptions?.has(detail.id);
        if (stillNotSubscribed) {
          store.toggleReleaseSubscription?.(detail.id);
        }

        void forceSyncToBackend().catch((err: unknown) => {
          logger.warn('deepLink', 'Backend sync failed after watch-release', {
            repo: detail.full_name,
            error: err instanceof Error ? err.message : String(err),
          });
        });

        const body = t('app:deepLinkActions.release-subscribed', { repo: detail.full_name });
        dialogRef.current?.toast(body, 'success');
        notify(activeLanguage, body);
      } catch (error) {
        if (!isSessionActive()) return;
        logger.errorFromError('deepLink', 'Failed to subscribe release via deep link', error, {
          repo: event.repositoryFullName,
        });
        const errorMessage = formatDeepLinkStarError(error, activeLanguage);
        const body = t('app:deepLinkActions.release-subscribe-failed', {
          repo: event.repositoryFullName,
          error: errorMessage,
        });
        dialogRef.current?.toast(body, 'error');
        notify(activeLanguage, body);
      }
    },
    [notify],
  );

  const processOpenRepoEvent = useCallback((event: DeepLinkOpenRepoEvent) => {
    const current = useAppStore.getState();
    const activeLanguage = current.language || 'en';
    const t = makeT(activeLanguage, 'repositories');

    void desktopBridge.show();
    current.setCurrentView?.('repositories');

    const targetLower = event.repositoryFullName.toLowerCase();
    const existing = current.repositories.find(
      (repo) => repo.full_name.toLowerCase() === targetLower,
    );

    if (existing) {
      current.setSelectedCategory?.('all');
      current.setActiveSmartViewId?.(null);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(SEARCH_FILTERS_RESET_EVENT));
      }
      current.setSearchFilters?.({
        ...initialSearchFilters,
        query: existing.full_name,
      });
      dialogRef.current?.toast(
        t('app:deepLinkActions.repo-located', { repo: existing.full_name }),
        'info',
      );
      return;
    }

    setActiveBanner({
      mode: 'unstarred-repo',
      id: event.id,
      repositoryFullName: event.repositoryFullName,
      repoUrl: event.repoUrl,
    });
    dialogRef.current?.toast(
      t('app:deepLinkActions.repo-not-starred-yet', { repo: event.repositoryFullName }),
      'info',
    );
  }, []);

  const fetchGistForSnippet = useCallback(
    async (gistId: string): Promise<QuickSnippetPrefillResult> => {
      const { isAuthenticated, githubToken, language } = useAppStore.getState();
      const activeLanguage = language || 'en';
      if (!isAuthenticated || !githubToken) {
        const tGists = makeT(activeLanguage, 'gists');
        return {
          ok: false,
          errorCode: 'unauthenticated',
          errorMessage: tGists('quickSnippetError.sign-in-required'),
          errorKey: 'quickSnippetError.sign-in-required',
        };
      }
      try {
        const api = createGitHubApiService(githubToken);
        const gist = await api.getGist(gistId);
        const files: QuickSnippetFileSummary[] = Object.values(gist.files || {}).map((file) => ({
          filename: file.filename || 'snippet.txt',
          content: file.content || '',
          truncated: Boolean(file.truncated),
        }));
        const firstEntry = files[0];
        return {
          ok: true,
          description: gist.description || '',
          filename: firstEntry?.filename || 'snippet.txt',
          content: firstEntry?.content || '',
          isPublic: Boolean(gist.public),
          files,
          totalFiles: files.length,
        };
      } catch (error) {
        logger.warn('deepLink', 'Failed to prefill Gist details for save-snippet', {
          gistId,
          error: error instanceof Error ? error.message : String(error),
        });
        const formatted = formatDeepLinkGistError(error, activeLanguage);
        return {
          ok: false,
          errorCode: formatted.errorCode,
          errorMessage: formatted.message,
          ...(formatted.messageKey ? { errorKey: formatted.messageKey } : {}),
        };
      }
    },
    [],
  );

  const saveQuickSnippet = useCallback(
    async (payload: QuickSnippetSavePayload): Promise<boolean> => {
      const { isAuthenticated, githubToken, language, updateGist, setCurrentView } =
        useAppStore.getState();
      const activeLanguage = language || 'en';
      const t = makeT(activeLanguage, 'repositories');

      if (!isAuthenticated || !githubToken) {
        dialogRef.current?.toast(t('deepLink.sign-in-required'), 'error');
        return false;
      }

      try {
        const api = createGitHubApiService(githubToken);
        const created = await api.createGist({
          description: payload.description.trim(),
          public: payload.isPublic,
          files: [
            {
              filename: payload.filename.trim() || 'snippet.txt',
              content: payload.content,
            },
          ],
        });
        updateGist?.(created);
        setCurrentView?.('gists');
        void forceSyncToBackend().catch((err: unknown) => {
          logger.warn('deepLink', 'Backend sync failed after save-snippet', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
        const body = t('app:quickSnippetDialog.saved-success');
        dialogRef.current?.toast(body, 'success');
        notify(activeLanguage, body);
        setSnippetRequest(null);
        return true;
      } catch (error) {
        logger.errorFromError('deepLink', 'Failed to create Gist snippet via deep link', error);
        const errorMessage = formatDeepLinkGistError(error, activeLanguage).message;
        dialogRef.current?.toast(
          t('app:quickSnippetDialog.save-failed', { error: errorMessage }),
          'error',
        );
        return false;
      }
    },
    [notify],
  );

  // Kept referentially stable so the subscription effect below is not torn down (dropping
  // queued events) whenever the callbacks it depends on change identity.
  const handleEventRef = useRef<((event: DeepLinkEvent) => void) | null>(null);
  handleEventRef.current = (event: DeepLinkEvent) => {
    if (!event?.id || handledIdsRef.current.has(event.id)) {
      return;
    }
    handledIdsRef.current.add(event.id);
    if (handledIdsRef.current.size > MAX_HANDLED_IDS) {
      const oldest = handledIdsRef.current.values().next().value;
      if (oldest !== undefined) {
        handledIdsRef.current.delete(oldest);
      }
    }

    const { isAuthenticated, githubToken, user, language } = useAppStore.getState();
    const activeLanguage = language || 'en';
    const t = makeT(activeLanguage, 'repositories');

    if (!event.ok) {
      dialogRef.current?.toast(t(`deepLink.${event.errorCode}`), 'error');
      return;
    }

    if (!isAuthenticated || !githubToken) {
      void desktopBridge.show();
      const message = t('deepLink.sign-in-required');
      dialogRef.current?.toast(message, 'error');
      if ((event.action === 'add-repo' && event.star) || event.action === 'watch-release') {
        notify(activeLanguage, message);
      }
      return;
    }

    if (event.action === 'batch-star') {
      setPreviewRequest({ id: event.id, text: event.content });
      return;
    }

    if (event.action === 'save-snippet') {
      setSnippetRequest({
        id: event.id,
        gistUrl: event.gistUrl,
        gistId: event.gistId,
        title: event.title,
        filename: event.filename,
        content: event.content,
        isPublic: event.isPublic,
      });
      return;
    }

    if (event.action === 'open-repo') {
      processOpenRepoEvent(event);
      return;
    }

    const session: InitiatingSession = {
      token: githubToken,
      userId: user?.id ?? null,
    };

    if (event.action === 'watch-release') {
      starQueueRef.current = starQueueRef.current
        .catch(() => undefined)
        .then(() => processWatchReleaseEvent(event, session));
      return;
    }

    if (!event.star) {
      setPreviewRequest({ id: event.id, text: event.repoUrl });
      return;
    }

    // Serialize star=true requests so rapid deep links never race forceSyncToBackend.
    starQueueRef.current = starQueueRef.current
      .catch(() => undefined)
      .then(() => processStarEvent(event, session));
  };
  const handleEvent = useCallback((event: DeepLinkEvent) => {
    handleEventRef.current?.(event);
  }, []);

  const handleBannerStarRepo = useCallback(
    (repositoryFullName: string, repoUrl: string) => {
      setActiveBanner((current) => {
        markBannerConsumed(current);
        return null;
      });
      const { isAuthenticated, githubToken, user } = useAppStore.getState();
      if (!isAuthenticated || !githubToken) return;
      const session: InitiatingSession = { token: githubToken, userId: user?.id ?? null };
      const syntheticEvent: DeepLinkAddRepoEvent = {
        id: `cb-star-${Date.now()}`,
        ok: true,
        action: 'add-repo',
        repositoryFullName,
        repoUrl,
        star: true,
        receivedAt: new Date().toISOString(),
      };
      starQueueRef.current = starQueueRef.current
        .catch(() => undefined)
        .then(() => processStarEvent(syntheticEvent, session));
    },
    [markBannerConsumed, processStarEvent],
  );

  const handleBannerWatchRelease = useCallback(
    (repositoryFullName: string, repoUrl: string) => {
      setActiveBanner((current) => {
        markBannerConsumed(current);
        return null;
      });
      const { isAuthenticated, githubToken, user } = useAppStore.getState();
      if (!isAuthenticated || !githubToken) return;
      const session: InitiatingSession = { token: githubToken, userId: user?.id ?? null };
      const syntheticEvent: DeepLinkWatchReleaseEvent = {
        id: `cb-watch-${Date.now()}`,
        ok: true,
        action: 'watch-release',
        repositoryFullName,
        repoUrl,
        receivedAt: new Date().toISOString(),
      };
      starQueueRef.current = starQueueRef.current
        .catch(() => undefined)
        .then(() => processWatchReleaseEvent(syntheticEvent, session));
    },
    [markBannerConsumed, processWatchReleaseEvent],
  );

  const handleBannerOpenRepo = useCallback(
    (repositoryFullName: string, repoUrl: string) => {
      setActiveBanner((current) => {
        markBannerConsumed(current);
        return null;
      });
      processOpenRepoEvent({
        id: `cb-open-${Date.now()}`,
        ok: true,
        action: 'open-repo',
        repositoryFullName,
        repoUrl,
        receivedAt: new Date().toISOString(),
      });
    },
    [markBannerConsumed, processOpenRepoEvent],
  );

  const handleBannerSaveSnippet = useCallback(
    (gistUrl: string, gistId: string) => {
      setActiveBanner((current) => {
        markBannerConsumed(current);
        return null;
      });
      setSnippetRequest({
        id: `cb-snippet-${Date.now()}`,
        gistUrl,
        gistId,
        title: '',
        filename: '',
        content: '',
        isPublic: false,
      });
    },
    [markBannerConsumed],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!hasHydrated || !deepLinkBridge.isSupported()) {
      return;
    }

    activeEventHandler = handleEvent;

    const unsubscribe = deepLinkBridge.onOpen((event) => {
      if (activeEventHandler) {
        activeEventHandler(event);
      } else {
        pendingEventsBuffer.push(event);
      }
    });

    // Deferred flush: when two hosts overlap (login screen → app shell), the outgoing host's
    // cleanup can run while another host has already published a handler whose own effect
    // cleanup is still missing. Flushing synchronously there threw out of the IPC listener and
    // lost the buffered events; flush after mount instead.
    flushBufferedEvents();

    if (!consumePendingInFlight) {
      consumePendingInFlight = deepLinkBridge
        .consumePending()
        .then((events) => {
          if (events.length === 0) return;
          pendingEventsBuffer.push(...events);
          flushBufferedEvents();
        })
        .catch((error: unknown) => {
          logger.errorFromError('deepLink', 'Failed to consume pending deep links', error);
        })
        .finally(() => {
          consumePendingInFlight = null;
        });
    }

    return () => {
      if (activeEventHandler === handleEvent) {
        activeEventHandler = null;
      }
      unsubscribe();
    };
  }, [hasHydrated, handleEvent]);

  useEffect(() => {
    if (!hasHydrated || typeof desktopBridge.onClipboardLinkDetected !== 'function') {
      return;
    }
    const unsubscribe = desktopBridge.onClipboardLinkDetected((event) => {
      if (!event?.normalizedUrl) return;
      const { isAuthenticated, githubToken } = useAppStore.getState();
      if (!isAuthenticated || !githubToken) return;
      const dedupeKey = {
        normalizedUrl: event.normalizedUrl,
        contentHash: event.contentHash,
      };
      if (!clipboardDedupeRef.current.shouldPrompt(dedupeKey)) {
        return;
      }
      setActiveBanner({ mode: 'clipboard', event });
    });
    return () => {
      unsubscribe();
    };
  }, [hasHydrated]);

  const enrichedActiveBanner = useMemo<ActiveLinkBanner | null>(() => {
    if (!activeBanner || activeBanner.mode !== 'clipboard' || activeBanner.event.kind !== 'repo') {
      return activeBanner;
    }
    const targetLower = activeBanner.event.repositoryFullName.toLowerCase();
    const repoList = Array.isArray(repositories) ? repositories : [];
    const existing = repoList.find((repo) => {
      if (repo?.full_name?.toLowerCase() !== targetLower) return false;
      // Tombstones (remote-missing / unstarred archive) stay in the list but are not starred.
      return !repo.star_status || repo.star_status === 'active';
    });
    const isStarred = Boolean(existing);
    const isSubscribed = Boolean(
      existing && releaseSubscriptions instanceof Set && releaseSubscriptions.has(existing.id),
    );
    return {
      ...activeBanner,
      repoContext: { isStarred, isSubscribed },
    };
  }, [activeBanner, repositories, releaseSubscriptions]);

  return {
    previewRequest,
    closePreview,
    snippetRequest,
    closeSnippet,
    fetchGistForSnippet,
    saveQuickSnippet,
    activeBanner: enrichedActiveBanner,
    dismissBanner,
    handleBannerStarRepo,
    handleBannerWatchRelease,
    handleBannerOpenRepo,
    handleBannerSaveSnippet,
  };
}
