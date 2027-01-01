import { useSyncExternalStore } from 'react';
import type {
  EmbeddingApiType,
  EmbeddingConfig,
  EmbeddingProviderType,
  VectorIndexingState,
  VectorSearchConfig,
  VectorStorageBackend,
} from '../types';
import { DEFAULT_EMBEDDING_DIMENSIONS } from '../constants/embeddingApiTypes';
import {
  DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
  getBuiltinEmbeddingPreset,
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorIndexIdentity,
  resolveVectorStorageBackend,
} from '../constants/builtinOnnxModels';
import {
  DEFAULT_EMBED_CONCURRENCY,
  EMBEDDING_FORMAT_VERSION,
  createEmbeddingClient,
  createVectorStore,
  indexAllRepos,
  reconcileRemoteVectorIndexState,
  selectIndexableRepos,
} from '../services/vectorSearchService';
import { createGitHubApiService } from '../services/githubApiFactory';
import { findConflictingVectorProfile, normalizeVectorWorkerUrl } from '../services/profileStorage';
import {
  LEGACY_EMBEDDING_FORMAT_VERSION,
  isKnownEmbeddingFormatVersion,
  useAppStore,
} from '../store/useAppStore';
import { normalizeLicense } from '../utils/licenseFilter';
import {
  buildRemoveVectorIndexPatch,
  buildUpsertVectorIndexPatch,
  isRepoIndexedForIdentity,
} from '../utils/vectorIndexState';
import { retainForegroundGuard } from './useForegroundTaskGuard';
import type { TranslateFn } from '../i18n/useT';

export interface VectorIndexRunDraft {
  storageBackend?: VectorStorageBackend;
  embeddingProvider?: EmbeddingProviderType;
  builtinModelId?: string;
  apiType: EmbeddingApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
  workerUrl: string;
  authToken: string;
  indexMode: 'description' | 'readme';
  readmeMaxChars: number;
  batchSize?: number;
  embedConcurrency?: number;
}

export interface VectorIndexingControllerSnapshot {
  isRunning: boolean;
  isSettingsPanelMounted: boolean;
}

export type SavedVectorIndexReadiness =
  | { status: 'already-running' }
  | { status: 'disabled' }
  | { status: 'incomplete' }
  | { status: 'ready'; draft: VectorIndexRunDraft };

export interface SavedVectorIndexStoreSlice {
  embeddingConfigs: EmbeddingConfig[];
  activeEmbeddingConfig: string | null;
  vectorSearchConfig: VectorSearchConfig;
  vectorIndexingState?: VectorIndexingState;
}

/**
 * Evaluates whether the saved store configuration is ready to trigger
 * background incremental vector indexing from outside the settings form.
 */
