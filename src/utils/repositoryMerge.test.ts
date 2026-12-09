import { describe, expect, it } from 'vitest';
import type { Repository } from '../types';
import {
  mergeRepositoriesPreservingLocalMetadata,
  stripLocalRepositoryFields,
} from './repositoryMerge';

const createRepository = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: 'A test repository',
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://github.com/avatar.png',
  },
  topics: ['test'],
  ...overrides,
});

describe('repositoryMerge', () => {
  it('preserves a legacy offline category clear against a migrated server row with category_edited_at: null', () => {
    const local = createRepository(1, {
      custom_category: '',
      category_locked: false,
      analyzed_at: '2026-12-01T09:00:00.000Z',
    });
    const remote = createRepository(1, {
      custom_category: 'Old',
      category_locked: true,
      category_edited_at: null,
      analyzed_at: '2026-12-01T10:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBe('');
    expect(merged.category_locked).toBe(false);
  });

  it('lets a genuinely newer server category_edited_at override an unversioned local clear', () => {
    const editAt = '2026-12-02T10:00:00.000Z';
    const local = createRepository(1, {
      custom_category: '',
      category_locked: false,
    });
    const remote = createRepository(1, {
      custom_category: 'Server Category',
      category_locked: true,
      category_edited_at: editAt,
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged).toMatchObject({
      custom_category: 'Server Category',
      category_locked: true,
      category_edited_at: editAt,
    });
  });

  it('avoids torn category/lock state when legacy local has custom_category without category_locked', () => {
    const local = createRepository(1, {
      custom_category: 'Local Category',
      category_locked: undefined,
    });
    const remote = createRepository(1, {
      custom_category: 'Old Server',
      category_locked: true,
      category_edited_at: null,
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBe('Local Category');
    expect(merged.category_locked).toBeUndefined();
  });

  it('avoids torn category/lock state when local analysis is newer than migrated unversioned server snapshot', () => {
    const local = createRepository(1, {
      custom_category: undefined,
      category_locked: false,
      analyzed_at: '2026-12-02T10:00:00.000Z',
    });
    const remote = createRepository(1, {
      custom_category: 'Stale Server Category',
      category_locked: true,
      category_edited_at: null,
      analyzed_at: '2026-12-02T09:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBeUndefined();
    expect(merged.category_locked).toBe(false);
  });

  it('adopts server auto-category when local has no category and server analysis is newer or equal', () => {
    const local = createRepository(1, {
      custom_category: undefined,
      category_locked: false,
    });
    const remote = createRepository(1, {
      custom_category: 'AI Category',
      category_locked: false,
      category_edited_at: null,
      analyzed_at: '2026-12-02T10:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged).toMatchObject({
      custom_category: 'AI Category',
      category_locked: false,
      category_edited_at: null,
    });
  });

  it('strips analysis_reset_at from sync fingerprint projection while preserving or expiring it on merge', () => {
    const resetAt = '2026-12-02T10:00:00.000Z';
    const local = createRepository(1, {
      analysis_reset_at: resetAt,
      forks_count: undefined,
      forks: undefined,
    });
    const remoteCleared = createRepository(1, {
      forks_count: undefined,
      forks: undefined,
      analyzed_at: undefined,
      analysis_failed: false,
    });

    expect(stripLocalRepositoryFields([local])[0].analysis_reset_at).toBeUndefined();

    // Still preserves analysis_reset_at before newer analysis arrives
    const [mergedBeforeAnalysis] = mergeRepositoriesPreservingLocalMetadata([remoteCleared], [local]);
    expect(mergedBeforeAnalysis.analysis_reset_at).toBe(resetAt);

    // Clears analysis_reset_at once incoming analyzed_at is strictly newer
    const remoteAnalyzed = createRepository(1, {
      analyzed_at: '2026-12-02T10:05:00.000Z',
      analysis_failed: false,
    });
    const [mergedAfterAnalysis] = mergeRepositoriesPreservingLocalMetadata([remoteAnalyzed], [local]);
    expect(mergedAfterAnalysis.analysis_reset_at).toBeUndefined();
  });

  it('aligns unlocked auto-category with analyzed_at source when category_edited_at is equal (Minor #15)', () => {
    const editAt = '2026-12-01T10:00:00.000Z';

    // Local analysis is newer -> keep local auto-category even when category_edited_at matches
    const localNewer = createRepository(1, {
      custom_category: 'Local Newer AI',
      category_locked: false,
      category_edited_at: editAt,
      analyzed_at: '2026-12-02T12:00:00.000Z',
    });
    const remoteOlder = createRepository(1, {
      custom_category: 'Server Older AI',
      category_locked: false,
      category_edited_at: editAt,
      analyzed_at: '2026-12-02T10:00:00.000Z',
    });
    const [keptLocal] = mergeRepositoriesPreservingLocalMetadata([remoteOlder], [localNewer]);
    expect(keptLocal).toMatchObject({
      custom_category: 'Local Newer AI',
      category_locked: false,
      category_edited_at: editAt,
    });

    // Incoming analysis is newer and local is unlocked -> adopt incoming auto-category
    const [adoptedIncoming] = mergeRepositoriesPreservingLocalMetadata([localNewer], [remoteOlder]);
    expect(adoptedIncoming).toMatchObject({
      custom_category: 'Local Newer AI',
      category_locked: false,
      category_edited_at: editAt,
    });

    // Incoming analysis is newer but local is locked -> keep local locked category
    const localLocked = createRepository(1, {
      custom_category: 'Pinned Category',
      category_locked: true,
      category_edited_at: editAt,
      analyzed_at: '2026-12-02T10:00:00.000Z',
    });
    const remoteNewer = createRepository(1, {
      custom_category: 'Server Newer AI',
      category_locked: false,
      category_edited_at: editAt,
      analyzed_at: '2026-12-02T12:00:00.000Z',
    });
    const [keptLocked] = mergeRepositoriesPreservingLocalMetadata([remoteNewer], [localLocked]);
    expect(keptLocked).toMatchObject({
      custom_category: 'Pinned Category',
      category_locked: true,
      category_edited_at: editAt,
    });
  });

  it('updates unlocked legacy auto-category when incoming unversioned analysis is strictly newer (Minor #16)', () => {
    const local = createRepository(1, {
      custom_category: 'Old AI Category',
      category_locked: false,
      analyzed_at: '2026-12-01T09:00:00.000Z',
    });
    const remote = createRepository(1, {
      custom_category: 'New AI Category',
      category_locked: false,
      category_edited_at: null,
      analyzed_at: '2026-12-01T10:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged).toMatchObject({
      custom_category: 'New AI Category',
      category_locked: false,
      category_edited_at: null,
    });
  });

  it('always preserves local category_locked === true when both category_edited_at are empty (Minor #17)', () => {
    const local = createRepository(1, {
      custom_category: 'Manually Locked',
      category_locked: true,
      analyzed_at: '2026-12-01T09:00:00.000Z',
    });
    const remote = createRepository(1, {
      custom_category: 'New Server Category',
      category_locked: false,
      category_edited_at: null,
      analyzed_at: '2026-12-01T10:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBe('Manually Locked');
    expect(merged.category_locked).toBe(true);
  });

  it('always preserves local explicit legacy clear (custom_category === "") when both category_edited_at are empty (Minor #18)', () => {
    const local = createRepository(1, {
      custom_category: '',
      category_locked: false,
      analyzed_at: '2026-12-01T09:00:00.000Z',
    });
    const remote = createRepository(1, {
      custom_category: 'Server AI Category',
      category_locked: false,
      category_edited_at: null,
      analyzed_at: '2026-12-01T10:00:00.000Z',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBe('');
    expect(merged.category_locked).toBe(false);
  });

  it('preserves local category and lock atomically without splitting when neither side has newer analysis or edit timestamp', () => {
    const local = createRepository(1, {
      custom_category: undefined,
      category_locked: false,
    });
    const remote = createRepository(1, {
      custom_category: 'Server Category',
      category_locked: true,
      category_edited_at: null,
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([remote], [local]);
    expect(merged.custom_category).toBeUndefined();
    expect(merged.category_locked).toBe(false);
  });
});
