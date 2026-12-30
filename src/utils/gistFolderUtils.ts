import type { Gist, GistFolder } from '../types';

export const UNCATEGORIZED_FOLDER_ID = '__uncategorized__';
export const MAX_GIST_FOLDER_DEPTH = 6;
export const MAX_GIST_FOLDER_NAME_LENGTH = 60;

export interface GistFolderTreeNode {
  folder: GistFolder;
  depth: number;
  children: GistFolderTreeNode[];
}

export interface GistFolderFlatOption {
  id: string;
  name: string;
  depth: number;
  path: string;
}

export interface GistFolderCounts {
  total: number;
  uncategorized: number;
  byFolderId: Record<string, number>;
}

export const normalizeFolderName = (raw: string): string =>
  raw.trim().replace(/\s+/g, ' ').slice(0, MAX_GIST_FOLDER_NAME_LENGTH);

export const getFolderDepth = (
  folderId: string | null | undefined,
  folders: readonly GistFolder[],
): number => {
  if (!folderId) return 0;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>();
  let depth = 0;
  let currentId: string | null | undefined = folderId;
  while (currentId && !visited.has(currentId)) {
    const folder = byId.get(currentId);
    if (!folder) break;
    visited.add(currentId);
    depth += 1;
    currentId = folder.parentId;
  }
  return depth;
};

export const wouldCreateFolderCycle = (
  folderId: string,
  nextParentId: string | null,
  folders: readonly GistFolder[],
): boolean => {
  if (!nextParentId) return false;
  if (folderId === nextParentId) return true;
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>([folderId]);
  let currentId: string | null = nextParentId;
  while (currentId) {
    if (visited.has(currentId)) return true;
    visited.add(currentId);
    currentId = byId.get(currentId)?.parentId ?? null;
  }
  return false;
};

export const sanitizeFolders = (folders: readonly GistFolder[]): GistFolder[] => {
  const seen = new Set<string>();
  const valid: GistFolder[] = [];
  for (const folder of folders) {
    if (!folder || typeof folder.id !== 'string' || !folder.id.trim()) continue;
    if (seen.has(folder.id)) continue;
    const name = normalizeFolderName(typeof folder.name === 'string' ? folder.name : '');
    if (!name) continue;
    seen.add(folder.id);
    valid.push({
      id: folder.id,
      name,
      parentId:
        typeof folder.parentId === 'string' && folder.parentId.trim() ? folder.parentId : null,
      sortOrder:
        typeof folder.sortOrder === 'number' && Number.isFinite(folder.sortOrder)
          ? folder.sortOrder
          : 0,
      createdAt:
        typeof folder.createdAt === 'string' ? folder.createdAt : new Date(0).toISOString(),
      updatedAt:
        typeof folder.updatedAt === 'string' ? folder.updatedAt : new Date(0).toISOString(),
    });
  }

  const byId = new Map(valid.map((f) => [f.id, f]));
  // Clear dangling parents and break any cycles deterministically
  const acyclic = valid.map((folder) => {
    if (!folder.parentId || !byId.has(folder.parentId)) {
      return { ...folder, parentId: null };
    }
    if (wouldCreateFolderCycle(folder.id, folder.parentId, valid)) {
      return { ...folder, parentId: null };
    }
    return folder;
  });

  // Enforce MAX_GIST_FOLDER_DEPTH by promoting overly deep nodes to root
  const result = acyclic.map((folder) => ({ ...folder }));
  for (let i = 0; i < result.length; i += 1) {
    if (getFolderDepth(result[i].id, result) > MAX_GIST_FOLDER_DEPTH) {
      result[i] = { ...result[i], parentId: null };
    }
  }
  return result;
};

export const getFolderPath = (
  folderId: string | null | undefined,
  folders: readonly GistFolder[],
): GistFolder[] => {
  if (!folderId) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const visited = new Set<string>();
  const chain: GistFolder[] = [];
  let currentId: string | null | undefined = folderId;
  while (currentId && !visited.has(currentId)) {
    const folder = byId.get(currentId);
    if (!folder) break;
    visited.add(currentId);
    chain.push(folder);
    currentId = folder.parentId;
  }
  return chain.reverse();
};

export const formatFolderPath = (
  folderId: string | null | undefined,
  folders: readonly GistFolder[],
): string => {
  const path = getFolderPath(folderId, folders);
  return path.map((folder) => folder.name).join(' / ');
};

