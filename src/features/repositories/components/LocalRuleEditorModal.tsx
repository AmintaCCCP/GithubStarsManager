import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, AlertTriangle } from 'lucide-react';
import type { Category } from '../../../types';
import type {
  LocalAutoRule,
  LocalRuleCombinator,
  LocalRuleCondition,
  LocalRuleConditionField,
  LocalRuleOperator,
} from '../../../types/localRule';
import { validateSafeLocalRuleRegex } from '../application/localRuleEngine';
import { useT } from '../../../i18n/useT';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Checkbox } from '../../../components/ui/checkbox';

export interface LocalRuleEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialRule: LocalAutoRule | null;
  categories: Category[];
  onSave: (rule: LocalAutoRule) => void;
}

const FIELDS: LocalRuleConditionField[] = [
  'name',
  'full_name',
  'description',
  'language',
  'topics',
  'license',
  'stargazers_count',
  'archived',
];

const OPERATORS_BY_FIELD: Record<LocalRuleConditionField, LocalRuleOperator[]> = {
  name: ['contains', 'equals', 'starts_with', 'regex', 'not_contains'],
  full_name: ['contains', 'equals', 'starts_with', 'regex', 'not_contains'],
  description: ['contains', 'regex', 'not_contains'],
  language: ['equals', 'not_equals', 'in_list', 'contains'],
  topics: ['contains_any', 'contains', 'not_contains'],
  license: ['equals', 'in_list', 'contains'],
  stargazers_count: ['gte', 'lte', 'between'],
  archived: ['is_true', 'is_false'],
};

