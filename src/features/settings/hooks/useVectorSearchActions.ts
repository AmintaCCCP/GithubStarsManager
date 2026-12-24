import { useCallback, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { EmbeddingApiType } from '../../../types';
import {
  EMBEDDING_FORMAT_VERSION,
  EmbeddingClient,
  indexAllRepos,
  selectIndexableRepos,
  VectorSearchService,
} from '../../../services/vectorSearchService';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import {
  findConflictingVectorProfile,
  normalizeVectorWorkerUrl,
} from '../../../services/profileStorage';
import { useT } from '../../../i18n/useT';
import {
  LEGACY_EMBEDDING_FORMAT_VERSION,
  isKnownEmbeddingFormatVersion,
  useAppStore,
} from '../../../store/useAppStore';
import { normalizeLicense } from '../../../utils/licenseFilter';
import { useVectorIndexCounts } from './useUnindexedRepoCount';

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
  /** 每个 embedding 请求的仓库数（缺省 32） */
  batchSize?: number;
  /** 同时发送的 embedding 请求数（缺省 1） */
  embedConcurrency?: number;
}

export interface EmbeddingTestResult {
  success: boolean;
  dimensions: number;
  error?: string;
}

export interface VectorSearchActions {
  testingEmbedding: boolean;
  embeddingTestResult: EmbeddingTestResult | null;
  testingWorker: boolean;
  workerTestResult: {
    success: boolean;
    vectorCount: number;
    dimensions: number;
    error?: string;
  } | null;
  incrementalTargetCount: number;
  unindexedRepoCount: number;
  testEmbedding: (draft: EmbeddingDraft) => Promise<EmbeddingTestResult>;
  resetEmbeddingTest: () => void;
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
  const state = useAppStore(
    useShallow((store) => ({
      embeddingConfigs: store.embeddingConfigs,
      activeEmbeddingConfig: store.activeEmbeddingConfig,
      vectorSearchConfig: store.vectorSearchConfig,
      repositories: store.repositories,
      githubToken: store.githubToken,
      setVectorSearchStatus: store.setVectorSearchStatus,
      setVectorIndexingState: store.setVectorIndexingState,
      setVectorSearchConfig: store.setVectorSearchConfig,
      updateRepositoriesMetadata: store.updateRepositoriesMetadata,
    })),
  );
  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState<{
    success: boolean;
    dimensions: number;
    error?: string;
  } | null>(null);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<{
    success: boolean;
    vectorCount: number;
    dimensions: number;
    error?: string;
  } | null>(null);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const embeddingTestRequestRef = useRef(0);
  const activeConfig = useMemo(
    () => state.embeddingConfigs.find((config) => config.id === state.activeEmbeddingConfig),
    [state.activeEmbeddingConfig, state.embeddingConfigs],
  );

  const { incrementalTargetCount, unindexedRepoCount } = useVectorIndexCounts();

  /**
   * Drop any in-flight embedding probe's right to update local state. The
   * probe itself cannot be aborted, but its late result must not overwrite
   * the UI after the draft inputs changed.
   */
  const resetEmbeddingTest = useCallback(() => {
    embeddingTestRequestRef.current += 1;
    setTestingEmbedding(false);
    setEmbeddingTestResult(null);
  }, []);

  const testEmbedding = useCallback(async (draft: EmbeddingDraft): Promise<EmbeddingTestResult> => {
    const requestId = ++embeddingTestRequestRef.current;
    setTestingEmbedding(true);
    setEmbeddingTestResult(null);
    try {
      const result = await new EmbeddingClient({
        id: 'test',
        name: 'test',
        ...draft,
        isActive: true,
      }).testConnection();
      if (embeddingTestRequestRef.current === requestId) {
        setEmbeddingTestResult(result);
      }
      return result;
    } catch (reason) {
      const failedResult: EmbeddingTestResult = {
        success: false,
        dimensions: 0,
        error: reason instanceof Error ? reason.message : String(reason),
      };
      if (embeddingTestRequestRef.current === requestId) {
        setEmbeddingTestResult(failedResult);
      }
      return failedResult;
    } finally {
      if (embeddingTestRequestRef.current === requestId) {
        setTestingEmbedding(false);
      }
    }
  }, []);