export const getDescendantFolderIds = (
  folderId: string,
  folders: readonly GistFolder[],
): Set<string> => {
  const childrenByParent = new Map<string | null, string[]>();
  for (const folder of folders) {
    const list = childrenByParent.get(folder.parentId) ?? [];
    list.push(folder.id);
    childrenByParent.set(folder.parentId, list);
  }
  const result = new Set<string>([folderId]);
  const queue: string[] = [folderId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childId of children) {
      if (!result.has(childId)) {
        result.add(childId);
        queue.push(childId);
      }
    }
  }
  return result;
};

export const buildFolderTree = (folders: readonly GistFolder[]): GistFolderTreeNode[] => {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const childrenByParent = new Map<string | null, GistFolder[]>();

  for (const folder of folders) {
    const effectiveParent =
      folder.parentId && byId.has(folder.parentId) && folder.parentId !== folder.id
        ? folder.parentId
        : null;
    const list = childrenByParent.get(effectiveParent) ?? [];
    list.push(folder);
    childrenByParent.set(effectiveParent, list);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.name.localeCompare(b.name);
    });
  }

  const visited = new Set<string>();
  const buildNodes = (parentId: string | null, depth: number): GistFolderTreeNode[] => {
    const children = childrenByParent.get(parentId) ?? [];
    const nodes: GistFolderTreeNode[] = [];
    for (const folder of children) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      nodes.push({
        folder,
        depth,
        children: buildNodes(folder.id, depth + 1),
      });
    }
    return nodes;
  };

  return buildNodes(null, 0);
};

export const flattenFolderTreeOptions = (
  folders: readonly GistFolder[],
): GistFolderFlatOption[] => {
  const tree = buildFolderTree(folders);
  const options: GistFolderFlatOption[] = [];

  const visit = (nodes: GistFolderTreeNode[], parentPath: string) => {
    for (const node of nodes) {
      const path = parentPath ? `${parentPath} / ${node.folder.name}` : node.folder.name;
      options.push({
        id: node.folder.id,
        name: node.folder.name,
        depth: node.depth,
        path,
      });
      if (node.children.length > 0) {
        visit(node.children, path);
      }
    }
  };

  visit(tree, '');
  return options;
};

export const computeFolderSnippetCounts = (
  gists: readonly Gist[],
  folders: readonly GistFolder[],
  snippetFolderMap: Record<string, string>,
): GistFolderCounts => {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const byFolderId: Record<string, number> = {};
  for (const folder of folders) {
    byFolderId[folder.id] = 0;
  }

  let uncategorized = 0;

  for (const gist of gists) {
    const directFolderId = snippetFolderMap[gist.id] ?? gist.folderId ?? null;
    if (!directFolderId || !byId.has(directFolderId)) {
      uncategorized += 1;
      continue;
    }

    const visited = new Set<string>();
    let currentId: string | null = directFolderId;
    while (currentId && !visited.has(currentId)) {
      const folder = byId.get(currentId);
      if (!folder) break;
      visited.add(currentId);
      byFolderId[currentId] = (byFolderId[currentId] ?? 0) + 1;
      currentId = folder.parentId;
    }
  }

  return {
    total: gists.length,
    uncategorized,
    byFolderId,
  };
};

export const removeFolderAndReassign = (
  folderId: string,
  folders: readonly GistFolder[],
  snippetFolderMap: Record<string, string>,
): {
  folders: GistFolder[];
  snippetFolderMap: Record<string, string>;
  reassignedSnippetCount: number;
  reassignedChildCount: number;
} => {
  const target = folders.find((folder) => folder.id === folderId);
  if (!target) {
    return {
      folders: [...folders],
      snippetFolderMap: { ...snippetFolderMap },
      reassignedSnippetCount: 0,
      reassignedChildCount: 0,
    };
  }

  const fallbackParentId = target.parentId;
  let reassignedChildCount = 0;
  const nextFolders = folders
    .filter((folder) => folder.id !== folderId)
    .map((folder) => {
      if (folder.parentId === folderId) {
        reassignedChildCount += 1;
        return { ...folder, parentId: fallbackParentId };
      }
      return folder;
    });

  let reassignedSnippetCount = 0;
  const nextMap: Record<string, string> = {};
  for (const [snippetId, assignedFolderId] of Object.entries(snippetFolderMap)) {
    if (assignedFolderId === folderId) {
      reassignedSnippetCount += 1;
      if (fallbackParentId) {
        nextMap[snippetId] = fallbackParentId;
      }
    } else {
      nextMap[snippetId] = assignedFolderId;
    }
  }

  return {
    folders: nextFolders,
    snippetFolderMap: nextMap,
    reassignedSnippetCount,
    reassignedChildCount,
  };
};
