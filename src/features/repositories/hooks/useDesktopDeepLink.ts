import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { makeT } from '../../../i18n/useT';
import {
  deepLinkBridge,
  desktopBridge,
  type DeepLinkAddRepoEvent,
  type DeepLinkEvent,
} from '../../../services/electronProxy';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import {
  GitHubTokenPermissionError,
  isGitHubArchivedRepositoryError,
} from '../../../services/githubApi';
import { forceSyncToBackend } from '../../../services/autoSync';
import { logger } from '../../../services/logger';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { findIdentityMatch } from '../../../utils/repositoryIdentity';
import type { Repository } from '../../../types';

const MAX_HANDLED_IDS = 500;

export interface DeepLinkPreviewRequest {
  id: string;
  text: string;
}

export interface UseDesktopDeepLinkOptions {
  hasHydrated: boolean;
}

export interface UseDesktopDeepLinkResult {
  previewRequest: DeepLinkPreviewRequest | null;
  closePreview: () => void;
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

/**
 * Subscribes to desktop URL scheme (`github-stars-manager://`) events once the
 * store has hydrated, starring repositories directly when `star=true` or opening
 * the batch import preview dialog when `star=false`.
 */
export function useDesktopDeepLink({ hasHydrated }: UseDesktopDeepLinkOptions): UseDesktopDeepLinkResult {
  const dialog = useOptionalDialog();
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;

  const [previewRequest, setPreviewRequest] = useState<DeepLinkPreviewRequest | null>(null);
  const handledIdsRef = useRef<Set<string>>(new Set());
  const starQueueRef = useRef<Promise<void>>(Promise.resolve());

  const closePreview = useCallback(() => {
    setPreviewRequest(null);
  }, []);

  const notify = useCallback((language: string, body: string) => {
    const t = makeT(language, 'repositories');
    void deepLinkBridge.notifyResult({
      title: t('deepLink.notification-title'),
      body,
    });
  }, []);

  const processStarEvent = useCallback(async (event: DeepLinkAddRepoEvent) => {
    const { isAuthenticated, githubToken, language, repositories, addRepository } = useAppStore.getState();
    const activeLanguage = language || 'en';
    const t = makeT(activeLanguage, 'repositories');

    if (!isAuthenticated || !githubToken) {
      void desktopBridge.show();
      const message = t('deepLink.sign-in-required');
      dialogRef.current?.toast(message, 'error');
      notify(activeLanguage, message);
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
      const api = createGitHubApiService(githubToken);
      const detail = await api.getRepositoryDetails(owner, repo);
      const alreadyStarred = await api.isRepositoryStarred(detail.owner.login, detail.name);

      if (alreadyStarred) {
        const existing = findIdentityMatch(
          { id: detail.id, full_name: detail.full_name },
          repositories,
        );
        addRepository({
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
      addRepository({
        ...detail,
        starred_at: new Date().toISOString(),
      } as Repository);

      try {
        await forceSyncToBackend({ reportFailures: true });
        const body = t('deepLink.starred-success', { repo: detail.full_name });
        dialogRef.current?.toast(body, 'success');
        notify(activeLanguage, body);
      } catch (syncError) {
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
  }, [notify]);

  const handleEvent = useCallback((event: DeepLinkEvent) => {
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

    const { isAuthenticated, githubToken, language } = useAppStore.getState();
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
      if (event.action === 'add-repo' && event.star) {
        notify(activeLanguage, message);
      }
      return;
    }

    if (event.action === 'batch-star') {
      setPreviewRequest({ id: event.id, text: event.content });
      return;
    }

    if (!event.star) {
      setPreviewRequest({ id: event.id, text: event.repoUrl });
      return;
    }

    // Serialize star=true requests so rapid deep links never race forceSyncToBackend.
    starQueueRef.current = starQueueRef.current
      .catch(() => undefined)
      .then(() => processStarEvent(event));
  }, [notify, processStarEvent]);

  useEffect(() => {
    if (!hasHydrated || !deepLinkBridge.isSupported()) {
      return;
    }

    let active = true;
    const unsubscribe = deepLinkBridge.onOpen((event) => {
      if (!active) return;
      handleEvent(event);
    });

    void deepLinkBridge.consumePending().then((events) => {
      if (!active) return;
      for (const event of events) {
        handleEvent(event);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [hasHydrated, handleEvent]);

  return { previewRequest, closePreview };
}