  const testWorker = useCallback(
    async (draft: VectorWorkerDraft) => {
      setTestingWorker(true);
      setWorkerTestResult(null);
      try {
        const result = await new VectorSearchService(draft).testConnection();
        setWorkerTestResult(result);
        if (result.success) {
          state.setVectorSearchStatus({
            connected: true,
            vectorCount: result.vectorCount,
            dimensions: result.dimensions,
          });
        }
      } catch (reason) {
        setWorkerTestResult({
          success: false,
          vectorCount: 0,
          dimensions: 0,
          error: reason instanceof Error ? reason.message : String(reason),
        });
      } finally {
        setTestingWorker(false);
      }
    },
    [state],
  );

  const createClients = useCallback(
    (draft: VectorIndexDraft) => {
      if (!activeConfig) return null;
      const embeddingClient = new EmbeddingClient({
        ...activeConfig,
        ...draft,
        isActive: activeConfig.isActive,
      });
      const vectorService = new VectorSearchService({
        workerUrl: draft.workerUrl,
        authToken: draft.authToken,
      });
      const githubApi = state.githubToken ? createGitHubApiService(state.githubToken) : null;
      const readmeFetcher = githubApi
        ? (owner: string, repository: string, signal?: AbortSignal) =>
            githubApi.getRepositoryReadme(owner, repository, signal)
        : undefined;
      const readmeBatchFetcher = githubApi
        ? (fullNames: string[], signal?: AbortSignal) =>
            githubApi.graphqlFetchRepositoryReadmes(fullNames, { signal })
        : undefined;
      return { embeddingClient, vectorService, readmeFetcher, readmeBatchFetcher };
    },
    [activeConfig, state.githubToken],
  );

