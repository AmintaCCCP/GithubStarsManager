import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../../../types';
import type { RepositoryHealthEnrichment, RepositoryLicenseChange } from '../../../types/health';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { getRepositoryLicenseChange } from '../../../services/licenseHistoryStorage';
import {
  getCachedHealthEnrichment,
  invalidateCachedHealthEnrichment,
  setCachedHealthEnrichment,
} from '../../../services/repositoryHealthEnrichmentCache';
import { isAbortError } from '../../../utils/abortUtils';
import { toUserFacingError } from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';

export interface UseRepositoryHealthEnrichmentResult {
  enrichment: RepositoryHealthEnrichment | undefined;
  licenseChange: RepositoryLicenseChange | null;
  isLoading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useRepositoryHealthEnrichment(
  repository: Repository | null | undefined,
  enabled: boolean,
): UseRepositoryHealthEnrichmentResult {
  const githubToken = useAppStore((state) => state.githubToken);
  const [enrichment, setEnrichment] = useState<RepositoryHealthEnrichment | undefined>(() =>
    repository ? getCachedHealthEnrichment(repository.id)?.enrichment : undefined,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const repoId = repository?.id;
  const fullName = repository?.full_name;
  const defaultBranch = repository?.default_branch;

  const licenseChange = useMemo(() => {
    void refreshTick;
    return repoId ? getRepositoryLicenseChange(repoId) : null;
  }, [refreshTick, repoId]);

  useEffect(() => {
    void refreshTick;
    if (!repoId || !fullName) {
      setEnrichment(undefined);
      setIsLoading(false);
      setError(null);
      return;
    }

    const cached = getCachedHealthEnrichment(repoId);
    if (cached) {
      setEnrichment(cached.enrichment);
    } else {
      setEnrichment(undefined);
    }

    if (!enabled) {
      setIsLoading(false);
      return;
    }

    const needBase = !cached || cached.baseExpired;
    const needAdvisories = !cached || cached.advisoriesExpired;

    if (!needBase && !needAdvisories) {
      setIsLoading(false);
      setError(null);
      return;
    }

    const [owner, repo] = fullName.split('/');
    if (!owner || !repo) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setError(null);

    const api = createGitHubApiService(githubToken || '');
    api
      .getRepositoryHealthEnrichment(owner, repo, {
        defaultBranch,
        signal: controller.signal,
        includeBase: needBase,
        includeAdvisories: needAdvisories,
      })
      .then((fetched) => {
        if (controller.signal.aborted) return;
        setCachedHealthEnrichment(repoId, fetched, Date.now(), {
          baseUpdated: needBase,
          advisoriesUpdated: needAdvisories,
        });
        const latest = getCachedHealthEnrichment(repoId);
        setEnrichment(latest?.enrichment ?? fetched);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        logger.error('healthEnrichment.fetch', 'Failed to fetch repository health enrichment', {
          repoId,
          fullName,
          error: err,
        });
        setError(toUserFacingError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [defaultBranch, enabled, fullName, githubToken, refreshTick, repoId]);

  const refresh = useCallback(() => {
    if (!repoId) return;
    invalidateCachedHealthEnrichment(repoId);
    setRefreshTick((n) => n + 1);
  }, [repoId]);

  return { enrichment, licenseChange, isLoading, error, refresh };
}
