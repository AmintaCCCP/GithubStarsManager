import { describe, expect, it } from 'vitest';
import type { Gist, GistFolder, GistSearchFilters } from '../types';
import { UNCATEGORIZED_FOLDER_ID } from './gistFolderUtils';
import {
  aggregateGistLanguages,
  aggregateGistTags,
  extractDescriptionTags,
  filterAndSortGists,
  getGistCategoryItems,
  inferGistCodeLanguage,
  isLocalGist,
  resolveGistAiSearchResults,
  resolveGistEmptyState,
} from './gistUtils';

describe('inferGistCodeLanguage', () => {
  it('uses plaintext for files without an extension', () => {
    expect(inferGistCodeLanguage('mnist1')).toBe('plaintext');
  });

  it('keeps known extensionless filenames', () => {
    expect(inferGistCodeLanguage('Dockerfile')).toBe('dockerfile');
  });

  it('normalizes GitHub Text language to highlight.js plaintext', () => {
    expect(inferGistCodeLanguage('notes', 'Text')).toBe('plaintext');
  });
});

describe('filterAndSortGists analysis filter', () => {
  it('includes failed analyses in the not-analyzed complement', () => {
    const gists = [
      { id: 'pending', analyzed_at: null, analysis_failed: false },
      { id: 'failed', analyzed_at: '2026-10-28T00:00:00.000Z', analysis_failed: true },
      { id: 'analyzed', analyzed_at: '2026-10-28T00:00:00.000Z', analysis_failed: false },
    ] as Gist[];
    const filters = {
      query: '',
      sortBy: 'updated',
      sortOrder: 'desc',
      isAnalyzed: false,
    } satisfies GistSearchFilters;

    expect(filterAndSortGists(gists, filters).map((gist) => gist.id)).toEqual([
      'pending',
      'failed',
    ]);
  });
});

describe('resolveGistAiSearchResults', () => {
  it('keeps AI ranking and candidate membership while the analysis filter changes', () => {
    const aiResults = [
      { id: 'b', description: 'semantic result b' },
      { id: 'a', description: 'semantic result a' },
    ] as Gist[];
    const currentItems = [
      { id: 'a', analyzed_at: null, analysis_failed: false, description: 'semantic result a' },
      {
        id: 'b',
        analyzed_at: '2026-10-28T00:00:00.000Z',
        analysis_failed: false,
        description: 'semantic result b',
      },
    ] as Gist[];
    const baseFilters = {
      query: 'semantic query',
      sortBy: 'updated',
      sortOrder: 'desc',
    } satisfies Omit<GistSearchFilters, 'isAnalyzed'>;

    expect(
      resolveGistAiSearchResults(
        aiResults,
        currentItems,
        { ...baseFilters, isAnalyzed: undefined },
        true,
      ).map((gist) => gist.id),
    ).toEqual(['b', 'a']);
    expect(
      resolveGistAiSearchResults(
        aiResults,
        currentItems,
        { ...baseFilters, isAnalyzed: true },
        true,
      ).map((gist) => gist.id),
    ).toEqual(['b']);
    expect(
      resolveGistAiSearchResults(
        aiResults,
        currentItems,
        { ...baseFilters, isAnalyzed: false },
        true,
      ).map((gist) => gist.id),
    ).toEqual(['a']);
  });
});

describe('Gist tags and language grouping', () => {
  it('extracts #tags while ignoring code blocks, inline code, and URL fragments', () => {
    const desc =
      'Setup script #docker #Shell-Script see https://example.com/docs#anchor and `#not-a-tag` ```#also-ignored``` #docker';
    expect(extractDescriptionTags(desc)).toEqual(['docker', 'Shell-Script']);
  });

  it('aggregates tags with pinned sorting and languages, and applies combined filters', () => {
    const gists = [
      {
        id: '1',
        description: 'Docker helper #docker #devops',
        updated_at: '2026-06-01T00:00:00Z',
        created_at: '2026-06-01T00:00:00Z',
        files: {
          'run.sh': { filename: 'run.sh', language: 'Shell', size: 20, type: 'text/plain' },
        },
      },
      {
        id: '2',
        description: 'TS utils',
        updated_at: '2026-06-02T00:00:00Z',
        created_at: '2026-06-02T00:00:00Z',
        files: {
          'util.ts': { filename: 'util.ts', language: 'TypeScript', size: 30, type: 'text/plain' },
        },
      },
    ] as unknown as Gist[];

    const customTagsMap = { '2': ['devops', 'ts-helper'] };
    const tags = aggregateGistTags(gists, customTagsMap, ['ts-helper']);
    expect(tags[0]).toEqual({ tag: 'ts-helper', count: 1, pinned: true });
    expect(tags[1]).toEqual({ tag: 'devops', count: 2, pinned: false });

    const langs = aggregateGistLanguages(gists);
    expect(langs).toEqual([
      { language: 'Shell', count: 1 },
      { language: 'TypeScript', count: 1 },
    ]);

    const filtered = filterAndSortGists(
      gists,
      { query: '', sortBy: 'updated', sortOrder: 'desc' },
      { tag: 'devops', language: 'TypeScript', customTagsMap },
    );
    expect(filtered.map((g) => g.id)).toEqual(['2']);
  });
});

