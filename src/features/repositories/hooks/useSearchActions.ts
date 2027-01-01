import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useMemo, useState, type RefObject, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Category, Repository } from '../../../types';
import { useAppStore, getAllCategories } from '../../../store/useAppStore';
import { AIService, isAbortError } from '../../../services/aiService';
import {
  buildDeterministicMatchReasonsMap,
  buildDeterministicSearchOverview,
} from '../../../utils/searchMatchReasons';
import { GITHUB_TOKEN_INVALID_ERROR } from '../../../services/githubApi';
import { githubStatusStore } from '../../../hooks/githubStatusStore';
import { useAuthSessionGeneration } from '../../../hooks/useAuthSessionGeneration';
import {
  isAbortError as isUserFacingAbortError,
  isGitHubRateLimitError,
  isGitHubTokenInvalidError,
} from '../../../utils/userFacingError';
import {
  NAVIGATE_SETTINGS_TAB_EVENT,
  PENDING_SETTINGS_TAB_KEY,
} from '../../../hooks/useWebHashRouting';
import { createEmbeddingClient, createVectorStore } from '../../../services/vectorSearchService';
import { createCrossEncoderReranker } from '../../../services/crossEncoderReranker';
import {
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorStorageBackend,
} from '../../../constants/builtinOnnxModels';
import type { VectorSearchDegradationReason } from '../../../services/vectorSearchPipeline';
import {
  createGitHubApiService,
  createGitHubListsApiService,
} from '../../../services/githubApiFactory';
import { forceSyncToBackend } from '../../../services/autoSync';
import { useDialog } from '../../../hooks/useDialog';
import type { GitHubList } from '../../../services/githubListsApi';
import { isReservedCategoryName } from '../../../utils/categoryUtils';
import { performBasicTextSearch } from '../../../utils/repoSearch';
import { assignIdentityMatches } from '../../../utils/repositoryIdentity';
import { hasLocalRepositoryAssets } from '../application/starAnalytics';
import { buildLocalRuleCommitPlan, evaluateLocalRulesDryRun } from '../application/localRuleEngine';

let cachedVectorSearchPipeline: typeof import('../../../services/vectorSearchPipeline') | null =
  null;

/**
 * 星标同步的分配结果：与 `newRepos` 一一对齐（`undefined` = 新增）。
 *
 * 规则本体在 `utils/repositoryIdentity`（id 优先，合成 id 的名称兜底其次），
 * 与 `addRepository` 共用同一份实现，避免两处口径漂移。
 */
const assignStarredRepositories = (
  newRepos: Repository[],
  storeRepos: Repository[],
): Array<Repository | undefined> => assignIdentityMatches(newRepos, storeRepos);

// 当前在途 AI 搜索的控制器（模块级）：新搜索启动时中止旧请求（超代语义），
// Quick Access 等外部流程也通过 cancelActiveAiSearch 中止，避免过期结果落盘
const aiSearchAbortRef: { current: AbortController | null } = { current: null };

export const cancelActiveAiSearch = () => {
  aiSearchAbortRef.current?.abort();
};

// 当前在途星标同步的控制器与会话标识（模块级）：支持跨组件取消及切换账号自动中止
const starSyncAbortRef: {
  current: { controller: AbortController; authIdentity: string } | null;
} = { current: null };

export const cancelActiveStarSync = () => {
  const active = starSyncAbortRef.current;
  if (!active) return;
  starSyncAbortRef.current = null;
  active.controller.abort();
  if (githubStatusStore.getSnapshot().rateLimitWait?.source === 'stars') {
    githubStatusStore.cancelRateLimitWait();
  }
  const storeState = useAppStore.getState?.();
  storeState?.setStarSyncProgress?.(null);
  storeState?.setSyncingStars?.(false);
};

/** 统计本次同步中真正新增的仓库数（与合并口径一致）。 */
export const countNewStarredRepositories = (
  newRepos: Repository[],
  storeRepos: Repository[],
): number =>
  assignStarredRepositories(newRepos, storeRepos).filter((assignment) => assignment === undefined)
    .length;

