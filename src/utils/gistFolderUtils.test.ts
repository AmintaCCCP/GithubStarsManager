import { describe, expect, it } from 'vitest';
import type { Gist, GistFolder } from '../types';
import {
  buildFolderTree,
  computeFolderSnippetCounts,
  flattenFolderTreeOptions,
  formatFolderPath,
  getDescendantFolderIds,
  getFolderDepth,
  getFolderPath,
  MAX_GIST_FOLDER_DEPTH,
  normalizeFolderName,
  removeFolderAndReassign,
  sanitizeFolders,
  wouldCreateFolderCycle,
} from './gistFolderUtils';

const makeFolder = (
  id: string,
  name: string,
  parentId: string | null = null,
  sortOrder = 0,
): GistFolder => ({
  id,
  name,
  parentId,
  sortOrder,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const makeGist = (id: string, folderId?: string | null): Gist => ({
  id,
  description: `Snippet ${id}`,
  public: false,
  html_url: '',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  comments: 0,
  owner: { login: 'local', avatar_url: '' },
  files: {},
  storageScope: 'local',
  folderId,
});

describe('gistFolderUtils', () => {
  it('normalizes folder names by trimming and collapsing whitespace', () => {
    expect(normalizeFolderName('  DevOps   K8s  ')).toBe('DevOps K8s');
    expect(normalizeFolderName('   ')).toBe('');
  });

  it('computes folder depth and detects cycles safely', () => {
    const folders = [
      makeFolder('root', 'DevOps', null, 0),
      makeFolder('child', 'Kubernetes', 'root', 0),
      makeFolder('leaf', 'Helm', 'child', 0),
    ];

    expect(getFolderDepth('root', folders)).toBe(1);
    expect(getFolderDepth('child', folders)).toBe(2);
    expect(getFolderDepth('leaf', folders)).toBe(3);

    expect(wouldCreateFolderCycle('root', 'root', folders)).toBe(true);
    expect(wouldCreateFolderCycle('root', 'leaf', folders)).toBe(true);
    expect(wouldCreateFolderCycle('leaf', 'root', folders)).toBe(false);
    expect(wouldCreateFolderCycle('leaf', null, folders)).toBe(false);
  });

  it('sanitizes broken parents, cycles, and excessive nesting depth', () => {
    const deepChain: GistFolder[] = [];
    for (let i = 0; i < MAX_GIST_FOLDER_DEPTH + 2; i += 1) {
      deepChain.push(makeFolder(`f-${i}`, `Level ${i}`, i === 0 ? null : `f-${i - 1}`, i));
    }
    const dirty: GistFolder[] = [
      ...deepChain,
      makeFolder('orphan', 'Orphan', 'missing-parent', 0),
      makeFolder('cycle-a', 'Cycle A', 'cycle-b', 0),
      makeFolder('cycle-b', 'Cycle B', 'cycle-a', 1),
      makeFolder('blank', '   ', null, 0),
    ];

    const cleaned = sanitizeFolders(dirty);
    expect(cleaned.some((f) => f.id === 'blank')).toBe(false);
    expect(cleaned.find((f) => f.id === 'orphan')?.parentId).toBeNull();
    // Every sanitized folder respects MAX_GIST_FOLDER_DEPTH and has no cycles
    for (const folder of cleaned) {
      expect(getFolderDepth(folder.id, cleaned)).toBeLessThanOrEqual(MAX_GIST_FOLDER_DEPTH);
    }
  });

  it('builds nested tree, flattens options, formats paths, and resolves descendants', () => {
    const folders = [
      makeFolder('f-ops', 'DevOps', null, 0),
      makeFolder('f-k8s', 'Kubernetes', 'f-ops', 0),
      makeFolder('f-helm', 'Helm', 'f-k8s', 0),
      makeFolder('f-fe', 'Frontend', null, 1),
    ];

    const tree = buildFolderTree(folders);
    expect(tree).toHaveLength(2);
    expect(tree[0].folder.id).toBe('f-ops');
    expect(tree[0].children[0].folder.id).toBe('f-k8s');
    expect(tree[0].children[0].children[0].folder.id).toBe('f-helm');

    const flat = flattenFolderTreeOptions(folders);
    expect(flat.map((item) => [item.id, item.depth, item.path])).toEqual([
      ['f-ops', 0, 'DevOps'],
      ['f-k8s', 1, 'DevOps / Kubernetes'],
      ['f-helm', 2, 'DevOps / Kubernetes / Helm'],
      ['f-fe', 0, 'Frontend'],
    ]);

    expect(getFolderPath('f-helm', folders).map((f) => f.name)).toEqual([
      'DevOps',
      'Kubernetes',
      'Helm',
    ]);
    expect(formatFolderPath('f-helm', folders)).toBe('DevOps / Kubernetes / Helm');
    expect(Array.from(getDescendantFolderIds('f-ops', folders))).toEqual([
      'f-ops',
      'f-k8s',
      'f-helm',
    ]);
  });

  it('computes recursive folder counts and uncategorized counts accurately', () => {
    const folders = [
      makeFolder('f-ops', 'DevOps', null, 0),
      makeFolder('f-k8s', 'Kubernetes', 'f-ops', 0),
      makeFolder('f-fe', 'Frontend', null, 1),
    ];
    const items = [
      makeGist('g-1', 'f-ops'),
      makeGist('g-2', 'f-k8s'),
      makeGist('g-3', null),
      makeGist('g-4', 'non-existent-folder'),
    ];
    const snippetFolderMap: Record<string, string> = {
      'g-1': 'f-ops',
      'g-2': 'f-k8s',
      'g-4': 'non-existent-folder',
    };

    const counts = computeFolderSnippetCounts(items, folders, snippetFolderMap);
    expect(counts.total).toBe(4);
    expect(counts.uncategorized).toBe(2);
    expect(counts.byFolderId['f-ops']).toBe(2);
    expect(counts.byFolderId['f-k8s']).toBe(1);
    expect(counts.byFolderId['f-fe']).toBe(0);
  });

  it('reassigns child folders and snippets safely to parent (or uncategorized) when deleting a folder', () => {
    const folders = [
      makeFolder('f-root', 'Root', null, 0),
      makeFolder('f-mid', 'Mid', 'f-root', 0),
      makeFolder('f-leaf', 'Leaf', 'f-mid', 0),
    ];
    const snippetFolderMap = {
      's-1': 'f-mid',
      's-2': 'f-leaf',
    };

    // Deleting f-mid should re-parent f-leaf and s-1 to f-root
    const afterMidDelete = removeFolderAndReassign('f-mid', folders, snippetFolderMap);
    expect(afterMidDelete.folders.map((f) => [f.id, f.parentId])).toEqual([
      ['f-root', null],
      ['f-leaf', 'f-root'],
    ]);
    expect(afterMidDelete.snippetFolderMap).toEqual({
      's-1': 'f-root',
      's-2': 'f-leaf',
    });
    expect(afterMidDelete.reassignedChildCount).toBe(1);
    expect(afterMidDelete.reassignedSnippetCount).toBe(1);

    // Deleting f-root should re-parent f-leaf to null and uncategorize s-1
    const afterRootDelete = removeFolderAndReassign(
      'f-root',
      afterMidDelete.folders,
      afterMidDelete.snippetFolderMap,
    );
    expect(afterRootDelete.folders.map((f) => [f.id, f.parentId])).toEqual([['f-leaf', null]]);
    expect(afterRootDelete.snippetFolderMap).toEqual({ 's-2': 'f-leaf' });
  });
});
