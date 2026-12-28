import { TranslateFn } from '../../i18n/useT';
import { Button } from '../ui/button';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import React, { useState, useMemo, useRef, useCallback } from 'react';
import {
  Plus,
  Trash2,
  PenLine,
  Eye,
  EyeOff,
  GripVertical,
  ArrowUp,
  ArrowDown,
  ArrowUpToLine,
  ArrowDownToLine,
  ArrowUpRight,
  ArrowDownAZ,
} from 'lucide-react';
import {
  useAppStore,
  getAllCategories,
  getOrderedCategories,
  sortCategoriesByName,
} from '../../store/useAppStore';
import { useDialog } from '../../hooks/useDialog';
import { useCategoryMutationActions } from '../../features/categories/hooks/useCategoryMutationActions';
import { navigateToSettingsTab } from '../../utils/settingsNavigation';
import { CategoryEditModal } from '../CategoryEditModal';
import { CategoryGlyph } from '../CategoryGlyph';
import { LocalRulesSection } from '../../features/repositories/components/LocalRulesSection';
import { Badge } from '../ui/badge';
import { cn } from '../../lib/utils';
import type { Category } from '../../types';
import {
  SettingsCard,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsSection,
} from './SettingsPrimitives';

interface CategoryPanelProps {
  t: TranslateFn;
}

