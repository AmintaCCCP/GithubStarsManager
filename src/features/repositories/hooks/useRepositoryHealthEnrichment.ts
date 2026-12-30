import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../../../types';
import type { RepositoryHealthEnrichment, RepositoryLicenseChange } from '../../../types/health';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { getRepositoryLicenseChange } from '../../../services/licenseHistoryStorage';
import {
  getCachedHealthEnrichment,
  setCachedHealthEnrichment,
} from '../../../services/repositoryHealthEnrichmentCache';
import { isAbortError } from '../../../utils/abortUtils';
import {
  toUserFacingErrorDetail,
  type UserFacingErrorDetail,
} from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';

export interface UseRepositoryHealthEnrichmentResult {
  enrichment: RepositoryHealthEnrichment | undefined;
  licenseChange: RepositoryLicenseChange | null;
  isLoading: boolean;
  error: string | null;
  errorDetail: UserFacingErrorDetail | null;
  refresh: () => void;
}

function hasBaseEnrichmentData(enrichment: RepositoryHealthEnrichment): boolean {
  return (
    enrichment.hasReadme !== undefined ||
    enrichment.hasSecurityPolicy !== undefined ||
    enrichment.hasDocs !== undefined ||
    enrichment.latestCommitAt !== undefined ||
    enrichment.recentCommitCount !== undefined ||
    enrichment.contributors !== undefined ||
    enrichment.hasCI !== undefined ||
    enrichment.closedIssues !== undefined ||
    enrichment.commitActivityStatus === 'ready' ||
    enrichment.commitActivityStatus === 'computing'
  );
}

export function useRepositoryHealthEnrichment(
  repository: Repository | null | undefined,
  enabled: boolean,
): UseRepositoryHealthEnrichmentResult {
  const githubToken = useAppStore((state) => state.githubToken);
  const language = useAppStore((state) => state.language);
  const [enrichment, setEnrichment] = useState<RepositoryHealthEnrichment | undefined>(() =>
    repository ? getCachedHealthEnrichment(repository.id)?.enrichment : undefined,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorDetail, setErrorDetail] = useState<UserFacingErrorDetail | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const forceRefreshRef = useRef<{ repoId: number; tick: number } | null>(null);

  const repoId = repository?.id;
  const fullName = repository?.full_name;
  const defaultBranch = repository?.default_branch;

  const licenseChange = useMemo(() => {
    void refreshTick;
    return repoId ? getRepositoryLicenseChange(repoId) : null;
  }, [refreshTick, repoId]);

  useEffect(() => {
    if (!repoId || !fullName) {
      setEnrichment(undefined);
      setIsLoading(false);
      setErrorDetail(null);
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

    const isForcedRefresh =
      forceRefreshRef.current !== null &&
      forceRefreshRef.current.repoId === repoId &&
      forceRefreshRef.current.tick === refreshTick;
    if (isForcedRefresh) {
      forceRefreshRef.current = null;
    }
    const needBase = isForcedRefresh || !cached || cached.baseExpired;
    const needAdvisories = isForcedRefresh || !cached || cached.advisoriesExpired;

    if (!needBase && !needAdvisories) {
      setIsLoading(false);
      setErrorDetail(null);
      return;
    }

    const [owner, repo] = fullName.split('/');
    if (!owner || !repo) return;

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoading(true);
    setErrorDetail(null);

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
        const baseUpdated = needBase && hasBaseEnrichmentData(fetched);
        const advisoriesUpdated = needAdvisories && fetched.securityAdvisories !== undefined;
        if (baseUpdated || advisoriesUpdated) {
          setCachedHealthEnrichment(repoId, fetched, Date.now(), {
            baseUpdated,
            advisoriesUpdated,
          });
          const latest = getCachedHealthEnrichment(repoId);
          setEnrichment(latest?.enrichment ?? fetched);
        }
        setErrorDetail(null);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        logger.error('healthEnrichment.fetch', 'Failed to fetch repository health enrichment', {
          repoId,
          fullName,
          error: err,
        });
        setErrorDetail(toUserFacingErrorDetail(err, language));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [defaultBranch, enabled, fullName, githubToken, language, refreshTick, repoId]);

  const refresh = useCallback(() => {
    if (!repoId) return;
    setRefreshTick((n) => {
      const next = n + 1;
      forceRefreshRef.current = { repoId, tick: next };
      return next;
    });
  }, [repoId]);

  return {
    enrichment,
    licenseChange,
    isLoading,
    error: errorDetail?.message ?? null,
    errorDetail,
    refresh,
  };
}
