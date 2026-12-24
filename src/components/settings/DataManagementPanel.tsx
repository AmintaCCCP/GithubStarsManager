import React, { useEffect, useMemo, useRef } from 'react';
import {
  Bot,
  Cloud,
  Database,
  Eye,
  Funnel,
  FolderTree,
  LoaderCircle,
  Rss,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import { Github } from '../ui/brand-icons';
import { Input } from '../ui/input';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { SettingsCard, SettingsPageStack, SettingsSection } from './SettingsPrimitives';
import { useDataManagementActions } from '../../features/settings/hooks/useDataManagementActions';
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
  onSubSectionChange?: (subSection: DataManagementSubSection | undefined) => void;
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
  const cacheSectionRef = useRef<HTMLDivElement | null>(null);
  const storageSectionRef = useRef<HTMLDivElement | null>(null);
  const resetSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!activeSubSection) return;
    const targetRef =
      activeSubSection === 'cache'
        ? cacheSectionRef
        : activeSubSection === 'storage'
          ? storageSectionRef
          : activeSubSection === 'reset'
            ? resetSectionRef
            : null;
    if (targetRef?.current && typeof targetRef.current.scrollIntoView === 'function') {
      targetRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    onSubSectionChange?.(undefined);
  }, [activeSubSection, onSubSectionChange]);

  const actions = useDataManagementActions(t);

  const dataStats = useMemo<DataStatItem[]>(
    () => [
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
    ],
    [actions.counts, t],
  );

  const cacheStats = useMemo(
    () => dataStats.filter((stat) => stat.category === 'cache'),
    [dataStats],
  );

  const cleanupSuggestions = useMemo<DataCleanupSuggestion[]>(
    () =>
      actions.cleanupSuggestions.map((item) => ({
        ...item,
        icon:
          item.key === 'oldReleases' ? (
            <Tag className="size-4" />
          ) : item.key === 'discoveryCache' ? (
            <Sparkles className="size-4" />
          ) : item.key === 'unanalyzedRepos' ? (
            <Bot className="size-4" />
          ) : (
            <Eye className="size-4" />
          ),
      })),
    [actions.cleanupSuggestions],
  );

  return (
    <SettingsPageStack>
      <SettingsSection title={t('dataManagementPanel.data-overview')}>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {dataStats.map((stat) => (
            <SettingsCard key={stat.key} className="flex items-center gap-3 px-3.5 py-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary [&_svg]:size-4">
                {stat.icon}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-label-sm text-secondary">{stat.label}</p>
                <p className="text-title font-semibold text-foreground tabular-nums">
                  {stat.count}
                </p>
              </div>
            </SettingsCard>
          ))}
        </div>
      </SettingsSection>

      <div ref={cacheSectionRef} data-storage-section="cache">
        <CacheCleanupSubPanel
          t={t}
          cleanupSuggestions={cleanupSuggestions}
          cacheStats={cacheStats}
          onCleanup={(key) => {
            void actions.handleCleanup(key);
          }}
          onRequestDelete={actions.openConfirmation}
        />
      </div>

      <div ref={storageSectionRef} data-storage-section="storage">
        <FeedStorageSubPanel
          t={t}
          dataStats={dataStats}
          onRequestDelete={actions.openConfirmation}
        />
      </div>

      <div ref={resetSectionRef} data-storage-section="reset">
        <DestructiveResetSubPanel
          t={t}
          operationLogs={actions.operationLogs}
          onRequestDeleteAll={() => actions.openConfirmation('all')}
        />
      </div>

      <ConfirmDialog
        isOpen={actions.confirmation.isOpen && Boolean(actions.confirmation.type)}
        type="danger"
        title={actions.confirmation.type ? getDeleteTitle(t, actions.confirmation.type) : ''}
        message={
          actions.confirmation.type ? getDeleteDescription(t, actions.confirmation.type) : ''
        }
        cancelText={t('dataManagementPanel.cancel')}
        cancelDisabled={actions.isDeleting}
        confirmDisabled={
          actions.isDeleting ||
          (actions.confirmation.type === 'all' &&
            actions.confirmation.githubUsernameInput !== actions.user?.login)
        }
        preventAutoCloseOnConfirm
        confirmContent={
          actions.isDeleting ? (
            <>
              <LoaderCircle className="size-4 animate-spin" />
              <span>{t('dataManagementPanel.deleting')}</span>
            </>
          ) : (
            <>
              <Trash2 className="size-4" />
              <span>{t('dataManagementPanel.confirm-delete')}</span>
            </>
          )
        }
        onConfirm={() => {
          void actions.handleDelete();
        }}
        onCancel={actions.closeConfirmation}
        contentClassName="max-w-md"
      >
        {actions.confirmation.type === 'all' && actions.user && (
          <div className="space-y-1.5">
            <label
              htmlFor="delete-all-github-username"
              className="block text-label font-medium text-foreground"
            >
              {t('dataManagementPanel.please-enter-your-github-username-to-confirm-thi')}
              <span className="ml-2 font-mono text-secondary">{actions.user.login}</span>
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
      </ConfirmDialog>
    </SettingsPageStack>
  );
};