  const runIndex = useCallback(
    async (draft: VectorIndexDraft, incremental: boolean) => {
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
      state.setVectorIndexingState({
        isIndexing: true,
        phase: null,
        phaseDone: 0,
        phaseTotal: 0,
        result: null,
      });
      let currentFormatVersion = LEGACY_EMBEDDING_FORMAT_VERSION;
      try {
        const currentState = useAppStore.getState();
        const repositories = currentState.repositories;
        const excludedVectorIds = repositories
          .filter(
            (repository) =>
              Boolean(repository.vector_indexed_at) &&
              (!repository.analyzed_at || repository.analysis_failed),
          )
          .map((repository) => String(repository.id));
        const excludedVectorIdSet = new Set(excludedVectorIds);
        currentFormatVersion = isKnownEmbeddingFormatVersion(
          currentState.vectorSearchConfig.embeddingFormatVersion,
        )
          ? currentState.vectorSearchConfig.embeddingFormatVersion
          : LEGACY_EMBEDDING_FORMAT_VERSION;
        const now = new Date().toISOString();
        // 标记必须来自实际上传的副本：与 indexAllRepos 共用同一候选选择规则
        // （分析/增量过滤 + 按 id 首条去重），避免重复 id 时标记与向量元数据错位。
        const uploadCandidates = selectIndexableRepos(repositories, {
          incremental,
          formatVersion: currentFormatVersion,
          currentFormatVersion: EMBEDDING_FORMAT_VERSION,
        });
        const licenseById = new Map<number, string | null>();
        for (const repository of uploadCandidates) {
          if (!licenseById.has(repository.id))
            licenseById.set(repository.id, repository.license ?? null);
        }
        const stamp = (id: number) => ({
          id,
          patch: {
            vector_indexed_at: now,
            vector_indexed_license: normalizeLicense(licenseById.get(id) ?? null),
          },
        });
        const newlyIndexed = new Set(
          repositories
            .filter((repository) => !repository.vector_indexed_at)
            .map((repository) => repository.id),
        );
        if (!incremental) {
          state.updateRepositoriesMetadata(
            repositories
              .filter(
                (repository) =>
                  repository.vector_indexed_at && !excludedVectorIdSet.has(String(repository.id)),
              )
              .map((repository) => ({
                id: repository.id,
                patch: { vector_indexed_at: undefined, vector_indexed_license: undefined },
              })),
          );
        }
        const stamped: number[] = [];
        const flushStamped = () => {
          if (stamped.length) state.updateRepositoriesMetadata(stamped.splice(0).map(stamp));
        };
        let result: Awaited<ReturnType<typeof indexAllRepos>>;
        try {
          result = await indexAllRepos(
            repositories,
            clients.embeddingClient,
            clients.vectorService,
            {
              onProgress: (progress) =>
                state.setVectorIndexingState({
                  phase: progress.phase,
                  phaseDone: progress.done,
                  phaseTotal: progress.total,
                }),
              signal: controller.signal,
              readmeFetcher: clients.readmeFetcher,
              readmeBatchFetcher: clients.readmeBatchFetcher,
              indexMode: draft.indexMode,
              readmeMaxChars: draft.readmeMaxChars,
              batchSize: draft.batchSize,
              embedConcurrency: draft.embedConcurrency,
              incremental,
              ...(incremental
                ? {
                    formatVersion: currentFormatVersion,
                    currentFormatVersion: EMBEDDING_FORMAT_VERSION,
                  }
                : {}),
              onRepoIndexed: (id) => {
                stamped.push(id);
                if (stamped.length % 32 === 0) flushStamped();
              },
            },
          );
        } finally {
          // 取消或异常退出时也要落盘已确认上传的标记（可能不足 32 条），
          // 否则下次增量索引会重复生成并上传这些向量。
          flushStamped();
        }
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (!incremental && result.errors === 0) {
          const cleanupKeepIds = [
            ...new Set([...result.indexedRepoIds.map(String), ...excludedVectorIds]),
          ];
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
        const hasExcludedLegacyVector =
          currentFormatVersion < EMBEDDING_FORMAT_VERSION && excludedVectorIds.length > 0;
        if (result.errors === 0 && !hasExcludedLegacyVector) {
          state.setVectorSearchConfig({ embeddingFormatVersion: EMBEDDING_FORMAT_VERSION });
        }
      } catch (reason) {
        const isCancelled =
          controller.signal.aborted ||
          (reason instanceof Error &&
            (reason.name === 'AbortError' || reason.message === 'Aborted'));
        if (isCancelled) {
          state.setVectorIndexingState({ isIndexing: false, phase: null, result: null });
        } else {
          const repositories = useAppStore.getState().repositories;
          const indexable = selectIndexableRepos(repositories, {
            incremental,
            formatVersion: currentFormatVersion,
            currentFormatVersion: EMBEDDING_FORMAT_VERSION,
          }).length;
          state.setVectorIndexingState({
            isIndexing: false,
            phase: null,
            result: {
              indexed: 0,
              skipped: repositories.length - indexable,
              errors: indexable,
              error: reason instanceof Error ? reason.message : String(reason),
            },
          });
        }
      } finally {
        setAbortController(null);
      }
    },
    [createClients, state, t],
  );

  const rebuildIndex = useCallback((draft: VectorIndexDraft) => runIndex(draft, false), [runIndex]);
  const incrementalIndex = useCallback(
    (draft: VectorIndexDraft) => runIndex(draft, true),
    [runIndex],
  );
  const abortIndexing = useCallback(() => abortController?.abort(), [abortController]);

  return {
    testingEmbedding,
    embeddingTestResult,
    testingWorker,
    workerTestResult,
    incrementalTargetCount,
    unindexedRepoCount,
    testEmbedding,
    resetEmbeddingTest,
    testWorker,
    rebuildIndex,
    incrementalIndex,
    abortIndexing,
  };
};
