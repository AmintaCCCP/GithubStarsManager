import { logger } from '../../services/logger';
import type { Gist } from '../../types';
import { isLocalGist } from '../../utils/gistUtils';
import type { AppStoreSlice } from '../types';
import { shouldPreserveExisting } from '../helpers/accountWorkspace';
import { replaceGistInList } from '../helpers/repositoryRecords';

export interface BatchGistUpdateStateSlice {
  gists: Gist[];
  starredGists: Gist[];
  localSnippets?: Gist[];
  gistSearchResults: Gist[];
  user: { login?: string } | null;
}

export interface BatchGistDeleteStateSlice {
  gists: Gist[];
  starredGists: Gist[];
  localSnippets?: Gist[];
  gistSearchResults: Gist[];
  analyzingGistIds: Set<string>;
}

/**
 * Pure O(N) state transform that applies a batch of updated gists (and optional
 * starred-list removals) in a single Zustand `setState` commit.
 */
export function applyBatchGistUpdates(
  state: BatchGistUpdateStateSlice,
  updatedGists: readonly Gist[],
  options?: { removeFromStarredIds?: ReadonlySet<string> },
): Partial<Pick<BatchGistUpdateStateSlice, 'gists' | 'starredGists' | 'gistSearchResults'>> {
  const removeFromStarredIds = options?.removeFromStarredIds;
  if (updatedGists.length === 0 && (!removeFromStarredIds || removeFromStarredIds.size === 0)) {
    return {};
  }

  const byId = new Map<string, Gist>();
  for (const gist of updatedGists) {
    byId.set(gist.id, gist);
  }

  const matchedGistIds = new Set<string>();
  let gistsChanged = false;
  const nextGists = state.gists.map((existing) => {
    const replacement = byId.get(existing.id);
    if (!replacement) return existing;
    matchedGistIds.add(existing.id);
    gistsChanged = true;
    return replacement;
  });

  const currentLocalSnippets = state.localSnippets ?? [];
  let localChanged = false;
  const matchedLocalIds = new Set<string>();
  const nextLocalSnippets = currentLocalSnippets.map((existing) => {
    const replacement = byId.get(existing.id);
    if (!replacement) return existing;
    matchedLocalIds.add(existing.id);
    localChanged = true;
    return replacement;
  });
  const newLocalSnippets: Gist[] = [];
  for (const gist of updatedGists) {
    if (isLocalGist(gist) && !matchedLocalIds.has(gist.id)) {
      newLocalSnippets.push(gist);
    }
  }
  const finalLocalSnippets =
    newLocalSnippets.length > 0
      ? [...newLocalSnippets, ...nextLocalSnippets]
      : localChanged
        ? nextLocalSnippets
        : currentLocalSnippets;

  const userLogin = state.user?.login;
  const newOwnedGists: Gist[] = [];
  if (userLogin) {
    for (const gist of updatedGists) {
      if (!isLocalGist(gist) && !matchedGistIds.has(gist.id) && gist.owner?.login === userLogin) {
        newOwnedGists.push(gist);
      }
    }
  }
  const finalGists =
    newOwnedGists.length > 0
      ? [...newOwnedGists, ...nextGists]
      : gistsChanged
        ? nextGists
        : state.gists;

  let starredChanged = false;
  const nextStarred: Gist[] = [];
  for (const existing of state.starredGists) {
    if (removeFromStarredIds?.has(existing.id)) {
      starredChanged = true;
      continue;
    }
    const replacement = byId.get(existing.id);
    if (replacement) {
      starredChanged = true;
      nextStarred.push(replacement);
    } else {
      nextStarred.push(existing);
    }
  }

  let searchChanged = false;
  const nextSearch = state.gistSearchResults.map((existing) => {
    const replacement = byId.get(existing.id);
    if (!replacement) return existing;
    searchChanged = true;
    return replacement;
  });

  return {
    gists: finalGists,
    starredGists: starredChanged ? nextStarred : state.starredGists,
    ...(state.localSnippets !== undefined ? { localSnippets: finalLocalSnippets } : {}),
    gistSearchResults: searchChanged ? nextSearch : state.gistSearchResults,
  };
}

/**
 * Pure O(N) state transform that deletes a batch of gist IDs across all gist
 * collections and analyzing sets in a single Zustand `setState` commit.
 */
export function applyBatchGistDeletions(
  state: BatchGistDeleteStateSlice,
  deletedIds: ReadonlySet<string>,
): Partial<BatchGistDeleteStateSlice> {
  if (deletedIds.size === 0) return {};

  let analyzingChanged = false;
  const nextAnalyzingIds = new Set<string>();
  for (const id of state.analyzingGistIds) {
    if (deletedIds.has(id)) {
      analyzingChanged = true;
    } else {
      nextAnalyzingIds.add(id);
    }
  }

  return {
    gists: state.gists.filter((gist) => !deletedIds.has(gist.id)),
    starredGists: state.starredGists.filter((gist) => !deletedIds.has(gist.id)),
    ...(state.localSnippets !== undefined
      ? { localSnippets: state.localSnippets.filter((gist) => !deletedIds.has(gist.id)) }
      : {}),
    gistSearchResults: state.gistSearchResults.filter((gist) => !deletedIds.has(gist.id)),
    analyzingGistIds: analyzingChanged ? nextAnalyzingIds : state.analyzingGistIds,
  };
}

