import type { AppStoreSlice } from '../types';
import {
  createDefaultGistSyncConfig,
  mergeVectorSearchConfig,
  normalizeAICacheSettings,
  normalizeGistSyncConfig,
  normalizeMcpConfig,
} from '../schema';
import { syncActiveProfileMetadata } from '../../services/profileStorage';
import {
  resolveEmbeddingProvider,
  resolveVectorIndexIdentity,
  resolveVectorStorageBackend,
} from '../../constants/builtinOnnxModels';
import { isLocalVectorIndexIdentity } from '../../utils/vectorIndexState';

export const createConfigurationSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'addAIConfig'
    | 'updateAIConfig'
    | 'deleteAIConfig'
    | 'setActiveAIConfig'
    | 'setAIConfigs'
    | 'setRepositoryChatSettings'
    | 'setAICacheSettings'
    | 'addWebDAVConfig'
    | 'updateWebDAVConfig'
    | 'deleteWebDAVConfig'
    | 'setActiveWebDAVConfig'
    | 'setWebDAVConfigs'
    | 'setLastBackup'
    | 'setGistSyncConfig'
    | 'resetGistSyncConfig'
    | 'addEmbeddingConfig'
    | 'updateEmbeddingConfig'
    | 'setActiveEmbeddingConfig'
    | 'setEmbeddingConfigs'
    | 'setVectorSearchConfig'
    | 'setVectorSearchStatus'
    | 'clearVectorSearchStatusByBackend'
    | 'setVectorIndexingState'
    | 'setMcpConfig'
  >
