import { useT } from '../i18n/useT';
import { Textarea } from './ui/textarea';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Avatar } from './ui/avatar';
import { Checkbox } from './ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { IconTooltipButton } from './ui/icon-tooltip';
import { CategoryCombobox } from './CategoryCombobox';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Save,
  X,
  Plus,
  Lock,
  LockOpen,
  RotateCcw,
  PenLine,
  Tag,
  FolderOpen,
  Info,
  TriangleAlert,
  Ellipsis,
  EyeOff,
  Bookmark,
  StickyNote,
} from 'lucide-react';
import { Modal } from './Modal';
import MarkdownRenderer from './MarkdownRenderer';
import { ADOPTION_STATUSES, Repository, type AdoptionStatus } from '../types';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';
import { useAppStore, getOrderedCategories } from '../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { useCategorySyncActions } from '../features/repositories/hooks/useCategorySyncActions';
import { computeCustomCategory, getAICategory, getDefaultCategory } from '../utils/categoryUtils';
import { deferOutsideDismiss } from './modalDismiss';

interface RepositoryEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOutsideDismiss?: () => void;
  repository: Repository | null;
  /** List-page Display switch state: keeps Auto previews aligned with RepositoryCard */
  showAISummary?: boolean;
  /** Optional section to focus when opening the modal */
  initialSection?: 'notes';
}

type FieldMode = 'auto' | 'custom' | 'hidden';
type CategoryMode = 'auto' | 'custom';

interface SectionModes {
  description: FieldMode;
  tags: FieldMode;
  category: CategoryMode;
}

interface ResetFlags {
  description: boolean;
  tags: boolean;
}

