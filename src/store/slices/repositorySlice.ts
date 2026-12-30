import { i18n } from '../../i18n';
import type { Repository } from '../../types';
import { logger } from '../../services/logger';
import { mapPool } from '../../services/githubListsApi';
import { matchesCategory } from '../../utils/categoryUtils';
import type { AppStoreSlice, AppStoreState } from '../types';

export interface StarSyncProgress {
  phase: 'stars' | 'lists';
  page: number;
  fetchedCount: number;
}
import { initialSearchFilters } from '../schema';
import { cloneSearchFilters } from '../../features/repositories/application/smartViews';
import { getAllCategories } from '../helpers/categoryHelpers';
import {
  buildListsPushPlan,
  validateListsPushPlan,
  GITHUB_LISTS_MAX_COUNT,
  GITHUB_LISTS_NAME_MAX_LENGTH,
} from '../helpers/listsPushPlan';
import { hasActiveSearchFilters } from '../../utils/repoSearch';
import { recordLicenseChangesFromSync } from '../../services/licenseHistoryStorage';
import { areRepositoryRecordsEqual, replaceRepositoryInList } from '../helpers/repositoryRecords';
import { shouldPreserveExisting } from '../helpers/accountWorkspace';
import {
  findIdentityMatch,
  isLegacySyntheticIdRecord,
  isValidGitHubRepositoryId,
} from '../../utils/repositoryIdentity';

const LIST_MUTATIONS_CONCURRENCY = 3;

/** 合成一个不与现有记录冲突的本地 id（timestamp + random，避免并发竞态）。 */
const generateFallbackRepositoryId = (existingRepositories: Repository[]): number => {
  const timestamp = Date.now();
  const random = Math.floor(Math.random() * 10000);
  const maxExistingId =
    existingRepositories.length > 0 ? Math.max(...existingRepositories.map((r) => r.id)) : 0;
  return Math.max(timestamp, maxExistingId + 1) + random;
};

const mergeMatchedRepository = (existing: Repository, repo: Repository): Repository => ({
  ...repo,
  id: existing.id,
  // 保留自定义编辑的内容
  custom_description: existing.custom_description,
  custom_alias: existing.custom_alias,
  custom_notes: existing.custom_notes,
  custom_tags: existing.custom_tags,
  custom_category: existing.custom_category,
  category_locked: existing.category_locked,
  last_edited: existing.last_edited,
  subscribed_to_releases: existing.subscribed_to_releases,
  adoption_status: repo.adoption_status ?? existing.adoption_status,
  adoption_updated_at: repo.adoption_updated_at ?? existing.adoption_updated_at,
  starred_version:
    repo.starred_version !== undefined ? repo.starred_version : existing.starred_version,
  adoption_note_version:
    repo.adoption_note_version !== undefined
      ? repo.adoption_note_version
      : existing.adoption_note_version,
  // 保留已完成的 AI 分析：入参来自 GitHub 详情 / 发现页数据，
  // 不带这些字段，直接展开会把已有 AI 摘要与标签清空。
  // 用 `?? existing.x` 而非无条件回填：入参若显式带了新值则采用新值。
  ai_summary: repo.ai_summary ?? existing.ai_summary,
  ai_tags: repo.ai_tags ?? existing.ai_tags,
  ai_platforms: repo.ai_platforms ?? existing.ai_platforms,
  analyzed_at: repo.analyzed_at ?? existing.analyzed_at,
  analysis_failed: repo.analysis_failed ?? existing.analysis_failed,
  analysis_error: repo.analysis_error ?? existing.analysis_error,
});