export function resolveSavedVectorIndexReadiness(
  state: SavedVectorIndexStoreSlice,
): SavedVectorIndexReadiness {
  if (isRunning || state.vectorIndexingState?.isIndexing) {
    return { status: 'already-running' };
  }

  const vectorConfig = state.vectorSearchConfig;
  if (!vectorConfig?.enabled) {
    return { status: 'disabled' };
  }

  const storageBackend = resolveVectorStorageBackend(vectorConfig);
  const embeddingProvider = resolveEmbeddingProvider(vectorConfig);
  const workerUrl = vectorConfig.workerUrl || '';
  const authToken = vectorConfig.authToken || '';

  if (storageBackend === 'cloudflare' && (!workerUrl.trim() || !authToken.trim())) {
    return { status: 'incomplete' };
  }

  if (embeddingProvider === 'builtin-onnx') {
    const builtinModelId =
      vectorConfig.builtinModelId?.trim() || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID;
    const preset = getBuiltinEmbeddingPreset(builtinModelId);
    const activeConfig = state.embeddingConfigs.find(
      (config) => config.id === state.activeEmbeddingConfig,
    );
    return {
      status: 'ready',
      draft: {
        storageBackend,
        embeddingProvider,
        builtinModelId,
        apiType: activeConfig?.apiType || 'openai',
        baseUrl: activeConfig?.baseUrl || '',
        apiKey: activeConfig?.apiKey || '',
        model: builtinModelId,
        dimensions: preset.dimensions,
        workerUrl,
        authToken,
        indexMode: vectorConfig.indexMode || 'readme',
        readmeMaxChars: vectorConfig.readmeMaxChars || 6000,
        batchSize: vectorConfig.batchSize ?? 32,
        embedConcurrency: vectorConfig.embedConcurrency ?? DEFAULT_EMBED_CONCURRENCY,
      },
    };
  }

  const activeConfig = state.embeddingConfigs.find(
    (config) => config.id === state.activeEmbeddingConfig,
  );
  if (!activeConfig) {
    return { status: 'incomplete' };
  }

  const apiType: EmbeddingApiType = activeConfig.apiType || 'openai';
  const baseUrl = activeConfig.baseUrl || '';
  const apiKey = activeConfig.apiKey || '';
  const model = activeConfig.model || '';

  const hasRequiredFields = Boolean(
    baseUrl.trim() && model.trim() && (apiType === 'ollama' || apiKey.trim()),
  );

  if (!hasRequiredFields) {
    return { status: 'incomplete' };
  }

  return {
    status: 'ready',
    draft: {
      storageBackend,
      embeddingProvider,
      builtinModelId: vectorConfig.builtinModelId || DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
      apiType,
      baseUrl,
      apiKey,
      model,
      dimensions: activeConfig.dimensions || DEFAULT_EMBEDDING_DIMENSIONS[apiType],
      workerUrl,
      authToken,
      indexMode: vectorConfig.indexMode || 'readme',
      readmeMaxChars: vectorConfig.readmeMaxChars || 6000,
      batchSize: vectorConfig.batchSize ?? 32,
      embedConcurrency: vectorConfig.embedConcurrency ?? DEFAULT_EMBED_CONCURRENCY,
    },
  };
}

export const INITIAL_VECTOR_INDEXING_STATE = {
  isIndexing: false,
  phase: null as 'readme' | 'embedding' | 'uploading' | null,
  phaseDone: 0,
  phaseTotal: 0,
  pausedForQuery: false,
  result: null as {
    indexed: number;
    skipped: number;
    errors: number;
    error?: string;
  } | null,
};

let activeController: AbortController | null = null;
let activeRunToken = 0;
let isRunning = false;
let silentAbortRunToken = 0;
let settingsPanelMountCount = 0;
let releaseForegroundGuard: (() => void) | null = null;

let snapshot: VectorIndexingControllerSnapshot = {
  isRunning: false,
  isSettingsPanelMounted: false,
};

const listeners = new Set<() => void>();

function syncForegroundGuard(): void {
  if (isRunning && !releaseForegroundGuard) {
    releaseForegroundGuard = retainForegroundGuard();
  } else if (!isRunning && releaseForegroundGuard) {
    const release = releaseForegroundGuard;
    releaseForegroundGuard = null;
    release();
  }
}

function emitChange(): void {
  syncForegroundGuard();
  const nextIsMounted = settingsPanelMountCount > 0;
  if (snapshot.isRunning !== isRunning || snapshot.isSettingsPanelMounted !== nextIsMounted) {
    snapshot = {
      isRunning,
      isSettingsPanelMounted: nextIsMounted,
    };
  }
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): VectorIndexingControllerSnapshot {
  return snapshot;
}

function registerSettingsPanelMount(): () => void {
  settingsPanelMountCount += 1;
  emitChange();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    settingsPanelMountCount = Math.max(0, settingsPanelMountCount - 1);
    emitChange();
  };
}

function isCurrentRun(runToken: number): boolean {
  return activeRunToken === runToken && silentAbortRunToken !== runToken;
}

