import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { useCategorySyncActions } from '../../repositories/hooks/useCategorySyncActions';
import type { Category } from '../../../types';

export const createCustomCategoryId = (): string => `custom-${Date.now()}`;

export const useCategoryMutationActions = () => {
  const { deleteCustomCategory, hideDefaultCategory, showDefaultCategory } = useAppStore(
    useShallow((state) => ({
      deleteCustomCategory: state.deleteCustomCategory,
      hideDefaultCategory: state.hideDefaultCategory,
      showDefaultCategory: state.showDefaultCategory,
    })),
  );

  const { toast, confirm } = useDialog();
  const { forceSyncToBackend } = useCategorySyncActions();
  const t = useT('app');

  const [isSyncingCategories, setIsSyncingCategories] = useState(false);
  const [hasCategorySyncFailure, setHasCategorySyncFailure] = useState(false);

  const syncCategories = useCallback(async () => {
    setIsSyncingCategories(true);
    try {
      await forceSyncToBackend({ reportFailures: true });
      setHasCategorySyncFailure(false);
    } catch (error) {
      setHasCategorySyncFailure(true);
      throw error;
    } finally {
      setIsSyncingCategories(false);
    }
  }, [forceSyncToBackend]);

  const deleteCustomCategoryWithConfirm = useCallback(
    async (category: Category): Promise<boolean> => {
      const confirmed = await confirm(
        t('categorySidebar.delete-category-confirmation'),
        t('categorySidebar.delete-custom-category-v1-repositories-will-stay', {
          v1: category.name,
        }),
        { type: 'danger', confirmText: t('categorySidebar.delete') },
      );

      if (!confirmed) return false;

      const prevState = useAppStore.getState();
      const prevCustomCategoryIndex = prevState.customCategories.findIndex(
        (item) => item.id === category.id,
      );
      const prevCustomCategory =
        prevCustomCategoryIndex >= 0
          ? prevState.customCategories[prevCustomCategoryIndex]
          : category;
      const prevRepoById = new Map(
        prevState.repositories
          .filter((repo) => repo.custom_category === prevCustomCategory.name)
          .map((repo) => [repo.id, repo]),
      );
      const prevSearchResultById = new Map(
        prevState.searchResults
          .filter((repo) => repo.custom_category === prevCustomCategory.name)
          .map((repo) => [repo.id, repo]),
      );
      const prevSelectedCategory = prevState.selectedCategory;
      const prevSmartViews = prevState.smartViews ?? [];
      const affectedSmartViewCount = prevSmartViews.filter(
        (view) => view.categoryId === category.id,
      ).length;

      deleteCustomCategory(category.id);
      try {
        await syncCategories();
        if (affectedSmartViewCount > 0) {
          toast(
            t('repositories:smartViews.category-fallback-toast', {
              count: affectedSmartViewCount,
            }),
            'info',
          );
        }
        return true;
      } catch {
        useAppStore.setState((state) => {
          const insertIndex =
            prevCustomCategoryIndex >= 0
              ? Math.min(prevCustomCategoryIndex, state.customCategories.length)
              : state.customCategories.length;
          const nextCustomCategories = state.customCategories.some(
            (item) => item.id === prevCustomCategory.id,
          )
            ? state.customCategories
            : [
                ...state.customCategories.slice(0, insertIndex),
                prevCustomCategory,
                ...state.customCategories.slice(insertIndex),
              ];

          const restoreRepo = <
            T extends {
              id: number;
              custom_category?: string;
              category_locked?: boolean;
              last_edited?: string;
            },
          >(
            repo: T,
            prevMap: Map<number, T>,
          ): T => {
            const snapshot = prevMap.get(repo.id);
            if (!snapshot || repo.custom_category !== undefined) {
              return repo;
            }
            return {
              ...repo,
              custom_category: snapshot.custom_category,
              category_locked: snapshot.category_locked,
              last_edited: snapshot.last_edited,
            };
          };

          return {
            customCategories: nextCustomCategories,
            repositories:
              prevRepoById.size > 0
                ? state.repositories.map((repo) => restoreRepo(repo, prevRepoById))
                : state.repositories,
            searchResults:
              prevSearchResultById.size > 0
                ? state.searchResults.map((repo) => restoreRepo(repo, prevSearchResultById))
                : state.searchResults,
            selectedCategory:
              prevSelectedCategory === category.id && state.selectedCategory === 'all'
                ? prevSelectedCategory
                : state.selectedCategory,
            ...(affectedSmartViewCount > 0 ? { smartViews: prevSmartViews } : {}),
          };
        });
        toast(t('categorySidebar.failed-to-delete-category-please-check-backend-c'), 'error');
        return false;
      }
    },
    [confirm, deleteCustomCategory, syncCategories, t, toast],
  );

  const hideDefaultCategoryWithConfirm = useCallback(
    async (category: Category): Promise<boolean> => {
      const confirmed = await confirm(
        t('categorySidebar.hide-category-confirmation'),
        t('categorySidebar.hide-default-category-v1-this-will-not-delete-an', {
          v1: category.name,
        }),
        { type: 'warning' },
      );

      if (!confirmed) return false;

      const prevState = useAppStore.getState();
      const wasHidden = prevState.hiddenDefaultCategoryIds.includes(category.id);
      const prevSelectedCategory = prevState.selectedCategory;
      const prevSmartViews = prevState.smartViews ?? [];
      const affectedSmartViewCount = prevSmartViews.filter(
        (view) => view.categoryId === category.id,
      ).length;

      hideDefaultCategory(category.id);
      try {
        await syncCategories();
        if (affectedSmartViewCount > 0) {
          toast(
            t('repositories:smartViews.category-fallback-toast', {
              count: affectedSmartViewCount,
            }),
            'info',
          );
        }
        return true;
      } catch {
        useAppStore.setState((state) => ({
          hiddenDefaultCategoryIds: wasHidden
            ? state.hiddenDefaultCategoryIds
            : state.hiddenDefaultCategoryIds.filter((id) => id !== category.id),
          selectedCategory:
            prevSelectedCategory === category.id && state.selectedCategory === 'all'
              ? prevSelectedCategory
              : state.selectedCategory,
          ...(affectedSmartViewCount > 0 ? { smartViews: prevSmartViews } : {}),
        }));
        toast(t('categorySidebar.failed-to-hide-category-please-check-backend-con'), 'error');
        return false;
      }
    },
    [confirm, hideDefaultCategory, syncCategories, t, toast],
  );

  const showDefaultCategoryWithSync = useCallback(
    async (categoryId: string): Promise<boolean> => {
      showDefaultCategory(categoryId);
      try {
        await syncCategories();
        return true;
      } catch {
        hideDefaultCategory(categoryId);
        toast(t('categorySidebar.sync-failed-reverted'), 'error');
        return false;
      }
    },
    [hideDefaultCategory, showDefaultCategory, syncCategories, t, toast],
  );

  return {
    isSyncingCategories,
    hasCategorySyncFailure,
    syncCategories,
    deleteCustomCategoryWithConfirm,
    hideDefaultCategoryWithConfirm,
    showDefaultCategoryWithSync,
  };
};