describe('Local snippets and nested folder filtering', () => {
  const folders: GistFolder[] = [
    {
      id: 'f-ops',
      name: 'DevOps',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 'f-k8s',
      name: 'Kubernetes',
      parentId: 'f-ops',
      sortOrder: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];

  const remoteGist = {
    id: 'gh-1',
    description: 'Remote gist',
    updated_at: '2026-06-01T00:00:00Z',
    created_at: '2026-06-01T00:00:00Z',
    files: { 'a.ts': { filename: 'a.ts', language: 'TypeScript', size: 10, type: 'text/plain' } },
  } as unknown as Gist;

  const localSnippet = {
    id: 'local-1',
    description: 'Pod debug script',
    storageScope: 'local' as const,
    folderId: 'f-k8s',
    updated_at: '2026-06-02T00:00:00Z',
    created_at: '2026-06-02T00:00:00Z',
    files: { 'k8s.sh': { filename: 'k8s.sh', language: 'Shell', size: 12, type: 'text/plain' } },
  } as unknown as Gist;

  it('identifies local snippets and returns them under local and all scopes', () => {
    expect(isLocalGist(localSnippet)).toBe(true);
    expect(isLocalGist(remoteGist)).toBe(false);

    const allItems = getGistCategoryItems('all', [remoteGist], [], 'me', [localSnippet]);
    expect(allItems.map((item) => item.id)).toEqual(['local-1', 'gh-1']);

    const localItems = getGistCategoryItems('local', [remoteGist], [], 'me', [localSnippet]);
    expect(localItems.map((item) => item.id)).toEqual(['local-1']);
  });

  it('filters recursively by parent folder, supports uncategorized, and matches folder path in query', () => {
    const items = [remoteGist, localSnippet];
    const snippetFolderMap = { 'local-1': 'f-k8s' };

    const underOps = filterAndSortGists(
      items,
      { query: '', sortBy: 'updated', sortOrder: 'desc' },
      { folderId: 'f-ops', folders, snippetFolderMap },
    );
    expect(underOps.map((g) => g.id)).toEqual(['local-1']);

    const uncategorized = filterAndSortGists(
      items,
      { query: '', sortBy: 'updated', sortOrder: 'desc' },
      { folderId: UNCATEGORIZED_FOLDER_ID, folders, snippetFolderMap },
    );
    expect(uncategorized.map((g) => g.id)).toEqual(['gh-1']);

    const queryByFolder = filterAndSortGists(
      items,
      { query: 'Kubernetes', sortBy: 'updated', sortOrder: 'desc' },
      { folders, snippetFolderMap },
    );
    expect(queryByFolder.map((g) => g.id)).toEqual(['local-1']);
  });
});

describe('resolveGistEmptyState', () => {
  it('returns filtered whenever non-folder filters are active, even inside an empty named folder', () => {
    expect(
      resolveGistEmptyState({
        selectedCategory: 'local',
        hasGitHubToken: false,
        selectedFolderId: 'folder-shell',
        hasNonFolderFilters: true,
        categoryItemCount: 0,
      }),
    ).toBe('filtered');
  });

  it('returns empty-folder when a named folder is selected without non-folder filters', () => {
    expect(
      resolveGistEmptyState({
        selectedCategory: 'all',
        hasGitHubToken: true,
        selectedFolderId: 'folder-shell',
        hasNonFolderFilters: false,
        categoryItemCount: 3,
      }),
    ).toBe('empty-folder');
  });

  it('returns local-or-offline for local category or missing GitHub token', () => {
    expect(
      resolveGistEmptyState({
        selectedCategory: 'local',
        hasGitHubToken: true,
        selectedFolderId: null,
        hasNonFolderFilters: false,
        categoryItemCount: 0,
      }),
    ).toBe('local-or-offline');

    expect(
      resolveGistEmptyState({
        selectedCategory: 'all',
        hasGitHubToken: false,
        selectedFolderId: null,
        hasNonFolderFilters: false,
        categoryItemCount: 0,
      }),
    ).toBe('local-or-offline');
  });

  it('returns cloud-empty when authenticated and viewing an empty cloud category', () => {
    expect(
      resolveGistEmptyState({
        selectedCategory: 'all',
        hasGitHubToken: true,
        selectedFolderId: null,
        hasNonFolderFilters: false,
        categoryItemCount: 0,
      }),
    ).toBe('cloud-empty');
  });
});
