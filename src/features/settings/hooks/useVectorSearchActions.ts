import { useCallback, useEffect, useRef, useState } from 'react';
import type { EmbeddingApiType, EmbeddingProviderType, VectorStorageBackend } from '../../../types';
import type {
  ElectronOnnxDownloadProgress,
  ElectronOnnxModelStatus,
} from '../../../types/electron-desktop-extensions';
import {
  EmbeddingClient,
  LocalVectorStore,
  VectorSearchService,
  reconcileRemoteVectorIndexState,
} from '../../../services/vectorSearchService';
import type { LocalVectorStoreStatus } from '../../../services/localVectorStore';
import { useT } from '../../../i18n/useT';
import { vectorIndexingJobController } from '../../../hooks/vectorIndexingJobController';
import {
  isKnownEmbeddingFormatVersion,
  LEGACY_EMBEDDING_FORMAT_VERSION,
  useAppStore,
} from '../../../store/useAppStore';
import {
  DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorIndexIdentity,
  resolveVectorStorageBackend,
} from '../../../constants/builtinOnnxModels';
import {
  buildRemoveVectorIndexPatch,
  isLocalVectorIndexIdentity,
} from '../../../utils/vectorIndexState';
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
  storageBackend?: VectorStorageBackend;
  embeddingProvider?: EmbeddingProviderType;
  builtinModelId?: string;
  indexMode: 'description' | 'readme';
  readmeMaxChars: number;
  /** 每个 embedding 请求的仓库数（缺省 32） */
  batchSize?: number;
  /** 同时发送的 embedding 请求数（缺省 3，1-8 可配） */
  embedConcurrency?: number;
}

export interface EmbeddingTestResult {
  success: boolean;
  dimensions: number;
  error?: string;
}

export interface WorkerTestResult {
  success: boolean;
  vectorCount: number;
  dimensions: number;
  error?: string;
}

export interface RemoteIndexSyncResult {
  status:
    | 'recovered'
    | 'already-synced'
    | 'remote-empty'
    | 'dimension-mismatch'
    | 'worker-outdated'
    | 'unsupported'
    | 'error';
  recoveredCount: number;
  remoteVectorCount: number;
  remoteDimensions: number;
  expectedDimensions: number;
  error?: string;
}

export type ClearLocalIndexScope = 'current-model' | 'all-local';

export interface ClearLocalIndexOptions {
  scope?: ClearLocalIndexScope;
  modelId?: string;
  identity?: string;
}

export interface VectorSearchActions {
  testingEmbedding: boolean;
  embeddingTestResult: EmbeddingTestResult | null;
  testingWorker: boolean;
  workerTestResult: WorkerTestResult | null;
  syncingRemoteState: boolean;
  remoteSyncResult: RemoteIndexSyncResult | null;
  incrementalTargetCount: number;
  unindexedRepoCount: number;
  localVectorStatus: LocalVectorStoreStatus | null;
  loadingLocalStatus: boolean;
  clearingLocalIndex: boolean;
  onnxAvailable: boolean;
  onnxModels: ElectronOnnxModelStatus[];
  onnxModelsRoot: string;
  onnxDownloadProgress: Record<string, ElectronOnnxDownloadProgress>;
  loadingOnnxModels: boolean;
  testEmbedding: (draft: EmbeddingDraft) => Promise<EmbeddingTestResult>;
  resetEmbeddingTest: () => void;
  testWorker: (draft: VectorWorkerDraft) => Promise<WorkerTestResult>;
  resetWorkerTest: () => void;
  syncRemoteIndexState: (draft: VectorIndexDraft) => Promise<RemoteIndexSyncResult>;
  resetRemoteSyncResult: () => void;
  rebuildIndex: (draft: VectorIndexDraft) => Promise<void>;
  incrementalIndex: (draft: VectorIndexDraft) => Promise<void>;
  abortIndexing: () => void;
  refreshLocalVectorStatus: (overrideModelId?: string) => Promise<LocalVectorStoreStatus | null>;
  clearLocalIndex: (options?: ClearLocalIndexOptions) => Promise<number>;
  refreshOnnxModels: () => Promise<void>;
  downloadOnnxModel: (
    modelId: string,
    mirrorBaseUrl?: string,
  ) => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  cancelOnnxDownload: (modelId: string) => Promise<void>;
  deleteOnnxModel: (
    modelId: string,
  ) => Promise<{ ok: boolean; freedBytes?: number; error?: string }>;
}

