import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import { forceSyncToBackend } from '../../../services/autoSync';
import { translateBatch } from '../../../services/translateService';
import {
  GitHubTokenPermissionError,
  isGitHubArchivedRepositoryError,
  type GitHubRepoDetailRead,
} from '../../../services/githubApi';
import { makeT } from '../../../i18n/useT';
import type { AppLanguage } from '../../../i18n/languages';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { mapPool } from '../../../services/githubListsApi';
import {
  fetchShareableListCandidates,
  ShareableListImportError,
} from '../../../services/shareableListImportService';
import { isAbortError } from '../../../utils/abortUtils';
import type { Repository } from '../../../types';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import {
  extractGroupedRepositoryCandidates,
  type GroupedImportedRepositoryCandidate,
} from '../../../utils/repositoryImport';
import { isLikelySameLanguage } from '../../../utils/textLanguage';
import { toUserFacingError } from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';

export const MAX_BATCH_STAR_CANDIDATES = 500;
const GRAPHQL_RESOLVE_BATCH_SIZE = 50;
const RESOLVE_BATCH_SIZE = 5;
const STAR_WRITE_CONCURRENCY = 3;
const STAR_ROW_FLUSH_BATCH_SIZE = 3;

function formatBatchStarError(error: unknown, language: AppLanguage): string {
  const t = makeT(language, 'repositories');
  if (error instanceof GitHubTokenPermissionError) {
    return t('batchStar.token-permission-error');
  }
  if (isGitHubArchivedRepositoryError(error)) {
    return t('useRepositoryCardActions.archived-repository-star-restricted');
  }
  return toUserFacingError(error, language);
}

export interface BatchStarRow {
  candidate: GroupedImportedRepositoryCandidate;
  detail?: GitHubRepoDetailRead;
  status: 'ready' | 'already-starred' | 'unavailable' | 'failed' | 'starred';
  selected: boolean;
  error?: string;
  groupName?: string;
  inlineNote?: string;
}

export interface BatchStarResolveProgress {
  resolved: number;
  total: number;
  currentBatch: number;
  totalBatches: number;
}

export type BatchStarCategoryStrategy =
  { mode: 'none' } | { mode: 'single'; categoryName: string } | { mode: 'by-group' };

