import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  PenLine,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import type { Category } from '../../../types';
import type { LocalAutoRule, LocalRuleDryRunSummary } from '../../../types/localRule';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { useT } from '../../../i18n/useT';
import { buildLocalRuleCommitPlan, evaluateLocalRulesDryRun } from '../application/localRuleEngine';
import { Button } from '../../../components/ui/button';
import { Switch } from '../../../components/ui/switch';
import { Badge } from '../../../components/ui/badge';
import {
  SettingsCard,
  SettingsDivider,
  SettingsSection,
} from '../../../components/settings/SettingsPrimitives';
import { LocalRuleEditorModal } from './LocalRuleEditorModal';
import { LocalRuleDryRunModal } from './LocalRuleDryRunModal';

export interface LocalRulesSectionProps {
  categories: Category[];
}

export const LocalRulesSection: React.FC<LocalRulesSectionProps> = ({ categories }) => {
  const t = useT('repositories');
  const { confirm, toast, toastUndo } = useDialog();

  const repositories = useAppStore((state) => state.repositories);
  const releaseSubscriptions = useAppStore((state) => state.releaseSubscriptions);
  const localAutoRules = useAppStore((state) => state.localAutoRules);
  const localRuleSettings = useAppStore((state) => state.localRuleSettings);
  const localRuleUndoSnapshot = useAppStore((state) => state.localRuleUndoSnapshot);
  const addLocalAutoRule = useAppStore((state) => state.addLocalAutoRule);
  const updateLocalAutoRule = useAppStore((state) => state.updateLocalAutoRule);
  const deleteLocalAutoRule = useAppStore((state) => state.deleteLocalAutoRule);
  const duplicateLocalAutoRule = useAppStore((state) => state.duplicateLocalAutoRule);
  const reorderLocalAutoRules = useAppStore((state) => state.reorderLocalAutoRules);
  const setLocalRuleSettings = useAppStore((state) => state.setLocalRuleSettings);
  const applyLocalRuleBatch = useAppStore((state) => state.applyLocalRuleBatch);
  const undoLastLocalRuleBatch = useAppStore((state) => state.undoLastLocalRuleBatch);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<LocalAutoRule | null>(null);
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [dryRunSummary, setDryRunSummary] = useState<LocalRuleDryRunSummary | null>(null);

  const categoryNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [categories]);

  const enabledRulesCount = useMemo(
    () => localAutoRules.filter((rule) => rule.enabled).length,
    [localAutoRules],
  );

  const handleOpenCreate = () => {
    setEditingRule(null);
    setEditorOpen(true);
  };

  const handleOpenEdit = (rule: LocalAutoRule) => {
    setEditingRule(rule);
    setEditorOpen(true);
  };

  const handleSaveRule = (rule: LocalAutoRule) => {
    if (editingRule) {
      updateLocalAutoRule(rule.id, rule);
      toast(t('localRules.toast-rule-updated'), 'success');
    } else {
      addLocalAutoRule(rule);
      toast(t('localRules.toast-rule-created'), 'success');
    }
  };

  const handleDeleteRule = async (rule: LocalAutoRule) => {
    const confirmed = await confirm(
      t('localRules.delete-confirm-title'),
      t('localRules.delete-confirm-body', { name: rule.name }),
      { type: 'danger' },
    );
    if (!confirmed) return;
    deleteLocalAutoRule(rule.id);
    toast(t('localRules.toast-rule-deleted'), 'info');
  };

  const handleMoveRule = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= localAutoRules.length) return;
    const ids = localAutoRules.map((rule) => rule.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(target, 0, moved);
    reorderLocalAutoRules(ids);
  };

  const handleRunDryRun = () => {
    const summary = evaluateLocalRulesDryRun(repositories, localAutoRules, {
      existingReleaseSubscriptions: releaseSubscriptions,
    });
    setDryRunSummary(summary);
    setDryRunOpen(true);
  };

  const handleApplyDryRun = () => {
    if (!dryRunSummary || dryRunSummary.changedCount === 0) return;
    const { patches, subscribeRepoIds, snapshot } = buildLocalRuleCommitPlan(
      dryRunSummary.diffs,
      repositories,
      localAutoRules,
    );
    if (patches.length === 0 && subscribeRepoIds.length === 0) return;
    applyLocalRuleBatch(patches, subscribeRepoIds, snapshot);
    const affectedCount = Math.max(patches.length, subscribeRepoIds.length);
    const message = t('localRules.toast-applied', { count: affectedCount });
    if (toastUndo) {
      toastUndo(
        message,
        () => {
          const restored = undoLastLocalRuleBatch();
          if (restored) {
            toast(
              t('localRules.toast-undone', {
                count: Math.max(
                  restored.entries.length,
                  restored.addedReleaseSubscriptionIds.length,
                ),
              }),
              'info',
            );
          }
        },
        { type: 'success', undoLabel: t('localRules.undo-last-apply') },
      );
    } else {
      toast(message, 'success');
    }
  };

  const handleUndoLastBatch = () => {
    const restored = undoLastLocalRuleBatch();
    if (restored) {
      toast(
        t('localRules.toast-undone', {
          count: Math.max(restored.entries.length, restored.addedReleaseSubscriptionIds.length),
        }),
        'info',
      );
    }
  };

  return (
    <SettingsSection
      title={
        <span className="inline-flex items-center gap-1.5">
          <span>{t('localRules.section-title')}</span>
          <span className="tabular-nums text-tertiary">({localAutoRules.length})</span>
        </span>
      }
      description={t('localRules.section-description')}
      actions={
        <div className="flex flex-wrap items-center gap-1.5">
          {localRuleUndoSnapshot && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={handleUndoLastBatch}
              data-testid="local-rules-undo-btn"
            >
              <Undo2 className="size-3.5" aria-hidden="true" />
              <span>{t('localRules.undo-last-apply')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={enabledRulesCount === 0 || repositories.length === 0}
            onClick={handleRunDryRun}
            data-testid="local-rules-dry-run-btn"
          >
            <Play className="size-3.5" aria-hidden="true" />
            <span>{t('localRules.dry-run-preview')}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            className="gap-1.5"
            onClick={handleOpenCreate}
            data-testid="local-rules-create-btn"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>{t('localRules.new-rule')}</span>
          </Button>
        </div>
      }
    >
      {/* Execution Triggers */}
      <SettingsCard className="space-y-3 p-3.5" data-testid="local-rules-section">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-body-sm font-medium text-foreground">
              {t('localRules.auto-run-after-sync-title')}
            </p>
            <p className="text-caption text-secondary">
              {t('localRules.auto-run-after-sync-desc')}
            </p>
          </div>
          <Switch
            checked={localRuleSettings.autoRunAfterSync}
            onCheckedChange={(checked) =>
              setLocalRuleSettings({ autoRunAfterSync: Boolean(checked) })
            }
            aria-label={t('localRules.auto-run-after-sync-title')}
          />
        </div>

        <SettingsDivider />

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-body-sm font-medium text-foreground">
              {t('localRules.run-before-ai-title')}
            </p>
            <p className="text-caption text-secondary">{t('localRules.run-before-ai-desc')}</p>
          </div>
          <Switch
            checked={localRuleSettings.runBeforeAiAnalysis}
            onCheckedChange={(checked) =>
              setLocalRuleSettings({ runBeforeAiAnalysis: Boolean(checked) })
            }
            aria-label={t('localRules.run-before-ai-title')}
          />
        </div>
      </SettingsCard>

      {/* Rule List */}
      {localAutoRules.length === 0 ? (
        <SettingsCard className="flex flex-col items-center justify-center p-6 text-center">
          <Sparkles className="mb-2 size-6 text-tertiary" aria-hidden="true" />
          <p className="text-body-sm font-medium text-foreground">{t('localRules.empty-title')}</p>
          <p className="mt-1 max-w-md text-caption text-secondary">{t('localRules.empty-desc')}</p>
        </SettingsCard>
      ) : (
        <SettingsCard className="divide-y divide-subtle overflow-hidden">
          {localAutoRules.map((rule, index) => {
            const categoryLabel = rule.actions.assignCategory
              ? (categoryNameById.get(rule.actions.assignCategory) ?? rule.actions.assignCategory)
              : null;
            return (
              <div
                key={rule.id}
                data-testid={`local-rule-row-${rule.id}`}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Switch
                    checked={rule.enabled}
                    onCheckedChange={(checked) =>
                      updateLocalAutoRule(rule.id, { enabled: Boolean(checked) })
                    }
                    aria-label={rule.name}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`truncate text-body-sm font-medium ${
                          rule.enabled ? 'text-foreground' : 'text-tertiary line-through'
                        }`}
                      >
                        {rule.name}
                      </span>
                      <Badge variant="outline" className="text-[11px]">
                        {rule.combinator === 'ALL'
                          ? t('localRules.badge-match-all')
                          : t('localRules.badge-match-any')}
                      </Badge>
                      {categoryLabel && (
                        <Badge variant="secondary" className="text-[11px]">
                          {categoryLabel}
                        </Badge>
                      )}
                      {rule.actions.addTags && rule.actions.addTags.length > 0 && (
                        <Badge variant="outline" className="text-[11px]">
                          +{rule.actions.addTags.length} {t('localRules.badge-tags')}
                        </Badge>
                      )}
                      {rule.actions.setAdoptionStatus && (
                        <Badge variant="secondary" className="text-[11px]">
                          {t(`adoption.status-${rule.actions.setAdoptionStatus}`)}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-caption text-tertiary">
                      {t('localRules.conditions-summary', { count: rule.conditions.length })}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === 0}
                    onClick={() => handleMoveRule(index, -1)}
                    aria-label={t('localRules.move-up')}
                  >
                    <ArrowUp className="size-3.5 text-secondary" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={index === localAutoRules.length - 1}
                    onClick={() => handleMoveRule(index, 1)}
                    aria-label={t('localRules.move-down')}
                  >
                    <ArrowDown className="size-3.5 text-secondary" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => duplicateLocalAutoRule(rule.id)}
                    aria-label={t('localRules.duplicate-rule')}
                  >
                    <Copy className="size-3.5 text-secondary" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => handleOpenEdit(rule)}
                    aria-label={t('localRules.edit-rule')}
                  >
                    <PenLine className="size-3.5 text-secondary" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => void handleDeleteRule(rule)}
                    aria-label={t('localRules.delete-rule')}
                  >
                    <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </SettingsCard>
      )}

      <LocalRuleEditorModal
        isOpen={editorOpen}
        onClose={() => setEditorOpen(false)}
        initialRule={editingRule}
        categories={categories}
        onSave={handleSaveRule}
      />

      <LocalRuleDryRunModal
        isOpen={dryRunOpen}
        onClose={() => setDryRunOpen(false)}
        summary={dryRunSummary}
        categories={categories}
        onApply={handleApplyDryRun}
      />
    </SettingsSection>
  );
};
