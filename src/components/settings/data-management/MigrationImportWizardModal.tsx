import React, { useId, useState } from 'react';
import {
  CheckCircle2,
  FileUp,
  LoaderCircle,
  RotateCcw,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import type { MigrationImportHook } from '../../../features/settings/hooks/useMigrationImport';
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

export const MigrationImportWizardModal: React.FC<MigrationImportWizardModalProps> = ({
  open,
  onOpenChange,
  t,
  migration,
}) => {
  const fileInputId = useId();
  const [selectedProviderId, setSelectedProviderId] = useState<string>('auto');
  const [addNewRepositories, setAddNewRepositories] = useState(true);
  const [mergeTags, setMergeTags] = useState(true);
  const [mergeCategories, setMergeCategories] = useState(true);
  const [mergeNotes, setMergeNotes] = useState(true);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      migration.resetPreview();
      setSelectedProviderId('auto');
    }
    onOpenChange(nextOpen);
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    void migration.parseMigrationFile(file, selectedProviderId);
  };

  const step = migration.lastAppliedBatch ? 3 : migration.preview ? 2 : 1;

  const canApply =
    Boolean(migration.preview) &&
    ((addNewRepositories && (migration.preview?.plan.newItems.length ?? 0) > 0) ||
      ((mergeTags || mergeCategories || mergeNotes) &&
        (migration.preview?.plan.matchedWithChanges.length ?? 0) > 0));

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-2xl gap-0 overflow-hidden p-0"
        closeLabel={t('dataManagementPanel.close')}
      >
        <DialogHeader className="border-b border-separator px-5 pb-4 pt-5">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" aria-hidden="true" />
            <span>{t('settings:migrationImport.wizard-title')}</span>
          </DialogTitle>
          <DialogDescription>{t('settings:migrationImport.wizard-description')}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto p-5">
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

              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-default bg-sunken/50 px-6 py-8 text-center">
                <FileUp className="mb-2.5 size-8 stroke-[1.5] text-tertiary" aria-hidden="true" />
                <p className="text-label font-medium text-foreground">
                  {t('settings:migrationImport.select-file-prompt')}
                </p>
                <p className="mt-1 text-caption text-secondary">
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

          {step === 2 && migration.preview && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-sunken px-3.5 py-2.5 text-label-sm">
                <div className="min-w-0">
                  <span className="font-medium text-foreground">{migration.preview.fileName}</span>
                </div>
                <Badge variant="secondary">{migration.preview.provider.name}</Badge>
              </div>

              <div className="grid grid-cols-4 gap-2.5 text-center">
                <div className="rounded-md border border-subtle bg-raised p-2.5">
                  <div className="text-title-sm font-semibold text-foreground tabular-nums">
                    {migration.preview.plan.matchedWithChanges.length}
                  </div>
                  <div className="text-caption text-secondary">
                    {t('settings:migrationImport.stat-matched-updates')}
                  </div>
                </div>
                <div className="rounded-md border border-subtle bg-raised p-2.5">
                  <div className="text-title-sm font-semibold text-success tabular-nums">
                    {migration.preview.plan.newItems.length}
                  </div>
                  <div className="text-caption text-secondary">
                    {t('settings:migrationImport.stat-new-repos')}
                  </div>
                </div>
                <div className="rounded-md border border-subtle bg-raised p-2.5">
                  <div className="text-title-sm font-semibold text-foreground tabular-nums">
                    {migration.preview.plan.newCategoryNames.length}
                  </div>
                  <div className="text-caption text-secondary">
                    {t('settings:migrationImport.stat-new-categories')}
                  </div>
                </div>
                <div className="rounded-md border border-subtle bg-raised p-2.5">
                  <div className="text-title-sm font-semibold text-tertiary tabular-nums">
                    {migration.preview.plan.matchedUnchanged.length +
                      migration.preview.result.ignoredCount}
                  </div>
                  <div className="text-caption text-secondary">
                    {t('settings:migrationImport.stat-skipped')}
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-md border border-subtle bg-sunken/40 p-3.5">
                <p className="text-label-sm font-medium text-foreground">
                  {t('settings:migrationImport.merge-strategy-title')}
                </p>
                <div className="grid grid-cols-2 gap-2.5 text-label-sm">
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

              <div className="space-y-1.5">
                <p className="text-label-sm font-medium text-foreground">
                  {t('settings:migrationImport.preview-sample-title')}
                </p>
                <div className="max-h-48 overflow-y-auto rounded-md border border-subtle bg-raised">
                  <ul className="divide-y divide-subtle text-caption">
                    {migration.preview.plan.matchedWithChanges.slice(0, 10).map((diff) => (
                      <li
                        key={`match-${diff.fullName}`}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <span className="truncate font-mono text-foreground">{diff.fullName}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {diff.nextCategory && (
                            <Badge variant="secondary">{diff.nextCategory}</Badge>
                          )}
                          {diff.addedTags.length > 0 && (
                            <Badge variant="outline">+{diff.addedTags.length}</Badge>
                          )}
                          <Badge variant="outline">
                            {t('settings:migrationImport.badge-update')}
                          </Badge>
                        </div>
                      </li>
                    ))}
                    {migration.preview.plan.newItems.slice(0, 10).map((item) => (
                      <li
                        key={`new-${item.fullName}`}
                        className="flex items-center justify-between gap-2 px-3 py-2"
                      >
                        <span className="truncate font-mono text-foreground">{item.fullName}</span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {item.category && <Badge variant="secondary">{item.category}</Badge>}
                          <Badge variant="success">{t('settings:migrationImport.badge-new')}</Badge>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {step === 3 && migration.lastAppliedBatch && (
            <div className="flex flex-col items-center justify-center space-y-3 py-6 text-center">
              <CheckCircle2 className="size-10 text-success" aria-hidden="true" />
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
