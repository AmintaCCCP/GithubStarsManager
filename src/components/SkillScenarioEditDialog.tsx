import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Search, Trash2, X } from 'lucide-react';
import { Modal } from './Modal';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/badge';
import { useT } from '../i18n/useT';
import { useDialog } from '../hooks/useDialog';
import {
  estimateScenarioTokens,
  type SkillScenario,
} from '../features/skills/application/skillScenarios';
import { isSkillWritableLocal } from '../features/skills/hooks/useSkillScenarios';
import type { UnifiedSkillItem } from '../types/aiSkills';

export interface SkillScenarioEditDialogProps {
  mode?: 'edit' | 'create';
  open?: boolean;
  scenario: SkillScenario | null;
  initialSkillIds?: string[];
  allSkills: UnifiedSkillItem[];
  onClose: () => void;
  onSave: (
    scenarioId: string,
    patch: { name: string; description: string; skillIds: string[] },
  ) => void;
  onCreate?: (payload: { name: string; description: string; skillIds: string[] }) => void;
  onDelete: (scenarioId: string) => void;
}

function getSkillWritabilityKind(
  skill: UnifiedSkillItem,
): 'writable_local' | 'readonly_local' | 'remote_only' {
  if (isSkillWritableLocal(skill)) return 'writable_local';
  if (skill.local) return 'readonly_local';
  return 'remote_only';
}

