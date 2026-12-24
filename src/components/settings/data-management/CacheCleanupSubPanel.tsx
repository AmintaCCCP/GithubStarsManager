import React from 'react';
import { CircleCheckBig, Trash2 } from 'lucide-react';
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
        <SettingsNotice tone="success" icon={<CircleCheckBig />}>
          {t('dataManagementPanel.no-cleanup-needed')}
        </SettingsNotice>
      )}
    </SettingsSection>

    <SettingsSection title={t('dataManagementPanel.cache-storage-section')}>
      <SettingsCard>
        {cacheStats.map((stat, index) => (
          <React.Fragment key={stat.key}>
            {index > 0 && <SettingsDivider />}
            <SettingsRow
              icon={stat.icon}
              title={stat.label}
              badge={
                <span className="text-label-sm text-tertiary tabular-nums">
                  {stat.count} {t('dataManagementPanel.records')}
                </span>
              }
              description={stat.description}
              align="start"
              controlLayout="stack-on-mobile"
            >
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => onRequestDelete(stat.key)}
                disabled={
                  stat.key !== 'discoveryData' &&
                  stat.key !== 'releaseSummaryCache' &&
                  stat.count === 0
                }
              >
                <Trash2 className="size-3.5" />
                <span>{t('dataManagementPanel.delete')}</span>
              </Button>
            </SettingsRow>
          </React.Fragment>
        ))}
      </SettingsCard>
    </SettingsSection>
  </SettingsPageStack>
);
