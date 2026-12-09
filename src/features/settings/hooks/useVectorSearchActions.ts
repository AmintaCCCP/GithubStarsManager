import { useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { EmbeddingApiType, Repository } from '../../../types';
import {
  EMBEDDING_FORMAT_VERSION,
  EmbeddingClient,
  indexAllRepos,
  needsReindex,
  selectIndexableRepos,
  VectorSearchService,
} from '../../../services/vectorSearchService';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { findConflictingVectorProfile, normalizeVectorWorkerUrl } from '../../../services/profileStorage';
import { useT } from '../../../i18n/useT';
import { LEGACY_EMBEDDING_FORMAT_VERSION, isKnownEmbeddingFormatVersion, useAppStore } from '../../../store/useAppStore';
import { normalizeLicense } from '../../../utils/licenseFilter';

const areStringArraysEqual = (a?: string[], b?: string[]): boolean => {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === 0 && (b?.length ?? 0) === 0;
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
};

const hasIndexedContentChanged = (snapshot: Repository, current: Repository): boolean => (
  (snapshot.analyzed_at ?? null) !== (current.analyzed_at ?? null)
  || (snapshot.ai_summary ?? null) !== (current.ai_summary ?? null)
  || !areStringArraysEqual(snapshot.ai_tags, current.ai_tags)
  || !areStringArraysEqual(snapshot.ai_platforms, current.ai_platforms)
  || (snapshot.custom_category ?? undefined) !== (current.custom_category ?? undefined)
  || (snapshot.last_edited ?? null) !== (current.last_edited ?? null)
  || Boolean(snapshot.analysis_failed) !== Boolean(current.analysis_failed)
  || normalizeLicense(snapshot.license ?? null) !== normalizeLicense(current.license ?? null)
);

export interface EmbeddingDraft {
  apiType: EmbeddingApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
}

export interface VectorWorkerDraft {
  workerUrl: string;
  authToken: string;
}

export interface VectorIndexDraft extends EmbeddingDraft, VectorWorkerDraft {
  indexMode: 'description' | 'readme';
  readmeMaxChars: number;
}

export interface VectorSearchActions {
  testingEmbedding: boolean;
  embeddingTestResult: { success: boolean; dimensions: number; error?: string } | null;
  testingWorker: boolean;
  workerTestResult: { success: boolean; vectorCount: number; dimensions: number; error?: string } | null;
  incrementalTargetCount: number;
  unindexedRepoCount: number;
  testEmbedding: (draft: EmbeddingDraft) => Promise<void>;
  testWorker: (draft: VectorWorkerDraft) => Promise<void>;
  rebuildIndex: (draft: VectorIndexDraft) => Promise<void>;
  incrementalIndex: (draft: VectorIndexDraft) => Promise<void>;
  abortIndexing: () => void;
}

/**
 * Owns all vector service integration while retaining the store's persisted
 * embedding-format metadata and per-repository indexing stamps unchanged.
 */
export const useVectorSearchActions = (): VectorSearchActions => {
  const t = useT('app');
  const state = useAppStore(useShallow((store) => ({
    embeddingConfigs: store.embeddingConfigs,
    activeEmbeddingConfig: store.activeEmbeddingConfig,
    vectorSearchConfig: store.vectorSearchConfig,
    repositories: store.repositories,
    githubToken: store.githubToken,
    setVectorSearchStatus: store.setVectorSearchStatus,
    setVectorIndexingState: store.setVectorIndexingState,
    setVectorSearchConfig: store.setVectorSearchConfig,
    updateRepositoriesMetadata: store.updateRepositoriesMetadata,
  })));
  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState<{ success: boolean; dimensions: number; error?: string } | null>(null);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<{ success: boolean; vectorCount: number; dimensions: number; error?: string } | null>(null);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const activeConfig = useMemo(
    () => state.embeddingConfigs.find((config) => config.id === state.activeEmbeddingConfig),
    [state.activeEmbeddingConfig, state.embeddingConfigs],
  );

  const formatVersionChanged = useMemo(() => {
    const storedVersion = isKnownEmbeddingFormatVersion(state.vectorSearchConfig.embeddingFormatVersion)
      ? state.vectorSearchConfig.embeddingFormatVersion
      : LEGACY_EMBEDDING_FORMAT_VERSION;
    return storedVersion < EMBEDDING_FORMAT_VERSION;
  }, [state.vectorSearchConfig.embeddingFormatVersion]);

  const { incrementalTargetCount, unindexedRepoCount } = useMemo(() => {
    // 与 selectIndexableRepos 的顺序一致：先按增量谓词筛选，再按 id 去重，
    // 否则同 id 首条无需重建时会漏计第二条待索引记录。mode=null 表示全量目标，
    // 只做分析状态过滤（对应 formatVersionChanged 时的增量目标）。
    const countAfter = (mode: boolean | null): number => {
      const seen = new Set<number>();
      let count = 0;
      for (const repository of state.repositories) {
        if (!repository.analyzed_at || repository.analysis_failed) continue;
        if (mode !== null && !needsReindex(repository, mode)) continue;
        if (seen.has(repository.id)) continue;
        seen.add(repository.id);
        count += 1;
      }
      return count;
    };
    return {
      incrementalTargetCount: formatVersionChanged ? countAfter(null) : countAfter(false),
      unindexedRepoCount: state.vectorSearchConfig.enabled ? countAfter(formatVersionChanged) : 0,
    };
  }, [formatVersionChanged, state.repositories, state.vectorSearchConfig.enabled]);

  const testEmbedding = useCallback(async (draft: EmbeddingDraft) => {
    setTestingEmbedding(true);
    setEmbeddingTestResult(null);
    try {
      const result = await new EmbeddingClient({ id: 'test', name: 'test', ...draft, isActive: true }).testConnection();
      setEmbeddingTestResult(result);
    } catch (reason) {
      setEmbeddingTestResult({ success: false, dimensions: 0, error: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setTestingEmbedding(false);
    }
  }, []);

  const testWorker = useCallback(async (draft: VectorWorkerDraft) => {
    setTestingWorker(true);
    setWorkerTestResult(null);
    try {
      const result = await new VectorSearchService(draft).testConnection();
      setWorkerTestResult(result);
      if (result.success) {
        state.setVectorSearchStatus({ connected: true, vectorCount: result.vectorCount, dimensions: result.dimensions });
      }
    } catch (reason) {
      setWorkerTestResult({ success: false, vectorCount: 0, dimensions: 0, error: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setTestingWorker(false);
    }
  }, [state]);

  const createClients = useCallback((draft: VectorIndexDraft) => {
    if (!activeConfig) return null;
    const embeddingClient = new EmbeddingClient({ ...activeConfig, ...draft, isActive: activeConfig.isActive });
    const vectorService = new VectorSearchService({ workerUrl: draft.workerUrl, authToken: draft.authToken });
    const githubApi = state.githubToken ? createGitHubApiService(state.githubToken) : null;
    const readmeFetcher = githubApi
      ? (owner: string, repository: string, signal?: AbortSignal) => githubApi.getRepositoryReadme(owner, repository, signal)
      : undefined;
    return { embeddingClient, vectorService, readmeFetcher };
  }, [activeConfig, state.githubToken]);

  const runIndex = useCallback(async (draft: VectorIndexDraft, incremental: boolean) => {
    if (draft.workerUrl.trim()) {
      // Indexing writes vectors to the draft URL. If that differs from the saved
      // config the search path keeps querying the old worker, so require a save
      // first instead of silently filling a worker the app will not use.
      if (
        normalizeVectorWorkerUrl(draft.workerUrl) !==
        normalizeVectorWorkerUrl(state.vectorSearchConfig.workerUrl)
      ) {
        state.setVectorIndexingState({
          isIndexing: false,
          phase: null,
          phaseDone: 0,
          phaseTotal: 0,
          result: {
            indexed: 0,
            skipped: 0,
            errors: 1,
            error: t('vectorSearchSettings.worker-url-unsaved'),
          },
        });
        return;
      }
      const conflict = findConflictingVectorProfile(draft.workerUrl);
      if (conflict) {
        state.setVectorIndexingState({
          isIndexing: false,
          phase: null,
          phaseDone: 0,
          phaseTotal: 0,
          result: {
            indexed: 0,
            skipped: 0,
            errors: 1,
            error: t('vectorSearchSettings.worker-url-conflict', {
              account: conflict.login || conflict.id,
            }),
          },
        });
        return;
      }
    }
    const clients = createClients(draft);
    if (!clients) return;
    const controller = new AbortController();
    setAbortController(controller);
    state.setVectorIndexingState({ isIndexing: true, phase: null, phaseDone: 0, phaseTotal: 0, result: null });
    let currentFormatVersion = LEGACY_EMBEDDING_FORMAT_VERSION;
    try {
      const currentState = useAppStore.getState();
      const repositories = currentState.repositories;
      const excludedVectorIds = repositories
        .filter((repository) => Boolean(repository.vector_indexed_at) && (!repository.analyzed_at || repository.analysis_failed))
        .map((repository) => String(repository.id));
      const excludedVectorIdSet = new Set(excludedVectorIds);
      currentFormatVersion = isKnownEmbeddingFormatVersion(currentState.vectorSearchConfig.embeddingFormatVersion)
        ? currentState.vectorSearchConfig.embeddingFormatVersion
        : LEGACY_EMBEDDING_FORMAT_VERSION;
      const now = new Date().toISOString();
      // 标记必须来自实际上传的副本：与 indexAllRepos 共用同一候选选择规则
      // （分析/增量过滤 + 按 id 首条去重），避免重复 id 时标记与向量元数据错位。
      const uploadCandidates = selectIndexableRepos(repositories, { incremental, formatVersion: currentFormatVersion, currentFormatVersion: EMBEDDING_FORMAT_VERSION });
      const snapshotById = new Map<number, Repository>();
      for (const repository of uploadCandidates) {
        if (!snapshotById.has(repository.id)) snapshotById.set(repository.id, repository);
      }
      const buildStampUpdates = (ids: number[]) => {
        const latestRepos = useAppStore.getState().repositories;
        const updates: Array<{ id: number; patch: { vector_indexed_at: string; vector_indexed_license: string | null } }> = [];
        for (const id of ids) {
          const snapshot = snapshotById.get(id);
          if (!snapshot) continue;
          const current = latestRepos.filter((repository) => repository.id === id)
            .find((repository) => Boolean(repository.analyzed_at) && !repository.analysis_failed);
          if (!current || hasIndexedContentChanged(snapshot, current)) continue;
          updates.push({
            id,
            patch: { vector_indexed_at: now, vector_indexed_license: normalizeLicense(snapshot.license ?? null) },
          });
        }
        return updates;
      };
      const newlyIndexed = new Set(repositories.filter((repository) => !repository.vector_indexed_at).map((repository) => repository.id));
      if (!incremental) {
        state.updateRepositoriesMetadata(repositories.filter((repository) => (
          repository.vector_indexed_at && !excludedVectorIdSet.has(String(repository.id))
        )).map((repository) => ({
          id: repository.id,
          patch: { vector_indexed_at: undefined, vector_indexed_license: undefined },
        })));
      }
      const stamped: number[] = [];
      const result = await indexAllRepos(repositories, clients.embeddingClient, clients.vectorService, {
        onProgress: (progress) => state.setVectorIndexingState({ phase: progress.phase, phaseDone: progress.done, phaseTotal: progress.total }),
        signal: controller.signal,
        readmeFetcher: clients.readmeFetcher,
        indexMode: draft.indexMode,
        readmeMaxChars: draft.readmeMaxChars,
        incremental,
        ...(incremental ? { formatVersion: currentFormatVersion, currentFormatVersion: EMBEDDING_FORMAT_VERSION } : {}),
        onRepoIndexed: (id) => {
          stamped.push(id);
          if (stamped.length % 32 === 0) {
            const updates = buildStampUpdates(stamped.splice(0));
            if (updates.length) state.updateRepositoriesMetadata(updates);
          }
        },
      });
      if (stamped.length) {
        const updates = buildStampUpdates(stamped);
        if (updates.length) state.updateRepositoriesMetadata(updates);
      }
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!incremental && result.errors === 0) {
        const cleanupKeepIds = [...new Set([...result.indexedRepoIds.map(String), ...excludedVectorIds])];
        await clients.vectorService.cleanup(cleanupKeepIds, controller.signal);
      }
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      state.setVectorIndexingState({ result, isIndexing: false, phase: null });
      const previousCount = useAppStore.getState().vectorSearchStatus?.vectorCount ?? 0;
      state.setVectorSearchStatus({
        connected: true,
        vectorCount: incremental
          ? previousCount + result.indexedRepoIds.filter((id) => newlyIndexed.has(id)).length
            : result.indexed + excludedVectorIdSet.size,
        dimensions: draft.dimensions,
        lastSyncAt: new Date().toISOString(),
      });
      const hasExcludedLegacyVector = currentFormatVersion < EMBEDDING_FORMAT_VERSION && excludedVectorIds.length > 0;
      if (result.errors === 0 && !hasExcludedLegacyVector) {
        state.setVectorSearchConfig({ embeddingFormatVersion: EMBEDDING_FORMAT_VERSION });
      }
    } catch (reason) {
      const isCancelled = controller.signal.aborted
        || (reason instanceof Error && (reason.name === 'AbortError' || reason.message === 'Aborted'));
      if (isCancelled) {
        state.setVectorIndexingState({ isIndexing: false, phase: null, result: null });
      } else {
        const repositories = useAppStore.getState().repositories;
        const indexable = selectIndexableRepos(repositories, { incremental, formatVersion: currentFormatVersion, currentFormatVersion: EMBEDDING_FORMAT_VERSION }).length;
        state.setVectorIndexingState({
          isIndexing: false,
          phase: null,
          result: { indexed: 0, skipped: repositories.length - indexable, errors: indexable, error: reason instanceof Error ? reason.message : String(reason) },
        });
      }
    } finally {
      setAbortController(null);
    }
  }, [createClients, state, t]);

  const rebuildIndex = useCallback((draft: VectorIndexDraft) => runIndex(draft, false), [runIndex]);
  const incrementalIndex = useCallback((draft: VectorIndexDraft) => runIndex(draft, true), [runIndex]);
  const abortIndexing = useCallback(() => abortController?.abort(), [abortController]);

  return {
    testingEmbedding, embeddingTestResult, testingWorker, workerTestResult,
    incrementalTargetCount, unindexedRepoCount, testEmbedding, testWorker, rebuildIndex, incrementalIndex, abortIndexing,
  };
};