export const RepositoryEditModal: React.FC<RepositoryEditModalProps> = ({
  isOpen,
  onClose,
  onOutsideDismiss,
  repository,
  showAISummary = true,
  initialSection,
}) => {
  const {
    updateRepository,
    language,
    customCategories,
    categoryOrder,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
  } = useAppStore(
    useShallow((state) => ({
      updateRepository: state.updateRepository,
      language: state.language,
      customCategories: state.customCategories,
      categoryOrder: state.categoryOrder,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
    })),
  );
  const { forceSyncToBackend } = useCategorySyncActions();

  const [formData, setFormData] = useState({
    alias: '',
    notes: '',
    description: '',
    tags: [] as string[],
    category: '',
    categoryLocked: false,
    adoptionStatus: 'inbox' as AdoptionStatus,
    starredVersion: '',
  });
  const [newTag, setNewTag] = useState('');
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const initialDataRef = useRef({
    alias: '',
    notes: '',
    description: '',
    tags: [] as string[],
    category: '',
    categoryLocked: false,
    adoptionStatus: 'inbox' as AdoptionStatus,
    starredVersion: '',
  });

  const [modes, setModes] = useState<SectionModes>({
    description: 'auto',
    tags: 'auto',
    category: 'auto',
  });
  const initialModesRef = useRef<SectionModes>({
    description: 'auto',
    tags: 'auto',
    category: 'auto',
  });

  const [resetFlags, setResetFlags] = useState<ResetFlags>({
    description: false,
    tags: false,
  });

  const initializedRepositoryIdRef = useRef<number | null>(null);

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

  const getCurrentCategory = useCallback(
    (repo: Repository) => {
      if (repo.custom_category !== undefined) {
        return repo.custom_category;
      }

      const aiCat = getAICategory(repo, allCategories);
      if (aiCat) {
        return aiCat;
      }

      const defaultCat = getDefaultCategory(repo, allCategories);
      if (defaultCat) {
        return defaultCat;
      }

      return '';
    },
    [allCategories],
  );

  const getAutoDescription = useCallback((repo: Repository, listShowAI: boolean) => {
    if (listShowAI && !repo.analysis_failed && repo.ai_summary && repo.ai_summary.trim() !== '') {
      return repo.ai_summary;
    }
    return repo.description ?? '';
  }, []);

  const getAutoTags = useCallback((repo: Repository, listShowAI: boolean) => {
    const isAnalyzed = !!repo.analyzed_at && !repo.analysis_failed;
    const aiTagsUsable = isAnalyzed && !!repo.ai_tags && repo.ai_tags.length > 0;
    return listShowAI && aiTagsUsable && repo.ai_tags ? repo.ai_tags : (repo.topics ?? []);
  }, []);

  /**
   * Computes the currently displayed content on RepositoryCard (including legacy display pins).
   */
  const getEffectiveDisplayContent = useCallback(
    (repo: Repository, listShowAI: boolean) => {
      let effectiveDescription = '';
      if (repo.custom_description !== undefined && repo.custom_description !== null) {
        effectiveDescription = repo.custom_description;
      } else if (repo.description_display === 'ai' && !repo.analysis_failed) {
        effectiveDescription =
          repo.ai_summary && repo.ai_summary.trim() !== ''
            ? repo.ai_summary
            : (repo.description ?? '');
      } else if (repo.description_display === 'original') {
        effectiveDescription = repo.description ?? '';
      } else {
        effectiveDescription = getAutoDescription(repo, listShowAI);
      }

      let effectiveTags: string[] = [];
      if (repo.custom_tags !== undefined) {
        effectiveTags = repo.custom_tags;
      } else if (
        repo.tags_display === 'ai' &&
        !!repo.analyzed_at &&
        !repo.analysis_failed &&
        repo.ai_tags &&
        repo.ai_tags.length > 0
      ) {
        effectiveTags = repo.ai_tags;
      } else if (repo.tags_display === 'topics') {
        effectiveTags = repo.topics ?? [];
      } else {
        effectiveTags = getAutoTags(repo, listShowAI);
      }

      return { effectiveDescription, effectiveTags };
    },
    [getAutoDescription, getAutoTags],
  );

  useEffect(() => {
    if (!repository || !isOpen) {
      initializedRepositoryIdRef.current = null;
      setNewTag('');
      return;
    }

    // Polling replaces repository object references every few seconds. Preserve the
    // user's in-progress draft when that happens; initialize only once per open.
    if (initializedRepositoryIdRef.current === repository.id) return;
    initializedRepositoryIdRef.current = repository.id;
    setNewTag('');

    const currentCategory = getCurrentCategory(repository);
    const { effectiveDescription, effectiveTags } = getEffectiveDisplayContent(
      repository,
      showAISummary,
    );

    const aiCat = getAICategory(repository, allCategories);
    const defaultCat = getDefaultCategory(repository, allCategories);

    const initialDescriptionMode: FieldMode =
      repository.custom_description === ''
        ? 'hidden'
        : repository.custom_description !== undefined &&
            repository.custom_description !== null &&
            repository.custom_description.trim() !== ''
          ? 'custom'
          : 'auto';

    const initialTagsMode: FieldMode =
      repository.custom_tags !== undefined
        ? repository.custom_tags.length === 0
          ? 'hidden'
          : 'custom'
        : 'auto';

    const isCategoryCustom =
      repository.custom_category !== undefined &&
      (repository.custom_category === '' ||
        (repository.custom_category.trim() !== '' &&
          repository.custom_category !== aiCat &&
          repository.custom_category !== defaultCat));

    const initialModes: SectionModes = {
      description: initialDescriptionMode,
      tags: initialTagsMode,
      category: isCategoryCustom ? 'custom' : 'auto',
    };

    setModes(initialModes);
    initialModesRef.current = { ...initialModes };
    setResetFlags({ description: false, tags: false });

    const initialData = {
      alias: repository.custom_alias ?? '',
      notes: repository.custom_notes ?? '',
      description: effectiveDescription,
      tags: effectiveTags,
      category: currentCategory.trim().toLowerCase() === 'none' ? '' : currentCategory,
      categoryLocked: !!repository.category_locked,
      adoptionStatus: (repository.adoption_status ?? 'inbox') as AdoptionStatus,
      starredVersion: repository.starred_version ?? '',
    };

    setFormData(initialData);
    initialDataRef.current = JSON.parse(JSON.stringify(initialData));
  }, [
    repository,
    isOpen,
    showAISummary,
    allCategories,
    getEffectiveDisplayContent,
    getCurrentCategory,
  ]);

  useEffect(() => {
    if (!isOpen || initialSection !== 'notes') return;
    const frame = window.requestAnimationFrame(() => {
      notesTextareaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      notesTextareaRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen, initialSection, repository?.id]);

  const handleSave = async () => {
    // Initialization maps the legacy "none" value to an empty category, and save validation rejects it.
    if (!repository || formData.category.trim().toLowerCase() === 'none') return;

    const updatedRepo = { ...repository };

    // Description
    switch (modes.description) {
      case 'auto':
        updatedRepo.custom_description = undefined;
        if (resetFlags.description) {
          updatedRepo.description_display = undefined;
        }
        break;

      case 'hidden':
        updatedRepo.custom_description = '';
        break;

      case 'custom': {
        const descTrimmed = (formData.description || '').trim();
        if (descTrimmed === '') {
          // Emptying a Custom description restores Auto from the list-page Display switch.
          updatedRepo.custom_description = undefined;
          updatedRepo.description_display = undefined;
        } else {
          const cardShowsAi =
            !!repository.ai_summary &&
            !repository.analysis_failed &&
            ((updatedRepo.description_display ?? 'follow') === 'ai' ||
              ((updatedRepo.description_display ?? 'follow') === 'follow' && showAISummary));

          if (descTrimmed === (repository.ai_summary || '').trim() && cardShowsAi) {
            updatedRepo.custom_description = undefined;
          } else if (descTrimmed === (repository.description || '').trim() && !cardShowsAi) {
            updatedRepo.custom_description = undefined;
          } else {
            updatedRepo.custom_description = descTrimmed;
          }
        }
        break;
      }
    }

    // Tags (auto-merge any pending newTag draft so clicking Save never silently discards it)
    const pendingTagToMerge = newTag.trim();
    const shouldMergePendingTag =
      pendingTagToMerge.length > 0 && !formData.tags.includes(pendingTagToMerge);
    const effectiveTagsMode: FieldMode = shouldMergePendingTag ? 'custom' : modes.tags;
    const effectiveTagsList = shouldMergePendingTag
      ? [...formData.tags, pendingTagToMerge]
      : formData.tags;

    switch (effectiveTagsMode) {
      case 'auto':
        updatedRepo.custom_tags = undefined;
        if (resetFlags.tags) {
          updatedRepo.tags_display = undefined;
        }
        break;

      case 'hidden':
        updatedRepo.custom_tags = [];
        break;

      case 'custom': {
        const aiTags = repository.ai_tags || [];
        const topics = repository.topics || [];
        const currentTags = effectiveTagsList;

        if (currentTags.length === 0) {
          // Removing all Custom tags restores Auto tags from the list-page Display switch.
          updatedRepo.custom_tags = undefined;
          updatedRepo.tags_display = undefined;
        } else {
          const cardShowsAiTags =
            !!repository.analyzed_at &&
            !repository.analysis_failed &&
            aiTags.length > 0 &&
            ((updatedRepo.tags_display ?? 'follow') === 'ai' ||
              ((updatedRepo.tags_display ?? 'follow') === 'follow' && showAISummary));

          if (JSON.stringify([...currentTags].sort()) === JSON.stringify([...aiTags].sort())) {
            updatedRepo.custom_tags = cardShowsAiTags ? undefined : currentTags;
          } else if (
            JSON.stringify([...currentTags].sort()) === JSON.stringify([...topics].sort())
          ) {
            updatedRepo.custom_tags = cardShowsAiTags ? currentTags : undefined;
          } else {
            updatedRepo.custom_tags = currentTags;
          }
        }
        break;
      }
    }

    // Category
    const aiCat = getAICategory(repository, allCategories);
    const defaultCat = getDefaultCategory(repository, allCategories);
    const currentCat = formData.category;

    if (formData.categoryLocked && currentCat) {
      updatedRepo.custom_category = currentCat;
      updatedRepo.category_locked = true;
    } else if (modes.category === 'auto') {
      updatedRepo.custom_category = undefined;
      updatedRepo.category_locked = false;
    } else {
      updatedRepo.custom_category = computeCustomCategory(currentCat, aiCat, defaultCat);
      if (updatedRepo.custom_category === undefined || updatedRepo.custom_category === '') {
        updatedRepo.category_locked = false;
      } else {
        updatedRepo.category_locked = formData.categoryLocked;
      }
    }

    // Alias & Personal Notes (independent of custom_description and ai_summary)
    const trimmedAlias = formData.alias.trim();
    updatedRepo.custom_alias = trimmedAlias ? trimmedAlias : undefined;
    updatedRepo.custom_notes = formData.notes.trim() ? formData.notes : undefined;

    // Adoption status & Starred baseline version
    const previousAdoption = (repository.adoption_status ?? 'inbox') as AdoptionStatus;
    if (formData.adoptionStatus !== previousAdoption) {
      updatedRepo.adoption_status = formData.adoptionStatus;
      updatedRepo.adoption_updated_at = new Date().toISOString();
    }
    const trimmedStarredVersion = formData.starredVersion.trim();
    updatedRepo.starred_version = trimmedStarredVersion ? trimmedStarredVersion : undefined;

    updatedRepo.last_edited = new Date().toISOString();

    updateRepository(updatedRepo);
    setNewTag('');
    await forceSyncToBackend();
    onClose();
  };

  const handleClose = () => {
    setFormData({
      alias: '',
      notes: '',
      description: '',
      tags: [],
      category: '',
      categoryLocked: false,
      adoptionStatus: 'inbox',
      starredVersion: '',
    });
    setNewTag('');
    onClose();
  };

  const handleAddTag = () => {
    const trimmed = newTag.trim();
    if (trimmed && !formData.tags.includes(trimmed)) {
      setFormData((prev) => ({
        ...prev,
        tags: [...prev.tags, trimmed],
      }));
      setNewTag('');
      setModes((prev) => ({ ...prev, tags: 'custom' }));
      setResetFlags((prev) => ({ ...prev, tags: false }));
    }
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setFormData((prev) => ({
      ...prev,
      tags: prev.tags.filter((tag) => tag !== tagToRemove),
    }));
    setModes((prev) => ({ ...prev, tags: 'custom' }));
    setResetFlags((prev) => ({ ...prev, tags: false }));
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleAddTag();
    }
  };

  const resetDescriptionToAuto = () => {
    if (!repository) return;
    setFormData((prev) => ({
      ...prev,
      description: getAutoDescription(repository, showAISummary),
    }));
    setModes((prev) => ({ ...prev, description: 'auto' }));
    setResetFlags((prev) => ({ ...prev, description: true }));
  };

  const hideDescriptionOnCard = () => {
    setFormData((prev) => ({ ...prev, description: '' }));
    setModes((prev) => ({ ...prev, description: 'hidden' }));
    setResetFlags((prev) => ({ ...prev, description: false }));
  };

  const resetTagsToAuto = () => {
    if (!repository) return;
    setFormData((prev) => ({ ...prev, tags: getAutoTags(repository, showAISummary) }));
    setModes((prev) => ({ ...prev, tags: 'auto' }));
    setResetFlags((prev) => ({ ...prev, tags: true }));
  };

  const hideTagsOnCard = () => {
    setFormData((prev) => ({ ...prev, tags: [] }));
    setModes((prev) => ({ ...prev, tags: 'hidden' }));
    setResetFlags((prev) => ({ ...prev, tags: false }));
  };

  const resetCategoryToAuto = () => {
    if (!repository) return;
    const autoCat =
      getAICategory(repository, allCategories) ||
      getDefaultCategory(repository, allCategories) ||
      '';
    setFormData((prev) => ({ ...prev, category: autoCat, categoryLocked: false }));
    setModes((prev) => ({ ...prev, category: 'auto' }));
  };

  const t = useT('repositories');

  const pendingTag = newTag.trim();
  const isDuplicatePendingTag = pendingTag.length > 0 && formData.tags.includes(pendingTag);
  const hasPendingNewTag = pendingTag.length > 0 && !isDuplicatePendingTag;

  const hasChanges = useMemo(() => {
    const formChanged =
      formData.alias !== initialDataRef.current.alias ||
      formData.notes !== initialDataRef.current.notes ||
      formData.description !== initialDataRef.current.description ||
      JSON.stringify(formData.tags) !== JSON.stringify(initialDataRef.current.tags) ||
      formData.category !== initialDataRef.current.category ||
      formData.categoryLocked !== initialDataRef.current.categoryLocked ||
      formData.adoptionStatus !== initialDataRef.current.adoptionStatus ||
      formData.starredVersion !== initialDataRef.current.starredVersion;

    const modeChanged =
      modes.description !== initialModesRef.current.description ||
      modes.tags !== initialModesRef.current.tags ||
      modes.category !== initialModesRef.current.category;

    const resetTriggered = resetFlags.description || resetFlags.tags;

    return formChanged || modeChanged || resetTriggered || hasPendingNewTag;
  }, [formData, modes, resetFlags, hasPendingNewTag]);

  if (!repository) return null;

  const hasLegacyDescriptionPin =
    !resetFlags.description &&
    (repository.description_display === 'ai' || repository.description_display === 'original');
  const hasLegacyTagsPin =
    !resetFlags.tags && (repository.tags_display === 'ai' || repository.tags_display === 'topics');

  const showDescriptionReset = modes.description !== 'auto' || hasLegacyDescriptionPin;
  const showCategoryReset = modes.category === 'custom';
  const showTagsReset = modes.tags !== 'auto' || hasLegacyTagsPin;

  const renderModeBadge = (mode: FieldMode | CategoryMode) => {
    if (mode === 'hidden') {
      return (
        <span className="inline-flex h-5 items-center rounded-full bg-destructive-tint px-2 text-label-sm font-medium text-destructive">
          {t('repositoryEditModal.hidden')}
        </span>
      );
    }
    if (mode === 'custom') {
      return (
        <span className="inline-flex h-5 items-center rounded-full bg-accent-tint px-2 text-label-sm font-medium text-accent-text">
          {t('repositoryEditModal.custom')}
        </span>
      );
    }
    return (
      <span className="inline-flex h-5 items-center rounded-full bg-fill-hover px-2 text-label-sm font-medium text-secondary">
        {t('repositoryEditModal.auto')}
      </span>
    );
  };

  const sectionClass = 'rounded-lg bg-raised p-3.5 shadow-elev-0 space-y-2.5';
  const headerClass = 'flex items-center justify-between gap-2';
  const headerLeftClass = 'flex items-center gap-2 min-w-0';
  const headerRightClass = 'flex items-center gap-2 shrink-0';
  const resetButtonClass =
    'h-6 gap-1 rounded-sm px-2 text-label-sm font-medium text-secondary hover:bg-fill-hover hover:text-foreground';
  const inputClass = 'h-control-lg w-full text-label';
  const textareaClass =
    'min-h-[76px] max-h-[240px] resize-y overflow-y-auto scrollbar-auto text-label leading-[1.5]';
  const tagClass =
    'inline-flex h-6 items-center gap-1 rounded-full bg-fill-hover px-2.5 text-label-sm text-secondary';

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      hasUnsavedChanges={hasChanges}
      title={t('repositoryEditModal.edit-repository-info')}
      maxWidth="max-w-[780px]"
      scrollable
      contentClassName="p-4"
      onOverlayPointerDown={onOutsideDismiss}
      onPointerDownOutside={(event, requestClose) => {
        // Keep the overlay mounted through this click sequence. Otherwise the
        // follow-up click can be retargeted to the repository card and open README.
        onOutsideDismiss?.();
        deferOutsideDismiss(event, requestClose);
      }}
      footer={({ requestClose }) => (
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="md" onClick={requestClose}>
            <X className="size-3.5" />
            <span>{t('repositoryEditModal.cancel')}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => void handleSave()}
            disabled={!hasChanges}
          >
            <Save className="size-3.5" />
            <span>{t('repositoryEditModal.save')}</span>
          </Button>
        </div>
      )}
    >
      <div className="space-y-3">
        {/* Repository Summary Row */}
        <div className="flex items-center gap-3 rounded-lg bg-raised px-3.5 py-2.5 shadow-elev-0">
          <Avatar
            src={repository.owner.avatar_url}
            alt={repository.owner.login}
            fallbackName={repository.owner.login}
            className="size-9 rounded-sm shadow-elev-0"
          />
          <div className="min-w-0 flex-1">
            <h4 className="truncate text-label-lg font-medium text-foreground">
              {repository.name}
            </h4>
            <p className="truncate font-mono text-label-sm text-tertiary">
              {repository.owner.login}
            </p>
          </div>
          {repository.description && (
            <div className="hidden max-w-xs truncate text-label-sm text-secondary sm:block">
              {repository.description}
            </div>
          )}
        </div>

        {/* Adoption Status & Starred Baseline Version Section */}
        <section className={sectionClass} data-testid="edit-section-adoption">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <Bookmark className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <span className="text-label font-medium text-foreground">
                {t('adoption.section-title')}
              </span>
            </div>
          </div>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-label={t('adoption.section-title')}
          >
            {ADOPTION_STATUSES.map((statusOption) => {
              const meta = ADOPTION_STATUS_META[statusOption];
              const isSelected = formData.adoptionStatus === statusOption;
              return (
                <button
                  key={statusOption}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  data-testid={`edit-adoption-status-${statusOption}`}
                  onClick={() => setFormData((prev) => ({ ...prev, adoptionStatus: statusOption }))}
                  className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-caption font-medium transition-colors ${
                    isSelected
                      ? meta.pillClassName
                      : 'border-subtle bg-paper text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                >
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${meta.dotClassName}`}
                    aria-hidden="true"
                  />
                  <span>{t(`adoption.status-${statusOption}`)}</span>
                </button>
              );
            })}
          </div>
          <div className="pt-1">
            <label
              htmlFor="repo-edit-starred-version"
              className="mb-1 block text-caption text-secondary"
            >
              {t('adoption.starred-version-label')}
            </label>
            <Input
              id="repo-edit-starred-version"
              value={formData.starredVersion}
              onChange={(event) =>
                setFormData((prev) => ({ ...prev, starredVersion: event.target.value }))
              }
              placeholder={t('adoption.starred-version-placeholder')}
              className={`${inputClass} font-mono`}
              data-testid="edit-starred-version-input"
            />
          </div>
        </section>

        {/* Alias Section */}
        <section className={sectionClass} data-testid="edit-section-alias">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <Bookmark className="size-3.5 shrink-0 text-accent-text" />
              <span className="text-label font-medium text-foreground">
                {t('repositoryEditModal.custom-alias')}
              </span>
            </div>
            <div className={headerRightClass}>
              {formData.alias.trim().length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFormData((prev) => ({ ...prev, alias: '' }));
                  }}
                  className={resetButtonClass}
                >
                  <X className="size-3" />
                  <span>{t('repositoryEditModal.clear-alias')}</span>
                </Button>
              )}
            </div>
          </div>
          <Input
            aria-label={t('repositoryEditModal.custom-alias')}
            type="text"
            value={formData.alias}
            onChange={(e) => setFormData((prev) => ({ ...prev, alias: e.target.value }))}
            className={inputClass}
            placeholder={t('repositoryEditModal.custom-alias-placeholder')}
            maxLength={80}
          />
          <p className="text-label-sm text-tertiary">
            {t('repositoryEditModal.custom-alias-hint')}
          </p>
        </section>

        {/* Personal Markdown Notes Section */}
        <section className={sectionClass} data-testid="edit-section-notes">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <StickyNote className="size-3.5 shrink-0 text-accent-text" />
              <span className="text-label font-medium text-foreground">
                {t('repositoryEditModal.personal-notes')}
              </span>
            </div>
            <div className={headerRightClass}>
              {formData.notes.trim().length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFormData((prev) => ({ ...prev, notes: '' }));
                  }}
                  className={resetButtonClass}
                >
                  <X className="size-3" />
                  <span>{t('repositoryEditModal.clear-notes')}</span>
                </Button>
              )}
              <span className="text-label-sm font-normal text-tertiary tabular-nums">
                {formData.notes.length > 0
                  ? t('app:repositoryEditModal.char-count', { count: formData.notes.length })
                  : t('repositoryEditModal.empty')}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-tertiary">
                {t('repositoryEditModal.notes-editor-label')}
              </span>
              <Textarea
                ref={notesTextareaRef}
                aria-label={t('repositoryEditModal.personal-notes')}
                value={formData.notes}
                onChange={(e) => setFormData((prev) => ({ ...prev, notes: e.target.value }))}
                className="min-h-[168px] max-h-[300px] resize-y overflow-y-auto scrollbar-auto font-mono text-label-sm leading-relaxed"
                rows={7}
                placeholder={t('repositoryEditModal.personal-notes-placeholder')}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-caption font-medium text-tertiary">
                {t('repositoryEditModal.notes-preview-label')}
              </span>
              <div className="min-h-[168px] max-h-[300px] overflow-y-auto scrollbar-auto rounded-md border border-subtle bg-sunken/60 p-3">
                {formData.notes.trim() ? (
                  <MarkdownRenderer content={formData.notes} fontSize="small" breaks />
                ) : (
                  <p className="text-label-sm text-tertiary">
                    {t('repositoryEditModal.notes-preview-empty')}
                  </p>
                )}
              </div>
            </div>
          </div>
          <p className="text-label-sm text-tertiary">
            {t('repositoryEditModal.personal-notes-hint')}
          </p>
        </section>

        {/* Description Section */}
        <section className={sectionClass} data-testid="edit-section-description">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <PenLine className="size-3.5 shrink-0 text-accent-text" />
              <span className="text-label font-medium text-foreground">
                {t('repositoryEditModal.description')}
              </span>
              {renderModeBadge(modes.description)}
            </div>
            <div className={headerRightClass}>
              {showDescriptionReset && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    resetDescriptionToAuto();
                  }}
                  className={resetButtonClass}
                >
                  <RotateCcw className="size-3" />
                  <span>{t('repositoryEditModal.reset-to-auto')}</span>
                </Button>
              )}
              <span className="text-label-sm font-normal text-tertiary tabular-nums">
                {formData.description.length > 0
                  ? t('app:repositoryEditModal.char-count', { count: formData.description.length })
                  : t('repositoryEditModal.empty')}
              </span>
              <DropdownMenu>
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6 rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                          aria-label={`${t('repositoryEditModal.description')} ${t('repositoryEditModal.more-options')}`}
                        >
                          <Ellipsis className="size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {`${t('repositoryEditModal.description')} ${t('repositoryEditModal.more-options')}`}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <DropdownMenuContent align="end">
                  {modes.description !== 'hidden' ? (
                    <DropdownMenuItem
                      onSelect={hideDescriptionOnCard}
                      className="text-destructive focus:bg-destructive-tint focus:text-destructive"
                    >
                      <EyeOff className="size-3.5 text-destructive" />
                      <span>{t('repositoryEditModal.hide-on-card')}</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onSelect={resetDescriptionToAuto}>
                      <RotateCcw className="size-3.5" />
                      <span>{t('repositoryEditModal.restore-auto')}</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <Textarea
            aria-label={t('repositoryEditModal.custom-description')}
            value={formData.description}
            onChange={(e) => {
              setFormData((prev) => ({ ...prev, description: e.target.value }));
              setModes((prev) => ({ ...prev, description: 'custom' }));
              setResetFlags((prev) => ({ ...prev, description: false }));
            }}
            className={textareaClass}
            rows={3}
            placeholder={t('repositoryEditModal.enter-custom-description')}
          />

          {modes.description === 'hidden' ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive">
              <p className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                <span>{t('repositoryEditModal.description-hidden-notice')}</span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  resetDescriptionToAuto();
                }}
                className="h-6 shrink-0 gap-1 rounded-sm px-2 text-label-sm font-medium text-destructive hover:bg-destructive/10"
              >
                <RotateCcw className="size-3" />
                <span>{t('repositoryEditModal.restore-auto')}</span>
              </Button>
            </div>
          ) : modes.description === 'custom' && (formData.description || '').trim() === '' ? (
            <div className="rounded-md bg-sunken px-3 py-2 text-label-sm text-secondary">
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 size-3.5 shrink-0 text-accent-text" />
                <span>{t('repositoryEditModal.description-empty-fallback-hint')}</span>
              </p>
            </div>
          ) : modes.description === 'auto' ? (
            <p className="text-label-sm text-tertiary">
              {t('repositoryEditModal.description-auto-hint')}
            </p>
          ) : null}
        </section>

        {/* Category Section */}
        <section className={sectionClass} data-testid="edit-section-category">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <FolderOpen className="size-3.5 shrink-0 text-status-green" />
              <span className="text-label font-medium text-foreground">
                {t('repositoryEditModal.category')}
              </span>
              {renderModeBadge(modes.category)}
            </div>
            <div className={headerRightClass}>
              {showCategoryReset && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    resetCategoryToAuto();
                  }}
                  className={resetButtonClass}
                >
                  <RotateCcw className="size-3" />
                  <span>{t('repositoryEditModal.reset-to-auto')}</span>
                </Button>
              )}
            </div>
          </div>

          <CategoryCombobox
            categories={allCategories}
            value={formData.category}
            ariaLabel={t('repositoryEditModal.category')}
            placeholder={t('repositoryEditModal.select-category')}
            emptyOptionLabel={t('repositoryEditModal.select-category')}
            className={inputClass}
            onValueChange={(newCategory) => {
              if (newCategory !== '' && newCategory.trim().toLowerCase() === 'none') return;
              const nextCategory = newCategory;
              const aiCat = getAICategory(repository, allCategories);
              const defaultCat = getDefaultCategory(repository, allCategories);
              const matchesAuto =
                nextCategory !== '' && (nextCategory === aiCat || nextCategory === defaultCat);
              setFormData((prev) => ({
                ...prev,
                category: nextCategory,
                categoryLocked: nextCategory ? prev.categoryLocked : false,
              }));
              setModes((prev) => ({ ...prev, category: matchesAuto ? 'auto' : 'custom' }));
            }}
          />

          {/* Compact horizontal Category Lock row */}
          <label
            className={`flex items-center justify-between gap-2 pt-0.5 ${
              formData.category ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
            }`}
          >
            <span className="flex items-center gap-2 text-label-sm text-secondary">
              {formData.categoryLocked && formData.category ? (
                <Lock className="size-3.5 shrink-0 text-warning" />
              ) : (
                <LockOpen className="size-3.5 shrink-0 text-tertiary" />
              )}
              <span>{t('repositoryEditModal.lock-category-during-sync')}</span>
            </span>
            <Checkbox
              checked={formData.categoryLocked && !!formData.category}
              onCheckedChange={(checked) => {
                if (!formData.category) return;
                setFormData((prev) => ({ ...prev, categoryLocked: checked === true }));
              }}
              disabled={!formData.category}
              aria-label={t('repositoryEditModal.category-lock')}
            />
          </label>
        </section>

        {/* Tags Section */}
        <section className={sectionClass} data-testid="edit-section-tags">
          <div className={headerClass}>
            <div className={headerLeftClass}>
              <Tag className="size-3.5 shrink-0 text-tertiary" />
              <span className="text-label font-medium text-foreground">
                {t('repositoryEditModal.tags')}
              </span>
              {renderModeBadge(modes.tags)}
            </div>
            <div className={headerRightClass}>
              {showTagsReset && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    resetTagsToAuto();
                  }}
                  className={resetButtonClass}
                >
                  <RotateCcw className="size-3" />
                  <span>{t('repositoryEditModal.reset-to-auto')}</span>
                </Button>
              )}
              <span className="text-label-sm font-normal text-tertiary tabular-nums">
                {formData.tags.length > 0
                  ? `${formData.tags.length} ${t('repositoryEditModal.tags-2')}`
                  : t('repositoryEditModal.no-tags')}
              </span>
              <DropdownMenu>
                <TooltipProvider delayDuration={300}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-6 rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                          aria-label={`${t('repositoryEditModal.tags')} ${t('repositoryEditModal.more-options')}`}
                        >
                          <Ellipsis className="size-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {`${t('repositoryEditModal.tags')} ${t('repositoryEditModal.more-options')}`}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <DropdownMenuContent align="end">
                  {modes.tags !== 'hidden' ? (
                    <DropdownMenuItem
                      onSelect={hideTagsOnCard}
                      className="text-destructive focus:bg-destructive-tint focus:text-destructive"
                    >
                      <EyeOff className="size-3.5 text-destructive" />
                      <span>{t('repositoryEditModal.hide-on-card')}</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onSelect={resetTagsToAuto}>
                      <RotateCcw className="size-3.5" />
                      <span>{t('repositoryEditModal.restore-auto')}</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {formData.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {formData.tags.map((tag, index) => (
                <span key={`${tag}-${index}`} className={tagClass}>
                  <span>{tag}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveTag(tag);
                    }}
                    className="size-4 rounded-xs p-0 text-tertiary hover:text-foreground"
                    title={t('repositoryEditModal.remove')}
                    aria-label={t('repositoryEditModal.remove-tag-tag', { tag })}
                  >
                    <X className="size-3" />
                  </Button>
                </span>
              ))}
            </div>
          )}

          {modes.tags === 'hidden' ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-destructive-tint px-3 py-2 text-label-sm text-destructive">
              <p className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                <span>{t('repositoryEditModal.tags-hidden-notice')}</span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  resetTagsToAuto();
                }}
                className="h-6 shrink-0 gap-1 rounded-sm px-2 text-label-sm font-medium text-destructive hover:bg-destructive/10"
              >
                <RotateCcw className="size-3" />
                <span>{t('repositoryEditModal.restore-auto')}</span>
              </Button>
            </div>
          ) : modes.tags === 'custom' && formData.tags.length === 0 ? (
            <div className="rounded-md bg-sunken px-3 py-2 text-label-sm text-secondary">
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 size-3.5 shrink-0 text-accent-text" />
                <span>{t('repositoryEditModal.tags-empty-fallback-hint')}</span>
              </p>
            </div>
          ) : null}

          <div className="flex items-center gap-2">
            <Input
              aria-label={t('repositoryEditModal.add-custom-tag')}
              type="text"
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={handleKeyPress}
              className={inputClass}
              placeholder={t('repositoryEditModal.add-custom-tag-2')}
            />
            <IconTooltipButton
              label={t('repositoryEditModal.add-tag')}
              side="top"
              variant="secondary"
              size="lg"
              onClick={(e) => {
                e.stopPropagation();
                handleAddTag();
              }}
              disabled={!pendingTag || isDuplicatePendingTag}
            >
              <Plus className="size-4" />
            </IconTooltipButton>
          </div>
          {isDuplicatePendingTag ? (
            <p
              data-testid="edit-tag-duplicate-hint"
              className="flex items-center gap-1.5 text-label-sm text-warning"
            >
              <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('repositoryEditModal.tag-already-exists', { tag: pendingTag })}</span>
            </p>
          ) : hasPendingNewTag ? (
            <p
              data-testid="edit-tag-pending-hint"
              className="flex items-center gap-1.5 text-label-sm text-accent-text"
            >
              <Info className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('repositoryEditModal.pending-tag-save-hint', { tag: pendingTag })}</span>
            </p>
          ) : null}
        </section>
      </div>
    </Modal>
  );
};
