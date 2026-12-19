import React, { useEffect, useMemo, useState } from 'react';
import {
  TriangleAlert,
  Bot,
  CircleCheckBig,
  Cloud,
  Database,
  Download,
  Eye,
  Funnel,
  FolderTree,
  HardDrive,
  LoaderCircle,
  Rss,
  Search,
  Sparkles,
  Tag,
  Trash2,
  CircleX,
} from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import { Github } from '../ui/brand-icons';
import { Input } from '../ui/input';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import {
  SettingsNotice,
  SettingsPageStack,
} from './SettingsPrimitives';
import {
  hasMaskedSecrets,
  useDataManagementActions,
} from '../../features/settings/hooks/useDataManagementActions';
import { DataBackupSubPanel } from './data-management/DataBackupSubPanel';
import { CacheCleanupSubPanel } from './data-management/CacheCleanupSubPanel';
import { FeedStorageSubPanel } from './data-management/FeedStorageSubPanel';
import { DestructiveResetSubPanel } from './data-management/DestructiveResetSubPanel';
import type {
  DataCleanupSuggestion,
  DataManagementSubSection,
  DataStatItem,
  DeleteOperation,
} from './data-management/types';

export type { DataManagementSubSection } from './data-management/types';

interface DataManagementPanelProps {
  t: TranslateFn;
  activeSubSection?: DataManagementSubSection;
  onSubSectionChange?: (subSection: DataManagementSubSection) => void;
}

const getDeleteDescription = (t: TranslateFn, type: DeleteOperation): string => {
  switch (type) {
    case 'repositories':
      return t('dataManagementPanel.this-will-delete-all-stars-repository-data-inclu');
    case 'releases':
      return t('dataManagementPanel.this-will-delete-all-release-records-including-r');
    case 'aiConfigs':
      return t('dataManagementPanel.this-will-delete-all-ai-service-configs-includin');
    case 'webdavConfigs':
      return t('dataManagementPanel.this-will-delete-all-webdav-sync-configs-includi');
    case 'categorySettings':
      return t('dataManagementPanel.this-will-delete-all-category-display-settings-i');
    case 'assetFilters':
      return t('dataManagementPanel.this-will-delete-all-asset-filter-presets-re-cre');
    case 'discoveryData':
      return t('dataManagementPanel.this-will-delete-cached-repos-from-discovery-cha');
    case 'subscriptionData':
      return t('dataManagementPanel.this-will-delete-cached-repos-from-subscription');
    case 'releaseSubscriptions':
      return t('dataManagementPanel.this-will-delete-all-release-subscriptions-and-r');
    case 'releaseSummaryCache':
      return t('dataManagementPanel.delete-release-summary-cache-confirm');
    case 'searchHistory':
      return t('dataManagementPanel.this-will-delete-search-history-and-current-filt');
    case 'all':
      return t('dataManagementPanel.this-will-delete-all-application-data-including');
    default:
      return '';
  }
};

const getDeleteTitle = (t: TranslateFn, type: DeleteOperation): string => {
  switch (type) {
    case 'repositories':
      return t('dataManagementPanel.delete-stars-repositories-2');
    case 'releases':
      return t('dataManagementPanel.delete-release-records-2');
    case 'aiConfigs':
      return t('dataManagementPanel.delete-ai-service-configs-2');
    case 'webdavConfigs':
      return t('dataManagementPanel.delete-webdav-sync-configs-2');
    case 'categorySettings':
      return t('dataManagementPanel.delete-category-display-settings-2');
    case 'assetFilters':
      return t('dataManagementPanel.delete-asset-filter-presets-2');
    case 'discoveryData':
      return t('dataManagementPanel.delete-discovery-cache');
    case 'subscriptionData':
      return t('dataManagementPanel.delete-subscription-feed-cache-2');
    case 'releaseSubscriptions':
      return t('dataManagementPanel.delete-release-subscriptions-read-2');
    case 'releaseSummaryCache':
      return t('dataManagementPanel.delete-release-summary-cache');
    case 'searchHistory':
      return t('dataManagementPanel.delete-search-history-2');
    case 'all':
      return t('dataManagementPanel.delete-all-data-2');
    default:
      return '';
  }
};

