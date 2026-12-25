import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FormField } from './ui/form-field';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Save, X, Plus, ListPlus } from 'lucide-react';
import { Modal } from './Modal';
import { Category } from '../types';
import { useAppStore, getAllCategories } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useFormValidation } from '../hooks/useFormValidation';
import { validateCategoryName } from '../utils/categoryUtils';
import { useStarSyncActions } from '../features/settings/hooks/useStarSyncActions';
import { createCustomCategoryId } from '../features/categories/hooks/useCategoryMutationActions';
import { GITHUB_LISTS_NAME_MAX_LENGTH } from '../store/helpers/listsPushPlan';
import { CategoryGlyph } from './CategoryGlyph';

const CATEGORY_ICON_CHOICES = [
  ['folder', 'Folder'],
  ['layers', 'Layers'],
  ['brain-circuit', 'AI'],
  ['bot', 'Agent'],
  ['blocks', 'Blocks'],
  ['cable', 'MCP'],
  ['sparkles', 'Skills'],
  ['network', 'Network'],
  ['globe', 'Web'],
  ['smartphone', 'Mobile'],
  ['monitor', 'Desktop'],
  ['database', 'Database'],
  ['code', 'Code'],
  ['terminal', 'Terminal'],
  ['wrench', 'Tools'],
  ['shield', 'Security'],
  ['gamepad', 'Games'],
  ['palette', 'Design'],
  ['zap', 'Productivity'],
  ['graduation', 'Education'],
  ['book-open', 'Knowledge'],
  ['clapperboard', 'Media'],
  ['users', 'Social'],
  ['chart-no-axes-column', 'Analytics'],
  ['package', 'Package'],
  ['flask', 'Experiment'],
  ['rocket', 'Launch'],
  ['star', 'Star'],
  ['tag', 'Tag'],
  ['lock', 'Private'],
  ['search', 'Search'],
  ['file-text', 'Document'],
  ['git-branch', 'Branch'],
  ['workflow', 'Workflow'],
  ['plug', 'Integration'],
  ['cloud', 'Cloud'],
  ['cpu', 'Hardware'],
  ['timer', 'Time'],
  ['music', 'Music'],
  ['video', 'Video'],
] as const satisfies ReadonlyArray<readonly [string, string]>;

interface CategoryEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  category: Category | null;
  isCreating?: boolean;
}

