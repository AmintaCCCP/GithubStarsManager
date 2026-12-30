import { beforeEach, describe, expect, it } from 'vitest';
import type { Gist } from '../types';
import { localSnippetStorage, normalizeLocalSnippetsForImport } from './localSnippetStorage';

const makeLocalSnippet = (id: string, description: string): Gist => ({
  id,
  description,
  public: false,
  html_url: '',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: { login: 'local', avatar_url: '' },
  files: {
    'snippet.sh': {
      filename: 'snippet.sh',
      type: 'text/plain',
      language: 'Shell',
      size: 16,
      content: 'echo "offline"',
    },
  },
  storageScope: 'local',
});

describe('localSnippetStorage', () => {
  beforeEach(async () => {
    localStorage.clear();
    await localSnippetStorage.clearAll();
  });

  it('saves, loads, updates, replaces, and deletes local snippets cleanly', async () => {
    expect(await localSnippetStorage.loadAll()).toEqual([]);

    const s1 = makeLocalSnippet('local-1', 'First offline snippet');
    const s2 = makeLocalSnippet('local-2', 'Second offline snippet');
    await localSnippetStorage.saveSnippet(s1);
    await localSnippetStorage.saveSnippet(s2);

    const loaded = await localSnippetStorage.loadAll();
    expect(loaded.map((item) => item.id)).toEqual(['local-2', 'local-1']);
    expect(loaded.every((item) => item.storageScope === 'local')).toBe(true);

    await localSnippetStorage.saveSnippet({ ...s1, description: 'Updated first' });
    const afterUpdate = await localSnippetStorage.loadAll();
    expect(afterUpdate.find((item) => item.id === 'local-1')?.description).toBe('Updated first');

    await localSnippetStorage.deleteSnippet('local-2');
    const afterDelete = await localSnippetStorage.loadAll();
    expect(afterDelete.map((item) => item.id)).toEqual(['local-1']);

    await localSnippetStorage.replaceAll([s2]);
    const afterReplace = await localSnippetStorage.loadAll();
    expect(afterReplace.map((item) => item.id)).toEqual(['local-2']);
  });

  it('sanitizes imported snippet arrays and rejects malformed entries', () => {
    const valid = makeLocalSnippet('local-1', 'Valid');
    const sanitized = normalizeLocalSnippetsForImport([
      valid,
      valid,
      null,
      'nope',
      { id: '' },
      { id: 'bad-files', files: [] },
      { id: 'local-2', files: valid.files },
    ]);
    expect(sanitized.map((item) => item.id)).toEqual(['local-1', 'local-2']);
    expect(sanitized.every((item) => item.storageScope === 'local' && item.public === false)).toBe(
      true,
    );
    expect(sanitized[1].created_at).toBe(new Date(0).toISOString());
  });
});