export const DataManagementPanel: React.FC<DataManagementPanelProps> = ({
  t,
  activeSubSection,
  onSubSectionChange,
}) => {
  const [internalSubSection, setInternalSubSection] = useState<DataManagementSubSection>(
    activeSubSection ?? 'backup',
  );

  useEffect(() => {
    if (activeSubSection) {
      setInternalSubSection(activeSubSection);
    }
  }, [activeSubSection]);

  const currentSubSection = activeSubSection ?? internalSubSection;

  const handleSubSectionChange = (next: string) => {
    const typed = next as DataManagementSubSection;
    setInternalSubSection(typed);
    onSubSectionChange?.(typed);
  };

  const actions = useDataManagementActions(t);

  const dataStats = useMemo<DataStatItem[]>(() => [
    {
      key: 'repositories',
      label: t('dataManagementPanel.stars-repositories'),
      description: t('dataManagementPanel.github-stars-repositories-with-ai-summaries-tags'),
      count: actions.counts.repositories,
      icon: <Github className="size-4" />,
      category: 'core',
    },
    {
      key: 'releases',
      label: t('dataManagementPanel.release-records'),
      description: t('dataManagementPanel.release-version-info-for-subscribed-repos-includ'),
      count: actions.counts.releases,
      icon: <Tag className="size-4" />,
      category: 'feed',
    },
    {
      key: 'aiConfigs',
      label: t('dataManagementPanel.ai-service-configs'),
      description: t('dataManagementPanel.ai-analysis-service-configs-including-api-keys-m'),
      count: actions.counts.aiConfigs,
      icon: <Bot className="size-4" />,
      category: 'config',
    },
    {
      key: 'webdavConfigs',
      label: t('dataManagementPanel.webdav-sync-configs'),
      description: t('dataManagementPanel.webdav-server-addresses-and-credentials-cloud-ba'),
      count: actions.counts.webdavConfigs,
      icon: <Cloud className="size-4" />,
      category: 'config',
    },
    {
      key: 'categorySettings',
      label: t('dataManagementPanel.category-display-settings'),
      description: t('dataManagementPanel.custom-categories-default-category-overrides-and'),
      count: actions.counts.categorySettings,
      icon: <FolderTree className="size-4" />,
      category: 'config',
    },
    {
      key: 'assetFilters',
      label: t('dataManagementPanel.asset-filter-presets'),
      description: t('dataManagementPanel.release-asset-filtering-rule-presets-re-create-f'),
      count: actions.counts.assetFilters,
      icon: <Funnel className="size-4" />,
      category: 'config',
    },
    {
      key: 'discoveryData',
      label: t('dataManagementPanel.discovery-cache'),
      description: t('dataManagementPanel.cached-repos-from-discovery-channels-safe-to-cle'),
      count: actions.counts.discoveryData,
      icon: <Sparkles className="size-4" />,
      category: 'cache',
    },
    {
      key: 'subscriptionData',
      label: t('dataManagementPanel.subscription-feed-cache'),
      description: t('dataManagementPanel.cached-repos-from-subscription-feeds-safe-to-cle'),
      count: actions.counts.subscriptionData,
      icon: <Rss className="size-4" />,
      category: 'cache',
    },
    {
      key: 'releaseSubscriptions',
      label: t('dataManagementPanel.release-subscriptions-read'),
      description: t('dataManagementPanel.subscribed-repo-list-source-settings-and-read-ma'),
      count: actions.counts.releaseSubscriptions,
      icon: <Eye className="size-4" />,
      category: 'feed',
    },
    {
      key: 'releaseSummaryCache',
      label: t('dataManagementPanel.release-summary-cache'),
      description: t('dataManagementPanel.release-summary-cache-desc'),
      count: actions.counts.releaseSummaryCache,
      icon: <Database className="size-4" />,
      category: 'cache',
    },
    {
      key: 'searchHistory',
      label: t('dataManagementPanel.search-history'),
      description: t('dataManagementPanel.search-bar-history-and-current-filter-settings-s'),
      count: actions.counts.searchHistory,
      icon: <Search className="size-4" />,
      category: 'cache',
    },
  ], [actions.counts, t]);

  const cacheStats = useMemo(
    () => dataStats.filter((stat) => stat.category === 'cache'),
    [dataStats],
  );

  const cleanupSuggestions = useMemo<DataCleanupSuggestion[]>(
    () => actions.cleanupSuggestions.map((item) => ({
      ...item,
      icon:
        item.key === 'oldReleases' ? <Tag className="size-4" />
          : item.key === 'discoveryCache' ? <Sparkles className="size-4" />
            : item.key === 'unanalyzedRepos' ? <Bot className="size-4" />
              : <Eye className="size-4" />,
    })),
    [actions.cleanupSuggestions],
  );

  return (
    <SettingsPageStack>
      {actions.showSuccessMessage && (
        <div className="fixed right-4 top-4 z-dropdown flex items-center gap-2 rounded-lg bg-floating px-3.5 py-2.5 text-label text-foreground shadow-elev-2 animate-in slide-in-from-top-2">
          <CircleCheckBig className="size-4 text-status-green" />
          <span>{actions.showSuccessMessage}</span>
        </div>
      )}

      {actions.showErrorMessage && (
        <div className="fixed right-4 top-4 z-dropdown flex items-center gap-2 rounded-lg bg-floating px-3.5 py-2.5 text-label text-destructive shadow-elev-2 animate-in slide-in-from-top-2">
          <CircleX className="size-4 text-destructive" />
          <span>{actions.showErrorMessage}</span>
        </div>
      )}

      <Tabs value={currentSubSection} onValueChange={handleSubSectionChange} className="w-full">
        <TabsList
          aria-label={t('dataManagementPanel.subsections-label')}
          className="h-auto w-full flex-wrap justify-start gap-1 p-1"
        >
          <TabsTrigger value="backup" className="gap-1.5">
            <Download className="size-3.5" />
            <span>{t('dataManagementPanel.subtab-backup')}</span>
          </TabsTrigger>
          <TabsTrigger value="cache" className="gap-1.5">
            <Sparkles className="size-3.5" />
            <span>{t('dataManagementPanel.subtab-cache')}</span>
            {cleanupSuggestions.length > 0 && (
              <span className="ml-0.5 text-label-sm text-tertiary tabular-nums">
                {cleanupSuggestions.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="storage" className="gap-1.5">
            <HardDrive className="size-3.5" />
            <span>{t('dataManagementPanel.subtab-storage')}</span>
          </TabsTrigger>
          <TabsTrigger value="reset" className="gap-1.5">
            <TriangleAlert className="size-3.5" />
            <span>{t('dataManagementPanel.subtab-reset')}</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="backup" className="mt-4">
          <DataBackupSubPanel
            t={t}
            dataStats={dataStats}
            exportItems={actions.exportItems}
            selectedExportTypes={actions.selectedExportTypes}
            onToggleExportType={actions.toggleExportType}
            isExporting={actions.isExporting}
            onExportSelected={actions.handleExportSelected}
            onImportFile={actions.processImportFile}
            onImportFileChange={actions.handleImportFile}
            importPreview={actions.importPreview}
            isImporting={actions.isImporting}
            onCloseImportPreview={actions.closeImportPreview}
            onImportMerge={actions.handleImportMerge}
            onImportReplace={actions.handleImportReplace}
            hasMaskedSecrets={hasMaskedSecrets}
          />
        </TabsContent>

        <TabsContent value="cache" className="mt-4">
          <CacheCleanupSubPanel
            t={t}
            cleanupSuggestions={cleanupSuggestions}
            cacheStats={cacheStats}
            onCleanup={(key) => { void actions.handleCleanup(key); }}
            onRequestDelete={actions.openConfirmation}
          />
        </TabsContent>

        <TabsContent value="storage" className="mt-4">
          <FeedStorageSubPanel
            t={t}
            dataStats={dataStats}
            onRequestDelete={actions.openConfirmation}
          />
        </TabsContent>

        <TabsContent value="reset" className="mt-4">
          <DestructiveResetSubPanel
            t={t}
            operationLogs={actions.operationLogs}
            onRequestDeleteAll={() => actions.openConfirmation('all')}
          />
        </TabsContent>
      </Tabs>

      <AlertDialog
        open={actions.confirmation.isOpen}
        onOpenChange={(open) => {
          if (!open && !actions.isDeleting) actions.closeConfirmation();
        }}
      >
        {actions.confirmation.type && (
          <AlertDialogContent className="max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle className="flex items-center gap-2 text-destructive">
                <TriangleAlert className="size-4 shrink-0" />
                <span>{getDeleteTitle(t, actions.confirmation.type)}</span>
              </AlertDialogTitle>
            </AlertDialogHeader>

            <div className="space-y-4">
              <AlertDialogDescription asChild>
                <div>
                  <SettingsNotice tone="destructive" icon={<TriangleAlert />}>
                    {getDeleteDescription(t, actions.confirmation.type)}
                  </SettingsNotice>
                </div>
              </AlertDialogDescription>

              {actions.confirmation.type === 'all' && actions.user && (
                <div className="space-y-1.5">
                  <label htmlFor="delete-all-github-username" className="block text-label font-medium text-foreground">
                    {t('dataManagementPanel.please-enter-your-github-username-to-confirm-thi')}
                    <span className="ml-2 font-mono text-secondary">
                      {actions.user.login}
                    </span>
                  </label>
                  <Input
                    id="delete-all-github-username"
                    type="text"
                    value={actions.confirmation.githubUsernameInput}
                    onChange={(e) =>
                      actions.setConfirmation((prev) => ({
                        ...prev,
                        githubUsernameInput: e.target.value,
                      }))
                    }
                    placeholder={t('dataManagementPanel.enter-github-username')}
                  />
                </div>
              )}

              <AlertDialogFooter className="pt-2">
                <AlertDialogCancel
                  onClick={actions.closeConfirmation}
                  disabled={actions.isDeleting}
                  className="flex-1"
                >
                  {t('dataManagementPanel.cancel')}
                </AlertDialogCancel>
                <AlertDialogAction
                  onClick={(event) => {
                    event.preventDefault();
                    void actions.handleDelete();
                  }}
                  disabled={
                    actions.isDeleting ||
                    (actions.confirmation.type === 'all' &&
                      actions.confirmation.githubUsernameInput !== actions.user?.login)
                  }
                  className="flex-1 bg-destructive-solid text-on-destructive hover:opacity-95"
                >
                  {actions.isDeleting ? (
                    <>
                      <LoaderCircle className="size-4 animate-spin" />
                      <span>{t('dataManagementPanel.deleting')}</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="size-4" />
                      <span>{t('dataManagementPanel.confirm-delete')}</span>
                    </>
                  )}
                </AlertDialogAction>
              </AlertDialogFooter>
            </div>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </SettingsPageStack>
  );
};
