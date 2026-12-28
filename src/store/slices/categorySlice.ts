import type { AppStoreSlice } from '../types';
import { defaultCategories } from '../schema';
import { getCategoryNameVariants } from '../helpers/categoryHelpers';
import { categoryName } from '../../constants/categoryI18n';

export const createCategorySlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'addCustomCategory'
    | 'updateCustomCategory'
    | 'updateDefaultCategory'
    | 'resetDefaultCategory'
    | 'resetDefaultCategoryNameIcon'
    | 'resetDefaultCategoryKeywords'
    | 'deleteCustomCategory'
    | 'hideDefaultCategory'
    | 'showDefaultCategory'
    | 'setCategoryOrder'
    | 'setCategoryMatchMode'
    | 'addSmartView'
    | 'updateSmartView'
    | 'deleteSmartView'
    | 'reorderSmartViews'
    | 'setActiveSmartViewId'
    | 'addLocalAutoRule'
    | 'updateLocalAutoRule'
    | 'deleteLocalAutoRule'
    | 'duplicateLocalAutoRule'
    | 'reorderLocalAutoRules'
    | 'setLocalRuleSettings'
    | 'applyLocalRuleBatch'
    | 'undoLastLocalRuleBatch'
    | 'addAssetFilter'
    | 'updateAssetFilter'
    | 'deleteAssetFilter'
  >
