import { useCallback, useEffect, useRef, useState } from 'react';
import type { TranslateFn } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { useOptionalDialog } from '../../../hooks/useDialog';
import {
  migrationProviderRegistry,
  type MigrationExportOptions,
  type MigrationImportProvider,
  type MigrationImportResult,
} from '../../../plugins/migrationProviders';
import { ensureBuiltinMigrationProvidersRegistered } from '../../migration/registerBuiltinProviders';
import {
  applyMigrationPlan,
  buildMigrationDiffPlan,
  type ApplyMigrationOptions,
  type MigrationDiffPlan,
} from '../../migration/migrationDiffEngine';
import { importBatchStorage, type ImportBatchRecord } from '../../../services/importBatchStorage';
import { PROFILES_UPDATED_EVENT } from '../../../services/profileStorage';

export interface ParsedMigrationPreview {
  fileName: string;
  provider: MigrationImportProvider;
  result: MigrationImportResult;
  plan: MigrationDiffPlan;
}

export interface MigrationImportHook {
  importProviders: MigrationImportProvider[];
  recentBatches: ImportBatchRecord[];
  preview: ParsedMigrationPreview | null;
  lastAppliedBatch: ImportBatchRecord | null;
  parseError: string | null;
  isParsing: boolean;
  isApplying: boolean;
  parseMigrationFile: (file: File, forcedProviderId?: string) => Promise<boolean>;
  applyMigration: (options: ApplyMigrationOptions) => ImportBatchRecord | null;
  undoBatch: (batchId: string) => boolean;
  resetPreview: () => void;
  exportRepositoriesAs: (
    providerId: 'builtin-csv' | 'builtin-markdown',
    options?: MigrationExportOptions,
  ) => boolean;
}

