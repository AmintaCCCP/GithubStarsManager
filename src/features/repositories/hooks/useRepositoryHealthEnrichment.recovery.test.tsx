import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import {
  clearHealthEnrichmentCache,
  COMMIT_ACTIVITY_COMPUTING_TTL_MS,
  getCachedHealthEnrichment,
  setCachedHealthEnrichment,
} from '../../../services/repositoryHealthEnrichmentCache';
import { useRepositoryHealthEnrichment } from './useRepositoryHealthEnrichment';

const getRepositoryHealthEnrichmentMock = vi.fn();

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getRepositoryHealthEnrichment: getRepositoryHealthEnrichmentMock,
  }),
}));

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 501,
  name: 'health-repo',
  full_name: 'octo/health-repo',
  description: 'Demo repo',
  html_url: 'https://github.com/octo/health-repo',
  stargazers_count: 100,
  forks: 10,
  forks_count: 10,
  open_issues_count: 2,
  language: 'TypeScript',
  topics: [],
  created_at: '2023-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: {
    login: 'octo',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
  },
  ...overrides,
});

describe('useRepositoryHealthEnrichment error classification, conditional cache & 202 TTL', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearHealthEnrichmentCache();
  });

  it('sets errorDetail and does not persist empty cache when initial fetch fails', async () => {
    const repo = makeRepo();
    getRepositoryHealthEnrichmentMock.mockRejectedValueOnce(
      new Error('GitHub API 401: Bad credentials'),
    );

    const { result } = renderHook(() => useRepositoryHealthEnrichment(repo, true));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.errorDetail).not.toBeNull();
    });

    expect(result.current.enrichment).toBeUndefined();
    expect(getCachedHealthEnrichment(repo.id)).toBeNull();
  });

  it('preserves previous cached snapshot when manual refresh fails', async () => {
    const repo = makeRepo();
    setCachedHealthEnrichment(
      repo.id,
      {
        hasSecurityPolicy: true,
        securityAdvisories: [],
        commitActivity52w: Array.from({ length: 52 }, () => 3),
        commitActivityStatus: 'ready',
      },
      Date.now(),
    );

    getRepositoryHealthEnrichmentMock.mockRejectedValueOnce(new Error('Failed to fetch'));

    const { result } = renderHook(() => useRepositoryHealthEnrichment(repo, true));
    expect(result.current.enrichment?.hasSecurityPolicy).toBe(true);

    act(() => {
      result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.errorDetail).not.toBeNull();
    });

    // Cached snapshot must remain intact
    expect(result.current.enrichment?.hasSecurityPolicy).toBe(true);
    expect(result.current.enrichment?.commitActivity52w?.[0]).toBe(3);
    expect(getCachedHealthEnrichment(repo.id)?.enrichment.hasSecurityPolicy).toBe(true);
  });

  it('expires base cache after 2 minutes when commitActivityStatus is computing (HTTP 202)', () => {
    const repo = makeRepo({ id: 502 });
    const t0 = 1_700_000_000_000;
    setCachedHealthEnrichment(
      repo.id,
      {
        hasSecurityPolicy: true,
        commitActivityStatus: 'computing',
      },
      t0,
    );

    const beforeExpiry = getCachedHealthEnrichment(
      repo.id,
      t0 + COMMIT_ACTIVITY_COMPUTING_TTL_MS - 1000,
    );
    expect(beforeExpiry?.baseExpired).toBe(false);

    const afterExpiry = getCachedHealthEnrichment(
      repo.id,
      t0 + COMMIT_ACTIVITY_COMPUTING_TTL_MS + 1000,
    );
    expect(afterExpiry?.baseExpired).toBe(true);
  });

  it('caches securityAdvisories=null from initial 404 so subsequent includeBase:false pass does not refetch or error', async () => {
    const repo = makeRepo({ id: 503 });
    getRepositoryHealthEnrichmentMock.mockResolvedValueOnce({
      hasReadme: true,
      commitActivityStatus: 'computing',
      securityAdvisories: null,
      fetchedAt: new Date().toISOString(),
    });

    const { result, unmount } = renderHook(() => useRepositoryHealthEnrichment(repo, true));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.errorDetail).toBeNull();
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(1);
    const cachedAfterPass1 = getCachedHealthEnrichment(repo.id);
    expect(cachedAfterPass1?.enrichment.securityAdvisories).toBeNull();
    expect(cachedAfterPass1?.advisoriesExpired).toBe(false);

    unmount();

    // Second pass within TTL does not refetch advisories or error
    const { result: result2 } = renderHook(() => useRepositoryHealthEnrichment(repo, true));
    await waitFor(() => {
      expect(result2.current.isLoading).toBe(false);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(1);
    expect(result2.current.errorDetail).toBeNull();
  });

  it('caches advisories null on includeBase:false, includeAdvisories:true pass and stops refetching', async () => {
    const repo = makeRepo({ id: 504 });
    // Seed base-only cache with advisories un-fetched (advisoriesFetchedAt = 0)
    setCachedHealthEnrichment(
      repo.id,
      {
        hasReadme: true,
        commitActivityStatus: 'ready',
        commitActivity52w: Array.from({ length: 52 }, () => 1),
      },
      Date.now(),
      { baseUpdated: true, advisoriesUpdated: false },
    );

    getRepositoryHealthEnrichmentMock.mockResolvedValueOnce({
      securityAdvisories: null,
      fetchedAt: new Date().toISOString(),
    });

    const { result, unmount } = renderHook(() => useRepositoryHealthEnrichment(repo, true));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledWith(
      'octo',
      'health-repo',
      expect.objectContaining({
        includeBase: false,
        includeAdvisories: true,
      }),
    );
    expect(getCachedHealthEnrichment(repo.id)?.advisoriesExpired).toBe(false);
    expect(getCachedHealthEnrichment(repo.id)?.enrichment.securityAdvisories).toBeNull();
    expect(result.current.errorDetail).toBeNull();

    unmount();

    const { result: result2 } = renderHook(() => useRepositoryHealthEnrichment(repo, true));
    await waitFor(() => {
      expect(result2.current.isLoading).toBe(false);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(1);
    expect(result2.current.errorDetail).toBeNull();
  });

  it('does not cache an empty base snapshot when only commitActivityStatus=computing is returned', async () => {
    const repo = makeRepo({ id: 505 });
    getRepositoryHealthEnrichmentMock.mockResolvedValueOnce({
      commitActivity52w: null,
      commitActivityStatus: 'computing',
      fetchedAt: new Date().toISOString(),
    });

    const { result } = renderHook(() => useRepositoryHealthEnrichment(repo, true));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(getCachedHealthEnrichment(repo.id)).toBeNull();
  });
});
