import { useCallback, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import type { Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { AIService, isAbortError } from '../../../services/aiService';
import { createCrossEncoderReranker } from '../../../services/crossEncoderReranker';
import { createEmbeddingClient, createVectorStore } from '../../../services/vectorSearchService';
import {
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorStorageBackend,
} from '../../../constants/builtinOnnxModels';
import { createGitHubApiService } from '../../../services/githubApiFactory';

let cachedSimilarRepositoryPipeline:
  typeof import('../../../services/similarRepositoryPipeline') | null = null;

let nextSimilarRequestSeq = 0;

interface ActiveSimilarSearch {
  repoId: number;
  requestId: string;
  controller: AbortController;
  unsubscribeStore?: () => void;
}

// 模块级在途相似仓库检索控制器：
// 进入相似视图加载态会立即卸载原列表卡片，因此控制器不能绑定在单张卡片的 unmount 生命周期上；
// 改由显式取消、重置/退出相似视图或新请求超代时统一中止。
let activeSimilarSearch: ActiveSimilarSearch | null = null;

const createSimilarRequestId = (repoId: number): string => {
  nextSimilarRequestSeq += 1;
  return `similar-${repoId}-${nextSimilarRequestSeq}`;
};

const yieldToNextPaint = (): Promise<void> =>
  new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      let settled = false;
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (fallbackTimer !== null) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        resolve();
      };
      window.requestAnimationFrame(done);
      if (!settled) {
        fallbackTimer = setTimeout(done, 50);
      }
      return;
    }
    setTimeout(resolve, 0);
  });

export const cancelActiveSimilarSearch = (): void => {
  const active = activeSimilarSearch;
  if (!active) return;
  activeSimilarSearch = null;
  active.unsubscribeStore?.();
  active.controller.abort();
};

export interface UseSimilarRepositorySearchResult {
  findSimilarRepository: (repository: Repository) => Promise<void>;
  cancelSimilarSearch: () => void;
  vectorSearchAvailable: boolean;
  isFindingSimilar: boolean;
  findingSimilarRepoId: number | null;
}