async function startIndex(params: {
  draft: VectorIndexRunDraft;
  incremental: boolean;
  t: TranslateFn;
}): Promise<void> {
  const { draft, incremental, t } = params;

  // Synchronous re-entrancy guard: ignore concurrent starts while a run is active.
  if (isRunning) return;

  const initialStore = useAppStore.getState();
  const storageBackend =
    draft.storageBackend ?? resolveVectorStorageBackend(initialStore.vectorSearchConfig);
  const embeddingProvider =
    draft.embeddingProvider ?? resolveEmbeddingProvider(initialStore.vectorSearchConfig);

  if (storageBackend === 'cloudflare' && draft.workerUrl.trim()) {
    // Indexing writes vectors to the draft URL. If that differs from the saved
    // config the search path keeps querying the old worker, so require a save
    // first instead of silently filling a worker the app will not use.
    if (
      normalizeVectorWorkerUrl(draft.workerUrl) !==
      normalizeVectorWorkerUrl(initialStore.vectorSearchConfig.workerUrl)
    ) {
      initialStore.setVectorIndexingState({
        isIndexing: false,
        phase: null,
        phaseDone: 0,
        phaseTotal: 0,
        pausedForQuery: false,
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
      initialStore.setVectorIndexingState({
        isIndexing: false,
        phase: null,
        phaseDone: 0,
        phaseTotal: 0,
        pausedForQuery: false,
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

  const effectiveEmbeddingConfigId =
    initialStore.vectorSearchConfig.embeddingConfigId || initialStore.activeEmbeddingConfig || '';
  const activeConfig = initialStore.embeddingConfigs.find(
    (config) => config.id === effectiveEmbeddingConfigId,
  );
  if (embeddingProvider === 'external-api' && !activeConfig) return;

  const runToken = ++activeRunToken;
  const controller = new AbortController();
  activeController = controller;
  isRunning = true;
  emitChange();

  let currentFormatVersion = LEGACY_EMBEDDING_FORMAT_VERSION;
  let currentIdentity: string | undefined;
  try {
    initialStore.setVectorIndexingState({
      isIndexing: true,
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      pausedForQuery: false,
      result: null,
    });

    const currentState = useAppStore.getState();
    currentFormatVersion = isKnownEmbeddingFormatVersion(
      currentState.vectorSearchConfig.embeddingFormatVersion,
    )
      ? currentState.vectorSearchConfig.embeddingFormatVersion
      : LEGACY_EMBEDDING_FORMAT_VERSION;

    const effectiveVectorConfig: VectorSearchConfig = {
      ...currentState.vectorSearchConfig,
      storageBackend,
      embeddingProvider,
      builtinModelId:
        draft.builtinModelId ||
        currentState.vectorSearchConfig.builtinModelId ||
        DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
      workerUrl: draft.workerUrl,
      authToken: draft.authToken,
    };
    const effectiveEmbeddingConfig: EmbeddingConfig | null = activeConfig
      ? {
          ...activeConfig,
          apiType: draft.apiType,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey,
          model: draft.model,
          dimensions: draft.dimensions,
          isActive: activeConfig.isActive,
        }
      : null;

    const embeddingClient = createEmbeddingClient(effectiveVectorConfig, effectiveEmbeddingConfig, {
      priority: 'background',
    });
    if (!embeddingClient) {
      throw new Error('Embedding provider is not configured');
    }
    const embeddingModelId = resolveEmbeddingModelId(
      effectiveVectorConfig,
      effectiveEmbeddingConfig,
    );
    currentIdentity = resolveVectorIndexIdentity(effectiveVectorConfig, effectiveEmbeddingConfig);
    const vectorService = createVectorStore(effectiveVectorConfig, { modelId: embeddingModelId });
    const githubApi = initialStore.githubToken
      ? createGitHubApiService(initialStore.githubToken)
      : null;
    const readmeFetcher = githubApi
      ? (owner: string, repository: string, signal?: AbortSignal) =>
          githubApi.getRepositoryReadme(owner, repository, signal)
      : undefined;
    const readmeBatchFetcher = githubApi
      ? (fullNames: string[], signal?: AbortSignal) =>
          githubApi.graphqlFetchRepositoryReadmes(fullNames, { signal })
      : undefined;

    let repositories = currentState.repositories;

    // 增量索引前对 Cloudflare 远端向量库做自动对账：
    // 若本地状态因历史 bug 被清空/污染而远端已有向量，先通过 /get-by-ids 恢复本地索引状态，
    // 避免对已建好向量的仓库重复调用外部 Embedding API。
    if (
      incremental &&
      storageBackend === 'cloudflare' &&
      currentIdentity &&
      typeof vectorService.getByIds === 'function'
    ) {
      const seenAnalyzed = new Set<number>();
      let localIndexedCount = 0;
      let missingLocalStateCount = 0;
      for (const repository of repositories) {
        if (!repository.analyzed_at || repository.analysis_failed) continue;
        if (seenAnalyzed.has(repository.id)) continue;
        seenAnalyzed.add(repository.id);
        if (isRepoIndexedForIdentity(repository, currentIdentity)) {
          localIndexedCount += 1;
        } else {
          missingLocalStateCount += 1;
        }
      }

      if (missingLocalStateCount > 0) {
        const remoteStatus = await vectorService.getStatus().catch(() => null);
        if (!isCurrentRun(runToken)) return;
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

        if (remoteStatus && remoteStatus.vectorCount > 0) {
          const reconciled = await reconcileRemoteVectorIndexState(repositories, vectorService, {
            currentIdentity,
            expectedDimensions: draft.dimensions,
            currentFormatVersion,
            remoteStatus,
            signal: controller.signal,
          }).catch((error) => {
            if (
              controller.signal.aborted ||
              (error instanceof Error &&
                (error.name === 'AbortError' || error.message === 'Aborted'))
            ) {
              throw error;
            }
            return null;
          });

          if (!isCurrentRun(runToken)) return;
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

          if (reconciled?.status === 'recovered' && reconciled.patches.length > 0) {
            const syncStore = useAppStore.getState();
            syncStore.updateRepositoriesMetadata(reconciled.patches);
            syncStore.setVectorSearchStatus(
              {
                connected: true,
                vectorCount: reconciled.remoteVectorCount,
                dimensions: reconciled.remoteDimensions || draft.dimensions,
                lastSyncAt: new Date().toISOString(),
                backend: 'cloudflare',
                engine: 'cloudflare',
                modelId: embeddingModelId,
              },
              currentIdentity,
            );
            repositories = useAppStore.getState().repositories;
          } else if (
            reconciled?.status === 'worker-outdated' &&
            localIndexedCount === 0 &&
            reconciled.remoteVectorCount > 0
          ) {
            // 远端已有向量但本地状态全空，且旧版 Worker 尚未部署 /get-by-ids：
            // 主动拦截，防止用户误触发全量付费 Embedding API 调用。
            const blockedStore = useAppStore.getState();
            blockedStore.setVectorSearchStatus(
              {
                connected: true,
                vectorCount: reconciled.remoteVectorCount,
                dimensions: reconciled.remoteDimensions || draft.dimensions,
                backend: 'cloudflare',
                engine: 'cloudflare',
                modelId: embeddingModelId,
              },
              currentIdentity,
            );
            blockedStore.setVectorIndexingState({
              isIndexing: false,
              phase: null,
              phaseDone: 0,
              phaseTotal: 0,
              pausedForQuery: false,
              result: {
                indexed: 0,
                skipped: repositories.length,
                errors: 1,
                error: t('vectorSearchSettings.remote-sync-worker-outdated', {
                  count: reconciled.remoteVectorCount,
                }),
              },
            });
            return;
          }
        }
      }
    }

    const excludedVectorIds = repositories
      .filter(
        (repository) =>
          isRepoIndexedForIdentity(repository, currentIdentity) &&
          (!repository.analyzed_at || repository.analysis_failed),
      )
      .map((repository) => String(repository.id));
    const excludedVectorIdSet = new Set(excludedVectorIds);
    const now = new Date().toISOString();
    // 标记必须来自实际上传的副本：与 indexAllRepos 共用同一候选选择规则
    // （分析/增量过滤 + 按 id 首条去重），避免重复 id 时标记与向量元数据错位。
    const uploadCandidates = selectIndexableRepos(repositories, {
      incremental,
      formatVersion: currentFormatVersion,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      currentIdentity,
    });
    const licenseById = new Map<number, string | null>();
    for (const repository of uploadCandidates) {
      if (!licenseById.has(repository.id)) {
        licenseById.set(repository.id, repository.license ?? null);
      }
    }
    const newlyIndexed = new Set(
      repositories
        .filter((repository) => !isRepoIndexedForIdentity(repository, currentIdentity))
        .map((repository) => repository.id),
    );
    // 重建索引前绝不预清空仓库索引状态：
    // 1. 其他配置（如 Cloudflare vs 本地模型）的索引记录必须完全隔离；
    // 2. 重建初始化失败或全部失败（0 成功）时，不能破坏原有已索引状态；
    // 3. 仅在每个仓库确认写入成功时按 currentIdentity 落盘，并在全量重建且
    //    errors === 0、cleanup 完成后，才移除不在保留集内的 currentIdentity 旧记录。

    const stamped: number[] = [];
    const flushStamped = () => {
      if (!stamped.length || !isCurrentRun(runToken) || !currentIdentity) return;
      const latestState = useAppStore.getState();
      const repoById = new Map(latestState.repositories.map((repo) => [repo.id, repo]));
      const ids = stamped.splice(0);
      latestState.updateRepositoriesMetadata(
        ids.map((id) => ({
          id,
          patch: buildUpsertVectorIndexPatch(repoById.get(id), currentIdentity!, {
            indexedAt: now,
            license: normalizeLicense(licenseById.get(id) ?? null),
            formatVersion: EMBEDDING_FORMAT_VERSION,
          }),
        })),
      );
    };

    let result: Awaited<ReturnType<typeof indexAllRepos>>;
    try {
      result = await indexAllRepos(repositories, embeddingClient, vectorService, {
        onProgress: (progress) => {
          if (!isCurrentRun(runToken)) return;
          useAppStore.getState().setVectorIndexingState({
            phase: progress.phase,
            phaseDone: progress.done,
            phaseTotal: progress.total,
            pausedForQuery: Boolean(progress.pausedForQuery),
          });
        },
        signal: controller.signal,
        readmeFetcher,
        readmeBatchFetcher,
        indexMode: draft.indexMode,
        readmeMaxChars: draft.readmeMaxChars,
        batchSize: draft.batchSize,
        embedConcurrency: draft.embedConcurrency,
        incremental,
        currentIdentity,
        ...(incremental
          ? {
              formatVersion: currentFormatVersion,
              currentFormatVersion: EMBEDDING_FORMAT_VERSION,
            }
          : {}),
        onRepoIndexed: (id) => {
          if (!isCurrentRun(runToken)) return;
          stamped.push(id);
          if (stamped.length % 32 === 0) flushStamped();
        },
      });
    } finally {
      // 取消或异常退出时也要落盘已确认上传的标记（可能不足 32 条），
      // 否则下次增量索引会重复生成并上传这些向量。
      // 登出或切号触发的静默中止（isCurrentRun 为 false）不写回新会话。
      flushStamped();
    }

    if (!isCurrentRun(runToken)) return;
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    if (!incremental && result.errors === 0) {
      const cleanupKeepIds = [
        ...new Set([...result.indexedRepoIds.map(String), ...excludedVectorIds]),
      ];
      await vectorService.cleanup(cleanupKeepIds, controller.signal);
      if (isCurrentRun(runToken) && !controller.signal.aborted && currentIdentity) {
        const keepSet = new Set(cleanupKeepIds);
        const postCleanupState = useAppStore.getState();
        const staleRemovals: Array<{ id: number; patch: Partial<import('../types').Repository> }> =
          [];
        for (const repository of postCleanupState.repositories) {
          if (keepSet.has(String(repository.id))) continue;
          const patch = buildRemoveVectorIndexPatch(
            repository,
            (identity) => identity === currentIdentity,
            false,
          );
          if (patch) {
            staleRemovals.push({ id: repository.id, patch });
          }
        }
        if (staleRemovals.length > 0) {
          postCleanupState.updateRepositoriesMetadata(staleRemovals);
        }
      }
    }

    if (!isCurrentRun(runToken)) return;
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const latestStore = useAppStore.getState();
    latestStore.setVectorIndexingState({
      result,
      isIndexing: false,
      phase: null,
      pausedForQuery: false,
    });
    const totalFailureWithoutWrites = result.indexed === 0 && result.errors > 0;
    if (!totalFailureWithoutWrites) {
      const previousScopedStatus = currentIdentity
        ? latestStore.vectorSearchStatusByIdentity?.[currentIdentity]
        : undefined;
      const previousCount =
        previousScopedStatus?.vectorCount ??
        (!latestStore.vectorSearchStatus?.backend ||
        latestStore.vectorSearchStatus.backend === storageBackend
          ? (latestStore.vectorSearchStatus?.vectorCount ?? 0)
          : 0);
      const computedCount = incremental
        ? previousCount + result.indexedRepoIds.filter((id) => newlyIndexed.has(id)).length
        : result.indexed + excludedVectorIdSet.size;
      let statusExtras: {
        vectorCount?: number;
        dimensions?: number;
        storageBytes?: number;
        dbPath?: string;
        engine?: 'sqlite' | 'indexeddb' | 'cloudflare';
        modelId?: string;
      } = {};
      if (storageBackend === 'local') {
        try {
          const localStatus = await vectorService.getStatus();
          statusExtras = {
            vectorCount: localStatus.vectorCount,
            dimensions: localStatus.dimensions || draft.dimensions,
            storageBytes: localStatus.storageBytes,
            dbPath: localStatus.dbPath,
            engine: localStatus.engine,
            modelId: localStatus.modelId || embeddingModelId,
          };
        } catch {
          // Fallback to computed counts if status query fails
        }
      }
      latestStore.setVectorSearchStatus(
        {
          connected: true,
          vectorCount: statusExtras.vectorCount ?? computedCount,
          dimensions: statusExtras.dimensions ?? draft.dimensions,
          lastSyncAt: new Date().toISOString(),
          backend: storageBackend,
          engine:
            statusExtras.engine ?? (storageBackend === 'cloudflare' ? 'cloudflare' : undefined),
          storageBytes: statusExtras.storageBytes,
          dbPath: statusExtras.dbPath,
          modelId: statusExtras.modelId ?? embeddingModelId,
        },
        currentIdentity,
      );
    }
    const hasExcludedLegacyVector =
      currentFormatVersion < EMBEDDING_FORMAT_VERSION && excludedVectorIds.length > 0;
    if (result.errors === 0 && !hasExcludedLegacyVector) {
      latestStore.setVectorSearchConfig({ embeddingFormatVersion: EMBEDDING_FORMAT_VERSION });
    }
  } catch (reason) {
    if (!isCurrentRun(runToken)) return;
    const latestStore = useAppStore.getState();
    const isCancelled =
      controller.signal.aborted ||
      (reason instanceof Error && (reason.name === 'AbortError' || reason.message === 'Aborted'));
    if (isCancelled) {
      latestStore.setVectorIndexingState({
        isIndexing: false,
        phase: null,
        pausedForQuery: false,
        result: null,
      });
    } else {
      const repositories = latestStore.repositories;
      const indexable = selectIndexableRepos(repositories, {
        incremental,
        formatVersion: currentFormatVersion,
        currentFormatVersion: EMBEDDING_FORMAT_VERSION,
        currentIdentity,
      }).length;
      latestStore.setVectorIndexingState({
        isIndexing: false,
        phase: null,
        pausedForQuery: false,
        result: {
          indexed: 0,
          skipped: repositories.length - indexable,
          errors: indexable,
          error: reason instanceof Error ? reason.message : String(reason),
        },
      });
    }
  } finally {
    if (activeRunToken === runToken) {
      activeController = null;
      isRunning = false;
      emitChange();
    }
  }
}

function abortIndexing(): void {
  activeController?.abort();
}

function abortSilentlyAndReset(): void {
  const controller = activeController;
  silentAbortRunToken = activeRunToken;
  activeRunToken += 1;
  activeController = null;
  isRunning = false;
  controller?.abort();
  const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
  store?.setVectorIndexingState?.({ ...INITIAL_VECTOR_INDEXING_STATE });
  emitChange();
}

function _resetForTests(): void {
  const controller = activeController;
  silentAbortRunToken = activeRunToken;
  activeRunToken += 1;
  activeController = null;
  isRunning = false;
  settingsPanelMountCount = 0;
  controller?.abort();
  emitChange();
}

export const vectorIndexingJobController = {
  subscribe,
  getSnapshot,
  registerSettingsPanelMount,
  startIndex,
  abortIndexing,
  abortSilentlyAndReset,
  _resetForTests,
};

export function useVectorIndexingController(): VectorIndexingControllerSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