// SearchBar 725-750：星标同步结果与本地仓库逐字段合并（license `?? null` 回填，
// 并为远端失联但含本地知识资产的仓库保留 `missing_remote` 墓碑）。
export const mergeStarredRepositories = (
  newRepos: Repository[],
  storeRepos: Repository[],
  nowIso: string = new Date().toISOString(),
): Repository[] => {
  // 与 countNewStarredRepositories 共用同一套分配结果，保证「合并」与
  // 「新增计数」口径一致，且名称兜底不会把同一份本地记录重复用掉。
  const assignments = assignStarredRepositories(newRepos, storeRepos);
  const matchedLocalIds = new Set<number>();

  const mergedActive = newRepos.map((newRepo, index) => {
    const existing = assignments[index];
    if (existing) {
      matchedLocalIds.add(existing.id);
      return {
        ...existing,
        name: newRepo.name,
        full_name: newRepo.full_name,
        description: newRepo.description,
        html_url: newRepo.html_url,
        stargazers_count: newRepo.stargazers_count,
        forks_count: newRepo.forks_count,
        forks: newRepo.forks,
        language: newRepo.language,
        updated_at: newRepo.updated_at,
        pushed_at: newRepo.pushed_at,
        starred_at: newRepo.starred_at,
        owner: newRepo.owner,
        topics: newRepo.topics,
        // 回填历史仓库缺失的 license 字段（GitHub 源元数据，跟随 newRepo）
        license: newRepo.license ?? null,
        // GitHub 原生状态字段：跟随 newRepo 刷新（归档/停用状态会随上游变化）。
        // 源缺失时保留本地已获得的值，避免把已有 Health 事实退化成「未知」。
        archived: newRepo.archived ?? existing.archived,
        disabled: newRepo.disabled ?? existing.disabled,
        fork: newRepo.fork ?? existing.fork,
        is_template: newRepo.is_template ?? existing.is_template,
        open_issues_count: newRepo.open_issues_count ?? existing.open_issues_count,
        default_branch: newRepo.default_branch ?? existing.default_branch,
        // 若该仓库此前被标为失联墓碑或本地归档，重新出现在远端星标中时自动恢复为活跃态
        star_status: 'active' as const,
        tombstoned_at: undefined,
        tombstone_reason: undefined,
      };
    }
    return {
      ...newRepo,
      star_status: 'active' as const,
    };
  });

  // 保护远端消失但包含本地资产（笔记、别名、标签、自定义描述或 AI 总结）的仓库，
  // 以及用户此前显式转为本地归档的仓库，避免静默丢失知识资产。
  const preservedTombstones: Repository[] = [];
  for (const localRepo of storeRepos) {
    if (matchedLocalIds.has(localRepo.id)) continue;
    if (localRepo.star_status === 'local_archived_unstarred') {
      preservedTombstones.push(localRepo);
      continue;
    }
    if (hasLocalRepositoryAssets(localRepo)) {
      preservedTombstones.push({
        ...localRepo,
        star_status: 'missing_remote',
        tombstoned_at: localRepo.tombstoned_at ?? nowIso,
        tombstone_reason: localRepo.tombstone_reason ?? 'remote_missing',
      });
    }
  }

  return [...mergedActive, ...preservedTombstones];
};

// SearchBar 774-799：构造"list 名(小写) → 本地分类"映射并为云端 list 规划缺失的自定义分类。
// makeCategoryId 由 hook 注入（原实现内联 `custom-sync-${Date.now()}-${idx}`），保持可测性。
export const planListCategories = (
  lists: GitHubList[],
  localCategories: Category[],
  makeCategoryId: (idx: number) => string,
): { toCreate: Category[]; categoryByLowerName: Map<string, string> } => {
  // 值使用本地分类的原始名称（保留其大小写），而非 list 名：
  // 锁定分类的筛选用精确相等比较，若直接存 GitHub 侧的大小写，
  // 仓库会从分类结果中消失（如 list 名为 "web apps" 而分类为 "Web Apps"）。
  const categoryByLowerName = new Map(
    localCategories
      .filter((c) => c.id !== 'all' && !isReservedCategoryName(c.name))
      .map((c) => [c.name.toLowerCase(), c.name]),
  );
  const toCreate: Category[] = [];
  lists.forEach((list, idx) => {
    const lower = list.name.toLowerCase();
    if (isReservedCategoryName(list.name) || categoryByLowerName.has(lower)) return;
    toCreate.push({
      id: makeCategoryId(idx),
      name: list.name,
      icon: ' 📋',
      isCustom: true,
      keywords: [],
    });
    // 纳入本次运行使用的映射，使后续 listMatchesCategory 命中、可设分类并加锁
    categoryByLowerName.set(lower, list.name);
  });
  return { toCreate, categoryByLowerName };
};

