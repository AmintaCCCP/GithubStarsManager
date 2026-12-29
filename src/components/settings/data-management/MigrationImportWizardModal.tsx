import React, { useId, useMemo, useRef, useState } from 'react';
import {
  CircleCheck,
  FileUp,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import type { MigrationImportHook } from '../../../features/settings/hooks/useMigrationImport';
import {
  buildMigrationDiffPlan,
  resolveEffectiveMigrationPlan,
} from '../../../features/migration/migrationDiffEngine';
import { useAppStore } from '../../../store/useAppStore';
import { cn } from '../../../lib/utils';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Input } from '../../ui/input';

interface MigrationImportWizardModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  t: TranslateFn;
  migration: MigrationImportHook;
}

const PREVIEW_SAMPLE_LIMIT = 40;

export const MigrationImportWizardModal: React.FC<MigrationImportWizardModalProps> = ({
  open,
  onOpenChange,
  t,
  migration,
}) => {
  const fileInputId = useId();
  const repositories = useAppStore((state) => state.repositories);
  const customCategories = useAppStore((state) => state.customCategories);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('auto');
  const [addNewRepositories, setAddNewRepositories] = useState(true);
  const [mergeTags, setMergeTags] = useState(true);
  const [mergeCategories, setMergeCategories] = useState(true);
  const [mergeNotes, setMergeNotes] = useState(true);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragCounterRef = useRef(0);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      migration.resetPreview();
      setSelectedProviderId('auto');
      setIsDragOver(false);
      dragCounterRef.current = 0;
    }
    onOpenChange(nextOpen);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void migration.parseMigrationFile(file, selectedProviderId);
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragOver(false);
    if (migration.isParsing) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    void migration.parseMigrationFile(file, selectedProviderId);
  };

  const step = migration.lastAppliedBatch ? 3 : migration.preview ? 2 : 1;

  const effectivePlan = useMemo(() => {
    if (!migration.preview) return null;
    const livePlan = buildMigrationDiffPlan(
      repositories,
      customCategories,
      migration.preview.result.items,
    );
    return resolveEffectiveMigrationPlan(
      livePlan,
      {
        addNewRepositories,
        mergeTags,
        mergeCategories,
        mergeNotes,
      },
      customCategories,
    );
  }, [
    migration.preview,
    repositories,
    addNewRepositories,
    mergeTags,
    mergeCategories,
    mergeNotes,
    customCategories,
  ]);

  const canApply = Boolean(effectivePlan?.hasEffectiveChanges);
  const totalSkippedCount =
    effectivePlan && migration.preview
      ? effectivePlan.skippedMatchedCount +
        effectivePlan.skippedNewCount +
        migration.preview.result.ignoredCount
      : 0;
  const totalEffectiveRows = effectivePlan
    ? effectivePlan.effectiveUpdates.length + effectivePlan.effectiveNewItems.length
    : 0;
  const displayedUpdates = effectivePlan
    ? effectivePlan.effectiveUpdates.slice(0, PREVIEW_SAMPLE_LIMIT)
    : [];
  const remainingSlots = Math.max(0, PREVIEW_SAMPLE_LIMIT - displayedUpdates.length);
  const displayedNewItems = effectivePlan
    ? effectivePlan.effectiveNewItems.slice(0, remainingSlots)
    : [];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className={cn('gap-0 overflow-hidden p-0', step === 2 ? 'max-w-4xl' : 'max-w-2xl')}
        closeLabel={t('dataManagementPanel.close')}
      >
        <DialogHeader className="border-b border-separator px-5 pb-4 pt-5">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            <span>{t('settings:migrationImport.wizard-title')}</span>
          </DialogTitle>
          <DialogDescription>{t('settings:migrationImport.wizard-description')}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[68vh] overflow-y-auto p-5">
          {step === 1 && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="migration-provider-select"
                  className="text-label-sm font-medium text-foreground"
                >
                  {t('settings:migrationImport.source-format-label')}
                </label>
                <select
                  id="migration-provider-select"
                  value={selectedProviderId}
                  onChange={(event) => setSelectedProviderId(event.target.value)}
                  className="h-control w-full rounded-md border border-default bg-elevated px-3 text-label-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="auto">{t('settings:migrationImport.auto-detect')}</option>
                  {migration.importProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.name} ({provider.extensions.join(', ')})
                    </option>
                  ))}
                </select>
              </div>

              <div
                onDragEnter={handleDragEnter}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                data-drag-over={isDragOver ? 'true' : undefined}
                data-testid="migration-file-dropzone"
                className={cn(
                  'flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-8 text-center transition-colors duration-micro ease-out-subtle',
                  isDragOver ? 'border-primary bg-accent-tint' : 'border-default bg-sunken/50',
                )}
              >
                <FileUp className="mb-2.5 size-8 stroke-[1.5] text-tertiary" aria-hidden="true" />
                <p className="text-label font-medium text-foreground">
                  {t('settings:migrationImport.select-file-prompt')}
                </p>
                <p className="mt-1 text-caption text-secondary">
                  {t('settings:migrationImport.drag-drop-or-select-hint')}
                </p>
                <p className="mt-0.5 text-caption text-tertiary">
                  {t('settings:migrationImport.supported-formats-hint')}
                </p>
                <Input
                  id={fileInputId}
                  type="file"
                  accept=".html,.htm,.json,.md,.markdown,.csv,.txt"
                  onChange={handleFileChange}
                  disabled={migration.isParsing}
                  className="peer sr-only"
                />
                <label
                  htmlFor={fileInputId}
                  className="motion-press mt-4 inline-flex h-control cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-4 text-label-sm font-medium text-primary-foreground shadow-elev-1 hover:bg-primary/90 peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
                >
                  {migration.isParsing && <LoaderCircle className="size-4 animate-spin" />}
                  <span>{t('settings:migrationImport.choose-file-button')}</span>
                </label>
              </div>

              {migration.parseError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-tint px-3.5 py-2.5 text-label-sm text-destructive"
                >
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{migration.parseError}</span>
                </div>
              )}
            </div>
          )}

          {step === 2 && migration.preview && effectivePlan && (
            <div className="grid grid-cols-[340px_minmax(0,1fr)] items-start gap-5">
              {/* Left Column: File Source, Merge Strategy, Live Impact Summary & Zero-Change Banner */}
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-sunken px-3.5 py-2.5 text-label-sm">
                  <span
                    className="min-w-0 truncate font-medium text-foreground"
                    title={migration.preview.fileName}
                  >
                    {migration.preview.fileName}
                  </span>
                  <Badge variant="secondary" className="shrink-0">
                    {migration.preview.provider.name}
                  </Badge>
                </div>

                <div className="space-y-2.5 rounded-md border border-subtle bg-sunken/40 p-3.5">
                  <p className="text-label-sm font-medium text-foreground">
                    {t('settings:migrationImport.merge-strategy-title')}
                  </p>
                  <div className="space-y-2 text-label-sm">
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={addNewRepositories}
                        onCheckedChange={(checked) => setAddNewRepositories(checked === true)}
                      />
                      <span>{t('settings:migrationImport.option-add-new-repos')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={mergeTags}
                        onCheckedChange={(checked) => setMergeTags(checked === true)}
                      />
                      <span>{t('settings:migrationImport.option-merge-tags')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={mergeCategories}
                        onCheckedChange={(checked) => setMergeCategories(checked === true)}
                      />
                      <span>{t('settings:migrationImport.option-merge-categories')}</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2">
                      <Checkbox
                        checked={mergeNotes}
                        onCheckedChange={(checked) => setMergeNotes(checked === true)}
                      />
                      <span>{t('settings:migrationImport.option-append-notes')}</span>
                    </label>
                  </div>
                </div>

                <div
                  className="grid grid-cols-2 gap-2 text-center"
                  data-testid="migration-impact-summary"
                >
                  <div className="rounded-md border border-subtle bg-raised p-2.5">
                    <div
                      className="text-title-sm font-semibold text-foreground tabular-nums"
                      data-testid="stat-matched-updates-value"
                    >
                      {effectivePlan.effectiveUpdates.length}
                    </div>
                    <div className="text-caption text-secondary">
                      {t('settings:migrationImport.stat-matched-updates')}
                    </div>
                  </div>
                  <div className="rounded-md border border-subtle bg-raised p-2.5">
                    <div
                      className="text-title-sm font-semibold text-success tabular-nums"
                      data-testid="stat-new-repos-value"
                    >
                      {effectivePlan.effectiveNewItems.length}
                    </div>
                    <div className="text-caption text-secondary">
                      {t('settings:migrationImport.stat-new-repos')}
                    </div>
                  </div>
                  <div className="rounded-md border border-subtle bg-raised p-2.5">
                    <div
                      className="text-title-sm font-semibold text-foreground tabular-nums"
                      data-testid="stat-new-categories-value"
                    >
                      {effectivePlan.newCategoryNames.length}
                    </div>
                    <div className="text-caption text-secondary">
                      {t('settings:migrationImport.stat-new-categories')}
                    </div>
                  </div>
                  <div className="rounded-md border border-subtle bg-raised p-2.5">
                    <div
                      className="text-title-sm font-semibold text-tertiary tabular-nums"
                      data-testid="stat-skipped-value"
                    >
                      {totalSkippedCount}
                    </div>
                    <div className="text-caption text-secondary">
                      {t('settings:migrationImport.stat-skipped')}
                    </div>
                  </div>
                </div>

                {!effectivePlan.hasEffectiveChanges && (
                  <div
                    role="status"
                    data-testid="migration-zero-changes-banner"
                    className="flex items-start gap-2 rounded-md border border-warning/40 bg-sunken px-3 py-2.5 text-caption text-foreground"
                  >
                    <TriangleAlert
                      className="mt-0.5 size-4 shrink-0 text-warning"
                      aria-hidden="true"
                    />
                    <span>{t('settings:migrationImport.zero-changes-banner')}</span>
                  </div>
                )}
              </div>

              {/* Right Column: Live-Filtered Effective Change List */}
              <div className="flex min-w-0 flex-col space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-label-sm font-medium text-foreground">
                    {t('settings:migrationImport.preview-sample-title')}
                  </p>
                  <Badge variant="outline" className="tabular-nums">
                    {totalEffectiveRows}
                  </Badge>
                </div>

                <div
                  className="max-h-[360px] overflow-y-auto rounded-md border border-subtle bg-raised"
                  data-testid="migration-effective-preview-list"
                >
                  {totalEffectiveRows === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-12 text-center">
                      <p className="text-label-sm font-medium text-foreground">
                        {t('settings:migrationImport.no-effective-changes-title')}
                      </p>
                      <p className="max-w-xs text-caption text-secondary">
                        {t('settings:migrationImport.no-effective-changes-desc')}
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-subtle text-caption">
                      {displayedUpdates.map((diff) => (
                        <li
                          key={`match-${diff.fullName}`}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <span className="min-w-0 truncate font-mono text-foreground">
                            {diff.fullName}
                          </span>
                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                            {diff.nextCategory && (
                              <Badge variant="secondary">{diff.nextCategory}</Badge>
                            )}
                            {diff.addedTags.length > 0 && (
                              <Badge variant="outline">
                                {t('settings:migrationImport.badge-tags-added', {
                                  n: diff.addedTags.length,
                                })}
                              </Badge>
                            )}
                            {diff.appendedNote && (
                              <Badge variant="outline">
                                {t('settings:migrationImport.badge-note')}
                              </Badge>
                            )}
                            <Badge variant="outline">
                              {t('settings:migrationImport.badge-update')}
                            </Badge>
                          </div>
                        </li>
                      ))}
                      {displayedNewItems.map((entry) => (
                        <li
                          key={`new-${entry.item.fullName}`}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <span className="min-w-0 truncate font-mono text-foreground">
                            {entry.item.fullName}
                          </span>
                          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                            {entry.effectiveCategory && (
                              <Badge variant="secondary">{entry.effectiveCategory}</Badge>
                            )}
                            {entry.effectiveTags.length > 0 && (
                              <Badge variant="outline">
                                {t('settings:migrationImport.badge-tags-added', {
                                  n: entry.effectiveTags.length,
                                })}
                              </Badge>
                            )}
                            {entry.effectiveNote && (
                              <Badge variant="outline">
                                {t('settings:migrationImport.badge-note')}
                              </Badge>
                            )}
                            <Badge variant="success">
                              {t('settings:migrationImport.badge-new')}
                            </Badge>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {totalEffectiveRows > PREVIEW_SAMPLE_LIMIT && (
                  <p className="text-caption text-tertiary">
                    {t('settings:migrationImport.preview-truncated-hint', {
                      shown: PREVIEW_SAMPLE_LIMIT,
                      total: totalEffectiveRows,
                    })}
                  </p>
                )}
              </div>
            </div>
          )}

          {step === 3 && migration.lastAppliedBatch && (
            <div className="flex flex-col items-center justify-center space-y-3 py-6 text-center">
              <CircleCheck className="size-10 text-success" aria-hidden="true" />
              <h4 className="text-title-sm font-semibold text-foreground">
                {migration.lastAppliedBatch.undone
                  ? t('settings:migrationImport.batch-undone-title')
                  : t('settings:migrationImport.import-complete-title')}
              </h4>
              <p className="max-w-md text-label-sm text-secondary">
                {t('settings:migrationImport.import-complete-summary', {
                  added: migration.lastAppliedBatch.addedCount,
                  updated: migration.lastAppliedBatch.updatedCount,
                  categories: migration.lastAppliedBatch.createdCategoryIds.length,
                })}
              </p>
              {!migration.lastAppliedBatch.undone && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => migration.undoBatch(migration.lastAppliedBatch!.id)}
                >
                  <RotateCcw className="size-3.5" />
                  <span>{t('settings:migrationImport.undo-this-import')}</span>
                </Button>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-separator bg-raised/60 px-5 py-3.5 sm:justify-between">
          {step === 2 ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={migration.resetPreview}
                disabled={migration.isApplying}
              >
                {t('services:dataManagementPanel.back')}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="md"
                disabled={!canApply || migration.isApplying}
                onClick={() =>
                  migration.applyMigration({
                    addNewRepositories,
                    mergeTags,
                    mergeCategories,
                    mergeNotes,
                  })
                }
              >
                {migration.isApplying && <LoaderCircle className="size-4 animate-spin" />}
                <span>{t('settings:migrationImport.apply-import-button')}</span>
              </Button>
            </>
          ) : (
            <div className="flex w-full justify-end">
              <Button
                type="button"
                variant={step === 3 ? 'primary' : 'outline'}
                size="md"
                onClick={() => handleOpenChange(false)}
              >
                {step === 3
                  ? t('settings:migrationImport.done-button')
                  : t('dataManagementPanel.cancel')}
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