> = (set) => ({
  // AI actions
  addAIConfig: (config) =>
    set((state) => ({
      aiConfigs: [...state.aiConfigs, config],
    })),
  updateAIConfig: (id, updates) =>
    set((state) => ({
      aiConfigs: state.aiConfigs.map((config) =>
        config.id === id ? { ...config, ...updates } : config,
      ),
    })),
  deleteAIConfig: (id) =>
    set((state) => ({
      aiConfigs: state.aiConfigs.filter((config) => config.id !== id),
      activeAIConfig: state.activeAIConfig === id ? null : state.activeAIConfig,
    })),
  setActiveAIConfig: (activeAIConfig) => set({ activeAIConfig }),
  setAIConfigs: (aiConfigs) => set({ aiConfigs }),
  setRepositoryChatSettings: (settings) =>
    set((state) => ({
      repositoryChatSettings: { ...state.repositoryChatSettings, ...settings },
    })),
  setAICacheSettings: (patch) =>
    set((state) => ({
      aiCacheSettings: normalizeAICacheSettings({
        releaseSummary: patch.releaseSummary
          ? { ...state.aiCacheSettings.releaseSummary, ...patch.releaseSummary }
          : state.aiCacheSettings.releaseSummary,
        discoveryAnalysis: patch.discoveryAnalysis
          ? { ...state.aiCacheSettings.discoveryAnalysis, ...patch.discoveryAnalysis }
          : state.aiCacheSettings.discoveryAnalysis,
      }),
    })),

  // WebDAV actions
  addWebDAVConfig: (config) =>
    set((state) => {
      const webdavConfigs = [...state.webdavConfigs, config];
      syncActiveProfileMetadata({ webdavConfigs });
      return { webdavConfigs };
    }),
  updateWebDAVConfig: (id, updates) =>
    set((state) => {
      const webdavConfigs = state.webdavConfigs.map((config) =>
        config.id === id ? { ...config, ...updates } : config,
      );
      syncActiveProfileMetadata({ webdavConfigs });
      return { webdavConfigs };
    }),
  deleteWebDAVConfig: (id) =>
    set((state) => {
      const webdavConfigs = state.webdavConfigs.filter((config) => config.id !== id);
      syncActiveProfileMetadata({ webdavConfigs });
      return {
        webdavConfigs,
        activeWebDAVConfig: state.activeWebDAVConfig === id ? null : state.activeWebDAVConfig,
      };
    }),
  setActiveWebDAVConfig: (activeWebDAVConfig) => set({ activeWebDAVConfig }),
  setWebDAVConfigs: (webdavConfigs) => {
    syncActiveProfileMetadata({ webdavConfigs });
    set({ webdavConfigs });
  },
  setLastBackup: (lastBackup) => set({ lastBackup }),
  setGistSyncConfig: (patch) =>
    set((state) => ({
      gistSyncConfig: normalizeGistSyncConfig({
        ...state.gistSyncConfig,
        ...patch,
        modules: patch.modules
          ? {
              ...state.gistSyncConfig.modules,
              ...patch.modules,
            }
          : state.gistSyncConfig.modules,
      }),
    })),
  resetGistSyncConfig: () =>
    set({
      gistSyncConfig: createDefaultGistSyncConfig(),
    }),

  // Embedding actions
  addEmbeddingConfig: (config) =>
    set((state) => ({
      embeddingConfigs: [...state.embeddingConfigs, config],
    })),
  updateEmbeddingConfig: (id, updates) =>
    set((state) => ({
      embeddingConfigs: state.embeddingConfigs.map((config) =>
        config.id === id ? { ...config, ...updates } : config,
      ),
    })),
  setActiveEmbeddingConfig: (activeEmbeddingConfig) => set({ activeEmbeddingConfig }),
  setEmbeddingConfigs: (embeddingConfigs) =>
    set((state) => {
      const ids = new Set(embeddingConfigs.map((config) => config.id));
      const activeEmbeddingConfig =
        state.activeEmbeddingConfig && ids.has(state.activeEmbeddingConfig)
          ? state.activeEmbeddingConfig
          : null;
      const isBuiltinOnnx = resolveEmbeddingProvider(state.vectorSearchConfig) === 'builtin-onnx';
      const vectorSearchConfig = ids.has(state.vectorSearchConfig.embeddingConfigId)
        ? state.vectorSearchConfig
        : {
            ...state.vectorSearchConfig,
            embeddingConfigId: '',
            enabled: isBuiltinOnnx ? state.vectorSearchConfig.enabled : false,
          };
      return { embeddingConfigs, activeEmbeddingConfig, vectorSearchConfig };
    }),

  // Vector Search actions
  setVectorSearchConfig: (config) =>
    set((state) => {
      const vectorSearchConfig = mergeVectorSearchConfig(state.vectorSearchConfig, config);
      syncActiveProfileMetadata({ vectorSearchConfig });
      return { vectorSearchConfig };
    }),
  setVectorSearchStatus: (status, identityOverride) =>
    set((state) => {
      if (!status) {
        return { vectorSearchStatus: status };
      }
      const activeBackend = resolveVectorStorageBackend(state.vectorSearchConfig);
      const matchesActiveBackend = !status.backend || status.backend === activeBackend;
      const effectiveEmbeddingConfigId =
        state.vectorSearchConfig.embeddingConfigId || state.activeEmbeddingConfig || '';
      const activeConfig = state.embeddingConfigs.find(
        (config) => config.id === effectiveEmbeddingConfigId,
      );
      const identity = resolveVectorIndexIdentity(state.vectorSearchConfig, activeConfig);
      const targetIdentity = identityOverride || identity;
      const nextStatusByIdentity = {
        ...(state.vectorSearchStatusByIdentity ?? {}),
        [targetIdentity]: status,
      };
      if (identityOverride) {
        if (!matchesActiveBackend || identityOverride !== identity) {
          return { vectorSearchStatusByIdentity: nextStatusByIdentity };
        }
        return {
          vectorSearchStatus: status,
          vectorSearchStatusByIdentity: nextStatusByIdentity,
        };
      }
      if (!matchesActiveBackend) {
        return { vectorSearchStatus: status };
      }
      return {
        vectorSearchStatus: status,
        vectorSearchStatusByIdentity: nextStatusByIdentity,
      };
    }),
  clearVectorSearchStatusByBackend: (backend) =>
    set((state) => {
      const current = state.vectorSearchStatusByIdentity ?? {};
      const next: Record<string, import('../../types').VectorSearchStatus> = {};
      for (const [identity, status] of Object.entries(current)) {
        const isLocal = status.backend === 'local' || isLocalVectorIndexIdentity(identity);
        const matchesBackend = backend === 'local' ? isLocal : !isLocal;
        if (!matchesBackend) {
          next[identity] = status;
        }
      }
      return { vectorSearchStatusByIdentity: next };
    }),
  setMcpConfig: (config) =>
    set((state) => ({
      mcpConfig: normalizeMcpConfig({ ...state.mcpConfig, ...config }),
    })),
  setVectorIndexingState: (indexingState) =>
    set((state) => ({
      vectorIndexingState: { ...state.vectorIndexingState, ...indexingState },
    })),
});