/**
 * Owns all vector service integration while delegating long-running indexing
 * lifecycle and abort control to the module-level vectorIndexingJobController.
 */
export const useVectorSearchActions = (): VectorSearchActions => {
  const t = useT('app');
  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState<EmbeddingTestResult | null>(null);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<WorkerTestResult | null>(null);
  const [syncingRemoteState, setSyncingRemoteState] = useState(false);
  const [remoteSyncResult, setRemoteSyncResult] = useState<RemoteIndexSyncResult | null>(null);
  const [localVectorStatus, setLocalVectorStatus] = useState<LocalVectorStoreStatus | null>(null);
  const [loadingLocalStatus, setLoadingLocalStatus] = useState(false);
  const [clearingLocalIndex, setClearingLocalIndex] = useState(false);
  const [onnxModels, setOnnxModels] = useState<ElectronOnnxModelStatus[]>([]);
  const [onnxModelsRoot, setOnnxModelsRoot] = useState('');
  const [onnxDownloadProgress, setOnnxDownloadProgress] = useState<
    Record<string, ElectronOnnxDownloadProgress>
  >({});
  const [loadingOnnxModels, setLoadingOnnxModels] = useState(false);

  const embeddingTestRequestRef = useRef(0);
  const workerTestRequestRef = useRef(0);
  const remoteSyncRequestRef = useRef(0);
  const localStatusRequestRef = useRef(0);
  const isMountedRef = useRef(true);

  const onnxAvailable = Boolean(
    typeof window !== 'undefined' && window.electronAPI?.onnxModels?.list,
  );

  useEffect(() => {
    isMountedRef.current = true;
    const unregister = vectorIndexingJobController.registerSettingsPanelMount();
    return () => {
      isMountedRef.current = false;
      unregister();
    };
  }, []);

  const { incrementalTargetCount, unindexedRepoCount } = useVectorIndexCounts();

  const refreshLocalVectorStatus = useCallback(
    async (overrideModelId?: string): Promise<LocalVectorStoreStatus | null> => {
      const requestId = ++localStatusRequestRef.current;
      setLoadingLocalStatus(true);
      try {
        const state = useAppStore.getState();
        const activeConfig = state.embeddingConfigs.find(
          (config) =>
            config.id ===
            (state.vectorSearchConfig.embeddingConfigId || state.activeEmbeddingConfig || ''),
        );
        const targetModelId =
          overrideModelId !== undefined
            ? overrideModelId
            : resolveEmbeddingModelId(state.vectorSearchConfig, activeConfig);
        const store = new LocalVectorStore({
          modelId: targetModelId,
        });
        const status = await store.getStatus();
        if (isMountedRef.current && localStatusRequestRef.current === requestId) {
          setLocalVectorStatus(status);
        }
        return status;
      } catch {
        if (isMountedRef.current && localStatusRequestRef.current === requestId) {
          setLocalVectorStatus(null);
        }
        return null;
      } finally {
        if (isMountedRef.current && localStatusRequestRef.current === requestId) {
          setLoadingLocalStatus(false);
        }
      }
    },
    [],
  );

  const clearLocalIndex = useCallback(async (options?: ClearLocalIndexOptions): Promise<number> => {
    if (useAppStore.getState().vectorIndexingState?.isIndexing) {
      throw new Error('Cannot clear local index while indexing');
    }
    const scope: ClearLocalIndexScope = options?.scope ?? 'all-local';
    setClearingLocalIndex(true);
    try {
      const state = useAppStore.getState();
      const activeConfig = state.embeddingConfigs.find(
        (config) =>
          config.id ===
          (state.vectorSearchConfig.embeddingConfigId || state.activeEmbeddingConfig || ''),
      );
      const savedModelId = resolveEmbeddingModelId(state.vectorSearchConfig, activeConfig);
      const savedIdentity = resolveVectorIndexIdentity(state.vectorSearchConfig, activeConfig);
      const targetModelId = options?.modelId ?? savedModelId;
      const targetIdentity = options?.identity ?? savedIdentity;
      const isCurrentlyLocal = resolveVectorStorageBackend(state.vectorSearchConfig) === 'local';

      const store =
        scope === 'current-model'
          ? new LocalVectorStore({ modelId: targetModelId })
          : new LocalVectorStore();
      const { deleted } = await store.clear();

      const requestId = ++localStatusRequestRef.current;
      const modelStore = new LocalVectorStore({ modelId: targetModelId });
      const nextStatus = await modelStore.getStatus().catch(() => null);
      if (isMountedRef.current && localStatusRequestRef.current === requestId) {
        setLocalVectorStatus(nextStatus);
      }

      if (scope === 'current-model') {
        const shouldClearLegacy = isCurrentlyLocal && targetIdentity === savedIdentity;
        const modelClearUpdates = state.repositories
          .map((repository) => {
            const patch = buildRemoveVectorIndexPatch(
              repository,
              (identity) => identity === targetIdentity,
              shouldClearLegacy,
            );
            return patch ? { id: repository.id, patch } : null;
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
        if (modelClearUpdates.length > 0) {
          state.updateRepositoriesMetadata(modelClearUpdates);
        }
        const clearedStatus = {
          connected: true,
          vectorCount: 0,
          dimensions: 0,
          backend: 'local' as const,
          engine: nextStatus?.engine,
          storageBytes: nextStatus?.storageBytes ?? 0,
          dbPath: nextStatus?.dbPath,
          modelId: targetModelId,
        };
        state.setVectorSearchStatus(clearedStatus, targetIdentity);
        if (isCurrentlyLocal && targetIdentity === savedIdentity) {
          state.setVectorSearchStatus(clearedStatus);
        }
      } else {
        const localClearUpdates = state.repositories
          .map((repository) => {
            const patch = buildRemoveVectorIndexPatch(
              repository,
              isLocalVectorIndexIdentity,
              isCurrentlyLocal,
            );
            return patch ? { id: repository.id, patch } : null;
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
        if (localClearUpdates.length > 0) {
          state.updateRepositoriesMetadata(localClearUpdates);
        }
        state.clearVectorSearchStatusByBackend?.('local');
        if (isCurrentlyLocal) {
          state.setVectorSearchStatus({
            connected: true,
            vectorCount: 0,
            dimensions: 0,
            backend: 'local',
            engine: nextStatus?.engine,
            storageBytes: nextStatus?.storageBytes ?? 0,
            dbPath: nextStatus?.dbPath,
          });
        }
      }
      return deleted;
    } finally {
      if (isMountedRef.current) {
        setClearingLocalIndex(false);
      }
    }
  }, []);

  const refreshOnnxModels = useCallback(async (): Promise<void> => {
    const api = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
    if (!api?.list) return;
    setLoadingOnnxModels(true);
    try {
      const res = await api.list();
      if (isMountedRef.current && res?.ok) {
        setOnnxModels(res.models || []);
        setOnnxModelsRoot(res.modelsRoot || '');
      }
    } catch {
      // Ignore transient IPC failures
    } finally {
      if (isMountedRef.current) {
        setLoadingOnnxModels(false);
      }
    }
  }, []);

  const downloadOnnxModel = useCallback(
    async (
      modelId: string,
      mirrorBaseUrl?: string,
    ): Promise<{ ok: boolean; cancelled?: boolean; error?: string }> => {
      const api = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
      if (!api?.download) {
        return { ok: false, error: 'ONNX model download requires Desktop app' };
      }
      if (isMountedRef.current) {
        setOnnxDownloadProgress((prev) => {
          if (!prev[modelId]) return prev;
          const next = { ...prev };
          delete next[modelId];
          return next;
        });
      }
      const res = await api.download({ modelId, mirrorBaseUrl });
      await refreshOnnxModels();
      if (isMountedRef.current && (res.ok || res.cancelled)) {
        setOnnxDownloadProgress((prev) => {
          const next = { ...prev };
          delete next[modelId];
          return next;
        });
      }
      return res;
    },
    [refreshOnnxModels],
  );

  const cancelOnnxDownload = useCallback(async (modelId: string): Promise<void> => {
    const api = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
    if (!api?.cancelDownload) return;
    await api.cancelDownload({ modelId });
  }, []);

  const deleteOnnxModel = useCallback(
    async (modelId: string): Promise<{ ok: boolean; freedBytes?: number; error?: string }> => {
      const api = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
      if (!api?.delete) {
        return { ok: false, error: 'ONNX model management requires Desktop app' };
      }
      const res = await api.delete({ modelId });
      await refreshOnnxModels();
      if (isMountedRef.current && res.ok) {
        setOnnxDownloadProgress((prev) => {
          if (!prev[modelId]) return prev;
          const next = { ...prev };
          delete next[modelId];
          return next;
        });
      }
      return res;
    },
    [refreshOnnxModels],
  );

  useEffect(() => {
    void refreshLocalVectorStatus();
    void refreshOnnxModels();
    const api = typeof window !== 'undefined' ? window.electronAPI?.onnxModels : undefined;
    if (!api?.onDownloadProgress) return;
    return api.onDownloadProgress((progress) => {
      if (!isMountedRef.current || !progress?.modelId) return;
      setOnnxDownloadProgress((prev) => {
        if (progress.status === 'completed' || progress.status === 'cancelled') {
          const next = { ...prev };
          delete next[progress.modelId];
          return next;
        }
        return {
          ...prev,
          [progress.modelId]: progress,
        };
      });
    });
  }, [refreshLocalVectorStatus, refreshOnnxModels]);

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

  const resetWorkerTest = useCallback(() => {
    workerTestRequestRef.current += 1;
    setTestingWorker(false);
    setWorkerTestResult(null);
  }, []);

  const resetRemoteSyncResult = useCallback(() => {
    remoteSyncRequestRef.current += 1;
    setSyncingRemoteState(false);
    setRemoteSyncResult(null);
  }, []);

  const syncRemoteIndexState = useCallback(
    async (draft: VectorIndexDraft): Promise<RemoteIndexSyncResult> => {
      if (useAppStore.getState().vectorIndexingState?.isIndexing) {
        const busyResult: RemoteIndexSyncResult = {
          status: 'error',
          recoveredCount: 0,
          remoteVectorCount: 0,
          remoteDimensions: 0,
          expectedDimensions: draft.dimensions,
          error: 'Cannot sync remote index state while indexing',
        };
        if (isMountedRef.current) setRemoteSyncResult(busyResult);
        return busyResult;
      }

      const requestId = ++remoteSyncRequestRef.current;
      setSyncingRemoteState(true);
      setRemoteSyncResult(null);
      try {
        const state = useAppStore.getState();
        const storageBackend =
          draft.storageBackend ?? resolveVectorStorageBackend(state.vectorSearchConfig);
        if (storageBackend !== 'cloudflare') {
          const unsupported: RemoteIndexSyncResult = {
            status: 'unsupported',
            recoveredCount: 0,
            remoteVectorCount: 0,
            remoteDimensions: 0,
            expectedDimensions: draft.dimensions,
          };
          if (isMountedRef.current && remoteSyncRequestRef.current === requestId) {
            setRemoteSyncResult(unsupported);
          }
          return unsupported;
        }

        const embeddingProvider =
          draft.embeddingProvider ?? resolveEmbeddingProvider(state.vectorSearchConfig);
        const effectiveEmbeddingConfigId =
          state.vectorSearchConfig.embeddingConfigId || state.activeEmbeddingConfig || '';
        const activeConfig = state.embeddingConfigs.find(
          (config) => config.id === effectiveEmbeddingConfigId,
        );
        const effectiveVectorConfig = {
          ...state.vectorSearchConfig,
          storageBackend,
          embeddingProvider,
          builtinModelId:
            draft.builtinModelId ||
            state.vectorSearchConfig.builtinModelId ||
            DEFAULT_BUILTIN_EMBEDDING_MODEL_ID,
          workerUrl: draft.workerUrl,
          authToken: draft.authToken,
        };
        const effectiveEmbeddingConfig = activeConfig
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

        const currentIdentity = resolveVectorIndexIdentity(
          effectiveVectorConfig,
          effectiveEmbeddingConfig,
        );
        const embeddingModelId = resolveEmbeddingModelId(
          effectiveVectorConfig,
          effectiveEmbeddingConfig,
        );
        const service = new VectorSearchService({
          workerUrl: draft.workerUrl,
          authToken: draft.authToken,
        });
        const currentFormatVersion = isKnownEmbeddingFormatVersion(
          state.vectorSearchConfig.embeddingFormatVersion,
        )
          ? state.vectorSearchConfig.embeddingFormatVersion
          : LEGACY_EMBEDDING_FORMAT_VERSION;

        const reconciled = await reconcileRemoteVectorIndexState(state.repositories, service, {
          currentIdentity,
          expectedDimensions: draft.dimensions,
          currentFormatVersion,
        });

        const syncResult: RemoteIndexSyncResult = {
          status: reconciled.status,
          recoveredCount: reconciled.recoveredCount,
          remoteVectorCount: reconciled.remoteVectorCount,
          remoteDimensions: reconciled.remoteDimensions,
          expectedDimensions: draft.dimensions,
        };

        if (remoteSyncRequestRef.current !== requestId) {
          return syncResult;
        }

        const latestStore = useAppStore.getState();
        if (reconciled.status === 'recovered' && reconciled.patches.length > 0) {
          latestStore.updateRepositoriesMetadata(reconciled.patches);
          latestStore.setVectorSearchStatus(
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
        } else if (
          reconciled.status === 'already-synced' ||
          reconciled.status === 'worker-outdated' ||
          reconciled.status === 'remote-empty'
        ) {
          const preservedLastSyncAt =
            reconciled.status === 'already-synced'
              ? (latestStore.vectorSearchStatusByIdentity?.[currentIdentity]?.lastSyncAt ??
                (latestStore.vectorSearchStatus?.backend !== 'local'
                  ? latestStore.vectorSearchStatus?.lastSyncAt
                  : undefined))
              : undefined;
          latestStore.setVectorSearchStatus(
            {
              connected: true,
              vectorCount: reconciled.remoteVectorCount,
              dimensions: reconciled.remoteDimensions || draft.dimensions,
              ...(preservedLastSyncAt ? { lastSyncAt: preservedLastSyncAt } : {}),
              backend: 'cloudflare',
              engine: 'cloudflare',
              modelId: embeddingModelId,
            },
            currentIdentity,
          );
        }

        if (isMountedRef.current && remoteSyncRequestRef.current === requestId) {
          setRemoteSyncResult(syncResult);
        }
        return syncResult;
      } catch (reason) {
        const errorResult: RemoteIndexSyncResult = {
          status: 'error',
          recoveredCount: 0,
          remoteVectorCount: 0,
          remoteDimensions: 0,
          expectedDimensions: draft.dimensions,
          error: reason instanceof Error ? reason.message : String(reason),
        };
        if (isMountedRef.current && remoteSyncRequestRef.current === requestId) {
          setRemoteSyncResult(errorResult);
        }
        return errorResult;
      } finally {
        if (isMountedRef.current && remoteSyncRequestRef.current === requestId) {
          setSyncingRemoteState(false);
        }
      }
    },
    [],
  );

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

  const testWorker = useCallback(async (draft: VectorWorkerDraft): Promise<WorkerTestResult> => {
    const requestId = ++workerTestRequestRef.current;
    setTestingWorker(true);
    setWorkerTestResult(null);
    try {
      const result = await new VectorSearchService(draft).testConnection();
      if (workerTestRequestRef.current === requestId) {
        setWorkerTestResult(result);
      }
      return result;
    } catch (reason) {
      const failedResult: WorkerTestResult = {
        success: false,
        vectorCount: 0,
        dimensions: 0,
        error: reason instanceof Error ? reason.message : String(reason),
      };
      if (workerTestRequestRef.current === requestId) {
        setWorkerTestResult(failedResult);
      }
      return failedResult;
    } finally {
      if (workerTestRequestRef.current === requestId) {
        setTestingWorker(false);
      }
    }
  }, []);

  const rebuildIndex = useCallback(
    (draft: VectorIndexDraft) =>
      vectorIndexingJobController.startIndex({ draft, incremental: false, t }).finally(() => {
        void refreshLocalVectorStatus();
      }),
    [t, refreshLocalVectorStatus],
  );
  const incrementalIndex = useCallback(
    (draft: VectorIndexDraft) =>
      vectorIndexingJobController.startIndex({ draft, incremental: true, t }).finally(() => {
        void refreshLocalVectorStatus();
      }),
    [t, refreshLocalVectorStatus],
  );
  const abortIndexing = useCallback(() => {
    vectorIndexingJobController.abortIndexing();
  }, []);

  return {
    testingEmbedding,
    embeddingTestResult,
    testingWorker,
    workerTestResult,
    syncingRemoteState,
    remoteSyncResult,
    incrementalTargetCount,
    unindexedRepoCount,
    localVectorStatus,
    loadingLocalStatus,
    clearingLocalIndex,
    onnxAvailable,
    onnxModels,
    onnxModelsRoot,
    onnxDownloadProgress,
    loadingOnnxModels,
    testEmbedding,
    resetEmbeddingTest,
    testWorker,
    resetWorkerTest,
    syncRemoteIndexState,
    resetRemoteSyncResult,
    rebuildIndex,
    incrementalIndex,
    abortIndexing,
    refreshLocalVectorStatus,
    clearLocalIndex,
    refreshOnnxModels,
    downloadOnnxModel,
    cancelOnnxDownload,
    deleteOnnxModel,
  };
};