function createConditionId(): string {
  return `cond_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function createEmptyLocalAutoRule(): LocalAutoRule {
  const now = new Date().toISOString();
  return {
    id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: '',
    enabled: true,
    combinator: 'ALL',
    conditions: [
      {
        id: createConditionId(),
        field: 'language',
        operator: 'equals',
        value: '',
      },
    ],
    actions: {},
    stopOnMatch: true,
    createdAt: now,
    updatedAt: now,
  };
}

function validateRuleDraft(rule: LocalAutoRule): string[] {
  const errors: string[] = [];
  if (!rule.name.trim()) {
    errors.push('name_required');
  }
  if (rule.conditions.length === 0) {
    errors.push('conditions_required');
  }
  for (const cond of rule.conditions) {
    if (cond.operator === 'is_true' || cond.operator === 'is_false') continue;
    if (!cond.value.trim()) {
      errors.push('condition_value_required');
      continue;
    }
    if (cond.operator === 'regex') {
      const res = validateSafeLocalRuleRegex(cond.value);
      if (!res.valid) {
        errors.push(res.errorCode || 'invalid_regex');
      }
    }
  }
  const hasAction =
    Boolean(rule.actions.assignCategory) ||
    Boolean(rule.actions.addTags && rule.actions.addTags.length > 0) ||
    Boolean(rule.actions.lockCategory) ||
    Boolean(rule.actions.subscribeRelease);
  if (!hasAction) {
    errors.push('action_required');
  }
  return errors;
}

export const LocalRuleEditorModal: React.FC<LocalRuleEditorModalProps> = ({
  isOpen,
  onClose,
  initialRule,
  categories,
  onSave,
}) => {
  const t = useT('repositories');
  const [draft, setDraft] = useState<LocalAutoRule>(
    () => initialRule ?? createEmptyLocalAutoRule(),
  );
  const [tagsInput, setTagsInput] = useState<string>(() =>
    (initialRule?.actions.addTags ?? []).join(', '),
  );
  const [submitAttempted, setSubmitAttempted] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const next = initialRule ? structuredClone(initialRule) : createEmptyLocalAutoRule();
    setDraft(next);
    setTagsInput((next.actions.addTags ?? []).join(', '));
    setSubmitAttempted(false);
  }, [initialRule, isOpen]);

  const parsedTags = useMemo(
    () =>
      tagsInput
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    [tagsInput],
  );

  const ruleToValidate = useMemo<LocalAutoRule>(
    () => ({
      ...draft,
      actions: {
        ...draft.actions,
        addTags: parsedTags.length > 0 ? parsedTags : undefined,
      },
    }),
    [draft, parsedTags],
  );

  const validationErrors = useMemo(() => validateRuleDraft(ruleToValidate), [ruleToValidate]);

  const handleConditionChange = (index: number, patch: Partial<LocalRuleCondition>) => {
    setDraft((prev) => {
      const nextConditions = prev.conditions.map((cond, idx) => {
        if (idx !== index) return cond;
        const merged = { ...cond, ...patch };
        if (patch.field && patch.field !== cond.field) {
          const allowedOps = OPERATORS_BY_FIELD[patch.field];
          if (!allowedOps.includes(merged.operator)) {
            merged.operator = allowedOps[0];
          }
          if (patch.field === 'archived') {
            merged.value = '';
          }
        }
        return merged;
      });
      return { ...prev, conditions: nextConditions };
    });
  };

  const handleAddCondition = () => {
    setDraft((prev) => ({
      ...prev,
      conditions: [
        ...prev.conditions,
        {
          id: createConditionId(),
          field: 'topics',
          operator: 'contains_any',
          value: '',
        },
      ],
    }));
  };

  const handleRemoveCondition = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      conditions: prev.conditions.filter((_, idx) => idx !== index),
    }));
  };

  const handleSave = () => {
    setSubmitAttempted(true);
    if (validationErrors.length > 0) return;
    onSave({
      ...ruleToValidate,
      name: ruleToValidate.name.trim(),
      updatedAt: new Date().toISOString(),
    });
    onClose();
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl" data-testid="local-rule-editor-modal">
        <DialogHeader>
          <DialogTitle>
            {initialRule ? t('localRules.edit-rule') : t('localRules.create-rule')}
          </DialogTitle>
        </DialogHeader>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
          {/* Name & Match Mode */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption font-medium text-foreground">
                {t('localRules.rule-name')}
              </label>
              <Input
                value={draft.name}
                onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                placeholder={t('localRules.rule-name-placeholder')}
                data-testid="local-rule-name-input"
              />
            </div>

            <div>
              <label className="mb-1 block text-caption font-medium text-foreground">
                {t('localRules.match-mode')}
              </label>
              <select
                value={draft.combinator}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    combinator: event.target.value as LocalRuleCombinator,
                  }))
                }
                className="h-control w-full rounded-md border border-default bg-paper px-2.5 text-label text-foreground"
                data-testid="local-rule-match-mode"
              >
                <option value="ALL">{t('localRules.match-all')}</option>
                <option value="ANY">{t('localRules.match-any')}</option>
              </select>
            </div>
          </div>

          {/* Conditions */}
          <div className="space-y-2 rounded-lg border border-subtle bg-paper p-3">
            <div className="flex items-center justify-between">
              <span className="text-caption font-semibold text-foreground">
                {t('localRules.conditions-heading')}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 text-caption"
                onClick={handleAddCondition}
              >
                <Plus className="size-3" aria-hidden="true" />
                <span>{t('localRules.add-condition')}</span>
              </Button>
            </div>

            <div className="space-y-2">
              {draft.conditions.map((cond, idx) => {
                const allowedOps = OPERATORS_BY_FIELD[cond.field];
                const isBooleanOp = cond.operator === 'is_true' || cond.operator === 'is_false';
                const regexCheck =
                  cond.operator === 'regex' && cond.value.trim()
                    ? validateSafeLocalRuleRegex(cond.value)
                    : null;

                return (
                  <div key={cond.id} className="space-y-1">
                    <div className="flex items-center gap-2">
                      <select
                        value={cond.field}
                        onChange={(event) =>
                          handleConditionChange(idx, {
                            field: event.target.value as LocalRuleConditionField,
                          })
                        }
                        className="h-8 w-36 shrink-0 rounded-md border border-default bg-raised px-2 text-caption text-foreground"
                        aria-label={t('localRules.field-label')}
                      >
                        {FIELDS.map((field) => (
                          <option key={field} value={field}>
                            {t(`localRules.field-${field}`)}
                          </option>
                        ))}
                      </select>

                      <select
                        value={cond.operator}
                        onChange={(event) =>
                          handleConditionChange(idx, {
                            operator: event.target.value as LocalRuleOperator,
                          })
                        }
                        className="h-8 w-36 shrink-0 rounded-md border border-default bg-raised px-2 text-caption text-foreground"
                        aria-label={t('localRules.operator-label')}
                      >
                        {allowedOps.map((op) => (
                          <option key={op} value={op}>
                            {t(`localRules.op-${op}`)}
                          </option>
                        ))}
                      </select>

                      {!isBooleanOp && (
                        <Input
                          value={cond.value}
                          onChange={(event) =>
                            handleConditionChange(idx, { value: event.target.value })
                          }
                          placeholder={
                            cond.field === 'stargazers_count'
                              ? '1000'
                              : cond.operator === 'contains_any' || cond.operator === 'in_list'
                                ? t('localRules.value-comma-placeholder')
                                : t('localRules.value-placeholder')
                          }
                          className="h-8 flex-1 text-caption"
                          data-testid={`local-rule-cond-value-${idx}`}
                        />
                      )}

                      {cond.operator === 'between' && (
                        <Input
                          value={cond.secondaryValue ?? ''}
                          onChange={(event) =>
                            handleConditionChange(idx, { secondaryValue: event.target.value })
                          }
                          placeholder="5000"
                          className="h-8 w-24 text-caption"
                        />
                      )}

                      {draft.conditions.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleRemoveCondition(idx)}
                          aria-label={t('localRules.remove-condition')}
                        >
                          <Trash2 className="size-3.5 text-secondary" aria-hidden="true" />
                        </Button>
                      )}
                    </div>

                    {regexCheck && !regexCheck.valid && (
                      <p
                        data-testid={`local-rule-regex-error-${idx}`}
                        className="flex items-center gap-1 text-[11px] text-danger"
                      >
                        <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
                        <span>
                          {regexCheck.errorCode === 'unsafe_redos'
                            ? t('localRules.error-unsafe-regex')
                            : regexCheck.errorCode === 'too_long'
                              ? t('localRules.error-regex-too-long')
                              : t('localRules.error-invalid-regex')}
                        </span>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="space-y-3 rounded-lg border border-subtle bg-paper p-3">
            <span className="block text-caption font-semibold text-foreground">
              {t('localRules.actions-heading')}
            </span>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-caption text-secondary">
                  {t('localRules.action-set-category')}
                </label>
                <select
                  value={draft.actions.assignCategory ?? ''}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      actions: {
                        ...prev.actions,
                        assignCategory: event.target.value || undefined,
                      },
                    }))
                  }
                  className="h-control w-full rounded-md border border-default bg-raised px-2.5 text-label text-foreground"
                  data-testid="local-rule-action-category"
                >
                  <option value="">{t('localRules.action-category-none')}</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-caption text-secondary">
                  {t('localRules.action-add-tags')}
                </label>
                <Input
                  value={tagsInput}
                  onChange={(event) => setTagsInput(event.target.value)}
                  placeholder={t('localRules.action-add-tags-placeholder')}
                  data-testid="local-rule-action-tags"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-caption text-foreground">
                <Checkbox
                  checked={Boolean(draft.actions.lockCategory)}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      actions: { ...prev.actions, lockCategory: Boolean(checked) },
                    }))
                  }
                />
                <span>{t('localRules.action-lock-category')}</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-caption text-foreground">
                <Checkbox
                  checked={Boolean(draft.actions.subscribeRelease)}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({
                      ...prev,
                      actions: { ...prev.actions, subscribeRelease: Boolean(checked) },
                    }))
                  }
                />
                <span>{t('localRules.action-subscribe-releases')}</span>
              </label>

              <label className="inline-flex cursor-pointer items-center gap-2 text-caption text-foreground">
                <Checkbox
                  checked={draft.stopOnMatch}
                  onCheckedChange={(checked) =>
                    setDraft((prev) => ({ ...prev, stopOnMatch: Boolean(checked) }))
                  }
                />
                <span>{t('localRules.stop-on-match')}</span>
              </label>
            </div>
          </div>

          {submitAttempted && validationErrors.length > 0 && (
            <div className="rounded-md border border-danger/30 bg-danger-tint/40 px-3 py-2 text-caption text-danger">
              {t('localRules.validation-failed')}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('localRules.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handleSave}
            data-testid="local-rule-save-btn"
          >
            {t('localRules.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
