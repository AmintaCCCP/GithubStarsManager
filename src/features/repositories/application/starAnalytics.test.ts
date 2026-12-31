import { describe, expect, it } from 'vitest';
import type { Category, Repository } from '../../../types';
import {
  computeStarAnalytics,
  formatTombstoneNotesMarkdown,
  getStarHygieneCandidates,
  hasLocalRepositoryAssets,
  isActiveStarredRepository,
  isTombstonedRepository,
  resolveRepositoryGitHubUrl,
} from './starAnalytics';

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 1,
    name: 'demo',
    full_name: 'owner/demo',
    description: 'Demo repository',
    html_url: 'https://github.com/owner/demo',
    stargazers_count: 100,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    pushed_at: '2025-01-01T00:00:00Z',
    starred_at: '2025-01-15T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: ['react', 'vite'],
    license: 'MIT',
    ...overrides,
  };
}

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'frontend', name: 'Frontend', icon: 'code', keywords: ['react'] },
];

describe('starAnalytics', () => {
  it('detects local assets and tombstone statuses accurately', () => {
    const plain = makeRepo({ id: 1 });
    const withNotes = makeRepo({ id: 2, custom_notes: 'Keep for reference' });
    const tombstone = makeRepo({ id: 3, star_status: 'missing_remote' });

    expect(hasLocalRepositoryAssets(plain)).toBe(false);
    expect(hasLocalRepositoryAssets(withNotes)).toBe(true);
    expect(isActiveStarredRepository(plain)).toBe(true);
    expect(isActiveStarredRepository(tombstone)).toBe(false);
    expect(isTombstonedRepository(tombstone)).toBe(true);
  });

  it('computes active analytics while isolating tombstones from active distributions', () => {
    const now = new Date('2025-06-01T00:00:00Z');
    const repos: Repository[] = [
      makeRepo({
        id: 1,
        language: 'TypeScript',
        ai_summary: 'Summary 1',
        vector_indexed_at: '2025-05-01T00:00:00Z',
        custom_category: 'Frontend',
      }),
      makeRepo({
        id: 2,
        language: 'Rust',
        archived: true,
        pushed_at: '2022-01-01T00:00:00Z',
        license: 'Apache-2.0',
      }),
      makeRepo({
        id: 3,
        language: 'Go',
        star_status: 'missing_remote',
        custom_notes: 'Deleted upstream',
      }),
    ];

    const overview = computeStarAnalytics(repos, categories, now);
    expect(overview.coverage.totalActive).toBe(2);
    expect(overview.coverage.aiSummarizedCount).toBe(1);
    expect(overview.coverage.vectorIndexedCount).toBe(1);
    expect(overview.coverage.archivedCount).toBe(1);
    expect(overview.tombstones).toHaveLength(1);
    expect(overview.tombstones[0].id).toBe(3);
    expect(overview.languages.map((b) => b.key)).toEqual(['Rust', 'TypeScript']);
    expect(overview.monthlyGrowth).toHaveLength(12);
    expect(overview.hygieneCandidates).toHaveLength(1);
    expect(overview.hygieneCandidates[0].reason).toBe('both');
  });

  it('identifies archived and stale hygiene candidates and formats tombstone Markdown', () => {
    const now = new Date('2025-06-01T00:00:00Z');
    const repos: Repository[] = [
      makeRepo({
        id: 1,
        full_name: 'a/archived',
        archived: true,
        pushed_at: '2025-05-01T00:00:00Z',
      }),
      makeRepo({ id: 2, full_name: 'b/stale', archived: false, pushed_at: '2022-01-01T00:00:00Z' }),
      makeRepo({
        id: 3,
        full_name: 'c/healthy',
        archived: false,
        pushed_at: '2025-05-01T00:00:00Z',
      }),
    ];

    const candidates = getStarHygieneCandidates(repos, now);
    expect(candidates.map((c) => c.repo.id)).toEqual([1, 2]);
    expect(candidates[0].reason).toBe('archived');
    expect(candidates[1].reason).toBe('stale');

    const md = formatTombstoneNotesMarkdown([
      makeRepo({
        id: 9,
        full_name: 'org/vanished',
        star_status: 'missing_remote',
        custom_notes: 'Important migration notes',
        ai_summary: 'Great tool',
      }),
    ]);
    expect(md).toContain('org/vanished');
    expect(md).toContain('Important migration notes');
    expect(md).toContain('Great tool');
  });

  it('resolves repository GitHub URL from html_url or falls back to full_name', () => {
    expect(
      resolveRepositoryGitHubUrl({
        html_url: 'https://github.com/owner/demo',
        full_name: 'owner/demo',
      }),
    ).toBe('https://github.com/owner/demo');

    // Allows custom / GitHub Enterprise / local HTTP(S) hosts without SSRF restrictions
    expect(
      resolveRepositoryGitHubUrl({
        html_url: 'http://localhost:3000/org/internal-tool',
        full_name: 'org/internal-tool',
      }),
    ).toBe('http://localhost:3000/org/internal-tool');

    // Falls back to https://github.com/{full_name} when html_url is missing, empty, whitespace, or invalid
    expect(
      resolveRepositoryGitHubUrl({
        html_url: '',
        full_name: 'owner/fallback-repo',
      }),
    ).toBe('https://github.com/owner/fallback-repo');
    expect(
      resolveRepositoryGitHubUrl({
        html_url: '   ',
        full_name: '/owner/trimmed-repo/',
      }),
    ).toBe('https://github.com/owner/trimmed-repo');
    expect(
      resolveRepositoryGitHubUrl({
        html_url: 'not-a-valid-url',
        full_name: 'owner/malformed-url',
      }),
    ).toBe('https://github.com/owner/malformed-url');
    expect(
      resolveRepositoryGitHubUrl({
        html_url: 'javascript:alert(1)',
        full_name: 'owner/unsafe-scheme',
      }),
    ).toBe('https://github.com/owner/unsafe-scheme');

    // Encodes path segments in the fallback URL
    expect(
      resolveRepositoryGitHubUrl({
        html_url: '',
        full_name: 'owner/repo name',
      }),
    ).toBe('https://github.com/owner/repo%20name');

    // Returns null when both html_url and full_name are unusable
    expect(
      resolveRepositoryGitHubUrl({
        html_url: '',
        full_name: 'invalid-name-without-slash',
      }),
    ).toBeNull();
    expect(
      resolveRepositoryGitHubUrl({
        html_url: '',
        full_name: 'owner/..',
      }),
    ).toBeNull();
  });
});
