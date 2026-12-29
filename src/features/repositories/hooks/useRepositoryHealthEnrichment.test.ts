import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import {
  clearAllRepositoryLicenseHistory,
  recordLicenseChangesFromSync,
} from '../../../services/licenseHistoryStorage';
import {
  clearHealthEnrichmentCache,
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
  id: 101,
  name: 'repo-a',
  full_name: 'octo/repo-a',
  description: 'Demo repo',
  html_url: 'https://github.com/octo/repo-a',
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

describe('useRepositoryHealthEnrichment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearHealthEnrichmentCache();
    clearAllRepositoryLicenseHistory();
  });

  it('continues serving fresh TTL cache for another repository after manually refreshing the current repository', async () => {
    const repoA = makeRepo({ id: 101, name: 'repo-a', full_name: 'octo/repo-a' });
    const repoB = makeRepo({ id: 202, name: 'repo-b', full_name: 'octo/repo-b' });

    // Pre-populate fresh cache for repoB
    setCachedHealthEnrichment(
      repoB.id,
      {
        hasSecurityPolicy: true,
        securityAdvisories: [],
        commitActivity52w: Array.from({ length: 52 }, () => 2),
        commitActivityStatus: 'ready',
      },
      Date.now(),
    );

    getRepositoryHealthEnrichmentMock
      .mockResolvedValueOnce({
        hasSecurityPolicy: false,
        securityAdvisories: [],
        commitActivity52w: Array.from({ length: 52 }, () => 1),
        commitActivityStatus: 'ready',
      })
      .mockResolvedValueOnce({
        hasSecurityPolicy: true,
        securityAdvisories: [],
        commitActivity52w: Array.from({ length: 52 }, () => 5),
        commitActivityStatus: 'ready',
      });

    const { result, rerender } = renderHook(
      ({ repository, enabled }: { repository: Repository; enabled: boolean }) =>
        useRepositoryHealthEnrichment(repository, enabled),
      { initialProps: { repository: repoA, enabled: true } },
    );

    // 1. Initial fetch for uncached repoA
    await waitFor(() => {
      expect(result.current.enrichment?.hasSecurityPolicy).toBe(false);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(1);

    // 2. Manual refresh invalidates repoA and refetches once
    act(() => {
      result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.enrichment?.hasSecurityPolicy).toBe(true);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(2);

    // 3. Switching to already-cached repoB must hit TTL cache without refetching
    rerender({ repository: repoB, enabled: true });
    await waitFor(() => {
      expect(result.current.enrichment?.commitActivity52w?.[0]).toBe(2);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(2);

    // 4. Collapsing and re-expanding repoA must also hit TTL cache without refetching
    rerender({ repository: repoA, enabled: false });
    rerender({ repository: repoA, enabled: true });
    await waitFor(() => {
      expect(result.current.enrichment?.commitActivity52w?.[0]).toBe(5);
    });
    expect(getRepositoryHealthEnrichmentMock).toHaveBeenCalledTimes(2);
  });

  it('exposes licenseChange through the hook without requiring components to import services directly', () => {
    const repo = makeRepo({ id: 303, license: 'BSL-1.1' });
    recordLicenseChangesFromSync(
      [makeRepo({ id: 303, license: 'MIT' })],
      [repo],
      '2026-02-01T00:00:00Z',
    );

    const { result } = renderHook(() => useRepositoryHealthEnrichment(repo, false));
    expect(result.current.licenseChange).toEqual({
      previousLicense: 'MIT',
      currentLicense: 'BSL-1.1',
      detectedAt: '2026-02-01T00:00:00Z',
    });
  });
});
