import { describe, expect, it } from 'vitest';
import type { Gist, GistSearchFilters } from '../types';
import {
  aggregateGistLanguages,
  aggregateGistTags,
  extractDescriptionTags,
  filterAndSortGists,
  inferGistCodeLanguage,
  resolveGistAiSearchResults,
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