// SearchBar 807-868：preExistingLocked 集 + 打标签/设分类/加锁循环 + last_edited。
export const applyListsToRepositories = (
  repositories: Repository[],
  lists: GitHubList[],
  categoryByLowerName: Map<string, string>,
): { repositories: Repository[]; appliedTagsCount: Record<string, number> } => {
  const listRepoMap = new Map(repositories.map((repo) => [repo.full_name.toLowerCase(), repo]));
  const appliedTagsCount: Record<string, number> = {};

  // DEC-4：只判定锁定状态。
  // 区分"本次同步开始前已存在"的锁定与"本次运行中新产生"的锁定：
  // - 预存在的锁定：不覆盖其分类与锁定，但仍追加本次命中的 list 名为
  //   custom_tags（修复 #273：否则一旦仓库被锁过，之后云端 list 的任何
  //   变化都被跳过，导致"无法将云端 list 拉取到本地"）。
  // - 本次运行中被前面的 list 刚锁定：保留已分配的分类/锁定，继续追加后续 list 的标签
  const preExistingLocked = new Set(
    repositories.filter((r) => r.category_locked).map((r) => r.full_name.toLowerCase()),
  );

  for (const list of lists) {
    let appliedCount = 0;
    for (const fullName of list.items) {
      const key = fullName.toLowerCase();
      const repo = listRepoMap.get(key);
      if (!repo) continue;

      const customTags = repo.custom_tags ? [...repo.custom_tags] : [];
      if (!customTags.includes(list.name)) {
        customTags.push(list.name);
      }

      // 预存在锁定：不覆盖其分类与锁定，仅追加 list 名为标签，让云端
      // list 关系仍能反映到本地（修复 #273）。
      if (preExistingLocked.has(key)) {
        // 仅当标签确有变化才写回，避免无谓的 last_edited 抖动
        if (customTags.length !== (repo.custom_tags?.length ?? 0)) {
          listRepoMap.set(key, { ...repo, custom_tags: customTags });
        }
        appliedCount++;
        continue;
      }

      // 本次运行中刚被锁定的仓库：保留已分配的分类与锁定，仅追加标签
      if (repo.category_locked) {
        listRepoMap.set(key, { ...repo, custom_tags: customTags });
        appliedCount++;
        continue;
      }

      // 若 list 名对应某个本地分类：设置分类并加锁；否则仅加标签（多分类靠标签匹配）
      const listMatchesCategory = categoryByLowerName.has(list.name.toLowerCase());
      const updatedRepo: Repository = listMatchesCategory
        ? {
            ...repo,
            custom_tags: customTags,
            custom_category: categoryByLowerName.get(list.name.toLowerCase()),
            category_locked: true,
            last_edited: new Date().toISOString(),
          }
        : {
            ...repo,
            custom_tags: customTags,
          };

      listRepoMap.set(key, updatedRepo);
      appliedCount++;
    }
    if (appliedCount > 0) {
      appliedTagsCount[list.name] = appliedCount;
    }
  }

  return {
    repositories: repositories.map((repo) => listRepoMap.get(repo.full_name.toLowerCase()) || repo),
    appliedTagsCount,
  };
};

// ===== Hook =====

export type SearchOutcomeStatus = 'vector' | 'ai' | 'fallback' | 'error';

export interface SearchOutcome {
  status: SearchOutcomeStatus;
  reason: string | null;
}

export interface SearchExplanationBanner {
  overview: string;
  mode: 'vector' | 'ai' | 'lexical';
}

export interface SearchActions {
  isSearching: boolean;
  searchPhase: string | null;
  searchOutcome: SearchOutcome | null;
  searchExplanation: SearchExplanationBanner | null;
  clearSearchOutcome: () => void;
  // 渲染相关 ref：View 的过滤 effect 仍要读写，故以 RefObject 暴露。
  // 实体挂 hook、以 RefObject 暴露给 View 原样读写——写点在 aiSearch（本 hook），
  // 读点在 View 的过滤 effect（依赖 View 本地 applyFilters 闭包），整体搬入 hook
  // 会扩大改动面、引入漂移风险，"只搬运不改语义"约束下这是风险最低的切法。
  vectorScoreMapRef: RefObject<{ query: string; scores: Map<string, number> } | null>;
  skipNextTextSearchRef: RefObject<boolean>;
  aiSearch: (
    query: string,
    applyFilters: (repos: Repository[]) => Repository[],
  ) => Promise<boolean>;
  keywordSearch: (
    query: string,
    applyFilters: (repos: Repository[]) => Repository[],
    options?: { signal?: AbortSignal },
  ) => Promise<boolean>;
  syncStars: (mode?: 'auto' | 'stars-only' | 'stars-and-lists') => Promise<void>;
  cancelSync: () => void;
}