export const CategoryPanel: React.FC<CategoryPanelProps> = ({ t }) => {
  const customCategories = useAppStore((state) => state.customCategories);
  const hiddenDefaultCategoryIds = useAppStore((state) => state.hiddenDefaultCategoryIds);
  const defaultCategoryOverrides = useAppStore((state) => state.defaultCategoryOverrides);
  const categoryOrder = useAppStore((state) => state.categoryOrder);
  const categoryMatchMode = useAppStore((state) => state.categoryMatchMode);
  const language = useAppStore((state) => state.language);
  const setCategoryOrder = useAppStore((state) => state.setCategoryOrder);
  const setCategoryMatchMode = useAppStore((state) => state.setCategoryMatchMode);

  const { confirm } = useDialog();
  const {
    deleteCustomCategoryWithConfirm,
    hideDefaultCategoryWithConfirm,
    showDefaultCategoryWithSync,
  } = useCategoryMutationActions();

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);
  const [isReordering, setIsReordering] = useState(false);

  // Drag-and-drop reorder state
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dragItemIndex = useRef<number | null>(null);

  const allDefaultCategories = getAllCategories([], language, [], defaultCategoryOverrides);
  const hiddenDefaultCategories = allDefaultCategories.filter((category) =>
    hiddenDefaultCategoryIds.includes(category.id),
  );

  const isDefaultCategoryModified = (categoryId: string): boolean => {
    return categoryId in defaultCategoryOverrides;
  };

  const allVisibleCategories = useMemo(
    () =>
      getOrderedCategories(
        customCategories,
        categoryOrder,
        language,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
      ),
    [customCategories, categoryOrder, language, hiddenDefaultCategoryIds, defaultCategoryOverrides],
  );

  const handleOpenAddModal = () => {
    setIsCreatingCategory(true);
    setEditingCategory(null);
    setEditModalOpen(true);
  };

  const handleOpenEditModal = (category: Category) => {
    setIsCreatingCategory(false);
    setEditingCategory(category);
    setEditModalOpen(true);
  };

  const handleCloseModal = () => {
    setEditModalOpen(false);
    setEditingCategory(null);
    setIsCreatingCategory(false);
  };

  const handleMoveCategory = (index: number, direction: 'up' | 'down') => {
    const newIndex = direction === 'up' ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= allVisibleCategories.length) return;

    const visibleIds = allVisibleCategories.map((c) => c.id);
    const [movedId] = visibleIds.splice(index, 1);
    visibleIds.splice(newIndex, 0, movedId);
    const hiddenIds = categoryOrder.filter((id) => !visibleIds.includes(id));
    setCategoryOrder([...visibleIds, ...hiddenIds]);
  };

  const handleMoveToTop = (index: number) => {
    if (index === 0) return;
    const visibleIds = allVisibleCategories.map((c) => c.id);
    const [movedId] = visibleIds.splice(index, 1);
    visibleIds.unshift(movedId);
    const hiddenIds = categoryOrder.filter((id) => !visibleIds.includes(id));
    setCategoryOrder([...visibleIds, ...hiddenIds]);
  };

  const handleMoveToBottom = (index: number) => {
    if (index === allVisibleCategories.length - 1) return;
    const visibleIds = allVisibleCategories.map((c) => c.id);
    const [movedId] = visibleIds.splice(index, 1);
    visibleIds.push(movedId);
    const hiddenIds = categoryOrder.filter((id) => !visibleIds.includes(id));
    setCategoryOrder([...visibleIds, ...hiddenIds]);
  };

  const handleResetOrder = async () => {
    const confirmed = await confirm(
      t('categoryPanel.reset-category-order'),
      t('categoryPanel.this-will-restore-the-default-order'),
      { type: 'warning' },
    );
    if (confirmed) {
      setCategoryOrder([]);
    }
  };

  const handleSortByName = () => {
    const visibleIds = allVisibleCategories.map((c) => c.id);
    const sortedVisibleIds = sortCategoriesByName(allVisibleCategories, language).map((c) => c.id);
    const hiddenIds = categoryOrder.filter((id) => !visibleIds.includes(id));
    setCategoryOrder([...sortedVisibleIds, ...hiddenIds]);
  };

  const handleDragStart = useCallback((e: React.DragEvent, index: number, categoryId: string) => {
    dragItemIndex.current = index;
    setDraggingId(categoryId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', categoryId);
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '0.5';
    }
  }, []);

  const handleDragEnd = useCallback((e: React.DragEvent) => {
    setDraggingId(null);
    setDragOverId(null);
    dragItemIndex.current = null;
    if (e.currentTarget instanceof HTMLElement) {
      e.currentTarget.style.opacity = '1';
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, categoryId: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverId(categoryId);
  }, []);

  const handleDragLeave = useCallback(() => {
    setDragOverId(null);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, dropIndex: number) => {
      e.preventDefault();
      setDragOverId(null);

      if (dragItemIndex.current === null || dragItemIndex.current === dropIndex) return;

      const state = useAppStore.getState();
      const currentVisible = getOrderedCategories(
        state.customCategories,
        state.categoryOrder,
        state.language,
        state.hiddenDefaultCategoryIds,
        state.defaultCategoryOverrides,
      );
      const visibleIds = currentVisible.map((c) => c.id);
      const [movedId] = visibleIds.splice(dragItemIndex.current, 1);
      visibleIds.splice(dropIndex, 0, movedId);
      const hiddenIds = state.categoryOrder.filter((id) => !visibleIds.includes(id));
      setCategoryOrder([...visibleIds, ...hiddenIds]);
      dragItemIndex.current = null;
      setDraggingId(null);
    },
    [setCategoryOrder],
  );

  return (
    <SettingsPageStack>
      <SettingsSection
        title={t('categoryPanel.repository-categorization')}
        titleId="category-match-mode-label"
        description={t('categoryPanel.choose-how-repositories-are-assigned-to-categori')}
      >
        <SettingsCard>
          <RadioGroup
            aria-labelledby="category-match-mode-label"
            value={categoryMatchMode}
            onValueChange={(value) => setCategoryMatchMode(value as 'effective' | 'legacy')}
            className="gap-0"
          >
            <label
              htmlFor="category-match-effective"
              className={cn(
                'flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                categoryMatchMode === 'effective' && 'bg-fill-selected/50',
              )}
            >
              <RadioGroupItem
                value="effective"
                id="category-match-effective"
                aria-labelledby="category-match-effective-label"
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <span
                  id="category-match-effective-label"
                  className="block text-label font-medium text-foreground"
                >
                  {t('categoryPanel.match-by-tags-shown-on-cards-recommended')}
                </span>
                <span className="mt-px block text-label-sm leading-[18px] text-secondary">
                  {t('categoryPanel.repositories-are-grouped-by-the-tags-actually-sh')}
                </span>
              </div>
            </label>
            <SettingsDivider />
            <label
              htmlFor="category-match-legacy"
              className={cn(
                'flex cursor-pointer items-start gap-3 px-3.5 py-2.5 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                categoryMatchMode === 'legacy' && 'bg-fill-selected/50',
              )}
            >
              <RadioGroupItem
                value="legacy"
                id="category-match-legacy"
                aria-labelledby="category-match-legacy-label"
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <span
                  id="category-match-legacy-label"
                  className="block text-label font-medium text-foreground"
                >
                  {t('categoryPanel.match-by-ai-generated-tags-only-legacy')}
                </span>
                <span className="mt-px block text-label-sm leading-[18px] text-secondary">
                  {t('categoryPanel.uses-the-legacy-logic-that-categorizes-only-by-a')}
                </span>
              </div>
            </label>
          </RadioGroup>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={
          <span className="inline-flex items-center gap-1.5">
            <span>{t('categoryPanel.category-order')}</span>
            <span className="tabular-nums text-tertiary">({allVisibleCategories.length})</span>
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => navigateToSettingsTab('starSync')}
              className="gap-1 text-secondary hover:text-foreground"
            >
              <span>{t('categoryPanel.push-to-github-lists-link')}</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSortByName}
              disabled={allVisibleCategories.length <= 1}
              className="gap-1.5"
            >
              <ArrowDownAZ className="size-3.5" aria-hidden="true" />
              <span>{t('common:categoryOrder.sort-by-name')}</span>
            </Button>
            <Button
              type="button"
              variant={isReordering ? 'primary' : 'outline'}
              size="sm"
              onClick={() => setIsReordering(!isReordering)}
            >
              {isReordering ? t('categoryPanel.done') : t('categoryPanel.reorder')}
            </Button>
            {categoryOrder.length > 0 && (
              <Button type="button" variant="outline" size="sm" onClick={handleResetOrder}>
                {t('categoryPanel.reset')}
              </Button>
            )}
            <Button type="button" variant="primary" size="sm" onClick={handleOpenAddModal}>
              <Plus className="size-3.5" />
              <span>{t('categoryPanel.add-category')}</span>
            </Button>
          </div>
        }
      >
        {isReordering && (
          <SettingsNotice tone="neutral" icon={<GripVertical />}>
            {t('categoryPanel.tip-drag-categories-to-quickly-reorder-or-use-bu')}
          </SettingsNotice>
        )}

        {allVisibleCategories.length === 0 ? (
          <SettingsCard className="px-4 py-8 text-center text-label-sm text-secondary">
            {t('categoryPanel.no-visible-categories')}
          </SettingsCard>
        ) : (
          <SettingsCard>
            {allVisibleCategories.map((category, index) => {
              const isModified = isDefaultCategoryModified(category.id);

              return (
                <React.Fragment key={category.id}>
                  {index > 0 && <SettingsDivider />}
                  <div
                    draggable={isReordering}
                    onDragStart={(e) => handleDragStart(e, index, category.id)}
                    onDragEnd={handleDragEnd}
                    onDragOver={(e) => handleDragOver(e, category.id)}
                    onDragLeave={handleDragLeave}
                    onDrop={(e) => handleDrop(e, index)}
                    className={cn(
                      'flex flex-col px-3.5 py-2.5 transition-[background-color,opacity] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                      draggingId === category.id && 'opacity-50',
                      dragOverId === category.id && draggingId !== category.id && 'bg-accent-tint',
                      isReordering && 'cursor-move',
                    )}
                  >
                    <div className="flex min-h-8 items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {isReordering && <GripVertical className="size-4 shrink-0 text-tertiary" />}
                        <CategoryGlyph
                          icon={category.icon}
                          name={category.name}
                          categoryId={category.id}
                          className="app-settings-category-glyph"
                        />
                        <span className="truncate text-label font-medium text-foreground">
                          {category.name}
                        </span>
                        {category.isCustom && (
                          <Badge variant="secondary">{t('categoryPanel.custom')}</Badge>
                        )}
                        {!category.isCustom && isModified && (
                          <Badge variant="secondary">{t('categoryPanel.modified')}</Badge>
                        )}
                      </div>

                      {isReordering ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleMoveToTop(index)}
                            disabled={index === 0}
                            aria-label={t('categoryPanel.move-to-top')}
                            title={t('categoryPanel.move-to-top')}
                          >
                            <ArrowUpToLine className="size-3.5 text-secondary" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleMoveCategory(index, 'up')}
                            disabled={index === 0}
                            aria-label={t('categoryPanel.move-up')}
                            title={t('categoryPanel.move-up')}
                          >
                            <ArrowUp className="size-3.5 text-secondary" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleMoveCategory(index, 'down')}
                            disabled={index === allVisibleCategories.length - 1}
                            aria-label={t('categoryPanel.move-down')}
                            title={t('categoryPanel.move-down')}
                          >
                            <ArrowDown className="size-3.5 text-secondary" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleMoveToBottom(index)}
                            disabled={index === allVisibleCategories.length - 1}
                            aria-label={t('categoryPanel.move-to-bottom')}
                            title={t('categoryPanel.move-to-bottom')}
                          >
                            <ArrowDownToLine className="size-3.5 text-secondary" />
                          </Button>
                        </div>
                      ) : (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => handleOpenEditModal(category)}
                            aria-label={t('categoryPanel.edit')}
                            title={t('categoryPanel.edit')}
                          >
                            <PenLine className="size-3.5 text-secondary" />
                          </Button>
                          {category.isCustom ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => {
                                void deleteCustomCategoryWithConfirm(category);
                              }}
                              aria-label={t('categoryPanel.delete')}
                              title={t('categoryPanel.delete')}
                              className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => {
                                void hideDefaultCategoryWithConfirm(category);
                              }}
                              aria-label={t('categoryPanel.hide')}
                              title={t('categoryPanel.hide')}
                            >
                              <EyeOff className="size-3.5 text-secondary" />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
          </SettingsCard>
        )}
      </SettingsSection>

      {hiddenDefaultCategories.length > 0 && (
        <SettingsSection
          title={
            <span className="inline-flex items-center gap-1.5">
              <span>{t('categoryPanel.hidden-default-categories')}</span>
              <span className="tabular-nums text-tertiary">({hiddenDefaultCategories.length})</span>
            </span>
          }
        >
          <SettingsCard className="p-3.5">
            <div className="flex flex-wrap gap-2">
              {hiddenDefaultCategories.map((category) => (
                <Button
                  key={category.id}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void showDefaultCategoryWithSync(category.id);
                  }}
                  className="gap-1.5"
                >
                  <CategoryGlyph
                    icon={category.icon}
                    name={category.name}
                    categoryId={category.id}
                  />
                  <span>{category.name}</span>
                  <Eye className="size-3.5 text-tertiary" />
                </Button>
              ))}
            </div>
          </SettingsCard>
        </SettingsSection>
      )}

      <LocalRulesSection categories={allVisibleCategories} />

      <CategoryEditModal
        isOpen={editModalOpen}
        onClose={handleCloseModal}
        category={editingCategory}
        isCreating={isCreatingCategory}
      />
    </SettingsPageStack>
  );
};
