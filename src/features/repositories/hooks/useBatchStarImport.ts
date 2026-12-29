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
import { isAbortError } from '../../../utils/abortUtils';
import type { Repository } from '../../../types';
import type { ImportedRepositoryCandidate } from '../../../types/repositoryImport';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { extractRepositoryCandidates } from '../../../utils/repositoryImport';
import { isLikelySameLanguage } from '../../../utils/textLanguage';
import { toUserFacingError } from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';

const MAX_CANDIDATES = 50;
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
  candidate: ImportedRepositoryCandidate;
  detail?: GitHubRepoDetailRead;
  status: 'ready' | 'already-starred' | 'unavailable' | 'failed' | 'starred';
  selected: boolean;
  error?: string;
}

/** Resolves pasted repository links, then applies only the user's selected stars. */
export function useBatchStarImport() {
  const githubToken = useAppStore((state) => state.githubToken);
  const language = useAppStore((state) => state.language);
  const addRepositories = useAppStore((state) => state.addRepositories);
  const [rows, setRows] = useState<BatchStarRow[]>([]);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [inputError, setInputError] = useState('');
  const [isResolving, setIsResolving] = useState(false);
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

  /** Parses pasted text into candidate repositories and resolves their live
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
      setRows([]);
      resetTranslations();
      if (!githubToken) {
        resolvingRef.current = false;
        setIsResolving(false);
        setInputError('sign-in');
        return;
      }

      const extracted = extractRepositoryCandidates(text);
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
      if (candidates.length > MAX_CANDIDATES) {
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
        const api = createGitHubApiService(githubToken);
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
          setDuplicateCount(extracted.stats.duplicates + canonicalDuplicates);
          setRows([...resolved]);
        };

        const validFullNames = candidates
          .filter((candidate) => candidate.status !== 'invalid')
          .map((candidate) => candidate.repositoryFullName);

        let graphqlDetails: Map<string, GitHubRepoDetailRead | null> | null = null;
        if (validFullNames.length > 0 && typeof api.graphqlFetchRepositories === 'function') {
          try {
            graphqlDetails = await api.graphqlFetchRepositories(validFullNames, {
              includeViewerHasStarred: true,
              signal: controller.signal,
            });
          } catch {
            graphqlDetails = null;
          }
        }
        if (controller.signal.aborted || previewRunIdRef.current !== runId) return;

        if (graphqlDetails !== null || validFullNames.length === 0) {
          const batchRows: BatchStarRow[] = [];
          for (const candidate of candidates) {
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            if (candidate.status === 'invalid') {
              batchRows.push({ candidate, status: 'unavailable', selected: false });
              continue;
            }
            const detail = graphqlDetails?.get(candidate.repositoryFullName.toLowerCase()) ?? null;
            if (!detail) {
              batchRows.push({ candidate, status: 'unavailable', selected: false });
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
              });
            } catch (error) {
              batchRows.push({
                candidate,
                status: 'unavailable',
                selected: false,
                error: formatBatchStarError(error, language),
              });
            }
          }
          if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
          appendRows(batchRows);
        } else {
          for (let start = 0; start < candidates.length; start += RESOLVE_BATCH_SIZE) {
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            const batch = candidates.slice(start, start + RESOLVE_BATCH_SIZE);
            const batchRows = await Promise.all(
              batch.map(async (candidate): Promise<BatchStarRow> => {
                if (candidate.status === 'invalid') {
                  return { candidate, status: 'unavailable', selected: false };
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
                  };
                } catch (error) {
                  return {
                    candidate,
                    status: 'unavailable',
                    selected: false,
                    error: formatBatchStarError(error, language),
                  };
                }
              }),
            );
            if (controller.signal.aborted || previewRunIdRef.current !== runId) return;
            appendRows(batchRows);
          }
        }
      } finally {
        if (previewRunIdRef.current === runId) {
          previewAbortControllerRef.current = null;
          resolvingRef.current = false;
          setIsResolving(false);
        }
      }
    },
    [githubToken, language, resetTranslations],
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
    setDuplicateCount(0);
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
   *  status updates, commits all succeeded repositories in one store update,
   *  then syncs the store to the backend when at least one star succeeded. */
  const starSelected = useCallback(async () => {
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

      const succeededReposByOrder: Array<Repository | undefined> = new Array(starTargets.length);

      try {
        await mapPool(
          starTargets,
          async ({ row, index }, targetIdx) => {
            if (controller.signal.aborted) return;
            const detail = row.detail!;
            try {
              await api.starRepository(detail.owner.login, detail.name, controller.signal);
              succeededReposByOrder[targetIdx] = {
                ...detail,
                starred_at: new Date().toISOString(),
              } as Repository;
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

      const succeededRepos = succeededReposByOrder.filter(
        (repo): repo is Repository => repo !== undefined,
      );
      if (succeededRepos.length > 0) {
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
  }, [addRepositories, githubToken, language, rows]);

  return {
    rows,
    duplicateCount,
    inputError,
    isResolving,
    isStarring,
    syncError,
    translations,
    isTranslating,
    translationError,
    translationsVisible,
    preview,
    toggleRow,
    selectAll,
    invertSelection,
    clearPreview,
    starSelected,
    toggleTranslations,
  };
}