/** 将一批仓库合并到现有列表（单次浅拷贝），保留身份匹配、自定义字段与 AI 字段不变量。 */
const mergeRepositoriesIntoList = (
  existingRepositories: Repository[],
  incomingRepositories: readonly Repository[],
): Repository[] => {
  if (incomingRepositories.length === 1) {
    const repo = incomingRepositories[0];
    // 单条路径直接复用 WeakMap 缓存的 findIdentityMatch（O(1)）
    const existing = findIdentityMatch(repo, existingRepositories);
    if (existing) {
      const existingRepoIndex = existingRepositories.indexOf(existing);
      const updatedRepositories = [...existingRepositories];
      updatedRepositories[existingRepoIndex] = mergeMatchedRepository(existing, repo);
      return updatedRepositories;
    }
    return isValidGitHubRepositoryId(repo.id)
      ? [...existingRepositories, { ...repo, id: repo.id }]
      : [
          ...existingRepositories,
          { ...repo, id: generateFallbackRepositoryId(existingRepositories) },
        ];
  }

  const updatedRepositories = [...existingRepositories];
  const indexById = new Map<number, number>();
  const legacyIndicesByLowerName = new Map<string, number[]>();

  updatedRepositories.forEach((candidate, idx) => {
    if (isValidGitHubRepositoryId(candidate.id) && !indexById.has(candidate.id)) {
      indexById.set(candidate.id, idx);
    }
    if (candidate.full_name && isLegacySyntheticIdRecord(candidate)) {
      const lowerName = candidate.full_name.toLowerCase();
      const bucket = legacyIndicesByLowerName.get(lowerName);
      if (bucket) bucket.push(idx);
      else legacyIndicesByLowerName.set(lowerName, [idx]);
    }
  });

  for (const repo of incomingRepositories) {
    let existingIndex: number | undefined;
    if (isValidGitHubRepositoryId(repo.id)) {
      existingIndex = indexById.get(repo.id);
    }
    if (existingIndex === undefined && repo.full_name) {
      existingIndex = legacyIndicesByLowerName.get(repo.full_name.toLowerCase())?.[0];
    }

    if (existingIndex !== undefined) {
      const existing = updatedRepositories[existingIndex];
      const merged = mergeMatchedRepository(existing, repo);
      updatedRepositories[existingIndex] = merged;

      if (isLegacySyntheticIdRecord(merged)) {
        const oldLower = existing.full_name?.toLowerCase();
        const newLower = merged.full_name?.toLowerCase();
        if (oldLower && oldLower !== newLower) {
          const oldBucket = legacyIndicesByLowerName.get(oldLower);
          if (oldBucket) {
            const pos = oldBucket.indexOf(existingIndex);
            if (pos !== -1) oldBucket.splice(pos, 1);
          }
          if (newLower) {
            const newBucket = legacyIndicesByLowerName.get(newLower);
            if (newBucket) newBucket.push(existingIndex);
            else legacyIndicesByLowerName.set(newLower, [existingIndex]);
          }
        }
      }
    } else {
      const added: Repository = isValidGitHubRepositoryId(repo.id)
        ? { ...repo, id: repo.id }
        : { ...repo, id: generateFallbackRepositoryId(updatedRepositories) };
      const newIndex = updatedRepositories.length;
      updatedRepositories.push(added);

      if (isValidGitHubRepositoryId(added.id) && !indexById.has(added.id)) {
        indexById.set(added.id, newIndex);
      }
      if (added.full_name && isLegacySyntheticIdRecord(added)) {
        const lowerName = added.full_name.toLowerCase();
        const bucket = legacyIndicesByLowerName.get(lowerName);
        if (bucket) bucket.push(newIndex);
        else legacyIndicesByLowerName.set(lowerName, [newIndex]);
      }
    }
  }

  return updatedRepositories;
};

export const createRepositorySlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setRepositories'
    | 'updateRepository'
    | 'updateRepositoriesMetadata'
    | 'addRepository'
    | 'addRepositories'
    | 'setLoading'
    | 'setSyncingStars'
    | 'setLastSync'
    | 'setSyncMode'
    | 'pushCategoriesToLists'
    | 'resetListsPush'
    | 'setListsPushError'
    | 'deleteRepository'
    | 'deleteRepositories'
    | 'setAnalyzingRepository'
    | 'startSimilarView'
    | 'enterSimilarView'
    | 'failSimilarView'
    | 'resetSimilarView'
    | 'exitSimilarView'
    | 'restoreSimilarView'
    | 'setSearchFilters'
    | 'replaceSearchFilters'
    | 'applySmartView'
    | 'setSearchResults'
    | 'setSearchMatchReasons'
    | 'setShowSearchMatchReasons'
    | 'setAiBatchDrafts'
    | 'setAiBatchReviewOpen'
    | 'updateAiBatchDraft'
    | 'toggleAllAiBatchDrafts'
    | 'commitAiBatchReview'
    | 'undoLastAiBatchReview'
  > & {
    starSyncProgress: StarSyncProgress | null;
    setStarSyncProgress: (progress: StarSyncProgress | null) => void;
  }