export const SkillScenarioEditDialog: React.FC<SkillScenarioEditDialogProps> = ({
  mode = 'edit',
  open,
  scenario,
  initialSkillIds,
  allSkills,
  onClose,
  onSave,
  onCreate,
  onDelete,
}) => {
  const t = useT('app');
  const { confirm } = useDialog();

  const isCreateMode = mode === 'create';
  const isDialogOpen = typeof open === 'boolean' ? open : Boolean(scenario);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [skillQuery, setSkillQuery] = useState('');
  const [memberFilter, setMemberFilter] = useState<'all' | 'selected'>('all');

  // `initialSkillIds` seeds the draft once per open. It is read through a ref so a
  // new array identity from the parent (e.g. after a background list refresh) does
  // not re-run the initializer and wipe the name/description the user is typing.
  const initialSkillIdsRef = useRef(initialSkillIds);
  initialSkillIdsRef.current = initialSkillIds;

  useEffect(() => {
    if (!isDialogOpen) return;
    if (isCreateMode) {
      setName('');
      setDescription('');
      setSelectedIds(new Set(initialSkillIdsRef.current ?? []));
      setSkillQuery('');
      setMemberFilter('all');
      return;
    }
    if (!scenario) return;
    setName(scenario.name);
    setDescription(scenario.description || '');
    setSelectedIds(new Set(scenario.skillIds));
    setSkillQuery('');
    setMemberFilter('all');
  }, [isCreateMode, isDialogOpen, scenario]);

  const skillById = useMemo(() => {
    const map = new Map<string, UnifiedSkillItem>();
    for (const s of allSkills) map.set(s.id, s);
    return map;
  }, [allSkills]);

  const selectedWritableLocalCount = useMemo(() => {
    let count = 0;
    for (const id of selectedIds) {
      if (isSkillWritableLocal(skillById.get(id))) count += 1;
    }
    return count;
  }, [selectedIds, skillById]);

  const estimatedTokens = useMemo(() => {
    const draftScenario: SkillScenario = scenario ?? {
      id: 'draft',
      name: name.trim(),
      skillIds: Array.from(selectedIds),
      enabled: false,
      createdAt: '',
      updatedAt: '',
    };
    return estimateScenarioTokens(
      { ...draftScenario, skillIds: Array.from(selectedIds) },
      skillById,
    );
  }, [name, scenario, selectedIds, skillById]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return allSkills.filter((skill) => {
      if (memberFilter === 'selected' && !selectedIds.has(skill.id)) return false;
      if (!q) return true;
      const haystack = [
        skill.name,
        skill.slug,
        skill.description,
        skill.sourceRepo || '',
        ...(skill.aiAnalysis?.tags || []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [allSkills, memberFilter, selectedIds, skillQuery]);

  const toggleSkill = (skillId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(skillId)) {
        next.delete(skillId);
      } else {
        next.add(skillId);
      }
      return next;
    });
  };

  const handleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const s of filteredSkills) next.add(s.id);
      return next;
    });
  };

  const handleClearVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const s of filteredSkills) next.delete(s.id);
      return next;
    });
  };

  const handleSave = () => {
    const trimmedName = name.trim();
    if (!trimmedName) return;
    const payload = {
      name: trimmedName,
      description: description.trim(),
      skillIds: Array.from(selectedIds),
    };
    if (isCreateMode) {
      onCreate?.(payload);
      onClose();
      return;
    }
    if (!scenario) return;
    onSave(scenario.id, payload);
    onClose();
  };

  const handleDelete = async () => {
    if (isCreateMode || !scenario) return;
    const confirmed = await confirm(
      t('aiSkills.scenario-delete-confirm-title'),
      t('aiSkills.scenario-delete-confirm-message', { name: scenario.name }),
      { type: 'danger', confirmText: t('aiSkills.delete-scenario') },
    );
    if (!confirmed) return;
    onDelete(scenario.id);
    onClose();
  };

  const hasChanges = isCreateMode
    ? Boolean(
        name.trim() || description.trim() || selectedIds.size !== (initialSkillIds?.length ?? 0),
      )
    : Boolean(
        scenario &&
        (name.trim() !== scenario.name ||
          description.trim() !== (scenario.description || '') ||
          selectedIds.size !== scenario.skillIds.length ||
          scenario.skillIds.some((id) => !selectedIds.has(id))),
      );

  const prefilledCount = isCreateMode ? (initialSkillIds?.length ?? 0) : 0;

  return (
    <Modal
      isOpen={isDialogOpen}
      onClose={onClose}
      title={isCreateMode ? t('aiSkills.scenario-create-title') : t('aiSkills.scenario-edit-title')}
      description={
        isCreateMode ? t('aiSkills.scenario-create-subtitle') : t('aiSkills.scenario-edit-subtitle')
      }
      maxWidth="max-w-2xl"
      scrollable
      dialogTestId="skill-scenario-edit-dialog"
      hasUnsavedChanges={hasChanges}
      footer={({ requestClose }) => (
        <div className="flex items-center justify-between gap-2">
          {!isCreateMode ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-destructive/40 text-destructive hover:bg-destructive-tint/40"
              onClick={() => void handleDelete()}
              data-testid="scenario-edit-delete-btn"
            >
              <Trash2 className="size-3.5" />
              <span>{t('aiSkills.delete-scenario')}</span>
            </Button>
          ) : (
            <div />
          )}
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={requestClose}>
              {t('common:githubStatus.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={!name.trim()}
              onClick={handleSave}
              data-testid="scenario-edit-save-btn"
            >
              <Check className="size-3.5" />
              <span>
                {isCreateMode ? t('aiSkills.create-scenario-submit') : t('aiSkills.save-scenario')}
              </span>
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="scenario-edit-name"
              className="block text-caption font-medium text-foreground"
            >
              {t('aiSkills.scenario-name-label')}
            </label>
            <Input
              id="scenario-edit-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('aiSkills.scenario-name-placeholder')}
              data-testid="scenario-edit-name-input"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="scenario-edit-desc"
              className="block text-caption font-medium text-foreground"
            >
              {t('aiSkills.scenario-desc-label')}
            </label>
            <Input
              id="scenario-edit-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('aiSkills.scenario-desc-placeholder')}
              data-testid="scenario-edit-desc-input"
            />
          </div>
        </div>

        {/* Live Member & Context Budget Summary */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-sunken/50 px-3 py-2 text-caption">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="font-medium text-foreground"
              data-testid="scenario-edit-member-summary"
            >
              {t('aiSkills.scenario-members-summary-writable', {
                count: selectedIds.size,
                writable: selectedWritableLocalCount,
                tokens: Math.round(estimatedTokens / 100) / 10,
              })}
            </span>
            {prefilledCount > 0 && selectedIds.size > 0 && (
              <Badge variant="secondary" className="text-[10px]">
                {t('aiSkills.scenario-prefilled-batch', { count: prefilledCount })}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-caption"
              onClick={handleSelectAllVisible}
            >
              {t('aiSkills.select-all-visible')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-caption"
              onClick={handleClearVisible}
            >
              {t('aiSkills.clear-selection')}
            </Button>
          </div>
        </div>

        {/* Search & Filter */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              type="text"
              value={skillQuery}
              onChange={(e) => setSkillQuery(e.target.value)}
              placeholder={t('aiSkills.scenario-search-skills-placeholder')}
              aria-label={t('aiSkills.scenario-search-skills-placeholder')}
              className="h-8 w-full pl-8 pr-8 text-caption"
              data-testid="scenario-edit-skill-search"
            />
            {skillQuery && (
              <button
                type="button"
                onClick={() => setSkillQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
                aria-label={t('aiSkills.clear-search')}
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={memberFilter === 'all' ? 'secondary' : 'ghost'}
              className="h-8 px-2.5 text-caption"
              onClick={() => setMemberFilter('all')}
            >
              {t('aiSkills.status-all')} ({allSkills.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={memberFilter === 'selected' ? 'secondary' : 'ghost'}
              className="h-8 px-2.5 text-caption"
              onClick={() => setMemberFilter('selected')}
            >
              {t('aiSkills.scenario-filter-selected')} ({selectedIds.size})
            </Button>
          </div>
        </div>

        {/* Skills Checkbox List */}
        <div
          className="max-h-72 divide-y divide-subtle overflow-y-auto rounded-md border border-subtle bg-paper"
          data-testid="scenario-edit-skill-list"
        >
          {filteredSkills.length === 0 ? (
            <div className="px-3 py-6 text-center text-caption text-tertiary">
              {t('aiSkills.scenario-no-matching-skills')}
            </div>
          ) : (
            filteredSkills.map((skill) => {
              const checked = selectedIds.has(skill.id);
              const writability = getSkillWritabilityKind(skill);
              return (
                <label
                  key={skill.id}
                  className={`flex cursor-pointer items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-fill-hover/50 ${
                    checked ? 'bg-accent-solid/5' : ''
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSkill(skill.id)}
                    className="mt-0.5 size-3.5 accent-accent-solid"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-label-sm font-medium text-foreground">
                        {skill.name}
                      </span>
                      <Badge
                        variant={writability === 'writable_local' ? 'success' : 'secondary'}
                        className={`shrink-0 text-[10px] ${
                          writability === 'readonly_local' ? 'bg-warning-tint text-warning' : ''
                        }`}
                      >
                        {writability === 'writable_local'
                          ? t('aiSkills.skill-writable-local')
                          : writability === 'readonly_local'
                            ? t('aiSkills.skill-readonly-local')
                            : t('aiSkills.skill-remote-only')}
                      </Badge>
                    </div>
                    <p className="line-clamp-1 text-caption text-tertiary">
                      {skill.description || skill.slug}
                    </p>
                  </div>
                </label>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
};
