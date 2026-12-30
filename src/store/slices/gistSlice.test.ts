import { describe, expect, it } from 'vitest';
import { applyBatchGistDeletions, applyBatchGistUpdates } from './gistSlice';
import type { Gist } from '../../types';

const makeGist = (id: string, overrides: Partial<Gist> = {}): Gist => ({
  id,
  description: `Gist ${id}`,
  public: true,
  html_url: `https://gist.github.com/me/${id}`,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: { login: 'me', avatar_url: 'https://example.com/me.png' },
  files: {},
  starred: false,
  ...overrides,
});

describe('applyBatchGistUpdates', () => {
  it('updates gists, starredGists and search results in one transform and removes unstarred ids', () => {
    const g1 = makeGist('g1', { starred: true });
    const g2 = makeGist('g2', { starred: true });
    const g3 = makeGist('g3');
    const state = {
      gists: [g1, g3],
      starredGists: [g1, g2],
      gistSearchResults: [g1, g2],
      user: { login: 'me' },
    };
    const updated = { ...g1, starred: false, description: 'updated' };

    const result = applyBatchGistUpdates(state, [updated], {
      removeFromStarredIds: new Set(['g1']),
    });

    expect(result.gists?.[0]).toEqual(updated);
    expect(result.starredGists).toEqual([g2]);
    expect(result.gistSearchResults?.[0]).toEqual(updated);
    expect(state.gists[0]).toEqual(g1);
    expect(state.starredGists).toHaveLength(2);
  });

  it('prepends new owned gists and ignores gists owned by other users', () => {
    const existing = makeGist('existing');
    const owned = makeGist('owned', { owner: { login: 'me', avatar_url: '' } });
    const foreign = makeGist('foreign', { owner: { login: 'other', avatar_url: '' } });
    const state = {
      gists: [existing],
      starredGists: [],
      gistSearchResults: [],
      user: { login: 'me' },
    };

    const result = applyBatchGistUpdates(state, [owned, foreign]);

    expect(result.gists).toEqual([owned, existing]);
    expect(result.starredGists).toEqual([]);
    expect(result.gistSearchResults).toEqual([]);
  });

  it('returns an empty patch when nothing changes', () => {
    const state = {
      gists: [makeGist('g1')],
      starredGists: [],
      gistSearchResults: [],
      user: { login: 'me' },
    };
    expect(applyBatchGistUpdates(state, [])).toEqual({});
    expect(applyBatchGistUpdates(state, [], { removeFromStarredIds: new Set() })).toEqual({});
  });
});

describe('applyBatchGistDeletions', () => {
  it('removes deleted ids from every collection and the analyzing set', () => {
    const g1 = makeGist('g1');
    const g2 = makeGist('g2');
    const analyzingGistIds = new Set(['g1', 'g2']);
    const state = {
      gists: [g1, g2],
      starredGists: [g1, g2],
      gistSearchResults: [g2],
      analyzingGistIds,
    };

    const result = applyBatchGistDeletions(state, new Set(['g1']));

    expect(result.gists).toEqual([g2]);
    expect(result.starredGists).toEqual([g2]);
    expect(result.gistSearchResults).toEqual([g2]);
    expect(result.analyzingGistIds).toEqual(new Set(['g2']));
    expect(state.gists).toHaveLength(2);
    expect(analyzingGistIds).toEqual(new Set(['g1', 'g2']));
  });

  it('returns an empty patch for an empty id set', () => {
    const state = {
      gists: [makeGist('g1')],
      starredGists: [],
      gistSearchResults: [],
      analyzingGistIds: new Set<string>(),
    };
    expect(applyBatchGistDeletions(state, new Set())).toEqual({});
  });

  it('removes deleted ids from localSnippets as well when present', () => {
    const l1 = makeGist('local-1', { storageScope: 'local', html_url: '' });
    const l2 = makeGist('local-2', { storageScope: 'local', html_url: '' });
    const state = {
      gists: [],
      starredGists: [],
      localSnippets: [l1, l2],
      gistSearchResults: [l1, l2],
      analyzingGistIds: new Set(['local-1']),
    };

    const result = applyBatchGistDeletions(state, new Set(['local-1']));
    expect(result.localSnippets).toEqual([l2]);
    expect(result.gistSearchResults).toEqual([l2]);
    expect(result.analyzingGistIds).toEqual(new Set());
  });
});