> = (set, get) => ({
  starSyncProgress: null,
  setStarSyncProgress: (starSyncProgress) =>
    set({ starSyncProgress } as unknown as Partial<AppStoreState>),
  // Repository actions
  setRepositories: (repositories, options) =>
    set((state) => {
      if (shouldPreserveExisting(repositories, state.repositories, options?.allowEmpty)) {
        logger.warn('store.setRepositories', 'Refusing empty overwrite of local repositories');
        return state;
      }
      if (state.repositories.length > 0 && repositories.length > 0) {
        recordLicenseChangesFromSync(state.repositories, repositories);
      }
      return {
        repositories,
        // Background sync must not wipe an active search result set: replacing
        // it with the full list shrinks the visible slice and unmounts the card
        // being edited (closing its edit modal). SearchBar recomputes results
        // from the new repositories on its own effect.
        searchResults: hasActiveSearchFilters(state.searchFilters)
          ? state.searchResults
          : repositories,
      };
    }),
  updateRepository: (repo) =>
    set((state) => {
      const repositoriesResult = replaceRepositoryInList(state.repositories, repo);
      const searchResultsResult =
        state.searchResults === state.repositories
          ? repositoriesResult
          : replaceRepositoryInList(state.searchResults, repo);
      const similarResultsResult = state.similarView
        ? replaceRepositoryInList(state.similarView.similarResults, repo)
        : null;

      if (
        !repositoriesResult.changed &&
        !searchResultsResult.changed &&
        !similarResultsResult?.changed
      ) {
        return state;
      }

      return {
        repositories: repositoriesResult.repositories,
        searchResults: searchResultsResult.repositories,
        similarView: similarResultsResult
          ? { ...state.similarView!, similarResults: similarResultsResult.repositories }
          : state.similarView,
      };
    }),
  updateRepositoriesMetadata: (updates) =>
    set((state) => {
      if (!updates.length) return state;
      const patchMap = new Map<number, Partial<Repository>>();
      for (const u of updates) {
        const existing = patchMap.get(u.id);
        patchMap.set(u.id, existing ? { ...existing, ...u.patch } : u.patch);
      }

      const applyPatches = (
        list: Repository[],
      ): { repositories: Repository[]; changed: boolean } => {
        if (list.length === 0) return { repositories: list, changed: false };
        let changed = false;
        // 用 Map 索引避免多次 findIndex；重复 id 的所有记录统一应用补丁：
        // 向量按 id 唯一，索引标记是 id 级事实，只标首条/末条都会让增量
        // 模式下实际上传的副本漏标而反复重嵌。
        const indicesById = new Map<number, number[]>();
        list.forEach((r, i) => {
          const indices = indicesById.get(r.id);
          if (indices) indices.push(i);
          else indicesById.set(r.id, [i]);
        });
        let next: Repository[] | null = null;
        for (const [id, patch] of patchMap) {
          for (const idx of indicesById.get(id) ?? []) {
            const current = next ? next[idx] : list[idx];
            const merged = { ...current, ...patch };
            if (!areRepositoryRecordsEqual(current, merged)) {
              if (!next) next = list.slice();
              next[idx] = merged;
              changed = true;
            }
          }
        }
        return { repositories: next ?? list, changed };
      };

      const repositoriesResult = applyPatches(state.repositories);
      const searchResultsResult =
        state.searchResults === state.repositories
          ? repositoriesResult
          : applyPatches(state.searchResults);
      const similarResultsResult = state.similarView
        ? applyPatches(state.similarView.similarResults)
        : { repositories: [], changed: false };

      if (
        !repositoriesResult.changed &&
        !searchResultsResult.changed &&
        !similarResultsResult.changed
      ) {
        return state;
      }

      return {
        repositories: repositoriesResult.repositories,
        searchResults: searchResultsResult.repositories,
        similarView: state.similarView
          ? similarResultsResult.changed
            ? { ...state.similarView, similarResults: similarResultsResult.repositories }
            : state.similarView
          : state.similarView,
      };
    }),
  addRepository: (repo) =>
    set((state) => {
      const updatedRepositories = mergeRepositoriesIntoList(state.repositories, [repo]);

      return {
        repositories: updatedRepositories,
        // Same guard as setRepositories: while search filters are active the
        // visible list is searchResults, and swapping in the full list would
        // unmount filtered cards (closing their edit modal). SearchBar
        // recomputes results from the updated repositories on its own effect.
        searchResults: hasActiveSearchFilters(state.searchFilters)
          ? state.searchResults
          : updatedRepositories,
      };
    }),
  addRepositories: (repos) =>
    set((state) => {
      if (repos.length === 0) return state;

      const updatedRepositories = mergeRepositoriesIntoList(state.repositories, repos);

      return {
        repositories: updatedRepositories,
        searchResults: hasActiveSearchFilters(state.searchFilters)
          ? state.searchResults
          : updatedRepositories,
      };
    }),
  setLoading: (isLoading) => set({ isLoading }),
  setSyncingStars: (isSyncingStars) =>
    set(
      (isSyncingStars
        ? { isSyncingStars }
        : { isSyncingStars, starSyncProgress: null }) as unknown as Partial<AppStoreState>,
    ),
  setLastSync: (lastSync) => set({ lastSync }),
  setSyncMode: (syncMode) => set({ syncMode }),
  resetListsPush: () =>
    set({
      listsPush: {
        isRunning: false,
        total: 0,
        done: 0,
        currentLabel: null,
        message: null,
        error: null,
      },
    }),
  setListsPushError: (error) =>
    set({
      listsPush: { isRunning: false, total: 0, done: 0, currentLabel: null, message: null, error },
    }),
  pushCategoriesToLists: async (api, categoryIds) => {
    const state = get();
    const t = i18n.getFixedT(state.language, 'app');
    // 重入保护：已有回写进行中时直接返回，避免并发创建重复 list 并互相覆盖成员
    if (state.listsPush.isRunning) return;
    if (!state.githubToken) {
      set({
        listsPush: {
          isRunning: false,
          total: 0,
          done: 0,
          currentLabel: null,
          message: null,
          error: t('repositorySlice.not-connected-to-github-yet'),
        },
      });
      return;
    }
    if (!state.user) {
      set({
        listsPush: {
          isRunning: false,
          total: 0,
          done: 0,
          currentLabel: null,
          message: null,
          error: t('repositorySlice.missing-user-info-reconnect'),
        },
      });
      return;
    }
    if (state.repositories.length === 0) {
      set({
        listsPush: {
          isRunning: false,
          total: 0,
          done: 0,
          currentLabel: null,
          message: null,
          error: t('repositorySlice.no-repositories-to-push'),
        },
      });
      return;
    }

    set({
      listsPush: {
        isRunning: true,
        total: 0,
        done: 0,
        currentLabel: null,
        message: null,
        error: null,
      },
    });

    try {
      const {
        user,
        repositories,
        customCategories,
        language,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
        categoryListIdMap,
      } = get();

      const allCategoriesForPush = getAllCategories(
        customCategories,
        language,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
      ).filter((cat) => cat.id !== 'all');
      const allCategories = allCategoriesForPush.filter(
        (cat) => !categoryIds || categoryIds.includes(cat.id),
      );

      // 仅推送选中分类时，选中集合为空（含未知/已隐藏 id）则直接报错，不发起请求
      if (categoryIds && allCategories.length === 0) {
        set({
          listsPush: {
            isRunning: false,
            total: 0,
            done: 0,
            currentLabel: null,
            message: null,
            error: t('repositorySlice.no-categories-selected'),
          },
        });
        return;
      }

      // 1. 获取当前全部 list（含成员）
      const currentLists = await api.getUserLists(user!.login);

      // 2. 构建"托管 list"映射计划：每个本地分类 → list id。
      //    使用分类的稳定身份（规范名 + 持久化 id 映射），而不是翻译后的 cat.name：
      //    否则在中文/英文间来回推送会创建并行 list（如 "Web应用" 与 "Web Apps"）。
      //    - 优先复用已持久化的 categoryListIdMap[cat.id]（跨语言稳定）
      //    - 否则按规范名及其本地化变体在既有 list 中查找（迁移历史 list，避免重复创建）
      //    - 仍找不到才新建，并用规范名命名，随后记录到映射
      //    计划构建为纯本地计算，便于在写入前整体校验 GitHub Lists 硬限制。
      const plan = buildListsPushPlan(
        allCategories,
        currentLists,
        categoryListIdMap,
        defaultCategoryOverrides,
      );

      // 仅推送部分分类时，未选分类可能与选中分类解析到同一个既有 list
      //（同名分类经名称变体命中同一 list，或历史映射重叠）。这类 list 同时
      // 承载未选分类的成员关系，第 9 步清理过期成员时不能把它们整体视为
      // "托管"清空，否则会误删未选分类的仓库成员。按完整分类集解析出未选
      // 分类占用的既有 list，在第 9 步原样保留。
      const unselectedListIds = categoryIds
        ? new Set(
            buildListsPushPlan(
              allCategoriesForPush.filter((cat) => !categoryIds.includes(cat.id)),
              currentLists,
              categoryListIdMap,
              defaultCategoryOverrides,
            )
              .filter((entry) => entry.kind !== 'create')
              .map((entry) => entry.listId),
          )
        : new Set<string>();

      // 3. 预校验硬限制（list 总数上限 32、list 名称上限 32 字符）：
      //    任一触发即整体中止、零写入，并在错误中列出明细，引导用户到
      //    分类管理中隐藏/删除/重命名后重试（隐藏的分类不参与回写）。
      const planIssue = validateListsPushPlan(plan, currentLists.length);
      if (planIssue) {
        const parts: string[] = [];
        if (planIssue.tooLongNames.length > 0) {
          const items = planIssue.tooLongNames
            .map(({ name, length }) =>
              t('repositorySlice.lists-push-limit-name-item', {
                name,
                length,
                max: GITHUB_LISTS_NAME_MAX_LENGTH,
              }),
            )
            .join('\n');
          parts.push(
            t('repositorySlice.lists-push-limit-name-too-long', {
              max: GITHUB_LISTS_NAME_MAX_LENGTH,
              items,
            }),
          );
        }
        if (planIssue.countExceeded) {
          parts.push(
            t('repositorySlice.lists-push-limit-count-exceeded', {
              max: GITHUB_LISTS_MAX_COUNT,
              existing: planIssue.countExceeded.existing,
              needed: planIssue.countExceeded.needed,
            }),
          );
        }
        set({
          listsPush: {
            isRunning: false,
            total: 0,
            done: 0,
            currentLabel: null,
            message: null,
            error: parts.join('\n\n'),
          },
        });
        return;
      }

      // 4. 执行计划（改名 best-effort：失败保留映射，下轮推送自然重试）
      const listIdByCategoryId = new Map<string, string>();
      const managedListIds = new Set<string>();
      const nextCategoryListIdMap = { ...categoryListIdMap };
      const renameFailures: string[] = [];
      const categoryById = new Map(allCategories.map((cat) => [cat.id, cat]));
      for (const entry of plan) {
        const cat = categoryById.get(entry.categoryId)!;
        if (entry.kind === 'create') {
          const id = await api.createUserList(entry.name, true);
          listIdByCategoryId.set(entry.categoryId, id);
          nextCategoryListIdMap[entry.categoryId] = id;
          managedListIds.add(id);
          continue;
        }
        // auto-migrate name on language switch
        if (entry.remoteName !== cat.name) {
          try {
            await api.updateUserList(entry.listId, cat.name);
          } catch (e) {
            console.warn('rename list failed', entry.listId, entry.remoteName, '->', cat.name, e);
            renameFailures.push(`${entry.remoteName} -> ${cat.name}`);
          }
        }
        listIdByCategoryId.set(entry.categoryId, entry.listId);
        managedListIds.add(entry.listId);
        if (entry.kind === 'matched') {
          nextCategoryListIdMap[entry.categoryId] = entry.listId;
        }
      }
      if (renameFailures.length > 0) {
        logger.warn('githubLists', 'Some lists failed to rename, will retry next push', {
          failures: renameFailures,
        });
      }
      // 5. 每仓库当前的 list 成员（小写 full_name → list id 集合）
      const repoCurrentListIds = new Map<string, Set<string>>();
      const lowerToOriginal = new Map<string, string>();
      for (const list of currentLists) {
        for (const fullName of list.items) {
          const key = fullName.toLowerCase();
          lowerToOriginal.set(key, fullName);
          if (!repoCurrentListIds.has(key)) repoCurrentListIds.set(key, new Set());
          repoCurrentListIds.get(key)!.add(list.id);
        }
      }

      // 6. 每仓库命中的托管 list（effective 标签匹配）
      const repoTargetListIds = new Map<string, Set<string>>();
      for (const repo of repositories) {
        const ownerLogin = repo.owner?.login;
        const original =
          repo.full_name || (ownerLogin && repo.name ? `${ownerLogin}/${repo.name}` : '');
        // 跳过缺少有效 owner/name（含空 full_name）的仓库，避免生成无法解析的 key
        if (!original.includes('/')) continue;
        const key = original.toLowerCase();
        lowerToOriginal.set(key, original);
        const matched: string[] = [];
        for (const cat of allCategories) {
          if (matchesCategory(repo, cat, 'effective')) {
            const id = listIdByCategoryId.get(cat.id);
            if (id) matched.push(id);
          }
        }
        if (matched.length > 0) {
          repoTargetListIds.set(key, new Set(matched));
        }
      }

      // 7. 需要更新的仓库：命中托管 list 的，或当前已在托管 list 中的（用于清理过期成员）
      const reposToUpdate = new Map<string, Set<string>>();
      for (const [key, targetIds] of repoTargetListIds) {
        reposToUpdate.set(key, targetIds);
      }
      for (const [key, currentIds] of repoCurrentListIds) {
        const hasManagedCurrent = [...currentIds].some((id) => managedListIds.has(id));
        if (hasManagedCurrent && !reposToUpdate.has(key)) {
          reposToUpdate.set(key, new Set());
        }
      }

      if (reposToUpdate.size === 0) {
        set({
          listsPush: {
            isRunning: false,
            total: 0,
            done: 0,
            currentLabel: null,
            message: t('repositorySlice.no-repos-matched-any-category'),
            error: null,
          },
        });
        return;
      }

      // 8. 预计算最终 list 成员集合并过滤未变化仓库，避免对无变更仓库发起 node id 解析与写入
      const changedRepos: Array<{ key: string; finalListIds: string[] }> = [];
      for (const [key, targetIds] of reposToUpdate) {
        const currentIds = repoCurrentListIds.get(key) || new Set<string>();
        // 与未选分类共享的 list 即使同时被选中分类托管，其成员关系也按"未选"保留
        const preservedIds = [...currentIds].filter(
          (id) => !managedListIds.has(id) || unselectedListIds.has(id),
        );
        const finalListIds = [...new Set([...preservedIds, ...targetIds])];
        if (
          finalListIds.length === currentIds.size &&
          finalListIds.every((id) => currentIds.has(id))
        ) {
          continue;
        }
        changedRepos.push({ key, finalListIds });
      }

      if (changedRepos.length === 0) {
        set({
          listsPush: {
            isRunning: false,
            total: 0,
            done: 0,
            currentLabel: null,
            message: t('repositorySlice.pushed-v1-lists-updated-updatedcount-repos', {
              v1: listIdByCategoryId.size,
              updatedCount: 0,
            }),
            error: null,
          },
          categoryListIdMap: nextCategoryListIdMap,
        });
        return;
      }

      // 9. 仅为变更仓库解析 node id
      const ownerNamePairs = changedRepos.map(({ key }) => {
        const original = lowerToOriginal.get(key) || key;
        const idx = original.indexOf('/');
        return { owner: original.slice(0, idx), name: original.slice(idx + 1) };
      });
      const nodeIdMap = await api.resolveRepositoryNodeIds(ownerNamePairs);

      // 10. 受控并发覆盖写入（保留非托管 list 成员），按完成顺序单调更新进度
      let updatedCount = 0;
      let done = 0;
      let failed = false;
      const total = changedRepos.length;
      set({
        listsPush: {
          isRunning: true,
          total,
          done: 0,
          currentLabel: null,
          message: null,
          error: null,
        },
      });
      try {
        await mapPool(
          changedRepos,
          async ({ key, finalListIds }) => {
            const itemId = nodeIdMap.get(key);
            if (itemId) {
              try {
                await api.updateUserListsForItem(itemId, finalListIds);
                updatedCount++;
              } catch (err) {
                // 立即标记失败，阻止其余在途任务完成时覆盖后续的错误状态
                failed = true;
                throw err;
              }
            }
            done++;
            if (!failed) {
              set({
                listsPush: {
                  isRunning: true,
                  total,
                  done,
                  currentLabel: key,
                  message: null,
                  error: null,
                },
              });
            }
          },
          LIST_MUTATIONS_CONCURRENCY,
        );
      } catch (err) {
        failed = true;
        throw err;
      }

      set({
        listsPush: {
          isRunning: false,
          total,
          done,
          currentLabel: null,
          message: t('repositorySlice.pushed-v1-lists-updated-updatedcount-repos', {
            v1: listIdByCategoryId.size,
            updatedCount: updatedCount,
          }),
          error: null,
        },
        categoryListIdMap: nextCategoryListIdMap,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('Push categories to lists failed:', error);
      set({
        listsPush: {
          isRunning: false,
          total: 0,
          done: 0,
          currentLabel: null,
          message: null,
          error: t('repositorySlice.push-failed-detail', { message }),
        },
      });
    }
  },
  deleteRepository: (repoId) =>
    set((state) => {
      const nextReleaseSubscriptions = new Set(state.releaseSubscriptions);
      nextReleaseSubscriptions.delete(repoId);

      const filteredReleases = state.releases.filter((release) => release.repository.id !== repoId);
      const remainingReleaseIds = new Set(filteredReleases.map((release) => release.id));
      const nextReadReleases = new Set(
        Array.from(state.readReleases).filter((releaseId) => remainingReleaseIds.has(releaseId)),
      );

      return {
        repositories: state.repositories.filter((r) => r.id !== repoId),
        searchResults: state.searchResults.filter((r) => r.id !== repoId),
        similarView: state.similarView
          ? {
              ...state.similarView,
              similarResults: state.similarView.similarResults.filter((r) => r.id !== repoId),
            }
          : state.similarView,
        releases: filteredReleases,
        releaseSubscriptions: nextReleaseSubscriptions,
        readReleases: nextReadReleases,
      };
    }),
  deleteRepositories: (repoIds) =>
    set((state) => {
      if (repoIds.length === 0) return state;
      const idSet = new Set(repoIds);

      const nextRepositories = state.repositories.filter((r) => !idSet.has(r.id));
      const reposChanged = nextRepositories.length !== state.repositories.length;
      const resolvedRepositories = reposChanged ? nextRepositories : state.repositories;

      const nextSearchResults =
        state.searchResults === state.repositories
          ? resolvedRepositories
          : (() => {
              const filtered = state.searchResults.filter((r) => !idSet.has(r.id));
              return filtered.length !== state.searchResults.length
                ? filtered
                : state.searchResults;
            })();
      const searchChanged = nextSearchResults !== state.searchResults;

      let similarChanged = false;
      let nextSimilarView = state.similarView;
      if (state.similarView) {
        const filteredSimilar = state.similarView.similarResults.filter((r) => !idSet.has(r.id));
        if (filteredSimilar.length !== state.similarView.similarResults.length) {
          similarChanged = true;
          nextSimilarView = { ...state.similarView, similarResults: filteredSimilar };
        }
      }

      const filteredReleases = state.releases.filter(
        (release) => !idSet.has(release.repository.id),
      );
      const releasesChanged = filteredReleases.length !== state.releases.length;
      const resolvedReleases = releasesChanged ? filteredReleases : state.releases;

      let nextReadReleases = state.readReleases;
      let readReleasesChanged = false;
      if (releasesChanged) {
        const remainingReleaseIds = new Set(resolvedReleases.map((release) => release.id));
        const prunedReadReleases = new Set(
          Array.from(state.readReleases).filter((releaseId) => remainingReleaseIds.has(releaseId)),
        );
        if (prunedReadReleases.size !== state.readReleases.size) {
          nextReadReleases = prunedReadReleases;
          readReleasesChanged = true;
        }
      }

      let nextReleaseSubscriptions = state.releaseSubscriptions;
      let subscriptionsChanged = false;
      for (const repoId of idSet) {
        if (state.releaseSubscriptions.has(repoId)) {
          if (!subscriptionsChanged) {
            nextReleaseSubscriptions = new Set(state.releaseSubscriptions);
            subscriptionsChanged = true;
          }
          nextReleaseSubscriptions.delete(repoId);
        }
      }

      if (
        !reposChanged &&
        !searchChanged &&
        !similarChanged &&
        !releasesChanged &&
        !readReleasesChanged &&
        !subscriptionsChanged
      ) {
        return state;
      }

      return {
        repositories: resolvedRepositories,
        searchResults: nextSearchResults,
        similarView: nextSimilarView,
        releases: resolvedReleases,
        releaseSubscriptions: nextReleaseSubscriptions,
        readReleases: nextReadReleases,
      };
    }),
  setAnalyzingRepository: (repoId, isAnalyzing) =>
    set((state) => {
      const alreadyAnalyzing = state.analyzingRepositoryIds.has(repoId);
      if (alreadyAnalyzing === isAnalyzing) {
        return state;
      }

      const nextAnalyzingIds = new Set(state.analyzingRepositoryIds);
      if (isAnalyzing) {
        nextAnalyzingIds.add(repoId);
      } else {
        nextAnalyzingIds.delete(repoId);
      }
      return { analyzingRepositoryIds: nextAnalyzingIds };
    }),

  // Similar repositories view actions
  /**
   * 立即进入"查找相似仓库"加载态：展示横幅与骨架屏，并快照进入前的
   * searchResults/searchFilters（链式查找或重试时保留首次快照）。
   */
  startSimilarView: (anchor, requestId) =>
    set((state) => ({
      similarView: {
        active: true,
        status: 'loading',
        requestId,
        anchorRepo: anchor,
        anchorRepoFullName: anchor.full_name,
        anchorRepoName: anchor.name,
        similarResults: [],
        error: null,
        originalSearchResults: state.similarView?.originalSearchResults ?? state.searchResults,
        originalSearchFilters: state.similarView?.originalSearchFilters ?? state.searchFilters,
      },
      searchFilters: {
        ...initialSearchFilters,
        sortBy: state.searchFilters.sortBy,
        sortOrder: state.searchFilters.sortOrder,
      },
    })),
  /**
   * 进入"查找相似仓库"就绪态：保存当前相似结果、锚点仓库，并快照进入前的
   * searchResults/searchFilters 用于重置恢复（链式查找时保留首次快照）。
   * 若携带 requestId，则在视图已关闭或被新请求覆盖时安全忽略过期结果。
   */
  enterSimilarView: (repos, anchor, requestId) =>
    set((state) => {
      if (
        requestId !== undefined &&
        (!state.similarView?.active ||
          (state.similarView.requestId !== undefined && state.similarView.requestId !== requestId))
      ) {
        return state;
      }
      return {
        similarView: {
          active: true,
          status: 'ready',
          requestId: requestId ?? state.similarView?.requestId,
          anchorRepo: anchor,
          anchorRepoFullName: anchor.full_name,
          anchorRepoName: anchor.name,
          similarResults: repos,
          error: null,
          // 链式查找时保留首次进入的快照，避免覆盖重置目标
          originalSearchResults: state.similarView?.originalSearchResults ?? state.searchResults,
          originalSearchFilters: state.similarView?.originalSearchFilters ?? state.searchFilters,
        },
        // 进入相似视图时清空搜索条件，但保留用户选择的排序。
        searchFilters: {
          ...initialSearchFilters,
          sortBy: state.searchFilters.sortBy,
          sortOrder: state.searchFilters.sortOrder,
        },
      };
    }),
  /**
   * 将当前"查找相似仓库"视图切换为失败态并记录错误信息，供用户重试或重置；
   * 若携带 requestId 且视图已关闭或被新请求覆盖，则安全忽略。
   */
  failSimilarView: (error, requestId) =>
    set((state) => {
      if (!state.similarView?.active) return state;
      if (
        requestId !== undefined &&
        state.similarView.requestId !== undefined &&
        state.similarView.requestId !== requestId
      ) {
        return state;
      }
      return {
        similarView: {
          ...state.similarView,
          status: 'error',
          similarResults: [],
          error,
        },
      };
    }),
  /**
   * 重置相似视图：恢复进入前的搜索结果与条件（回到"查找相似之前"的状态）。
   */
  resetSimilarView: () =>
    set((state) => ({
      // 重置恢复进入前的搜索结果与条件（回到"查找相似之前"的状态）
      searchResults: state.similarView?.originalSearchResults ?? state.repositories,
      searchFilters: state.similarView?.originalSearchFilters ?? { ...initialSearchFilters },
      similarView: null,
    })),
  /**
   * 退出相似视图（不恢复进入前的搜索状态）：用于用户发起新搜索或切换分类时，
   * 避免把旧快照覆盖到新的搜索/分类结果上。
   */
  exitSimilarView: () => set({ similarView: null }),
  /**
   * 恢复下钻前捕获的相似视图快照（星标总览下钻后一键撤销）：
   * 按当前仓库列表刷新对象并剔除已删除的仓库，避免复活陈旧数据。
   */
  restoreSimilarView: (view) =>
    set((state) => {
      if (!view) return { similarView: null };
      const repoById = new Map(state.repositories.map((repo) => [repo.id, repo]));
      const reconcile = (repos: Repository[]) =>
        repos
          .map((repo) => repoById.get(repo.id))
          .filter((repo): repo is Repository => Boolean(repo));
      return {
        similarView: {
          ...view,
          anchorRepo: view.anchorRepo
            ? (repoById.get(view.anchorRepo.id) ?? view.anchorRepo)
            : undefined,
          similarResults: reconcile(view.similarResults),
          originalSearchResults: reconcile(view.originalSearchResults),
        },
      };
    }),

  // Search actions
  setSearchFilters: (filters) =>
    set((state) => {
      const newFilters = { ...state.searchFilters, ...filters };

      // 处理互斥筛选器：isAnalyzed 和 analysisFailed 不能同时设置
      if (filters.isAnalyzed !== undefined && filters.isAnalyzed !== null) {
        // 如果设置了 isAnalyzed，清除 analysisFailed
        newFilters.analysisFailed = undefined;
      }
      if (filters.analysisFailed !== undefined && filters.analysisFailed !== null) {
        // 如果设置了 analysisFailed，清除 isAnalyzed
        newFilters.isAnalyzed = undefined;
      }

      return { searchFilters: newFilters };
    }),
  replaceSearchFilters: (filters) =>
    set(() => {
      const nextFilters = cloneSearchFilters(filters);
      if (nextFilters.isAnalyzed !== undefined && nextFilters.analysisFailed !== undefined) {
        nextFilters.analysisFailed = undefined;
      }
      return { searchFilters: nextFilters };
    }),
  applySmartView: (view, resolvedCategoryId) =>
    set(() => {
      const nextFilters = cloneSearchFilters(view.filters);
      if (nextFilters.isAnalyzed !== undefined && nextFilters.analysisFailed !== undefined) {
        nextFilters.analysisFailed = undefined;
      }
      return {
        searchFilters: nextFilters,
        selectedCategory: resolvedCategoryId || view.categoryId || 'all',
        activeSmartViewId: view.id,
      };
    }),
  setSearchResults: (searchResults) => set({ searchResults }),
  setSearchMatchReasons: (searchMatchReasons) => set({ searchMatchReasons }),
  setShowSearchMatchReasons: (showSearchMatchReasons) => set({ showSearchMatchReasons }),
  resetSearchFiltersAndSmartView: () =>
    set((state) => ({
      searchFilters: cloneSearchFilters(initialSearchFilters),
      activeSmartViewId: null,
      searchResults: state.repositories,
    })),

  // Batch AI review & undo actions (runtime-only, max 3 undo batches)
  setAiBatchDrafts: (aiBatchDrafts) => set({ aiBatchDrafts }),
  setAiBatchReviewOpen: (aiBatchReviewOpen) => set({ aiBatchReviewOpen }),
  updateAiBatchDraft: (repoId, updates) =>
    set((state) => ({
      aiBatchDrafts: state.aiBatchDrafts.map((item) =>
        item.repoId === repoId
          ? {
              ...item,
              ...updates,
              categoryChanged:
                'selectedCategory' in updates
                  ? !item.categoryLocked &&
                    (updates.selectedCategory ?? '') !== (item.oldCategory ?? '')
                  : item.categoryChanged,
            }
          : item,
      ),
    })),
  toggleAllAiBatchDrafts: (repoIds, selected) =>
    set((state) => {
      const idSet = new Set(repoIds);
      return {
        aiBatchDrafts: state.aiBatchDrafts.map((item) =>
          idSet.has(item.repoId) && !item.failed ? { ...item, selected } : item,
        ),
      };
    }),
  commitAiBatchReview: (patches, snapshot) =>
    set((state) => {
      if (patches.length === 0) {
        return state.aiBatchDrafts.length === 0 ? { aiBatchReviewOpen: false } : {};
      }
      const patchMap = new Map(patches.map((entry) => [entry.id, entry.patch]));
      const applyPatchWithChangeFlag = (
        list: Repository[],
      ): { list: Repository[]; changed: boolean } => {
        let changed = false;
        const next = list.map((repo) => {
          const patch = patchMap.get(repo.id);
          if (!patch) return repo;
          changed = true;
          return { ...repo, ...patch };
        });
        return { list: changed ? next : list, changed };
      };

      const nextRepos = applyPatchWithChangeFlag(state.repositories).list;
      const nextSearchResults = applyPatchWithChangeFlag(state.searchResults).list;
      const nextSimilar = state.similarView
        ? applyPatchWithChangeFlag(state.similarView.similarResults)
        : null;

      const remainingDrafts = state.aiBatchDrafts.filter((draft) => !patchMap.has(draft.repoId));
      const nextUndoHistory = [snapshot, ...state.aiBatchUndoHistory].slice(0, 3);
      return {
        repositories: nextRepos,
        searchResults: nextSearchResults,
        similarView:
          state.similarView && nextSimilar?.changed
            ? { ...state.similarView, similarResults: nextSimilar.list }
            : state.similarView,
        aiBatchDrafts: remainingDrafts,
        aiBatchReviewOpen: remainingDrafts.length > 0 ? state.aiBatchReviewOpen : false,
        aiBatchUndoHistory: nextUndoHistory,
      };
    }),
  undoLastAiBatchReview: () => {
    const current = get();
    const latest = current.aiBatchUndoHistory[0];
    if (!latest) return null;

    const beforeMap = new Map(latest.entries.map((entry) => [entry.repoId, entry.before]));
    const restoreListWithChangeFlag = (
      list: Repository[],
    ): { list: Repository[]; changed: boolean } => {
      let changed = false;
      const next = list.map((repo) => {
        const before = beforeMap.get(repo.id);
        if (!before) return repo;
        changed = true;
        return {
          ...repo,
          ai_summary: before.ai_summary,
          ai_tags: before.ai_tags,
          ai_platforms: before.ai_platforms,
          custom_category: before.custom_category,
          category_locked: before.category_locked,
          analyzed_at: before.analyzed_at,
          analysis_failed: before.analysis_failed,
          analysis_error: before.analysis_error,
        };
      });
      return { list: changed ? next : list, changed };
    };

    set((state) => {
      const nextSimilar = state.similarView
        ? restoreListWithChangeFlag(state.similarView.similarResults)
        : null;
      return {
        repositories: restoreListWithChangeFlag(state.repositories).list,
        searchResults: restoreListWithChangeFlag(state.searchResults).list,
        similarView:
          state.similarView && nextSimilar?.changed
            ? { ...state.similarView, similarResults: nextSimilar.list }
            : state.similarView,
        aiBatchUndoHistory: state.aiBatchUndoHistory.slice(1),
      };
    });
    return latest;
  },
});