export const useSimilarRepositorySearch = (): UseSimilarRepositorySearchResult => {
  const t = useT('repositories');
  const {
    githubToken,
    activeAIConfig,
    language,
    vectorSearchConfig,
    vectorSearchStatus,
    embeddingConfigs,
    activeEmbeddingConfig,
    startSimilarView,
    enterSimilarView,
    failSimilarView,
    aiConfigs,
  } = useAppStore(
    useShallow(
      useCallback(
        (state) => ({
          githubToken: state.githubToken,
          activeAIConfig: state.activeAIConfig,
          language: state.language,
          vectorSearchConfig: state.vectorSearchConfig,
          vectorSearchStatus: state.vectorSearchStatus,
          embeddingConfigs: state.embeddingConfigs,
          activeEmbeddingConfig: state.activeEmbeddingConfig,
          startSimilarView: state.startSimilarView,
          enterSimilarView: state.enterSimilarView,
          failSimilarView: state.failSimilarView,
          aiConfigs: state.aiConfigs,
        }),
        [],
      ),
    ),
  );
  const { toast } = useDialog();
  const [findingSimilarRepoId, setFindingSimilarRepoId] = useState<number | null>(null);

  const vectorSearchAvailable = useMemo(() => {
    const storageBackend = resolveVectorStorageBackend(vectorSearchConfig);
    const embeddingProvider = resolveEmbeddingProvider(vectorSearchConfig);
    const activeConfig = embeddingConfigs?.find((config) => config.id === activeEmbeddingConfig);
    const configComplete =
      !!activeConfig &&
      !!activeConfig.baseUrl &&
      !!activeConfig.model &&
      (activeConfig.apiType === 'ollama' || !!activeConfig.apiKey);

    const storageReady =
      storageBackend === 'local' ||
      (!!vectorSearchConfig?.workerUrl && !!vectorSearchConfig?.authToken);
    const embeddingReady = embeddingProvider === 'builtin-onnx' || configComplete;
    const statusBackendMatches =
      !vectorSearchStatus?.backend || vectorSearchStatus.backend === storageBackend;

    return (
      Boolean(vectorSearchConfig?.enabled) &&
      !!vectorSearchStatus?.connected &&
      (vectorSearchStatus?.vectorCount ?? 0) > 0 &&
      statusBackendMatches &&
      storageReady &&
      embeddingReady
    );
  }, [embeddingConfigs, activeEmbeddingConfig, vectorSearchConfig, vectorSearchStatus]);

  const cancelSimilarSearch = useCallback(() => {
    cancelActiveSimilarSearch();
    setFindingSimilarRepoId(null);
  }, []);

  const findSimilarRepository = useCallback(
    async (repository: Repository) => {
      // 同一仓库已在检索中时直接防重入，避免重复并发请求
      if (activeSimilarSearch?.repoId === repository.id) return;

      if (!vectorSearchAvailable) {
        toast(
          t('useRepositoryCardActions.vector-search-is-not-ready-please-enable-vector'),
          'error',
        );
        return;
      }

      const embeddingProvider = resolveEmbeddingProvider(vectorSearchConfig);
      const activeConfig = embeddingConfigs.find((config) => config.id === activeEmbeddingConfig);
      if (embeddingProvider === 'external-api' && !activeConfig) return;

      // 若此前有其他仓库的在途相似检索，中止旧请求并超代
      cancelActiveSimilarSearch();

      const requestId = createSimilarRequestId(repository.id);
      const controller = new AbortController();
      const entry: ActiveSimilarSearch = {
        repoId: repository.id,
        requestId,
        controller,
      };
      activeSimilarSearch = entry;
      setFindingSimilarRepoId(repository.id);

      // 立即进入相似视图加载态，让用户第一时间看到顶部进度横幅与骨架屏
      startSimilarView?.(repository, requestId);

      // 监听 store 中 similarView 被外部重置/退出/覆盖，及时中止在途请求
      if (typeof useAppStore.subscribe === 'function') {
        entry.unsubscribeStore = useAppStore.subscribe((state) => {
          const current = state.similarView;
          if (!current?.active || (current.requestId && current.requestId !== requestId)) {
            if (activeSimilarSearch === entry) {
              cancelActiveSimilarSearch();
            }
          }
        });
      }

      const isCurrentRequest = () => !controller.signal.aborted && activeSimilarSearch === entry;

      try {
        // 先让出渲染帧，确保加载横幅与骨架屏完成绘制后再执行模块加载与特征计算
        await yieldToNextPaint();
        if (!isCurrentRequest()) {
          throw new DOMException('Similar search superseded', 'AbortError');
        }

        const embeddingClient = createEmbeddingClient(vectorSearchConfig, activeConfig, {
          priority: 'high',
        });
        if (!embeddingClient) {
          throw new Error('Embedding provider is not configured');
        }
        const vectorService = createVectorStore(vectorSearchConfig, {
          modelId: resolveEmbeddingModelId(vectorSearchConfig, activeConfig),
        });
        // Indexing enriches documents with README text in readme mode. Mirror that
        // source representation for card-level similarity without changing SearchBar.
        const githubApi = githubToken ? createGitHubApiService(githubToken) : null;
        const readmeFetcher = githubApi
          ? (owner: string, repo: string, signal?: AbortSignal) =>
              githubApi.getRepositoryReadme(owner, repo, signal)
          : undefined;
        const aiConfig = aiConfigs.find((config) => config.id === activeAIConfig);
        const aiService =
          aiConfig &&
          aiConfig.apiKeyStatus !== 'decrypt_failed' &&
          aiConfig.apiKeyStatus !== 'empty' &&
          aiConfig.baseUrl &&
          aiConfig.apiKey &&
          aiConfig.model
            ? new AIService(aiConfig, language)
            : null;
        const { runSimilarRepositoryPipeline } =
          cachedSimilarRepositoryPipeline ??
          (cachedSimilarRepositoryPipeline =
            await import('../../../services/similarRepositoryPipeline'));
        if (!isCurrentRequest()) {
          throw new DOMException('Similar search superseded', 'AbortError');
        }
        const result = await runSimilarRepositoryPipeline({
          source: repository,
          repositories: useAppStore.getState().repositories,
          vectorConfig: vectorSearchConfig,
          embeddingClient,
          embeddingConfig: activeConfig,
          vectorService,
          aiService,
          crossEncoder: createCrossEncoderReranker(vectorSearchConfig, activeConfig) ?? null,
          readmeFetcher,
          signal: controller.signal,
        });
        if (!isCurrentRequest()) {
          throw new DOMException('Similar search superseded', 'AbortError');
        }

        enterSimilarView(result.repositories, repository, requestId);

        if (result.repositories.length === 0) {
          toast(t('useRepositoryCardActions.no-similar-repositories-found'), 'info');
        }
      } catch (error) {
        if (isAbortError(error) || !isCurrentRequest()) return;
        console.error('Find similar repositories failed:', error);
        const errorMessage =
          error instanceof Error && error.message
            ? error.message
            : t('useRepositoryCardActions.failed-to-find-similar-repositories-please-check');
        failSimilarView?.(errorMessage, requestId);
        toast(errorMessage, 'error');
      } finally {
        entry.unsubscribeStore?.();
        entry.unsubscribeStore = undefined;
        if (activeSimilarSearch === entry) {
          activeSimilarSearch = null;
        }
        setFindingSimilarRepoId((current) => (current === repository.id ? null : current));
      }
    },
    [
      activeAIConfig,
      activeEmbeddingConfig,
      aiConfigs,
      embeddingConfigs,
      enterSimilarView,
      failSimilarView,
      githubToken,
      language,
      startSimilarView,
      t,
      toast,
      vectorSearchAvailable,
      vectorSearchConfig,
    ],
  );

  return useMemo(
    () => ({
      findSimilarRepository,
      cancelSimilarSearch,
      vectorSearchAvailable,
      isFindingSimilar: findingSimilarRepoId !== null,
      findingSimilarRepoId,
    }),
    [cancelSimilarSearch, findSimilarRepository, findingSimilarRepoId, vectorSearchAvailable],
  );
};