/** Resolves pasted text or online list URLs into candidate repositories, then applies selected stars and optional local category assignments. */
export function useBatchStarImport() {
  const githubToken = useAppStore((state) => state.githubToken);
  const language = useAppStore((state) => state.language);
  const addRepositories = useAppStore((state) => state.addRepositories);
  const customCategories = useAppStore((state) => state.customCategories);
  const addCustomCategory = useAppStore((state) => state.addCustomCategory);
  const [rows, setRows] = useState<BatchStarRow[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [inputError, setInputError] = useState('');
  const [isResolving, setIsResolving] = useState(false);
  const [resolveProgress, setResolveProgress] = useState<BatchStarResolveProgress | null>(null);
  const [sourceTitle, setSourceTitle] = useState('');
  const [isStarring, setIsStarring] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationError, setTranslationError] = useState('');
  const [translationsVisible, setTranslationsVisible] = useState(false);
  const resolvingRef = useRef(false);
  const starringRef = useRef(false);
  const translatingRef = useRef(false);
  const previewRunIdRef = useRef(0);
  const previewAbortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      previewRunIdRef.current += 1;
      previewAbortControllerRef.current?.abort();
      previewAbortControllerRef.current = null;
    };
  }, []);

  const isNonPreviewBusy = () => starringRef.current || translatingRef.current;
  const isAnyBusy = () => resolvingRef.current || starringRef.current || translatingRef.current;

  /** Clears the translation cache, failure message and visible-translation flag. */
  const resetTranslations = useCallback(() => {
    setTranslations({});
    setTranslationError('');
    setTranslationsVisible(false);
  }, []);

  /** Cancels an in-flight preview resolution while preserving any already-resolved rows. */
  const cancelPreview = useCallback(() => {
    if (!resolvingRef.current) return;
    previewRunIdRef.current += 1;
    previewAbortControllerRef.current?.abort();
    previewAbortControllerRef.current = null;
    resolvingRef.current = false;
    setIsResolving(false);
    setResolveProgress(null);
  }, []);

  const resolveCandidates = useCallback(
    async (
      candidates: GroupedImportedRepositoryCandidate[],
      initialDuplicates: number,
      runId: number,
      controller: AbortController,
    ) => {
      const api = createGitHubApiService(githubToken!);
      const resolved: BatchStarRow[] = [];
      const canonicalNames = new Set<string>();
      let canonicalDuplicates = 0;

      const appendRows = (batchRows: BatchStarRow[]) => {
        for (const row of batchRows) {
          const canonicalName = row.detail?.full_name.toLowerCase();
          if (canonicalName && canonicalNames.has(canonicalName)) {
            canonicalDuplicates += 1;
            continue;
          }
          if (canonicalName) canonicalNames.add(canonicalName);
          resolved.push(row);
        }
        setDuplicateCount(initialDuplicates + canonicalDuplicates);
        setRows([...resolved]);
      };

      const total = candidates.length;
      const hasGraphql = typeof api.graphqlFetchRepositories === 'function';
      const batchSize = hasGraphql ? GRAPHQL_RESOLVE_BATCH_SIZE : RESOLVE_BATCH_SIZE;
      const totalBatches = Math.max(1, Math.ceil(total / batchSize));
      let processedCount = 0;

      setResolveProgress({ resolved: 0, total, currentBatch: 1, totalBatches });

      for (let start = 0, batchIndex = 0; start < total; start += batchSize, batchIndex += 1) {
        if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
        const batch = candidates.slice(start, start + batchSize);
        const currentBatch = batchIndex + 1;
        setResolveProgress({
          resolved: processedCount,
          total,
          currentBatch,
          totalBatches,
        });

        const validFullNames = batch
          .filter((candidate) => candidate.status !== 'invalid')
          .map((candidate) => candidate.repositoryFullName);

        let graphqlDetails: Map<string, GitHubRepoDetailRead | null> | null = null;
        if (validFullNames.length > 0 && hasGraphql) {
          try {
            graphqlDetails = await api.graphqlFetchRepositories(validFullNames, {
              includeViewerHasStarred: true,
              signal: controller.signal,
            });
          } catch (error) {
            if (isAbortError(error, controller.signal)) return;
            graphqlDetails = null;
          }
        }
        if (controller.signal.aborted || previewRunIdRef.current !== runId) return;

        if (graphqlDetails !== null || validFullNames.length === 0) {
          const batchRows: BatchStarRow[] = [];
          for (const candidate of batch) {
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            const meta = {
              ...(candidate.groupName ? { groupName: candidate.groupName } : {}),
              ...(candidate.inlineNote ? { inlineNote: candidate.inlineNote } : {}),
            };
            if (candidate.status === 'invalid') {
              batchRows.push({ candidate, status: 'unavailable', selected: false, ...meta });
              continue;
            }
            const detail = graphqlDetails?.get(candidate.repositoryFullName.toLowerCase()) ?? null;
            if (!detail) {
              batchRows.push({ candidate, status: 'unavailable', selected: false, ...meta });
              continue;
            }
            try {
              const alreadyStarred =
                typeof detail.viewer_has_starred === 'boolean'
                  ? detail.viewer_has_starred
                  : await api.isRepositoryStarred(detail.owner.login, detail.name);
              if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
              const renamed =
                detail.full_name.toLowerCase() !== candidate.repositoryFullName.toLowerCase();
              batchRows.push({
                candidate,
                detail,
                status: alreadyStarred ? 'already-starred' : 'ready',
                selected: !alreadyStarred && candidate.confidence === 'high' && !renamed,
                ...meta,
              });
            } catch (error) {
              if (isAbortError(error, controller.signal)) return;
              batchRows.push({
                candidate,
                status: 'unavailable',
                selected: false,
                error: formatBatchStarError(error, language),
                ...meta,
              });
            }
          }
          if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
          appendRows(batchRows);
          processedCount += batch.length;
          setResolveProgress({
            resolved: processedCount,
            total,
            currentBatch,
            totalBatches,
          });
        } else {
          // REST fallback in bounded sub-batches of RESOLVE_BATCH_SIZE
          for (let subStart = 0; subStart < batch.length; subStart += RESOLVE_BATCH_SIZE) {
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            const subBatch = batch.slice(subStart, subStart + RESOLVE_BATCH_SIZE);
            const subRows = await Promise.all(
              subBatch.map(async (candidate): Promise<BatchStarRow> => {
                const meta = {
                  ...(candidate.groupName ? { groupName: candidate.groupName } : {}),
                  ...(candidate.inlineNote ? { inlineNote: candidate.inlineNote } : {}),
                };
                if (candidate.status === 'invalid') {
                  return { candidate, status: 'unavailable', selected: false, ...meta };
                }
                const [owner, repo] = candidate.repositoryFullName.split('/');
                try {
                  const detail = await api.getRepositoryDetails(owner, repo, controller.signal);
                  const alreadyStarred = await api.isRepositoryStarred(
                    detail.owner.login,
                    detail.name,
                  );
                  const renamed =
                    detail.full_name.toLowerCase() !== candidate.repositoryFullName.toLowerCase();
                  return {
                    candidate,
                    detail,
                    status: alreadyStarred ? 'already-starred' : 'ready',
                    selected: !alreadyStarred && candidate.confidence === 'high' && !renamed,
                    ...meta,
                  };
                } catch (error) {
                  return {
                    candidate,
                    status: 'unavailable',
                    selected: false,
                    error: formatBatchStarError(error, language),
                    ...meta,
                  };
                }
              }),
            );
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            appendRows(subRows);
            processedCount += subBatch.length;
            setResolveProgress({
              resolved: processedCount,
              total,
              currentBatch,
              totalBatches,
            });
          }
        }
      }
    },
    [githubToken, language],
  );

  /** Parses pasted text/Markdown into grouped candidate repositories and resolves their live
   *  details and star status without touching the GitHub account. */
  const preview = useCallback(
    async (text: string, options?: { supersede?: boolean }) => {
      if (isNonPreviewBusy()) return;
      if (resolvingRef.current && !options?.supersede) return;
      const runId = ++previewRunIdRef.current;
      previewAbortControllerRef.current?.abort();
      previewAbortControllerRef.current = null;
      setInputError('');
      setSyncError('');
      setSourceTitle('');
      setRows([]);
      setDuplicateCount(0);
      setResolveProgress(null);
      resetTranslations();
      if (!githubToken) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError('sign-in');
        return;
      }

      const extracted = extractGroupedRepositoryCandidates(text);
      if (extracted.inputErrors.length > 0) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError(extracted.inputErrors[0].code);
        return;
      }
      const candidates = extracted.candidates.filter(
        (candidate) => candidate.status !== 'duplicate',
      );
      setDuplicateCount(extracted.stats.duplicates);
      if (candidates.length === 0) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError('no-repositories');
        return;
      }
      if (candidates.length > MAX_BATCH_STAR_CANDIDATES) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError('too-many-repositories');
        return;
      }

      const controller = new AbortController();
      previewAbortControllerRef.current = controller;
      resolvingRef.current = true;
      setIsResolving(true);
      try {
        await resolveCandidates(candidates, extracted.stats.duplicates, runId, controller);
      } finally {
        if (previewRunIdRef.current === runId) {
          previewAbortControllerRef.current = null;
          resolvingRef.current = false;
          setIsResolving(false);
          setResolveProgress(null);
        }
      }
    },
    [githubToken, resetTranslations, resolveCandidates],
  );

  /** Fetches an online GitHub Star List, user Stars page, or Awesome Markdown URL,
   *  then resolves all candidates in 50-item batches with progress & cancellation. */
  const previewFromUrl = useCallback(
    async (rawUrl: string, options?: { supersede?: boolean }) => {
      if (isNonPreviewBusy()) return;
      if (resolvingRef.current && !options?.supersede) return;
      const runId = ++previewRunIdRef.current;
      previewAbortControllerRef.current?.abort();
      previewAbortControllerRef.current = null;
      setInputError('');
      setSyncError('');
      setSourceTitle('');
      setRows([]);
      setDuplicateCount(0);
      setResolveProgress(null);
      resetTranslations();
      if (!githubToken) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError('sign-in');
        return;
      }

      const controller = new AbortController();
      previewAbortControllerRef.current = controller;
      resolvingRef.current = true;
      setIsResolving(true);
      try {
        const fetched = await fetchShareableListCandidates(rawUrl, githubToken, controller.signal);
        if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
        setSourceTitle(fetched.sourceTitle);
        setDuplicateCount(fetched.duplicates);
        await resolveCandidates(fetched.candidates, fetched.duplicates, runId, controller);
      } catch (error) {
        if (isAbortError(error, controller.signal) || previewRunIdRef.current !== runId) return;
        if (error instanceof ShareableListImportError) {
          setInputError(error.code);
        } else {
          setInputError(formatBatchStarError(error, language));
        }
      } finally {
        if (previewRunIdRef.current === runId) {
          previewAbortControllerRef.current = null;
          resolvingRef.current = false;
          setIsResolving(false);
          setResolveProgress(null);
        }
      }
    },
    [githubToken, language, resetTranslations, resolveCandidates],
  );

  /** Flips the selection of a starable row; other statuses cannot be toggled. */
  const toggleRow = useCallback((index: number) => {
    if (isAnyBusy()) return;
    setRows((current) =>
      current.map((row, rowIndex) =>
        rowIndex === index && row.status === 'ready' ? { ...row, selected: !row.selected } : row,
      ),
    );
  }, []);

  /** Toggles selection for every starable row inside a specific group. */
  const toggleGroupSelection = useCallback((groupName: string) => {
    if (isAnyBusy()) return;
    setRows((current) => {
      const groupReadyRows = current.filter(
        (row) => (row.groupName ?? '') === groupName && row.status === 'ready',
      );
      if (groupReadyRows.length === 0) return current;
      const allSelected = groupReadyRows.every((row) => row.selected);
      const nextSelected = !allSelected;
      return current.map((row) =>
        (row.groupName ?? '') === groupName && row.status === 'ready'
          ? { ...row, selected: nextSelected }
          : row,
      );
    });
  }, []);

  /** Selects every starable row, leaving starred and unavailable rows untouched. */
  const selectAll = useCallback(() => {
    if (isAnyBusy()) return;
    setRows((current) =>
      current.map((row) => (row.status === 'ready' ? { ...row, selected: true } : row)),
    );
  }, []);

  /** Inverts the selection of every starable row. */
  const invertSelection = useCallback(() => {
    if (isAnyBusy()) return;
    setRows((current) =>
      current.map((row) => (row.status === 'ready' ? { ...row, selected: !row.selected } : row)),
    );
  }, []);

  /** Drops the preview results together with every transient error and
   *  translation state. */
  const clearPreview = useCallback(() => {
    if (isAnyBusy()) return;
    setRows([]);
    setInputError('');
    setSyncError('');
    setSourceTitle('');
    setDuplicateCount(0);
    setResolveProgress(null);
    resetTranslations();
  }, [resetTranslations]);

  /**
   * 在原文与译文之间切换。切回原文（回退）只翻转展示开关，译文缓存保留，
   * 再次切换立即可见；首次翻译时只请求与界面语言不同且尚未翻译过的描述，
   * 同语言或译文为空的描述保持原文。
   */
  const toggleTranslations = useCallback(async () => {
    if (isAnyBusy()) return;
    if (translationsVisible) {
      setTranslationsVisible(false);
      return;
    }

    const targets: Array<{ fullName: string; description: string }> = [];
    rows.forEach((row) => {
      const detail = row.detail;
      if (!detail?.description) return;
      if (isLikelySameLanguage(detail.description, language)) return;
      if (detail.full_name in translations) return;
      targets.push({ fullName: detail.full_name, description: detail.description });
    });
    if (targets.length > 0) {
      translatingRef.current = true;
      setIsTranslating(true);
      setTranslationError('');
      try {
        const results = await translateBatch(
          targets.map((target) => target.description),
          language,
          undefined,
          undefined,
          'plain',
        );
        setTranslations((current) => {
          const next = { ...current };
          results.forEach((result, index) => {
            const target = targets[index];
            if (result.translatedText?.trim() && result.translatedText !== target.description) {
              next[target.fullName] = result.translatedText;
            }
          });
          return next;
        });
      } catch (error) {
        logger.error('translate', 'Batch star translation failed', error);
        setTranslationError(toUserFacingError(error, language));
        return;
      } finally {
        translatingRef.current = false;
        setIsTranslating(false);
      }
    }
    setTranslationsVisible(true);
  }, [language, rows, translations, translationsVisible]);

  /** Stars the selected repositories with bounded concurrency, batches row
   *  status updates, assigns optional target categories (auto-creating missing
   *  local categories for by-group mode), commits all succeeded repositories in
   *  one store update, then syncs the store to the backend. */
  const starSelected = useCallback(
    async (categoryStrategy: BatchStarCategoryStrategy = { mode: 'none' }) => {
      if (isAnyBusy() || !githubToken) return;
      const selected = rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => row.status === 'ready' && row.selected && row.detail);
      if (selected.length === 0) return;

      starringRef.current = true;
      setIsStarring(true);
      setSyncError('');
      const api = createGitHubApiService(githubToken);
      const controller = new AbortController();
      const pendingRowPatches = new Map<number, Partial<BatchStarRow>>();

      const flushRowPatches = () => {
        if (pendingRowPatches.size === 0) return;
        const snapshot = new Map(pendingRowPatches);
        pendingRowPatches.clear();
        setRows((current) =>
          current.map((item, itemIndex) => {
            const patch = snapshot.get(itemIndex);
            return patch ? { ...item, ...patch } : item;
          }),
        );
      };

      try {
        const archivedError = makeT(
          language,
          'repositories',
        )('useRepositoryCardActions.archived-repository-star-restricted');
        const starTargets: Array<{ row: BatchStarRow; index: number }> = [];
        for (const entry of selected) {
          if (isArchivedRepository(entry.row.detail!) === true) {
            pendingRowPatches.set(entry.index, {
              status: 'failed',
              selected: false,
              error: archivedError,
            });
          } else {
            starTargets.push(entry);
          }
        }
        flushRowPatches();

        const succeededEntriesByOrder: Array<{ repo: Repository; groupName?: string } | undefined> =
          new Array(starTargets.length);

        try {
          await mapPool(
            starTargets,
            async ({ row, index }, targetIdx) => {
              if (controller.signal.aborted) return;
              const detail = row.detail!;
              try {
                await api.starRepository(detail.owner.login, detail.name, controller.signal);
                succeededEntriesByOrder[targetIdx] = {
                  repo: {
                    ...detail,
                    starred_at: new Date().toISOString(),
                  } as Repository,
                  groupName: row.groupName,
                };
                pendingRowPatches.set(index, { status: 'starred', selected: false });
              } catch (error) {
                if (isAbortError(error)) {
                  controller.abort();
                  return;
                }
                pendingRowPatches.set(index, {
                  status: 'failed',
                  selected: false,
                  error: formatBatchStarError(error, language),
                });
              }
              if (pendingRowPatches.size >= STAR_ROW_FLUSH_BATCH_SIZE) {
                flushRowPatches();
              }
            },
            STAR_WRITE_CONCURRENCY,
            controller.signal,
          );
        } catch (error) {
          if (!isAbortError(error, controller.signal)) {
            throw error;
          }
        }
        flushRowPatches();

        const succeededEntries = succeededEntriesByOrder.filter(
          (entry): entry is { repo: Repository; groupName?: string } => entry !== undefined,
        );
        if (succeededEntries.length > 0) {
          const existingCategoriesByLower = new Map<string, string>();
          for (const cat of customCategories ?? []) {
            if (cat?.name) {
              existingCategoriesByLower.set(cat.name.trim().toLowerCase(), cat.name);
            }
          }

          let createdSeq = 0;
          const nowTs = Date.now();
          const succeededRepos = succeededEntries.map(({ repo, groupName }) => {
            if (categoryStrategy.mode === 'single') {
              const targetName = categoryStrategy.categoryName.trim();
              return targetName ? { ...repo, custom_category: targetName } : repo;
            }
            if (categoryStrategy.mode === 'by-group' && groupName?.trim()) {
              const cleanGroup = groupName.trim();
              const lower = cleanGroup.toLowerCase();
              let resolvedName = existingCategoriesByLower.get(lower);
              if (!resolvedName) {
                resolvedName = cleanGroup;
                existingCategoriesByLower.set(lower, resolvedName);
                if (typeof addCustomCategory === 'function') {
                  createdSeq += 1;
                  addCustomCategory({
                    id: `batch-import-${nowTs}-${createdSeq}`,
                    name: resolvedName,
                    icon: 'folder',
                    keywords: [],
                  });
                }
              }
              return { ...repo, custom_category: resolvedName };
            }
            return repo;
          });

          addRepositories(succeededRepos);
          try {
            await forceSyncToBackend({ reportFailures: true });
          } catch (error) {
            logger.error('sync', 'Batch star backend sync failed', error);
            setSyncError(toUserFacingError(error, language));
          }
        }
      } finally {
        starringRef.current = false;
        setIsStarring(false);
      }
    },
    [addCustomCategory, addRepositories, customCategories, githubToken, language, rows],
  );

  return {
    rows,
    duplicateCount,
    inputError,
    isResolving,
    resolveProgress,
    sourceTitle,
    isStarring,
    syncError,
    translations,
    isTranslating,
    translationError,
    translationsVisible,
    preview,
    previewFromUrl,
    cancelPreview,
    toggleRow,
    toggleGroupSelection,
    selectAll,
    invertSelection,
    clearPreview,
    starSelected,
    toggleTranslations,
  };
}
