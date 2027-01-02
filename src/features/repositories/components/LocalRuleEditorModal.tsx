import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, TriangleAlert } from 'lucide-react';
import { ADOPTION_STATUSES, type AdoptionStatus, type Category } from '../../../types';
import type {
  LocalAutoRule,
  LocalRuleCombinator,
  LocalRuleCondition,
  LocalRuleConditionField,
  LocalRuleOperator,
} from '../../../types/localRule';
import {
  MAX_LOCAL_RULE_REGEX_LENGTH,
  validateSafeLocalRuleRegex,
} from '../application/localRuleEngine';
import { useT } from '../../../i18n/useT';
import { Modal } from '../../../components/Modal';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Checkbox } from '../../../components/ui/checkbox';
import { FormField } from '../../../components/ui/form-field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { cn } from '../../../lib/utils';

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
  'adoption_status',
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
  adoption_status: ['equals', 'not_equals', 'in_list'],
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

type ConditionErrorCode =
  | 'value_required'
  | 'number_invalid'
  | 'secondary_required'
  | 'secondary_invalid'
  | 'regex_unsafe_redos'
  | 'regex_too_long'
  | 'regex_invalid_syntax';

interface ConditionValidationErrors {
  primary?: ConditionErrorCode;
  secondary?: ConditionErrorCode;
}

interface RuleValidationResult {
  nameError: boolean;
  conditionsEmpty: boolean;
  actionError: boolean;
  conditionErrors: Record<number, ConditionValidationErrors>;
  hasErrors: boolean;
}

function isValidNonNegativeNumber(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0;
}

function validateRuleDraft(rule: LocalAutoRule): RuleValidationResult {
  const nameError = !rule.name.trim();
  const conditionsEmpty = rule.conditions.length === 0;
  const conditionErrors: Record<number, ConditionValidationErrors> = {};

  rule.conditions.forEach((cond, idx) => {
    if (cond.operator === 'is_true' || cond.operator === 'is_false') return;
    const entry: ConditionValidationErrors = {};

    if (!cond.value.trim()) {
      entry.primary = 'value_required';
    } else if (cond.field === 'stargazers_count') {
      if (!isValidNonNegativeNumber(cond.value)) {
        entry.primary = 'number_invalid';
      }
    } else if (cond.operator === 'regex') {
      const res = validateSafeLocalRuleRegex(cond.value);
      if (!res.valid) {
        entry.primary =
          res.errorCode === 'unsafe_redos'
            ? 'regex_unsafe_redos'
            : res.errorCode === 'too_long'
              ? 'regex_too_long'
              : 'regex_invalid_syntax';
      }
    }

    if (cond.field === 'stargazers_count' && cond.operator === 'between') {
      const secondaryRaw = (cond.secondaryValue ?? '').trim();
      if (!secondaryRaw) {
        entry.secondary = 'secondary_required';
      } else if (!isValidNonNegativeNumber(secondaryRaw)) {
        entry.secondary = 'secondary_invalid';
      }
    }

    if (entry.primary || entry.secondary) {
      conditionErrors[idx] = entry;
    }
  });

  const hasAction =
    Boolean(rule.actions.assignCategory) ||
    Boolean(rule.actions.addTags && rule.actions.addTags.length > 0) ||
    Boolean(rule.actions.lockCategory) ||
    Boolean(rule.actions.subscribeRelease) ||
    Boolean(rule.actions.setAdoptionStatus);
  const actionError = !hasAction;

  return {
    nameError,
    conditionsEmpty,
    actionError,
    conditionErrors,
    hasErrors:
      nameError || conditionsEmpty || actionError || Object.keys(conditionErrors).length > 0,
  };
}

const NONE_SELECT_VALUE = '__none__';