export const useSearchActions = (): SearchActions => {
  const {
    repositories,
    aiConfigs,
    activeAIConfig,
    language,
    setSearchFilters,
    setSearchResults,
    githubToken,
    setRepositories,
    setLastSync,
    setSyncingStars,
    setStarSyncProgress,
    syncMode,
    user,
    addCustomCategory,
    customCategories,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
  } = useAppStore(
    useShallow((state) => ({
      repositories: state.repositories,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      setSearchFilters: state.setSearchFilters,
      setSearchResults: state.setSearchResults,
      githubToken: state.githubToken,
      setRepositories: state.setRepositories,
      setLastSync: state.setLastSync,
      setSyncingStars: state.setSyncingStars,
      setStarSyncProgress: state.setStarSyncProgress,
      syncMode: state.syncMode,
      user: state.user,
      addCustomCategory: state.addCustomCategory,
      customCategories: state.customCategories,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
    })),
  );

  const authSessionIdentity = `${githubToken ?? ''}\u0000${user?.id ?? ''}`;
  const { captureSession, isCurrentSession } = useAuthSessionGeneration(authSessionIdentity);

  useEffect(() => {
    if (starSyncAbortRef.current && starSyncAbortRef.current.authIdentity !== authSessionIdentity) {
      cancelActiveStarSync();
    }
  }, [authSessionIdentity]);

  const { toast } = useDialog();
  const [isSearching, setIsSearching] = useState(false);
  const [searchPhase, setSearchPhase] = useState<string | null>(null);
  const [searchOutcome, setSearchOutcome] = useState<SearchOutcome | null>(null);
  const [searchExplanation, setSearchExplanation] = useState<SearchExplanationBanner | null>(null);
  const vectorScoreMapRef = useRef<{ query: string; scores: Map<string, number> } | null>(null);
  const skipNextTextSearchRef = useRef(false);
  const t = useT('repositories');

  const clearSearchOutcome = useCallback(() => {
    setSearchOutcome(null);
    setSearchExplanation(null);
    useAppStore.getState?.()?.setSearchMatchReasons?.({});
  }, []);

  const getVectorFallbackReason = useCallback(
    (reason: VectorSearchDegradationReason | null | undefined): string => {
      switch (reason) {
        case 'embedding_failed':
          return t('useSearchActions.vector-fallback-embedding-failed');
        case 'dense_recall_failed':
          return t('useSearchActions.vector-fallback-dense-failed');
        case 'empty_recall':
          return t('useSearchActions.vector-fallback-no-matches');
        default:
          return t('useSearchActions.vector-fallback-unavailable');
      }
    },
    [t],
  );

  const keywordSearch = useCallback(
    async (
      query: string,
      applyFilters: (repos: Repository[], queryOverride?: string) => Repository[],
      options?: { signal?: AbortSignal },
    ): Promise<boolean> => {
      const activeConfig = aiConfigs.find((config) => config.id === activeAIConfig);

      let filtered = repositories;
      let aiOrdered = false;
      let explanation: {
        overview: string;
        reasons: Record<number, string>;
        mode: 'ai' | 'lexical';
      } | null = null;
      if (activeConfig) {
        try {
          // 无向量降级链：查询扩展+意图复述 → 词法候选召回 → LLM 精选排序
          setSearchPhase(t('useSearchActions.ai-semantic-analysis'));
          const aiService = new AIService(activeConfig, language);
          const aiResults = await aiService.searchRepositoriesWithSelection(repositories, query, {
            signal: options?.signal,
            onPhase: (phase) => {
              setSearchPhase(
                phase === 'selecting'
                  ? t('useSearchActions.ai-selecting-relevant-repositories')
                  : t('useSearchActions.ai-semantic-analysis'),
              );
            },
            onFallback: (reason) => {
              // 端点抖动/配置问题时用户看到的不能只是"空结果"：明确告知已降级
              if (reason === 'ai_failed') {
                toast(
                  t('useSearchActions.ai-request-failed-fell-back-to-local-lexical-sea'),
                  'warning',
                );
              }
            },
            onExplanation: (exp) => {
              explanation = {
                overview: exp.overview ?? '',
                reasons: exp.matchReasons,
                mode: 'ai',
              };
            },
          });
          console.log('✅ AI selection search completed, results:', aiResults.length);
          filtered = aiResults;
          aiOrdered = true;
        } catch (error) {
          // 取消不是失败：向上传播交给 aiSearch 静默结束，不产出兜底结果
          if (options?.signal?.aborted || isAbortError(error)) {
            throw new DOMException('Search cancelled', 'AbortError');
          }
          console.warn('❌ AI search failed, falling back to basic search:', error);
          toast(t('useSearchActions.ai-request-failed-fell-back-to-local-lexical-sea'), 'warning');
          filtered = performBasicTextSearch(repositories, query);
          explanation = {
            overview: buildDeterministicSearchOverview(query, filtered, language),
            reasons: buildDeterministicMatchReasonsMap(filtered, query, language),
            mode: 'lexical',
          };
        }
      } else {
        console.log('⚠️ No AI config found, using basic text search');
        // Basic text search if no AI config
        filtered = performBasicTextSearch(repositories, query);
        explanation = {
          overview: buildDeterministicSearchOverview(query, filtered, language),
          reasons: buildDeterministicMatchReasonsMap(filtered, query, language),
          mode: 'lexical',
        };
      }

      if (options?.signal?.aborted) {
        throw new DOMException('Search cancelled', 'AbortError');
      }

      // Apply other filters and update results
      const finalFiltered = applyFilters(filtered, aiOrdered ? undefined : query);
      if (aiOrdered) {
        // AI 返回的顺序（LLM 精选序或词法兜底序）就是相关性顺序；applyFilters 会按
        // 排序控件重排（默认 star 降序），这里恢复 AI 顺序——与向量路径的
        // rerankOrder 恢复逻辑同构。
        const aiOrder = new Map(filtered.map((repo, index) => [String(repo.id), index]));
        finalFiltered.sort(
          (a, b) =>
            (aiOrder.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER) -
            (aiOrder.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER),
        );
        // 下面 setSearchFilters({ query }) 会触发 SearchBar 的过滤 effect，用基础
        // 文本搜索+star 排序重设结果——LLM 精选的顺序、子集与显式空态都会被覆盖。
        // 与向量路径同用 skipNextTextSearchRef 挡掉这次 effect（含空结果场景）。
        skipNextTextSearchRef.current = true;
      }
      setSearchResults(finalFiltered);

      if (explanation) {
        useAppStore.getState?.()?.setSearchMatchReasons?.(explanation.reasons);
        setSearchExplanation(
          explanation.overview ? { overview: explanation.overview, mode: explanation.mode } : null,
        );
      } else {
        useAppStore.getState?.()?.setSearchMatchReasons?.({});
        setSearchExplanation(null);
      }

      // Update search filters to keep query synchronized
      setSearchFilters({ query });
      return Boolean(activeConfig);
    },
    [
      repositories,
      aiConfigs,
      activeAIConfig,
      language,
      setSearchResults,
      setSearchFilters,
      toast,
      t,
    ],
  );

  const aiSearch = useCallback(
    async (
      query: string,
      applyFilters: (repos: Repository[], queryOverride?: string) => Repository[],
    ): Promise<boolean> => {
      if (!query.trim()) return false;

      // 新搜索接管：中止上一次仍在途的 AI 请求（搜索进行中按 Enter 可再次触发），
      // 防止过期结果落盘覆盖新结果。被取代的搜索在 finally 里不复位搜索状态。
      aiSearchAbortRef.current?.abort();
      const controller = new AbortController();
      aiSearchAbortRef.current = controller;

      setIsSearching(true);
      setSearchPhase(null);
      setSearchOutcome(null);
      useAppStore.getState?.()?.setSearchMatchReasons?.({});
      vectorScoreMapRef.current = null;

      try {
        // ====== 向量搜索分支 ======
        // 保持原时机：非响应式 getState() 读取（原文件如此，不改成响应式 selector）
        const vsConfig = useAppStore.getState().vectorSearchConfig;
        const embConfigs = useAppStore.getState().embeddingConfigs;
        const activeEmbConfig = embConfigs.find((c) => c.id === vsConfig?.embeddingConfigId);
        let vectorFallbackReason: string | null = null;

        const storageBackend = resolveVectorStorageBackend(vsConfig);
        const embeddingProvider = resolveEmbeddingProvider(vsConfig);
        const storageReady = storageBackend === 'local' || Boolean(vsConfig?.workerUrl?.trim());
        const embeddingReady = embeddingProvider === 'builtin-onnx' || Boolean(activeEmbConfig);

        if (vsConfig?.enabled && storageReady && embeddingReady) {
          try {
            const embeddingClient = createEmbeddingClient(vsConfig, activeEmbConfig, {
              priority: 'high',
            });
            if (!embeddingClient) {
              throw new Error('Embedding provider is not configured');
            }
            const vectorService = createVectorStore(vsConfig, {
              modelId: resolveEmbeddingModelId(vsConfig, activeEmbConfig),
            });
            const aiConfig = aiConfigs.find((config) => config.id === activeAIConfig);
            const aiService =
              aiConfig && (vsConfig.enableHyDE !== false || vsConfig.enableReranking !== false)
                ? new AIService(aiConfig, language)
                : null;
            let notifiedMissingRerank = false;
            const crossEncoder =
              createCrossEncoderReranker(vsConfig, activeEmbConfig, {
                onMissingModel: () => {
                  if (notifiedMissingRerank) return;
                  notifiedMissingRerank = true;
                  toast(t('useSearchActions.onnx-rerank-model-missing-skipped'), 'warning');
                },
              }) ?? null;
            const { runVectorSearchPipeline } =
              cachedVectorSearchPipeline ??
              (cachedVectorSearchPipeline = await import('../../../services/vectorSearchPipeline'));
            if (controller.signal.aborted || aiSearchAbortRef.current !== controller) {
              throw new DOMException('Search superseded', 'AbortError');
            }
            const result = await runVectorSearchPipeline({
              query,
              repositories,
              vectorConfig: vsConfig,
              embeddingConfig: activeEmbConfig,
              aiService,
              embeddingClient,
              vectorService,
              crossEncoder,
              signal: controller.signal,
              onPhase: (phase) => {
                setSearchPhase(
                  phase === 'analyzing'
                    ? t('useSearchActions.ai-analyzing-query')
                    : phase === 'embedding'
                      ? t('useSearchActions.generating-query-vector')
                      : phase === 'recalling'
                        ? t('useSearchActions.searching-vector-index')
                        : t('useSearchActions.ai-semantic-reranking'),
                );
              },
            });

            if (controller.signal.aborted || aiSearchAbortRef.current !== controller) {
              throw new DOMException('Search superseded', 'AbortError');
            }
            if (result === null || result.degradation?.fallbackToKeyword) {
              const fallbackReason = getVectorFallbackReason(result?.degradation?.reason);
              const ranAiKeyword = await keywordSearch(query, applyFilters, {
                signal: controller.signal,
              });
              if (!controller.signal.aborted && aiSearchAbortRef.current === controller) {
                setSearchOutcome({
                  status: 'fallback',
                  reason: fallbackReason,
                });
              }
              return ranAiKeyword;
            }

            const finalFiltered = applyFilters([...result.repositories]);
            const order = new Map(
              result.repositories.map((repo, index) => [String(repo.id), index]),
            );
            finalFiltered.sort(
              (a, b) =>
                (order.get(String(a.id)) ?? Number.MAX_SAFE_INTEGER) -
                (order.get(String(b.id)) ?? Number.MAX_SAFE_INTEGER),
            );
            vectorScoreMapRef.current = { query, scores: result.scoreMap };
            skipNextTextSearchRef.current = true;
            setSearchResults(finalFiltered);
            setSearchFilters({ query });
            useAppStore.getState?.()?.setSearchMatchReasons?.(result.matchReasons ?? {});
            setSearchExplanation(
              result.overview ? { overview: result.overview, mode: 'vector' } : null,
            );
            if (result.degradation?.degraded) {
              setSearchOutcome({
                status: 'fallback',
                reason: getVectorFallbackReason(result.degradation.reason),
              });
            } else {
              setSearchOutcome({
                status: 'vector',
                reason: null,
              });
            }
            return true;
          } catch (vectorError) {
            if (controller.signal.aborted || isAbortError(vectorError)) {
              throw new DOMException('Search superseded', 'AbortError');
            }
            console.warn('❌ Vector search failed, falling back to keyword search:', vectorError);
            vectorFallbackReason = getVectorFallbackReason(null);
          }
        }
        // ====== 向量搜索分支结束 ======

        const ranAiKeyword = await keywordSearch(query, applyFilters, {
          signal: controller.signal,
        });
        if (
          vectorFallbackReason &&
          !controller.signal.aborted &&
          aiSearchAbortRef.current === controller
        ) {
          setSearchOutcome({
            status: 'fallback',
            reason: vectorFallbackReason,
          });
        }
        return ranAiKeyword;
      } catch (error) {
        // 取消不是失败：静默结束当前搜索（不产出结果），不当作可恢复的 AI 失败
        if (controller.signal.aborted || isAbortError(error)) {
          console.log('🚫 AI search cancelled');
          return false;
        }
        console.error('💥 Search failed:', error);
        if (aiSearchAbortRef.current === controller) {
          const errorReason = t('useSearchActions.search-unexpected-error');
          toast(errorReason, 'error');
          setSearchOutcome({ status: 'error', reason: errorReason });
        }
        return false;
      } finally {
        // 仅当本次搜索仍是"当前搜索"时才复位状态：被新搜索取代的旧搜索
        // 不把新搜索的 isSearching/searchPhase 状态清掉
        if (aiSearchAbortRef.current === controller) {
          aiSearchAbortRef.current = null;
          setIsSearching(false);
          setSearchPhase(null);
        }
      }
    },
    [
      repositories,
      aiConfigs,
      activeAIConfig,
      language,
      setSearchResults,
      setSearchFilters,
      keywordSearch,
      getVectorFallbackReason,
      toast,
      t,
    ],
  );

  const showTokenExpiredToast = useCallback(() => {
    toast(t('useSearchActions.github-token-has-expired-or-is-invalid-please-lo'), 'error', {
      action: {
        label: t('useSearchActions.update-token'),
        onClick: () => {
          try {
            sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, 'general');
          } catch {
            // Ignore storage restrictions and still attempt view + event navigation.
          }
          const storeState = useAppStore.getState?.();
          const originView =
            storeState?.currentView && storeState.currentView !== 'settings'
              ? storeState.currentView
              : 'repositories';
          storeState?.setSettingsReturnView?.(originView);
          storeState?.setCurrentView?.('settings');
          window.dispatchEvent(
            new CustomEvent(NAVIGATE_SETTINGS_TAB_EVENT, { detail: { tab: 'general' } }),
          );
        },
      },
    });
  }, [t, toast]);

  const syncStars = useCallback(
    async (mode: 'auto' | 'stars-only' | 'stars-and-lists' = 'auto') => {
      if (!githubToken) {
        toast(t('useSearchActions.github-token-not-found-please-login-again'), 'error');
        return;
      }

      if (useAppStore.getState?.()?.isSyncingStars) {
        return;
      }

      const session = captureSession();
      const controller = new AbortController();
      starSyncAbortRef.current = { controller, authIdentity: authSessionIdentity };

      const isActiveSync = () => {
        if (controller.signal.aborted || starSyncAbortRef.current?.controller !== controller) {
          return false;
        }
        if (!isCurrentSession(session)) {
          return false;
        }
        const latestState = useAppStore.getState?.();
        if (latestState) {
          if (
            'githubToken' in latestState &&
            (latestState.githubToken ?? '') !== (githubToken ?? '')
          ) {
            return false;
          }
          if ('user' in latestState && (latestState.user?.id ?? '') !== (user?.id ?? '')) {
            return false;
          }
        }
        return true;
      };

      setSyncingStars(true);
      setStarSyncProgress?.({ phase: 'stars', page: 0, fetchedCount: 0 });
      try {
        const githubApi = createGitHubApiService(githubToken);
        const newRepositories = await githubApi.getAllStarredRepositories(
          controller.signal,
          ({ page, fetchedCount }) => {
            if (isActiveSync()) {
              setStarSyncProgress?.({ phase: 'stars', page, fetchedCount });
            }
          },
        );
        if (!isActiveSync()) return;

        const storeRepos = useAppStore.getState().repositories;
        const mergedRepositories = mergeStarredRepositories(newRepositories, storeRepos);

        // 解析本次同步范围：
        // - 'auto'：跟随持久化配置 syncMode
        // - 'stars-only'：强制仅星标（忽略 syncMode，供下拉菜单显式选择）
        // - 'stars-and-lists'：强制星标及 list（供下拉菜单显式选择）
        const syncLists =
          mode === 'stars-and-lists' || (mode === 'auto' && syncMode === 'stars-and-lists');
        let finalRepositories = mergedRepositories;

        if (syncLists) {
          const appliedTagsCount: Record<string, number> = {};
          try {
            const listsApi = createGitHubListsApiService(githubToken);
            const login = user?.login;
            if (!login) {
              throw new Error(
                t('useSearchActions.failed-to-get-github-username-please-login-again'),
              );
            }
            setStarSyncProgress?.({
              phase: 'lists',
              page: 0,
              fetchedCount: newRepositories.length,
            });
            const lists = await listsApi.getUserLists(login, controller.signal);
            if (!isActiveSync()) return;

            // allCategories 与 View 的 useMemo 同源同值（getAllCategories 四参口径）
            const allCategories = getAllCategories(
              customCategories,
              language,
              hiddenDefaultCategoryIds,
              defaultCategoryOverrides,
            );
            // 为云端存在、但本地无同名分类的 list 自动创建自定义分类。
            // 修复"GitHub list 有很多新分类但本地从没拉到过"——原逻辑只贴 custom_tags
            // 标签，不建分类，导致左侧分类树永远只有历史分类。
            // 用每 list 递增的下标做 id 后缀，避免同一毫秒内多个 list 撞 id。
            const { toCreate, categoryByLowerName } = planListCategories(
              lists,
              allCategories,
              (idx) => `custom-sync-${Date.now()}-${idx}`,
            );
            toCreate.forEach((category) => addCustomCategory(category));
            const createdCategoriesCount = toCreate.length;

            const { repositories: listAppliedRepositories, appliedTagsCount: counts } =
              applyListsToRepositories(finalRepositories, lists, categoryByLowerName);
            finalRepositories = listAppliedRepositories;
            Object.assign(appliedTagsCount, counts);

            if (Object.keys(appliedTagsCount).length > 0) {
              const appliedTotal = Object.values(appliedTagsCount).reduce((a, b) => a + b, 0);
              const listSummary = Object.entries(appliedTagsCount)
                .map(([name, count]) => `${name}(${count})`)
                .join('、');
              const createdHint =
                createdCategoriesCount > 0
                  ? t('useSearchActions.list-sync-new-categories', {
                      count: createdCategoriesCount,
                    })
                  : '';
              toast(
                t('useSearchActions.synced-v1-lists-applied-to-appliedtotal-unlocked', {
                  v1: lists.length,
                  appliedTotal: appliedTotal,
                  listSummary: listSummary,
                  createdHint: createdHint,
                }),
                'info',
              );
            } else if (createdCategoriesCount > 0) {
              // 命中数为 0，但本次新建了分类（云端 list 与本地无交集但仍有其名分类）
              toast(
                t('useSearchActions.list-sync-complete', {
                  lists: lists.length,
                  newCount: createdCategoriesCount,
                }),
                'info',
              );
            }
          } catch (listError) {
            if (
              isAbortError(listError) ||
              isUserFacingAbortError(listError) ||
              controller.signal.aborted ||
              !isActiveSync()
            ) {
              return;
            }
            console.error('List sync failed:', listError);
            if (isGitHubTokenInvalidError(listError)) {
              showTokenExpiredToast();
            } else if (isGitHubRateLimitError(listError)) {
              toast(t('common:githubStatus.rate-limit-exceeded-toast'), 'error');
            } else {
              toast(
                t('useSearchActions.list-sync-failed-starred-repositories-were-synce'),
                'error',
                {
                  action: {
                    label: t('useSearchActions.retry'),
                    onClick: () => {
                      void syncStarsRef.current?.(mode);
                    },
                  },
                },
              );
            }
            // 不中断：星标同步结果仍然生效
          }
        }

        if (!isActiveSync()) return;

        // 「新增仓库」计数必须与 mergeStarredRepositories 用同一套匹配口径
        // （id 优先，full_name 兜底）：否则被 full_name 兜底救回的存量仓库
        // 会被误报为新增，弹出「发现 N 个新仓库」的错误提示。
        const newRepoCount = countNewStarredRepositories(newRepositories, storeRepos);

        setRepositories(finalRepositories);

        // Task 6: Auto-run local rules after sync if enabled
        const latestState = useAppStore.getState();
        const activeLocalRules = (latestState.localAutoRules ?? []).filter((r) => r.enabled);
        if (latestState.localRuleSettings?.autoRunAfterSync && activeLocalRules.length > 0) {
          const dryRun = evaluateLocalRulesDryRun(finalRepositories, activeLocalRules, {
            existingReleaseSubscriptions: latestState.releaseSubscriptions,
          });
          if (dryRun.changedCount > 0) {
            const { patches, subscribeRepoIds, snapshot } = buildLocalRuleCommitPlan(
              dryRun.diffs,
              finalRepositories,
              activeLocalRules,
            );
            if (patches.length > 0 || subscribeRepoIds.length > 0) {
              latestState.applyLocalRuleBatch(patches, subscribeRepoIds, snapshot);
              toast(
                t('localRules.toast-auto-applied-after-sync', {
                  count: Math.max(patches.length, subscribeRepoIds.length),
                }),
                'info',
              );
            }
          }
        }

        await forceSyncToBackend();
        if (!isActiveSync()) return;

        setLastSync(new Date().toISOString());

        if (newRepoCount > 0) {
          toast(
            t('useSearchActions.sync-completed-found-newrepocount-new-repositori', {
              newRepoCount: newRepoCount,
            }),
            'success',
          );
        } else {
          toast(t('useSearchActions.sync-completed-all-repositories-are-up-to-date'), 'info');
        }
      } catch (error) {
        if (
          isAbortError(error) ||
          isUserFacingAbortError(error) ||
          controller.signal.aborted ||
          !isActiveSync()
        ) {
          return;
        }
        console.error('Sync failed:', error);
        if (
          isGitHubTokenInvalidError(error) ||
          (error instanceof Error &&
            (error.message === GITHUB_TOKEN_INVALID_ERROR || error.message.includes('token')))
        ) {
          showTokenExpiredToast();
        } else if (isGitHubRateLimitError(error)) {
          toast(t('common:githubStatus.rate-limit-exceeded-toast'), 'error');
        } else {
          toast(t('useSearchActions.sync-failed-please-check-your-network-connection'), 'error', {
            action: {
              label: t('useSearchActions.retry'),
              onClick: () => {
                void syncStarsRef.current?.(mode);
              },
            },
          });
        }
      } finally {
        if (starSyncAbortRef.current?.controller === controller) {
          starSyncAbortRef.current = null;
          setStarSyncProgress?.(null);
          setSyncingStars(false);
        }
      }
    },
    [
      githubToken,
      authSessionIdentity,
      captureSession,
      isCurrentSession,
      setSyncingStars,
      setStarSyncProgress,
      syncMode,
      user,
      t,
      toast,
      showTokenExpiredToast,
      addCustomCategory,
      customCategories,
      language,
      hiddenDefaultCategoryIds,
      defaultCategoryOverrides,
      setRepositories,
      setLastSync,
    ],
  );

  const syncStarsRef = useRef<typeof syncStars | null>(null);
  useEffect(() => {
    syncStarsRef.current = syncStars;
  }, [syncStars]);

  return useMemo(
    () => ({
      isSearching,
      searchPhase,
      searchOutcome,
      searchExplanation,
      clearSearchOutcome,
      vectorScoreMapRef,
      skipNextTextSearchRef,
      aiSearch,
      keywordSearch,
      syncStars,
      cancelSync: cancelActiveStarSync,
    }),
    [
      isSearching,
      searchPhase,
      searchOutcome,
      searchExplanation,
      clearSearchOutcome,
      aiSearch,
      keywordSearch,
      syncStars,
    ],
  );
};
