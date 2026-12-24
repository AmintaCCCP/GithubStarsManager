import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { useUnindexedRepoCount, useVectorIndexCounts } from './useUnindexedRepoCount';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  needsReindex: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  LEGACY_EMBEDDING_FORMAT_VERSION: 1,
  isKnownEmbeddingFormatVersion: (value: unknown) => value === 1 || value === 2 || value === 3,
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../services/vectorSearchService', () => ({
  EMBEDDING_FORMAT_VERSION: 3,
  needsReindex: mocks.needsReindex,
}));

const makeRepo = (overrides: Partial<Repository> & { id: number }): Repository =>
  ({
    name: `repo-${overrides.id}`,
    full_name: `owner/repo-${overrides.id}`,
    owner: { login: 'owner' },
    analyzed_at: '2026-08-25T00:00:00.000Z',
    analysis_failed: false,
    license: null,
    ...overrides,
  }) as Repository;

let storeState = {
  repositories: [] as Repository[],
  vectorSearchConfig: { embeddingFormatVersion: 3, enabled: true },
};

const mockUseAppStore = vi.mocked(useAppStore);

describe('useUnindexedRepoCount / useVectorIndexCounts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = {
      repositories: [],
      vectorSearchConfig: { embeddingFormatVersion: 3, enabled: true },
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    mocks.needsReindex.mockReturnValue(false);
  });

  it('returns 0 unindexedRepoCount when vector search is disabled', () => {
    storeState.vectorSearchConfig = { embeddingFormatVersion: 3, enabled: false };
    storeState.repositories = [makeRepo({ id: 1 }), makeRepo({ id: 2 })];
    mocks.needsReindex.mockReturnValue(true);

    const { result } = renderHook(() => useVectorIndexCounts());
    expect(result.current.unindexedRepoCount).toBe(0);
    expect(result.current.incrementalTargetCount).toBe(2);

    const { result: badgeResult } = renderHook(() => useUnindexedRepoCount());
    expect(badgeResult.current).toBe(0);
  });

  it('counts only analyzed non-failed repos needing reindex and deduplicates by id', () => {
    storeState.repositories = [
      makeRepo({ id: 1 }),
      makeRepo({ id: 1, last_edited: '2026-08-26T00:00:00.000Z' }),
      makeRepo({ id: 2, analyzed_at: undefined }),
      makeRepo({ id: 3, analysis_failed: true }),
      makeRepo({ id: 4 }),
    ];
    mocks.needsReindex.mockImplementation(
      (repo: Repository) => repo.id === 1 && Boolean(repo.last_edited),
    );

    const { result } = renderHook(() => useVectorIndexCounts());
    expect(result.current.unindexedRepoCount).toBe(1);
    expect(result.current.incrementalTargetCount).toBe(1);
  });

  it('treats legacy/unknown embeddingFormatVersion as formatVersionChanged', () => {
    storeState.vectorSearchConfig = { embeddingFormatVersion: 1, enabled: true };
    storeState.repositories = [makeRepo({ id: 1 }), makeRepo({ id: 2 })];
    mocks.needsReindex.mockImplementation((_repo: Repository, changed: boolean) => changed);

    const { result } = renderHook(() => useVectorIndexCounts());
    expect(result.current.incrementalTargetCount).toBe(2);
    expect(result.current.unindexedRepoCount).toBe(2);
  });
});