export const CategoryEditModal: React.FC<CategoryEditModalProps> = ({
  isOpen,
  onClose,
  category,
  isCreating = false,
}) => {
  const {
    addCustomCategory,
    updateCustomCategory,
    updateDefaultCategory,
    resetDefaultCategory,
    resetDefaultCategoryNameIcon,
    resetDefaultCategoryKeywords,
    defaultCategoryOverrides,
    language,
    customCategories,
    isListsPushRunning,
  } = useAppStore(
    useShallow((state) => ({
      addCustomCategory: state.addCustomCategory,
      updateCustomCategory: state.updateCustomCategory,
      updateDefaultCategory: state.updateDefaultCategory,
      resetDefaultCategory: state.resetDefaultCategory,
      resetDefaultCategoryNameIcon: state.resetDefaultCategoryNameIcon,
      resetDefaultCategoryKeywords: state.resetDefaultCategoryKeywords,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      language: state.language,
      customCategories: state.customCategories,
      isListsPushRunning: state.listsPush.isRunning,
    })),
  );
  const { pushCategoriesToLists } = useStarSyncActions();

  const t = useT('app');
  const validation = useFormValidation<'name'>();
  const { clearAllErrors } = validation;

  const originalDefaultCategories = getAllCategories([], language, [], {});
  const isDefaultCategoryModified =
    category && !category.isCustom && category.id in defaultCategoryOverrides;
  const originalCategory =
    category && !category.isCustom
      ? originalDefaultCategories.find((c) => c.id === category.id)
      : null;

  const effectiveCategory = React.useMemo(() => {
    if (!category || isCreating) return null;
    if (category.isCustom) {
      return customCategories.find((c) => c.id === category.id) || category;
    }
    const allCategories = getAllCategories([], language, [], defaultCategoryOverrides);
    return allCategories.find((c) => c.id === category.id) || category;
  }, [category, isCreating, customCategories, defaultCategoryOverrides, language]);

  const hasNameIconModified =
    category &&
    !category.isCustom &&
    defaultCategoryOverrides[category.id] &&
    (defaultCategoryOverrides[category.id].name !== undefined ||
      defaultCategoryOverrides[category.id].icon !== undefined);
  const hasKeywordsModified =
    category &&
    !category.isCustom &&
    defaultCategoryOverrides[category.id] &&
    defaultCategoryOverrides[category.id].keywords !== undefined;

  const [formData, setFormData] = useState({
    name: '',
    icon: 'lucide:folder',
    keywords: '',
  });
  const [customIcon, setCustomIcon] = useState('');
  const [showCustomInput, setShowCustomInput] = useState(false);
  const lastInitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      lastInitKeyRef.current = null;
      return;
    }
    const targetKey = isCreating
      ? 'create'
      : effectiveCategory
        ? `edit:${effectiveCategory.id}`
        : null;
    if (!targetKey || lastInitKeyRef.current === targetKey) {
      return;
    }
    lastInitKeyRef.current = targetKey;
    clearAllErrors();
    setCustomIcon('');
    setShowCustomInput(false);
    if (effectiveCategory && !isCreating) {
      setFormData({
        name: effectiveCategory.name,
        icon: effectiveCategory.icon,
        keywords: effectiveCategory.keywords?.join(', ') || '',
      });
    } else if (isCreating) {
      setFormData({
        name: '',
        icon: 'lucide:folder',
        keywords: '',
      });
    }
  }, [clearAllErrors, effectiveCategory, isCreating, isOpen]);

  const handleSave = () => {
    const result = validateCategoryName(formData.name, t);
    if (result.error !== null) {
      validation.setFieldError('name', result.error);
      return;
    }
    const categoryName = result.value;

    if (isCreating) {
      const categoryData: Category = {
        id: createCustomCategoryId(),
        name: categoryName,
        icon: formData.icon,
        keywords: formData.keywords
          .split(',')
          .map((k) => k.trim())
          .filter((k) => k),
        isCustom: true,
      };
      addCustomCategory(categoryData);
    } else if (category) {
      const updates = {
        name: categoryName,
        icon: formData.icon,
        keywords: formData.keywords
          .split(',')
          .map((k) => k.trim())
          .filter((k) => k),
      };
      if (category.isCustom) {
        updateCustomCategory(category.id, updates);
      } else {
        updateDefaultCategory(category.id, updates);
      }
    }

    onClose();
  };

  const hasChanges = isCreating
    ? formData.name.trim().length > 0
    : effectiveCategory &&
      (formData.name !== effectiveCategory.name ||
        formData.icon !== effectiveCategory.icon ||
        formData.keywords !== (effectiveCategory.keywords?.join(', ') || ''));

  // 推送的是已保存的分类：有未保存修改时禁用；先关闭弹窗再确认，避免对话框叠加
  const canPush = !isCreating && !!category;
  const handlePush = () => {
    if (!category) return;
    onClose();
    void pushCategoriesToLists([category.id]);
  };
  const isNameTooLong = formData.name.trim().length > GITHUB_LISTS_NAME_MAX_LENGTH;

  const handleIconSelect = useCallback((iconValue: string) => {
    setFormData((prev) => ({ ...prev, icon: iconValue }));
    setShowCustomInput(false);
    setCustomIcon('');
  }, []);

  const iconGrid = useMemo(
    () =>
      CATEGORY_ICON_CHOICES.map(([key, label]) => (
        <Button
          key={key}
          type="button"
          variant="ghost"
          aria-label={label}
          aria-pressed={formData.icon === `lucide:${key}`}
          onClick={() => handleIconSelect(`lucide:${key}`)}
          className="app-category-icon-option"
          title={label}
        >
          <CategoryGlyph icon={key} name={label} />
        </Button>
      )),
    [formData.icon, handleIconSelect],
  );

  const handleCustomIconSubmit = () => {
    if (customIcon.trim()) {
      setFormData((prev) => ({ ...prev, icon: customIcon.trim() }));
      setShowCustomInput(false);
      setCustomIcon('');
    }
  };

  const handleClose = () => {
    setFormData({
      name: '',
      icon: 'lucide:folder',
      keywords: '',
    });
    validation.clearAllErrors();
    setCustomIcon('');
    setShowCustomInput(false);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      hasUnsavedChanges={Boolean(hasChanges) || customIcon.trim().length > 0}
      title={
        isCreating ? t('categoryEditModal.add-category') : t('categoryEditModal.edit-category')
      }
      maxWidth="max-w-lg"
      contentClassName="app-category-editor-dialog"
    >
      {({ requestClose }) => (
        <div className="app-category-editor">
          {/* Category Name */}
          <FormField
            id="category-name"
            label={t('categoryEditModal.category-name')}
            labelClassName="app-form-label"
            required
            error={validation.errors.name}
            hint={
              isNameTooLong
                ? t('categoryEditModal.name-too-long-for-github-list', {
                    max: GITHUB_LISTS_NAME_MAX_LENGTH,
                  })
                : undefined
            }
            hintClassName="app-form-hint text-warning"
            className="app-form-field"
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                ref={validation.registerField('name')}
                type="text"
                value={formData.name}
                onChange={(e) => {
                  validation.clearError('name');
                  setFormData((prev) => ({ ...prev, name: e.target.value }));
                }}
                className="w-full"
                placeholder={t('categoryEditModal.enter-category-name')}
                autoFocus
              />
            )}
          </FormField>

          {/* Icon Selection */}
          <div className="app-form-field">
            <label className="app-form-label">
              {t('categoryEditModal.select-icon')}
              <span className="app-form-label-meta">
                ({CATEGORY_ICON_CHOICES.length} {t('categoryEditModal.available')})
              </span>
            </label>

            {/* Custom Icon Input */}
            {showCustomInput && (
              <div className="app-category-custom-icon border-0 bg-sunken shadow-elev-0">
                <div className="app-category-custom-icon-row">
                  <Input
                    aria-label={t('categoryEditModal.custom-icon')}
                    type="text"
                    value={customIcon}
                    onChange={(e) => setCustomIcon(e.target.value)}
                    placeholder={t('categoryEditModal.enter-any-emoji')}
                    className="flex-1 text-center"
                    autoFocus
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    onClick={handleCustomIconSubmit}
                    disabled={!customIcon.trim()}
                  >
                    {t('categoryEditModal.ok')}
                  </Button>
                  <Button
                    variant="outline"
                    size="md"
                    onClick={() => {
                      setShowCustomInput(false);
                      setCustomIcon('');
                    }}
                  >
                    {t('categoryEditModal.cancel')}
                  </Button>
                </div>
                <p className="app-form-hint text-accent-text">
                  {t('categoryEditModal.tip-you-can-enter-any-emoji-like-etc')}
                </p>
              </div>
            )}

            <div className="app-category-icon-grid border-0 shadow-elev-0">{iconGrid}</div>
            <div className="app-category-editor-meta">
              <span className="app-category-editor-selection whitespace-nowrap">
                {t('categoryEditModal.selected')}
                <CategoryGlyph icon={formData.icon} name={formData.name} />
              </span>
              <Button
                type="button"
                onClick={() => setShowCustomInput(true)}
                variant="ghost"
                size="sm"
                className="app-category-custom-trigger"
              >
                <Plus aria-hidden="true" />
                {t('categoryEditModal.custom-emoji')}
              </Button>
            </div>
          </div>

          {/* Keywords */}
          <div className="app-form-field">
            <label htmlFor="category-keywords" className="app-form-label">
              {t('categoryEditModal.keywords')}
            </label>
            <Input
              id="category-keywords"
              type="text"
              value={formData.keywords}
              onChange={(e) => setFormData((prev) => ({ ...prev, keywords: e.target.value }))}
              className="w-full"
              placeholder={t('categoryEditModal.comma-separated-keywords')}
            />
            <p className="app-form-hint">
              {t('categoryEditModal.used-to-automatically-match-repositories-to-this')}
            </p>
          </div>

          {/* Default Category Modified Hint */}
          {category && !category.isCustom && isDefaultCategoryModified && originalCategory && (
            <div className="app-form-notice border-0! bg-warning-tint!">
              <p className="app-form-hint flex flex-wrap items-center gap-1.5 text-warning!">
                <span>{t('categoryEditModal.this-default-category-has-been-modified-prefix')}</span>
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  <CategoryGlyph
                    icon={originalCategory.icon}
                    name={originalCategory.name}
                    categoryId={originalCategory.id}
                  />
                  <span>{originalCategory.name}</span>
                </span>
              </p>
              <div className="app-form-inline-actions">
                <span>{t('categoryEditModal.reset')}</span>
                {hasNameIconModified && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      resetDefaultCategoryNameIcon(category.id);
                      setFormData((prev) => ({
                        ...prev,
                        name: originalCategory.name,
                        icon: originalCategory.icon,
                      }));
                    }}
                  >
                    {t('categoryEditModal.name-icon')}
                  </Button>
                )}
                {hasKeywordsModified && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      resetDefaultCategoryKeywords(category.id);
                      setFormData((prev) => ({
                        ...prev,
                        keywords: originalCategory.keywords.join(', '),
                      }));
                    }}
                  >
                    {t('categoryEditModal.keywords')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    resetDefaultCategory(category.id);
                    setFormData({
                      name: originalCategory.name,
                      icon: originalCategory.icon,
                      keywords: originalCategory.keywords.join(', '),
                    });
                  }}
                >
                  {t('categoryEditModal.all')}
                </Button>
              </div>
            </div>
          )}

          {category && !category.isCustom && !isDefaultCategoryModified && (
            <div className="app-form-notice border-0! bg-accent-tint!">
              <p className="app-form-hint text-accent-text!">
                {t('categoryEditModal.editing-default-category-will-override-original')}
              </p>
            </div>
          )}

          {/* Action Buttons */}
          <div className="app-category-editor-footer">
            <div>
              {canPush && (
                <Button
                  variant="outline"
                  size="md"
                  onClick={handlePush}
                  disabled={!!hasChanges || isListsPushRunning}
                  title={hasChanges ? t('categoryEditModal.save-changes-before-push') : undefined}
                >
                  <ListPlus aria-hidden="true" />
                  <span>{t('categoryEditModal.push-to-github-list')}</span>
                </Button>
              )}
            </div>
            <div className="app-dialog-actions">
              <Button variant="outline" size="md" onClick={requestClose}>
                <X aria-hidden="true" />
                <span>{t('categoryEditModal.cancel')}</span>
              </Button>
              <Button variant="primary" size="md" onClick={handleSave} disabled={!hasChanges}>
                <Save aria-hidden="true" />
                <span>{t('categoryEditModal.save')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
