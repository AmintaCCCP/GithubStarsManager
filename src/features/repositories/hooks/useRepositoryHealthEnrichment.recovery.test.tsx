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
});