> = (set, get) => ({
  // Category actions
  addCustomCategory: (category) =>
    set((state) => ({
      customCategories: [...state.customCategories, { ...category, isCustom: true }],
    })),
  updateCustomCategory: (id, updates) =>
    set((state) => {
      const targetCategory = state.customCategories.find((category) => category.id === id);
      const nextCategories = state.customCategories.map((category) =>
        category.id === id ? { ...category, ...updates } : category,
      );

      if (!targetCategory || !updates.name || updates.name === targetCategory.name) {
        return { customCategories: nextCategories };
      }

      const nextRepositories = state.repositories.map((repo) =>
        repo.custom_category === targetCategory.name
          ? { ...repo, custom_category: updates.name, last_edited: new Date().toISOString() }
          : repo,
      );

      return {
        customCategories: nextCategories,
        repositories: nextRepositories,
        searchResults: state.searchResults.map((repo) =>
          repo.custom_category === targetCategory.name
            ? { ...repo, custom_category: updates.name, last_edited: new Date().toISOString() }
            : repo,
        ),
      };
    }),
  updateDefaultCategory: (id, updates) =>
    set((state) => {
      const defaultCat = defaultCategories.find((c) => c.id === id);
      if (!defaultCat) return {};

      const originalName = defaultCat.name;
      const displayedName = categoryName(id, state.language);
      const originalIcon = defaultCat.icon;
      const originalKeywords = defaultCat.keywords || [];
      const currentOverride = state.defaultCategoryOverrides[id];
      const currentName = currentOverride?.name || originalName;
      const newName = updates.name;

      const filteredUpdates: { name?: string; icon?: string; keywords?: string[] } = {};

      if (
        updates.name !== undefined &&
        updates.name !== '' &&
        updates.name !== originalName &&
        updates.name !== displayedName
      ) {
        filteredUpdates.name = updates.name;
      }
      if (updates.icon !== undefined && updates.icon !== originalIcon) {
        filteredUpdates.icon = updates.icon;
      }
      if (updates.keywords !== undefined) {
        const sortedOriginal = [...originalKeywords].sort().join(',');
        const sortedNew = [...updates.keywords].sort().join(',');
        if (sortedNew !== sortedOriginal) {
          filteredUpdates.keywords = updates.keywords;
        }
      }

      const existingOverride = state.defaultCategoryOverrides[id] || {};
      const mergedOverride = { ...existingOverride, ...filteredUpdates };

      for (const key of ['name', 'icon', 'keywords'] as const) {
        if (key in mergedOverride) {
          if (key === 'keywords') {
            const sortedOriginal = [...originalKeywords].sort().join(',');
            const sortedMerged = [...(mergedOverride.keywords || [])].sort().join(',');
            if (sortedMerged === sortedOriginal) {
              delete mergedOverride.keywords;
            }
          } else if (
            key === 'name' &&
            (mergedOverride.name === originalName ||
              mergedOverride.name === displayedName ||
              mergedOverride.name === '')
          ) {
            delete mergedOverride.name;
          } else if (key === 'icon' && mergedOverride.icon === originalIcon) {
            delete mergedOverride.icon;
          }
        }
      }

      const nextOverrides = { ...state.defaultCategoryOverrides };
      if (Object.keys(mergedOverride).length === 0) {
        delete nextOverrides[id];
      } else {
        nextOverrides[id] = mergedOverride;
      }

      const currentDisplayedName = currentOverride?.name ?? displayedName;
      if (!newName || newName === currentName || newName === currentDisplayedName) {
        return { defaultCategoryOverrides: nextOverrides };
      }

      const currentNameVariants = getCategoryNameVariants(originalName, currentName);
      // Avoid self-rewrite when newName already matches the displayed default name.

      const nextRepositories = state.repositories.map((repo) =>
        currentNameVariants.includes(repo.custom_category || '')
          ? { ...repo, custom_category: newName, last_edited: new Date().toISOString() }
          : repo,
      );

      return {
        defaultCategoryOverrides: nextOverrides,
        repositories: nextRepositories,
        searchResults: state.searchResults.map((repo) =>
          currentNameVariants.includes(repo.custom_category || '')
            ? { ...repo, custom_category: newName, last_edited: new Date().toISOString() }
            : repo,
        ),
      };
    }),
  resetDefaultCategory: (id) =>
    set((state) => {
      const defaultCat = defaultCategories.find((c) => c.id === id);
      if (!defaultCat) return {};

      const override = state.defaultCategoryOverrides[id];
      if (!override) return {};

      const overriddenName = override.name;
      const originalName = defaultCat.name;

      const nextOverrides = { ...state.defaultCategoryOverrides };
      delete nextOverrides[id];

      if (!overriddenName || overriddenName === originalName) {
        return { defaultCategoryOverrides: nextOverrides };
      }

      const overriddenNameVariants = getCategoryNameVariants(originalName, overriddenName);

      const nextRepositories = state.repositories.map((repo) =>
        overriddenNameVariants.includes(repo.custom_category || '')
          ? { ...repo, custom_category: originalName, last_edited: new Date().toISOString() }
          : repo,
      );

      return {
        defaultCategoryOverrides: nextOverrides,
        repositories: nextRepositories,
        searchResults: state.searchResults.map((repo) =>
          overriddenNameVariants.includes(repo.custom_category || '')
            ? { ...repo, custom_category: originalName, last_edited: new Date().toISOString() }
            : repo,
        ),
      };
    }),
  resetDefaultCategoryNameIcon: (id) =>
    set((state) => {
      const defaultCat = defaultCategories.find((c) => c.id === id);
      if (!defaultCat) return {};

      const override = state.defaultCategoryOverrides[id];
      if (!override) return {};

      const overriddenName = override.name;
      const originalName = defaultCat.name;

      const nextOverride = { ...override };
      delete nextOverride.name;
      delete nextOverride.icon;

      const nextOverrides = { ...state.defaultCategoryOverrides };
      if (Object.keys(nextOverride).length === 0) {
        delete nextOverrides[id];
      } else {
        nextOverrides[id] = nextOverride;
      }

      if (!overriddenName || overriddenName === originalName) {
        return { defaultCategoryOverrides: nextOverrides };
      }

      const overriddenNameVariants = getCategoryNameVariants(originalName, overriddenName);

      const nextRepositories = state.repositories.map((repo) =>
        overriddenNameVariants.includes(repo.custom_category || '')
          ? { ...repo, custom_category: originalName, last_edited: new Date().toISOString() }
          : repo,
      );

      return {
        defaultCategoryOverrides: nextOverrides,
        repositories: nextRepositories,
        searchResults: state.searchResults.map((repo) =>
          overriddenNameVariants.includes(repo.custom_category || '')
            ? { ...repo, custom_category: originalName, last_edited: new Date().toISOString() }
            : repo,
        ),
      };
    }),
  resetDefaultCategoryKeywords: (id) =>
    set((state) => {
      const override = state.defaultCategoryOverrides[id];
      if (!override) return {};

      const nextOverride = { ...override };
      delete nextOverride.keywords;

      const nextOverrides = { ...state.defaultCategoryOverrides };
      if (Object.keys(nextOverride).length === 0) {
        delete nextOverrides[id];
      } else {
        nextOverrides[id] = nextOverride;
      }

      return { defaultCategoryOverrides: nextOverrides };
    }),
  deleteCustomCategory: (id) =>
    set((state) => {
      const targetCategory = state.customCategories.find((category) => category.id === id);
      const nextSelectedCategory = state.selectedCategory === id ? 'all' : state.selectedCategory;

      if (!targetCategory) {
        return {
          customCategories: state.customCategories.filter((category) => category.id !== id),
          selectedCategory: nextSelectedCategory,
        };
      }

      const clearedRepositories = state.repositories.map((repo) =>
        repo.custom_category === targetCategory.name
          ? {
              ...repo,
              custom_category: undefined,
              category_locked: false,
              last_edited: new Date().toISOString(),
            }
          : repo,
      );

      return {
        customCategories: state.customCategories.filter((category) => category.id !== id),
        repositories: clearedRepositories,
        searchResults: state.searchResults.map((repo) =>
          repo.custom_category === targetCategory.name
            ? {
                ...repo,
                custom_category: undefined,
                category_locked: false,
                last_edited: new Date().toISOString(),
              }
            : repo,
        ),
        selectedCategory: nextSelectedCategory,
      };
    }),
  hideDefaultCategory: (id) =>
    set((state) => ({
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds.includes(id)
        ? state.hiddenDefaultCategoryIds
        : [...state.hiddenDefaultCategoryIds, id],
      selectedCategory: state.selectedCategory === id ? 'all' : state.selectedCategory,
    })),
  showDefaultCategory: (id) =>
    set((state) => ({
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds.filter(
        (categoryId) => categoryId !== id,
      ),
    })),
  setCategoryOrder: (order) => set({ categoryOrder: order }),
  setCategoryMatchMode: (mode) => set({ categoryMatchMode: mode }),

  // Smart View actions (immutable updates for core shard dirty detection)
  addSmartView: (view) =>
    set((state) => ({
      smartViews: [...state.smartViews, view],
      activeSmartViewId: view.id,
    })),
  updateSmartView: (id, updates) =>
    set((state) => ({
      smartViews: state.smartViews.map((view) =>
        view.id === id ? { ...view, ...updates, updatedAt: new Date().toISOString() } : view,
      ),
    })),
  deleteSmartView: (id) =>
    set((state) => ({
      smartViews: state.smartViews.filter((view) => view.id !== id),
      activeSmartViewId: state.activeSmartViewId === id ? null : state.activeSmartViewId,
    })),
  reorderSmartViews: (orderedIds) =>
    set((state) => {
      const byId = new Map(state.smartViews.map((view) => [view.id, view]));
      const reordered = orderedIds
        .map((id) => byId.get(id))
        .filter((v): v is NonNullable<typeof v> => Boolean(v));
      const seen = new Set(reordered.map((v) => v.id));
      for (const view of state.smartViews) {
        if (!seen.has(view.id)) reordered.push(view);
      }
      return { smartViews: reordered };
    }),
  setActiveSmartViewId: (activeSmartViewId) => set({ activeSmartViewId }),

  // Local Auto Rules actions (core shard, immutable updates)
  addLocalAutoRule: (rule) =>
    set((state) => ({
      localAutoRules: [...state.localAutoRules, rule],
    })),
  updateLocalAutoRule: (id, updates) =>
    set((state) => ({
      localAutoRules: state.localAutoRules.map((rule) =>
        rule.id === id ? { ...rule, ...updates, updatedAt: new Date().toISOString() } : rule,
      ),
    })),
  deleteLocalAutoRule: (id) =>
    set((state) => ({
      localAutoRules: state.localAutoRules.filter((rule) => rule.id !== id),
    })),
  duplicateLocalAutoRule: (id) =>
    set((state) => {
      const targetIndex = state.localAutoRules.findIndex((rule) => rule.id === id);
      if (targetIndex < 0) return {};
      const source = state.localAutoRules[targetIndex];
      const now = new Date().toISOString();
      const copy = {
        ...source,
        id: `local-rule-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: `${source.name} (Copy)`,
        conditions: source.conditions.map((cond, idx) => ({
          ...cond,
          id: `cond-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        })),
        actions: {
          ...source.actions,
          addTags: source.actions.addTags ? [...source.actions.addTags] : undefined,
        },
        createdAt: now,
        updatedAt: now,
      };
      const next = [...state.localAutoRules];
      next.splice(targetIndex + 1, 0, copy);
      return { localAutoRules: next };
    }),
  reorderLocalAutoRules: (orderedIds) =>
    set((state) => {
      const byId = new Map(state.localAutoRules.map((rule) => [rule.id, rule]));
      const reordered = orderedIds
        .map((id) => byId.get(id))
        .filter((r): r is NonNullable<typeof r> => Boolean(r));
      const seen = new Set(reordered.map((r) => r.id));
      for (const rule of state.localAutoRules) {
        if (!seen.has(rule.id)) reordered.push(rule);
      }
      return { localAutoRules: reordered };
    }),
  setLocalRuleSettings: (updates) =>
    set((state) => ({
      localRuleSettings: {
        ...state.localRuleSettings,
        ...updates,
      },
    })),
  applyLocalRuleBatch: (patches, subscribeRepoIds, snapshot) =>
    set((state) => {
      const patchMap = new Map(patches.map((entry) => [entry.id, entry.patch]));
      const applyList = (
        list: import('../../types').Repository[],
      ): { list: import('../../types').Repository[]; changed: boolean } => {
        if (patchMap.size === 0) return { list, changed: false };
        let changed = false;
        const next = list.map((repo) => {
          const patch = patchMap.get(repo.id);
          if (!patch) return repo;
          changed = true;
          return { ...repo, ...patch };
        });
        return { list: changed ? next : list, changed };
      };
      const nextRepos = applyList(state.repositories).list;
      const nextSearchResults = applyList(state.searchResults).list;
      const nextSimilar = state.similarView ? applyList(state.similarView.similarResults) : null;
      let nextSubscriptions = state.releaseSubscriptions;
      if (subscribeRepoIds.length > 0) {
        const subSet = new Set(state.releaseSubscriptions);
        for (const repoId of subscribeRepoIds) {
          subSet.add(repoId);
        }
        nextSubscriptions = subSet;
      }
      return {
        repositories: nextRepos,
        searchResults: nextSearchResults,
        similarView:
          state.similarView && nextSimilar?.changed
            ? { ...state.similarView, similarResults: nextSimilar.list }
            : state.similarView,
        releaseSubscriptions: nextSubscriptions,
        localRuleUndoSnapshot: snapshot,
      };
    }),
  undoLastLocalRuleBatch: () => {
    const current = get();
    const snapshot = current.localRuleUndoSnapshot;
    if (!snapshot) return null;
    const beforeMap = new Map(snapshot.entries.map((entry) => [entry.repoId, entry.before]));
    const restoreList = (
      list: import('../../types').Repository[],
    ): { list: import('../../types').Repository[]; changed: boolean } => {
      if (beforeMap.size === 0) return { list, changed: false };
      let changed = false;
      const next = list.map((repo) => {
        const before = beforeMap.get(repo.id);
        if (!before) return repo;
        changed = true;
        return {
          ...repo,
          custom_category: before.custom_category,
          custom_tags: before.custom_tags,
          category_locked: before.category_locked,
          last_edited: before.last_edited,
        };
      });
      return { list: changed ? next : list, changed };
    };
    const nextRepos = restoreList(current.repositories).list;
    const nextSearchResults = restoreList(current.searchResults).list;
    const nextSimilar = current.similarView
      ? restoreList(current.similarView.similarResults)
      : null;
    let nextSubscriptions = current.releaseSubscriptions;
    if (snapshot.addedReleaseSubscriptionIds.length > 0) {
      const subSet = new Set(current.releaseSubscriptions);
      for (const repoId of snapshot.addedReleaseSubscriptionIds) {
        subSet.delete(repoId);
      }
      nextSubscriptions = subSet;
    }
    set({
      repositories: nextRepos,
      searchResults: nextSearchResults,
      similarView:
        current.similarView && nextSimilar?.changed
          ? { ...current.similarView, similarResults: nextSimilar.list }
          : current.similarView,
      releaseSubscriptions: nextSubscriptions,
      localRuleUndoSnapshot: null,
    });
    return snapshot;
  },

  // Asset Filter actions
  addAssetFilter: (filter) =>
    set((state) => ({
      assetFilters: [...state.assetFilters, filter],
    })),
  updateAssetFilter: (id, updates) =>
    set((state) => ({
      assetFilters: state.assetFilters.map((filter) =>
        filter.id === id ? { ...filter, ...updates } : filter,
      ),
    })),
  deleteAssetFilter: (id) =>
    set((state) => ({
      assetFilters: state.assetFilters.filter((filter) => filter.id !== id),
    })),
});
