import { useCallback, useRef, useState } from 'react';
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
import type { Repository } from '../../../types';
import type { ImportedRepositoryCandidate } from '../../../types/repositoryImport';
import { isArchivedRepository } from '../../../utils/repositoryHealth';
import { extractRepositoryCandidates } from '../../../utils/repositoryImport';
import { isLikelySameLanguage } from '../../../utils/textLanguage';

const MAX_CANDIDATES = 50;
const RESOLVE_BATCH_SIZE = 5;

function formatBatchStarError(error: unknown, language: AppLanguage): string {
  const t = makeT(language, 'repositories');
  if (error instanceof GitHubTokenPermissionError) {
    return t('batchStar.token-permission-error');
  }
  if (isGitHubArchivedRepositoryError(error)) {
    return t('useRepositoryCardActions.archived-repository-star-restricted');
  }
  return error instanceof Error ? error.message : String(error);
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
  const githubToken = useAppStore(state => state.githubToken);
  const language = useAppStore(state => state.language);
  const addRepository = useAppStore(state => state.addRepository);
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
  const preview = useCallback(async (text: string, options?: { supersede?: boolean }) => {
    if (isNonPreviewBusy()) return;
    if (resolvingRef.current && !options?.supersede) return;
    const runId = ++previewRunIdRef.current;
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
    const candidates = extracted.candidates.filter(candidate => candidate.status !== 'duplicate');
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

    resolvingRef.current = true;
    setIsResolving(true);
    try {
      const api = createGitHubApiService(githubToken);
      const resolved: BatchStarRow[] = [];
      const canonicalNames = new Set<string>();
      let canonicalDuplicates = 0;
      for (let start = 0; start < candidates.length; start += RESOLVE_BATCH_SIZE) {
        if (previewRunIdRef.current !== runId) return;
        const batch = candidates.slice(start, start + RESOLVE_BATCH_SIZE);
        const batchRows = await Promise.all(batch.map(async (candidate): Promise<BatchStarRow> => {
          if (candidate.status === 'invalid') {
            return { candidate, status: 'unavailable', selected: false };
          }
          const [owner, repo] = candidate.repositoryFullName.split('/');
          try {
            const detail = await api.getRepositoryDetails(owner, repo);
            const alreadyStarred = await api.isRepositoryStarred(detail.owner.login, detail.name);
            const renamed = detail.full_name.toLowerCase() !== candidate.repositoryFullName.toLowerCase();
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
        }));
        if (previewRunIdRef.current !== runId) return;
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
      }
    } finally {
      if (previewRunIdRef.current === runId) {
        resolvingRef.current = false;
        setIsResolving(false);
      }
    }
  }, [githubToken, language, resetTranslations]);

  /** Flips the selection of a starable row; other statuses cannot be toggled. */
  const toggleRow = useCallback((index: number) => {
    if (isAnyBusy()) return;
    setRows(current => current.map((row, rowIndex) =>
      rowIndex === index && row.status === 'ready'
        ? { ...row, selected: !row.selected }
        : row
    ));
  }, []);

  /** Selects every starable row, leaving starred and unavailable rows untouched. */
  const selectAll = useCallback(() => {
    if (isAnyBusy()) return;
    setRows(current => current.map(row =>
      row.status === 'ready' ? { ...row, selected: true } : row
    ));
  }, []);

  /** Inverts the selection of every starable row. */
  const invertSelection = useCallback(() => {
    if (isAnyBusy()) return;
    setRows(current => current.map(row =>
      row.status === 'ready' ? { ...row, selected: !row.selected } : row
    ));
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
    rows.forEach(row => {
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
          targets.map(target => target.description),
          language,
          undefined,
          undefined,
          'plain',
        );
        setTranslations(current => {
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
        setTranslationError(error instanceof Error ? error.message : String(error));
        return;
      } finally {
        translatingRef.current = false;
        setIsTranslating(false);
      }
    }
    setTranslationsVisible(true);
  }, [language, rows, translations, translationsVisible]);

  /** Stars the selected repositories one by one, records each result
   *  independently, then syncs the store to the backend when at least one
   *  star succeeded. */
  const starSelected = useCallback(async () => {
    if (isAnyBusy() || !githubToken) return;
    const selected = rows.map((row, index) => ({ row, index }))
      .filter(({ row }) => row.status === 'ready' && row.selected && row.detail);
    if (selected.length === 0) return;

    starringRef.current = true;
    setIsStarring(true);
    setSyncError('');
    const api = createGitHubApiService(githubToken);
    let starredCount = 0;
    try {
      for (const { row, index } of selected) {
        const detail = row.detail!;
        if (isArchivedRepository(detail) === true) {
          setRows(current => current.map((item, itemIndex) => itemIndex === index
            ? {
              ...item,
              status: 'failed',
              selected: false,
              error: makeT(language, 'repositories')('useRepositoryCardActions.archived-repository-star-restricted'),
            }
            : item
          ));
          continue;
        }
        try {
          await api.starRepository(detail.owner.login, detail.name);
          addRepository({ ...detail, starred_at: new Date().toISOString() } as Repository);
          starredCount += 1;
          setRows(current => current.map((item, itemIndex) =>
            itemIndex === index ? { ...item, status: 'starred', selected: false } : item
          ));
        } catch (error) {
          setRows(current => current.map((item, itemIndex) => itemIndex === index
            ? { ...item, status: 'failed', selected: false, error: formatBatchStarError(error, language) }
            : item
          ));
        }
      }
      if (starredCount > 0) {
        try {
          await forceSyncToBackend({ reportFailures: true });
        } catch (error) {
          setSyncError(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      starringRef.current = false;
      setIsStarring(false);
    }
  }, [addRepository, githubToken, language, rows]);

  return {
    rows, duplicateCount, inputError, isResolving, isStarring, syncError,
    translations, isTranslating, translationError, translationsVisible,
    preview, toggleRow, selectAll, invertSelection, clearPreview, starSelected, toggleTranslations,
  };
}
