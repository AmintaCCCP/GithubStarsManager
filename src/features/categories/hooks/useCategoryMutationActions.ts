import { useCallback, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { useCategorySyncActions } from '../../repositories/hooks/useCategorySyncActions';
import type { Category } from '../../../types';

export const createCustomCategoryId = (): string => `custom-${Date.now()}`;

export const useCategoryMutationActions = () => {
  const {
    addCustomCategory,
    deleteCustomCategory,
    hideDefaultCategory,
    showDefaultCategory,
  } = useAppStore(useShallow((state) => ({
    addCustomCategory: state.addCustomCategory,
    deleteCustomCategory: state.deleteCustomCategory,
    hideDefaultCategory: state.hideDefaultCategory,
    showDefaultCategory: state.showDefaultCategory,
  })));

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

  const deleteCustomCategoryWithConfirm = useCallback(async (category: Category): Promise<boolean> => {
    const confirmed = await confirm(
      t('categorySidebar.delete-category-confirmation'),
      t('categorySidebar.delete-custom-category-v1-repositories-will-stay', { v1: category.name }),
      { type: 'danger', confirmText: t('categorySidebar.delete') },
    );

    if (!confirmed) return false;

    deleteCustomCategory(category.id);
    try {
      await syncCategories();
      return true;
    } catch {
      addCustomCategory?.(category);
      toast(t('categorySidebar.failed-to-delete-category-please-check-backend-c'), 'error');
      return false;
    }
  }, [addCustomCategory, confirm, deleteCustomCategory, syncCategories, t, toast]);

  const hideDefaultCategoryWithConfirm = useCallback(async (category: Category): Promise<boolean> => {
    const confirmed = await confirm(
      t('categorySidebar.hide-category-confirmation'),
      t('categorySidebar.hide-default-category-v1-this-will-not-delete-an', { v1: category.name }),
      { type: 'warning' },
    );

    if (!confirmed) return false;

    hideDefaultCategory(category.id);
    try {
      await syncCategories();
      return true;
    } catch {
      showDefaultCategory(category.id);
      toast(t('categorySidebar.failed-to-hide-category-please-check-backend-con'), 'error');
      return false;
    }
  }, [confirm, hideDefaultCategory, showDefaultCategory, syncCategories, t, toast]);

  const showDefaultCategoryWithSync = useCallback(async (categoryId: string): Promise<boolean> => {
    showDefaultCategory(categoryId);
    try {
      await syncCategories();
      return true;
    } catch {
      hideDefaultCategory(categoryId);
      toast(t('categorySidebar.sync-failed-reverted'), 'error');
      return false;
    }
  }, [hideDefaultCategory, showDefaultCategory, syncCategories, t, toast]);

  return {
    isSyncingCategories,
    hasCategorySyncFailure,
    syncCategories,
    deleteCustomCategoryWithConfirm,
    hideDefaultCategoryWithConfirm,
    showDefaultCategoryWithSync,
  };
};
