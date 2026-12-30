import { beforeEach, describe, expect, it } from 'vitest';
import { gistFolderStorage } from './gistFolderStorage';

describe('gistFolderStorage', () => {
  beforeEach(async () => {
    localStorage.clear();
    await gistFolderStorage.clearAll();
  });

  it('persists and loads sanitized folders and snippetFolderMap', async () => {
    expect(await gistFolderStorage.loadSnapshot()).toEqual({
      folders: [],
      snippetFolderMap: {},
    });

    await gistFolderStorage.saveSnapshot({
      folders: [
        {
          id: 'f-1',
          name: 'DevOps',
          parentId: null,
          sortOrder: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'f-2',
          name: 'Docker',
          parentId: 'f-1',
          sortOrder: 0,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      snippetFolderMap: {
        'local-1': 'f-2',
        'gist-1': 'f-1',
        'orphan-gist': 'deleted-folder',
      },
    });

    const snapshot = await gistFolderStorage.loadSnapshot();
    expect(snapshot.folders.map((f) => f.id)).toEqual(['f-1', 'f-2']);
    expect(snapshot.snippetFolderMap).toEqual({
      'local-1': 'f-2',
      'gist-1': 'f-1',
    });

    await gistFolderStorage.clearAll();
    expect(await gistFolderStorage.loadSnapshot()).toEqual({
      folders: [],
      snippetFolderMap: {},
    });
  });
});
