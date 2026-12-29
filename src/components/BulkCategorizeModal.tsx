import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import { Input } from './ui/input';
import React, { useId, useState, useEffect, useMemo } from 'react';
import { Check, Search, X } from 'lucide-react';
import { Modal } from './Modal';
import { Repository } from '../types';
import { useAppStore, getOrderedCategories } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { CategoryGlyph } from './CategoryGlyph';
import { InlineErrorState } from './ui/inline-error-state';
import { useUserFacingError } from '../utils/userFacingError';
import { logger } from '../services/logger';

interface BulkCategorizeModalProps {
  isOpen: boolean;
  onClose: () => void;
  repositories: Repository[];
  onCategorize: (categoryName: string) => Promise<void>;
}

export const BulkCategorizeModal: React.FC<BulkCategorizeModalProps> = ({
  isOpen,
  onClose,
  repositories,
  onCategorize,
}) => {
  const {
    customCategories,
    categoryOrder,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    language,
  } = useAppStore(
    useShallow((state) => ({
      customCategories: state.customCategories,
      categoryOrder: state.categoryOrder,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      language: state.language,
    })),
  );
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const categorySelectionLabelId = useId();

  const allCategories = useMemo(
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

  const visibleCategories = useMemo(() => {
    const base = allCategories.filter((cat) => cat.id !== 'all');
    const normalized = searchQuery.trim().toLowerCase();
    if (!normalized) return base;
    return base.filter((cat) => {
      if (cat.name.toLowerCase().includes(normalized)) return true;
      return (cat.keywords ?? []).some((kw) => kw.toLowerCase().includes(normalized));
    });
  }, [allCategories, searchQuery]);

  useEffect(() => {
    if (isOpen) {
      setSelectedCategory(null);
      setSearchQuery('');
      setError(null);
    }
  }, [isOpen]);

  const t = useT('app');
  const formatUserFacingError = useUserFacingError();

  const handleCategorize = async () => {
    if (!selectedCategory) return;

    const category = allCategories.find((cat) => cat.id === selectedCategory);
    if (!category) return;

    setIsProcessing(true);
    setError(null);
    try {
      await onCategorize(category.name);
      onClose();
    } catch (err) {
      logger.error('ui', 'Bulk categorize failed', err);
      setError(
        formatUserFacingError(err, { fallback: t('bulkCategorizeModal.categorization-failed') }),
      );
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('bulkCategorizeModal.bulk-categorize')}
      closeDisabled={isProcessing}
    >
      <div className="space-y-4">
        <p className="text-label text-secondary tabular-nums">
          {t('bulkCategorizeModal.will-set-category-for-v1-repositories', {
            v1: repositories.length,
          })}
        </p>

        <div className="space-y-2">
          <h3
            id={categorySelectionLabelId}
            className="block text-label-sm font-medium text-tertiary"
          >
            {t('bulkCategorizeModal.select-category')}
          </h3>

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('common:categoryCombobox.search-placeholder')}
              aria-label={t('common:categoryCombobox.search-placeholder')}
              className="h-control pl-8 pr-7 text-label-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label={t('common:categoryCombobox.clear-search')}
                className="absolute right-1.5 top-1/2 inline-flex size-5 -translate-y-1/2 items-center justify-center rounded-sm text-tertiary transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>

          <div
            role="group"
            aria-labelledby={categorySelectionLabelId}
            className="max-h-64 space-y-1 overflow-y-auto rounded-lg bg-sunken p-1.5"
          >
            {visibleCategories.length === 0 ? (
              <div className="px-3 py-6 text-center text-label-sm text-tertiary">
                {t('common:categoryCombobox.no-matching-categories')}
              </div>
            ) : (
              visibleCategories.map((category) => (
                <Button
                  key={category.id}
                  type="button"
                  variant="ghost"
                  aria-pressed={selectedCategory === category.id}
                  onClick={() => setSelectedCategory(category.id)}
                  className={`h-control-lg w-full justify-between rounded-md px-3 text-label font-medium ${
                    selectedCategory === category.id
                      ? 'bg-fill-selected text-foreground shadow-[inset_0_0_0_1px_var(--focus-ring)]'
                      : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2 truncate">
                    <CategoryGlyph
                      icon={category.icon}
                      name={category.name}
                      categoryId={category.id}
                    />
                    <span className="truncate">{category.name}</span>
                  </span>
                  {selectedCategory === category.id && (
                    <Check className="size-4 shrink-0 text-accent-text" />
                  )}
                </Button>
              ))
            )}
          </div>
        </div>

        {error && (
          <InlineErrorState
            variant="compact"
            message={error}
            onRetry={() => void handleCategorize()}
            retrying={isProcessing}
          />
        )}

        <div className="rounded-md bg-warning-tint px-3 py-2">
          <p className="text-label-sm text-secondary">
            {t('bulkCategorizeModal.note-this-operation-will-overwrite-the-existing')}
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-subtle pt-3">
          <Button
            type="button"
            variant="outline"
            size="md"
            onClick={onClose}
            disabled={isProcessing}
          >
            {t('bulkCategorizeModal.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={handleCategorize}
            disabled={!selectedCategory || isProcessing}
          >
            {isProcessing
              ? t('bulkCategorizeModal.processing')
              : t('bulkCategorizeModal.confirm-categorize')}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