function parseTagsInput(tagsInput: string): string[] {
  return tagsInput
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function serializeRuleSnapshot(rule: LocalAutoRule, tagsInput: string): string {
  return JSON.stringify({
    name: rule.name,
    enabled: rule.enabled,
    combinator: rule.combinator,
    conditions: rule.conditions.map((cond) => ({
      field: cond.field,
      operator: cond.operator,
      value: cond.value,
      secondaryValue: cond.secondaryValue ?? '',
    })),
    actions: {
      assignCategory: rule.actions.assignCategory || null,
      addTags: parseTagsInput(tagsInput),
      lockCategory: Boolean(rule.actions.lockCategory),
      subscribeRelease: Boolean(rule.actions.subscribeRelease),
      setAdoptionStatus: rule.actions.setAdoptionStatus || null,
    },
    stopOnMatch: rule.stopOnMatch,
    tagsInput,
  });
}

export const LocalRuleEditorModal: React.FC<LocalRuleEditorModalProps> = ({
  isOpen,
  onClose,
  initialRule,
  categories,
  onSave,
}) => {
  const t = useT('repositories');
  const [initialState] = useState(() => {
    const rule = initialRule ? structuredClone(initialRule) : createEmptyLocalAutoRule();
    const tags = (rule.actions.addTags ?? []).join(', ');
    return {
      rule,
      tags,
      snapshot: serializeRuleSnapshot(rule, tags),
    };
  });
  const [draft, setDraft] = useState<LocalAutoRule>(initialState.rule);
  const [tagsInput, setTagsInput] = useState<string>(initialState.tags);
  const [initialSnapshot, setInitialSnapshot] = useState<string>(initialState.snapshot);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const next = initialRule ? structuredClone(initialRule) : createEmptyLocalAutoRule();
    const nextTagsInput = (next.actions.addTags ?? []).join(', ');
    setDraft(next);
    setTagsInput(nextTagsInput);
    setInitialSnapshot(serializeRuleSnapshot(next, nextTagsInput));
    setSubmitAttempted(false);
  }, [initialRule, isOpen]);

  const parsedTags = useMemo(() => parseTagsInput(tagsInput), [tagsInput]);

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

  const hasUnsavedChanges = useMemo(
    () => serializeRuleSnapshot(ruleToValidate, tagsInput) !== initialSnapshot,
    [initialSnapshot, ruleToValidate, tagsInput],
  );

  const validation = useMemo(() => validateRuleDraft(ruleToValidate), [ruleToValidate]);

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
          } else if (patch.field === 'adoption_status') {
            merged.value = 'inbox';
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
    if (validation.hasErrors) return;
    onSave({
      ...ruleToValidate,
      name: ruleToValidate.name.trim(),
      updatedAt: new Date().toISOString(),
    });
    onClose();
  };

  const renderConditionErrorText = (code: ConditionErrorCode): string => {
    switch (code) {
      case 'regex_unsafe_redos':
        return t('localRules.error-unsafe-regex');
      case 'regex_too_long':
        return t('localRules.error-regex-too-long', { max: MAX_LOCAL_RULE_REGEX_LENGTH });
      case 'regex_invalid_syntax':
        return t('localRules.error-invalid-regex');
      case 'number_invalid':
      case 'secondary_invalid':
        return t('localRules.error-number-invalid');
      case 'secondary_required':
        return t('localRules.error-between-max-required');
      case 'value_required':
      default:
        return t('localRules.error-condition-value-required');
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={initialRule ? t('localRules.edit-rule') : t('localRules.create-rule')}
      maxWidth="max-w-2xl"
      scrollable
      dialogTestId="local-rule-editor-modal"
      hasUnsavedChanges={hasUnsavedChanges}
      footer={({ requestClose }) => (
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="outline" onClick={requestClose}>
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
        </div>
      )}
    >
      <div className="space-y-4">
        {/* Name & Match Mode */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            label={t('localRules.rule-name')}
            labelClassName="text-caption"
            error={
              submitAttempted && validation.nameError
                ? t('localRules.error-name-required')
                : undefined
            }
            errorClassName="text-[11px] text-destructive"
            className="space-y-1"
          >
            {(controlProps) => (
              <Input
                {...controlProps}
                value={draft.name}
                onChange={(event) => setDraft((prev) => ({ ...prev, name: event.target.value }))}
                placeholder={t('localRules.rule-name-placeholder')}
                className={
                  submitAttempted && validation.nameError ? 'border-destructive' : undefined
                }
                data-testid="local-rule-name-input"
              />
            )}
          </FormField>

          <FormField
            label={t('localRules.match-mode')}
            labelClassName="text-caption"
            className="space-y-1"
          >
            {(controlProps) => (
              <Select
                value={draft.combinator}
                onValueChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    combinator: value as LocalRuleCombinator,
                  }))
                }
              >
                <SelectTrigger
                  {...controlProps}
                  className="h-control bg-paper"
                  data-testid="local-rule-match-mode"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">{t('localRules.match-all')}</SelectItem>
                  <SelectItem value="ANY">{t('localRules.match-any')}</SelectItem>
                </SelectContent>
              </Select>
            )}
          </FormField>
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
              const condErr = validation.conditionErrors[idx];
              const isRegexLiveError =
                condErr?.primary === 'regex_unsafe_redos' ||
                condErr?.primary === 'regex_too_long' ||
                condErr?.primary === 'regex_invalid_syntax';
              const showPrimaryError =
                Boolean(condErr?.primary) && (submitAttempted || isRegexLiveError);
              const showSecondaryError = Boolean(condErr?.secondary) && submitAttempted;
              const isListOp = cond.operator === 'contains_any' || cond.operator === 'in_list';

              return (
                <div key={cond.id} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Select
                      value={cond.field}
                      onValueChange={(value) =>
                        handleConditionChange(idx, {
                          field: value as LocalRuleConditionField,
                        })
                      }
                    >
                      <SelectTrigger
                        className="h-8 w-36 shrink-0 bg-raised px-2 text-caption"
                        aria-label={t('localRules.field-label')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FIELDS.map((field) => (
                          <SelectItem key={field} value={field}>
                            {t(`localRules.field-${field}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select
                      value={cond.operator}
                      onValueChange={(value) =>
                        handleConditionChange(idx, {
                          operator: value as LocalRuleOperator,
                        })
                      }
                    >
                      <SelectTrigger
                        className="h-8 w-36 shrink-0 bg-raised px-2 text-caption"
                        aria-label={t('localRules.operator-label')}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {allowedOps.map((op) => (
                          <SelectItem key={op} value={op}>
                            {t(`localRules.op-${op}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {!isBooleanOp &&
                      (cond.field === 'adoption_status' && cond.operator !== 'in_list' ? (
                        <Select
                          value={cond.value || 'inbox'}
                          onValueChange={(value) => handleConditionChange(idx, { value })}
                        >
                          <SelectTrigger
                            aria-label={t('localRules.adoption-status-value-label')}
                            aria-invalid={showPrimaryError || undefined}
                            className={cn(
                              'h-8 flex-1 bg-raised px-2 text-caption',
                              showPrimaryError && 'border-destructive',
                            )}
                            data-testid={`local-rule-cond-value-${idx}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {ADOPTION_STATUSES.map((statusOption) => (
                              <SelectItem key={statusOption} value={statusOption}>
                                {t(`adoption.status-${statusOption}`)}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={cond.value}
                          onChange={(event) =>
                            handleConditionChange(idx, { value: event.target.value })
                          }
                          placeholder={
                            cond.field === 'stargazers_count'
                              ? cond.operator === 'between'
                                ? t('localRules.stars-min-placeholder')
                                : '1000'
                              : isListOp
                                ? t('localRules.value-comma-placeholder')
                                : t('localRules.value-placeholder')
                          }
                          aria-label={
                            cond.field === 'stargazers_count' && cond.operator === 'between'
                              ? t('localRules.stars-min-label')
                              : t('localRules.condition-value-label')
                          }
                          aria-invalid={showPrimaryError}
                          className={`h-8 flex-1 text-caption ${showPrimaryError ? 'border-destructive' : ''}`}
                          data-testid={`local-rule-cond-value-${idx}`}
                        />
                      ))}

                    {cond.operator === 'between' && (
                      <Input
                        value={cond.secondaryValue ?? ''}
                        onChange={(event) =>
                          handleConditionChange(idx, { secondaryValue: event.target.value })
                        }
                        placeholder={t('localRules.stars-max-placeholder')}
                        aria-label={t('localRules.stars-max-label')}
                        aria-invalid={showSecondaryError}
                        className={`h-8 w-28 text-caption ${showSecondaryError ? 'border-destructive' : ''}`}
                        data-testid={`local-rule-cond-secondary-${idx}`}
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

                  {showPrimaryError && condErr?.primary && (
                    <p
                      data-testid={
                        isRegexLiveError
                          ? `local-rule-regex-error-${idx}`
                          : `local-rule-cond-error-${idx}`
                      }
                      className="flex items-center gap-1 text-[11px] text-destructive"
                    >
                      <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
                      <span>{renderConditionErrorText(condErr.primary)}</span>
                    </p>
                  )}

                  {showSecondaryError && condErr?.secondary && (
                    <p
                      data-testid={`local-rule-cond-secondary-error-${idx}`}
                      className="flex items-center gap-1 text-[11px] text-destructive"
                    >
                      <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
                      <span>{renderConditionErrorText(condErr.secondary)}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Actions */}
        <div
          className={`space-y-3 rounded-lg border bg-paper p-3 ${
            submitAttempted && validation.actionError ? 'border-destructive/60' : 'border-subtle'
          }`}
        >
          <span className="block text-caption font-semibold text-foreground">
            {t('localRules.actions-heading')}
          </span>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              label={t('localRules.action-set-category')}
              labelClassName="text-caption font-normal text-secondary"
              className="space-y-1"
            >
              {(controlProps) => (
                <Select
                  value={draft.actions.assignCategory || NONE_SELECT_VALUE}
                  onValueChange={(value) =>
                    setDraft((prev) => ({
                      ...prev,
                      actions: {
                        ...prev.actions,
                        assignCategory: value === NONE_SELECT_VALUE ? undefined : value,
                      },
                    }))
                  }
                >
                  <SelectTrigger
                    {...controlProps}
                    className="h-control bg-raised"
                    data-testid="local-rule-action-category"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE_SELECT_VALUE}>
                      {t('localRules.action-category-none')}
                    </SelectItem>
                    {categories.map((cat) => (
                      <SelectItem key={cat.id} value={cat.id}>
                        {cat.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>

            <FormField
              label={t('localRules.action-add-tags')}
              labelClassName="text-caption font-normal text-secondary"
              className="space-y-1"
            >
              {(controlProps) => (
                <Input
                  {...controlProps}
                  value={tagsInput}
                  onChange={(event) => setTagsInput(event.target.value)}
                  placeholder={t('localRules.action-add-tags-placeholder')}
                  data-testid="local-rule-action-tags"
                />
              )}
            </FormField>

            <FormField
              label={t('localRules.action-set-adoption-status')}
              labelClassName="text-caption font-normal text-secondary"
              className="space-y-1 sm:col-span-2"
            >
              {(controlProps) => (
                <Select
                  value={draft.actions.setAdoptionStatus || NONE_SELECT_VALUE}
                  onValueChange={(value) =>
                    setDraft((prev) => ({
                      ...prev,
                      actions: {
                        ...prev.actions,
                        setAdoptionStatus:
                          value === NONE_SELECT_VALUE ? undefined : (value as AdoptionStatus),
                      },
                    }))
                  }
                >
                  <SelectTrigger
                    {...controlProps}
                    className="h-control bg-raised"
                    data-testid="local-rule-action-adoption-status"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE_SELECT_VALUE}>
                      {t('localRules.action-adoption-none')}
                    </SelectItem>
                    {ADOPTION_STATUSES.map((statusOption) => (
                      <SelectItem key={statusOption} value={statusOption}>
                        {t(`adoption.status-${statusOption}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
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
          {submitAttempted && validation.actionError && (
            <p
              data-testid="local-rule-action-error"
              className="flex items-center gap-1 text-[11px] text-destructive"
            >
              <TriangleAlert className="size-3 shrink-0" aria-hidden="true" />
              <span>{t('localRules.error-action-required')}</span>
            </p>
          )}
        </div>

        {submitAttempted && validation.hasErrors && (
          <div className="rounded-md border border-destructive/30 bg-destructive-tint/40 px-3 py-2 text-caption text-destructive">
            {t('localRules.validation-failed')}
          </div>
        )}
      </div>
    </Modal>
  );
};