function triggerFileDownload(content: string, fileName: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function resolveAccountScope(user: { id: number; login: string } | null | undefined): string {
  return user ? `${user.id}:${user.login}` : '';
}

export function useMigrationImport(t: TranslateFn): MigrationImportHook {
  ensureBuiltinMigrationProvidersRegistered();

  const dialog = useOptionalDialog();
  const toast = useCallback(
    (message: string, type?: 'success' | 'error' | 'warning' | 'info') => {
      dialog?.toast(message, type);
    },
    [dialog],
  );

  const [recentBatches, setRecentBatches] = useState<ImportBatchRecord[]>(() =>
    importBatchStorage.listBatches(),
  );
  const [preview, setPreview] = useState<ParsedMigrationPreview | null>(null);
  const [lastAppliedBatch, setLastAppliedBatch] = useState<ImportBatchRecord | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);

  const [importProviders, setImportProviders] = useState<MigrationImportProvider[]>(() =>
    migrationProviderRegistry.getImportProviders(),
  );
  const activeAccountScope = useAppStore((state) => resolveAccountScope(state.user));
  const prevAccountScopeRef = useRef(activeAccountScope);
  const activeAccountScopeRef = useRef(activeAccountScope);
  const parseRequestIdRef = useRef(0);
  activeAccountScopeRef.current = activeAccountScope;

  useEffect(() => {
    setImportProviders(migrationProviderRegistry.getImportProviders());
    const unsubscribe = migrationProviderRegistry.subscribe(() => {
      setImportProviders(migrationProviderRegistry.getImportProviders());
    });
    return () => {
      parseRequestIdRef.current += 1;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (prevAccountScopeRef.current !== activeAccountScope) {
      prevAccountScopeRef.current = activeAccountScope;
      parseRequestIdRef.current += 1;
      setRecentBatches(importBatchStorage.listBatches());
      setPreview(null);
      setLastAppliedBatch(null);
      setParseError(null);
      setIsParsing(false);
    }
  }, [activeAccountScope]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleProfilesUpdated = () => {
      parseRequestIdRef.current += 1;
      setRecentBatches(importBatchStorage.listBatches());
      setPreview(null);
      setLastAppliedBatch(null);
      setParseError(null);
      setIsParsing(false);
    };
    window.addEventListener(PROFILES_UPDATED_EVENT, handleProfilesUpdated);
    return () => {
      window.removeEventListener(PROFILES_UPDATED_EVENT, handleProfilesUpdated);
    };
  }, []);

  const resetPreview = useCallback(() => {
    parseRequestIdRef.current += 1;
    setPreview(null);
    setLastAppliedBatch(null);
    setParseError(null);
    setIsParsing(false);
  }, []);

  const parseMigrationFile = useCallback(
    async (file: File, forcedProviderId?: string): Promise<boolean> => {
      const requestId = ++parseRequestIdRef.current;
      const accountScopeAtStart = activeAccountScopeRef.current;
      const isStaleRequest = () =>
        requestId !== parseRequestIdRef.current ||
        resolveAccountScope(useAppStore.getState().user) !== accountScopeAtStart;

      setIsParsing(true);
      setParseError(null);
      setLastAppliedBatch(null);
      try {
        const content = await file.text();
        if (isStaleRequest()) return false;

        let provider: MigrationImportProvider | undefined;
        if (forcedProviderId && forcedProviderId !== 'auto') {
          provider = migrationProviderRegistry.getImportProvider(forcedProviderId);
        } else {
          provider = migrationProviderRegistry.detectImportProvider(content, file.name)?.provider;
        }

        if (!provider) {
          setParseError(t('settings:migrationImport.unsupported-format'));
          return false;
        }

        const result = provider.parse(content, file.name);
        if (result.items.length === 0) {
          setParseError(t('settings:migrationImport.no-repositories-found'));
          return false;
        }

        const state = useAppStore.getState();
        const plan = buildMigrationDiffPlan(
          state.repositories,
          state.customCategories,
          result.items,
        );
        setPreview({
          fileName: file.name,
          provider,
          result,
          plan,
        });
        return true;
      } catch {
        if (isStaleRequest()) return false;
        setParseError(t('settings:migrationImport.parse-failed'));
        return false;
      } finally {
        if (requestId === parseRequestIdRef.current) {
          setIsParsing(false);
        }
      }
    },
    [t],
  );

  const applyMigration = useCallback(
    (options: ApplyMigrationOptions): ImportBatchRecord | null => {
      if (!preview) return null;
      setIsApplying(true);
      try {
        const state = useAppStore.getState();
        const currentPlan = buildMigrationDiffPlan(
          state.repositories,
          state.customCategories,
          preview.result.items,
        );
        const applied = applyMigrationPlan(
          state.repositories,
          state.customCategories,
          currentPlan,
          options,
        );

        const updatedCount = Object.keys(applied.updatedRepoSnapshots).length;
        if (
          applied.addedRepoIds.length === 0 &&
          updatedCount === 0 &&
          applied.createdCategoryIds.length === 0
        ) {
          toast(t('settings:migrationImport.no-effective-changes-toast'), 'info');
          return null;
        }

        useAppStore.setState({
          repositories: applied.nextRepositories,
          customCategories: applied.nextCategories,
        });

        const batch: ImportBatchRecord = {
          id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          sourceId: preview.result.sourceId,
          sourceName: preview.result.sourceName,
          fileName: preview.fileName,
          importedAt: new Date().toISOString(),
          addedCount: applied.addedRepoIds.length,
          updatedCount,
          addedRepoIds: applied.addedRepoIds,
          updatedRepoSnapshots: applied.updatedRepoSnapshots,
          createdCategoryIds: applied.createdCategoryIds,
          affectedFullNames: applied.affectedFullNames,
        };

        const updatedBatches = importBatchStorage.recordBatch(batch);
        setRecentBatches(updatedBatches);
        setLastAppliedBatch(batch);
        toast(
          t('settings:migrationImport.import-success-toast', {
            added: batch.addedCount,
            updated: batch.updatedCount,
          }),
          'success',
        );
        return batch;
      } finally {
        setIsApplying(false);
      }
    },
    [preview, t, toast],
  );

  const undoBatch = useCallback(
    (batchId: string): boolean => {
      const batches = importBatchStorage.listBatches();
      const target = batches.find((item) => item.id === batchId);
      if (!target || target.undone) return false;

      const state = useAppStore.getState();
      const addedIdSet = new Set(target.addedRepoIds);
      const createdCategorySet = new Set(target.createdCategoryIds);

      const restoredRepositories = state.repositories
        .filter((repo) => !addedIdSet.has(repo.id))
        .map((repo) => {
          const prevSnapshot = target.updatedRepoSnapshots[repo.id];
          if (!prevSnapshot) return repo;
          return {
            ...repo,
            ai_tags: prevSnapshot.ai_tags,
            custom_category: prevSnapshot.custom_category,
            custom_description: prevSnapshot.custom_description,
          };
        });

      const restoredCategories = state.customCategories.filter(
        (category) => !createdCategorySet.has(category.id),
      );

      useAppStore.setState({
        repositories: restoredRepositories,
        customCategories: restoredCategories,
      });

      const nextBatches = importBatchStorage.markBatchUndone(batchId);
      setRecentBatches(nextBatches);
      setLastAppliedBatch((current) =>
        current?.id === batchId ? { ...current, undone: true } : current,
      );
      toast(t('settings:migrationImport.undo-success-toast'), 'success');
      return true;
    },
    [t, toast],
  );

  const exportRepositoriesAs = useCallback(
    (providerId: 'builtin-csv' | 'builtin-markdown', options?: MigrationExportOptions): boolean => {
      const repos = useAppStore.getState().repositories;
      if (repos.length === 0) {
        toast(t('settings:migrationImport.export-empty-warning'), 'warning');
        return false;
      }
      const provider = migrationProviderRegistry.getExportProvider(providerId);
      if (!provider) return false;
      const exported = provider.exportRepositories(repos, options);
      triggerFileDownload(exported.content, exported.fileName, exported.mimeType);
      toast(
        t('settings:migrationImport.export-success-toast', {
          fileName: exported.fileName,
          count: repos.length,
        }),
        'success',
      );
      return true;
    },
    [t, toast],
  );

  return {
    importProviders,
    recentBatches,
    preview,
    lastAppliedBatch,
    parseError,
    isParsing,
    isApplying,
    parseMigrationFile,
    applyMigration,
    undoBatch,
    resetPreview,
    exportRepositoriesAs,
  };
}