export const createGistSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setGists'
    | 'setStarredGists'
    | 'setLocalSnippets'
    | 'upsertLocalSnippet'
    | 'deleteLocalSnippet'
    | 'setGistFolders'
    | 'setSnippetFolderMap'
    | 'assignSnippetFolder'
    | 'updateGist'
    | 'deleteGist'
    | 'setGistSearchFilters'
    | 'setGistSearchResults'
    | 'setSelectedGistCategory'
    | 'setAnalyzingGist'
  >
> = (set) => ({
  // Gist actions
  setGists: (gists, options) =>
    set((state) => {
      if (shouldPreserveExisting(gists, state.gists, options?.allowEmpty)) {
        logger.warn('store.setGists', 'Refusing empty overwrite of local gists');
        return state;
      }
      return {
        gists,
        gistSearchResults: state.gistSearchFilters.query ? state.gistSearchResults : gists,
      };
    }),
  setStarredGists: (starredGists, options) =>
    set((state) => {
      if (shouldPreserveExisting(starredGists, state.starredGists, options?.allowEmpty)) {
        logger.warn('store.setStarredGists', 'Refusing empty overwrite of local starred gists');
        return state;
      }
      return { starredGists };
    }),
  setLocalSnippets: (localSnippets) => set({ localSnippets }),
  upsertLocalSnippet: (snippet) =>
    set((state) => {
      const normalized: Gist = { ...snippet, storageScope: 'local', public: false };
      const localResult = replaceGistInList(state.localSnippets, normalized);
      const searchResult = replaceGistInList(state.gistSearchResults, normalized);
      return {
        localSnippets: localResult.found ? localResult.gists : [normalized, ...state.localSnippets],
        gistSearchResults: searchResult.found ? searchResult.gists : state.gistSearchResults,
      };
    }),
  deleteLocalSnippet: (snippetId) =>
    set((state) => {
      const nextAnalyzingIds = new Set(state.analyzingGistIds);
      nextAnalyzingIds.delete(snippetId);
      const nextFolderMap = { ...state.snippetFolderMap };
      delete nextFolderMap[snippetId];
      return {
        localSnippets: state.localSnippets.filter((snippet) => snippet.id !== snippetId),
        gistSearchResults: state.gistSearchResults.filter((gist) => gist.id !== snippetId),
        snippetFolderMap: nextFolderMap,
        analyzingGistIds: nextAnalyzingIds,
      };
    }),
  setGistFolders: (gistFolders) => set({ gistFolders }),
  setSnippetFolderMap: (snippetFolderMap) => set({ snippetFolderMap }),
  assignSnippetFolder: (snippetIds, folderId) =>
    set((state) => {
      if (snippetIds.length === 0) return state;
      const nextMap = { ...state.snippetFolderMap };
      for (const snippetId of snippetIds) {
        if (folderId) {
          nextMap[snippetId] = folderId;
        } else {
          delete nextMap[snippetId];
        }
      }
      return { snippetFolderMap: nextMap };
    }),
  updateGist: (gist) =>
    set((state) => {
      if (isLocalGist(gist)) {
        const localResult = replaceGistInList(state.localSnippets, gist);
        const searchResult = replaceGistInList(state.gistSearchResults, gist);
        return {
          localSnippets: localResult.found ? localResult.gists : [gist, ...state.localSnippets],
          gistSearchResults: searchResult.found ? searchResult.gists : state.gistSearchResults,
        };
      }
      const gistsResult = replaceGistInList(state.gists, gist);
      const starredResult = replaceGistInList(state.starredGists, gist);
      const searchResult = replaceGistInList(state.gistSearchResults, gist);
      const isMine = !!state.user?.login && gist.owner?.login === state.user.login;

      return {
        gists: gistsResult.found
          ? gistsResult.gists
          : isMine
            ? [gist, ...state.gists]
            : state.gists,
        starredGists: starredResult.found ? starredResult.gists : state.starredGists,
        gistSearchResults: searchResult.found ? searchResult.gists : state.gistSearchResults,
      };
    }),
  deleteGist: (gistId) =>
    set((state) => {
      const nextAnalyzingIds = new Set(state.analyzingGistIds);
      nextAnalyzingIds.delete(gistId);
      const nextFolderMap = { ...state.snippetFolderMap };
      delete nextFolderMap[gistId];
      return {
        gists: state.gists.filter((gist) => gist.id !== gistId),
        starredGists: state.starredGists.filter((gist) => gist.id !== gistId),
        localSnippets: state.localSnippets.filter((snippet) => snippet.id !== gistId),
        gistSearchResults: state.gistSearchResults.filter((gist) => gist.id !== gistId),
        snippetFolderMap: nextFolderMap,
        analyzingGistIds: nextAnalyzingIds,
      };
    }),
  setGistSearchFilters: (filters) =>
    set((state) => ({
      gistSearchFilters: { ...state.gistSearchFilters, ...filters },
    })),
  setGistSearchResults: (gistSearchResults) => set({ gistSearchResults }),
  setSelectedGistCategory: (selectedGistCategory) => set({ selectedGistCategory }),
  setAnalyzingGist: (gistId, isAnalyzing) =>
    set((state) => {
      const alreadyAnalyzing = state.analyzingGistIds.has(gistId);
      if (alreadyAnalyzing === isAnalyzing) {
        return state;
      }

      const nextAnalyzingIds = new Set(state.analyzingGistIds);
      if (isAnalyzing) {
        nextAnalyzingIds.add(gistId);
      } else {
        nextAnalyzingIds.delete(gistId);
      }
      return { analyzingGistIds: nextAnalyzingIds };
    }),
});
