import React from 'react';
import { CircleCheckBig } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { Button } from '../../ui/button';
import {
  SettingsCard,
  SettingsDivider,
  SettingsNotice,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from '../SettingsPrimitives';
import { DataStatDeleteCard } from './DataStatSharedViews';
import type { DataCleanupSuggestion, DataStatItem, DeleteOperation } from './types';

interface CacheCleanupSubPanelProps {
  t: TranslateFn;
  cleanupSuggestions: DataCleanupSuggestion[];
  cacheStats: DataStatItem[];
  onCleanup: (key: DataCleanupSuggestion['key']) => void;
  onRequestDelete: (operation: DeleteOperation) => void;
}

export const CacheCleanupSubPanel: React.FC<CacheCleanupSubPanelProps> = ({
  t,
  cleanupSuggestions,
  cacheStats,
  onCleanup,
  onRequestDelete,
}) => (
  <SettingsPageStack>
    <SettingsSection
      title={t('dataManagementPanel.data-cleanup-suggestions')}
      description={t('dataManagementPanel.the-following-data-can-be-safely-cleaned-to-free')}
    >
      {cleanupSuggestions.length > 0 ? (
        <SettingsCard>
          {cleanupSuggestions.map((suggestion, index) => (
            <React.Fragment key={suggestion.key}>
              {index > 0 && <SettingsDivider />}
              <SettingsRow
                icon={suggestion.icon}
                title={suggestion.label}
                description={suggestion.description}
                align="start"
                controlLayout="stack-on-mobile"
              >
                <span className="text-label-sm text-tertiary tabular-nums">
                  {suggestion.count} {t('dataManagementPanel.items')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onCleanup(suggestion.key)}
                >
                  {t('dataManagementPanel.clean')}
                </Button>
              </SettingsRow>
            </React.Fragment>
          ))}
        </SettingsCard>
      ) : (
        <SettingsNotice tone="success" live={false} icon={<CircleCheckBig />}>
          {t('dataManagementPanel.no-cleanup-needed')}
        </SettingsNotice>
      )}
    </SettingsSection>

    <SettingsSection title={t('dataManagementPanel.cache-storage-section')}>
      <DataStatDeleteCard t={t} stats={cacheStats} onRequestDelete={onRequestDelete} />
    </SettingsSection>
  </SettingsPageStack>
);
