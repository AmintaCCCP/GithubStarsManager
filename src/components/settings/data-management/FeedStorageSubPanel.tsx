import React from 'react';
import { Trash2 } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { Button } from '../../ui/button';
import {
  SettingsCard,
  SettingsDivider,
  SettingsPageStack,
  SettingsRow,
  SettingsSection,
} from '../SettingsPrimitives';
import type { DataStatItem, DeleteOperation } from './types';

interface FeedStorageSubPanelProps {
  t: TranslateFn;
  dataStats: DataStatItem[];
  onRequestDelete: (operation: DeleteOperation) => void;
}

export const FeedStorageSubPanel: React.FC<FeedStorageSubPanelProps> = ({
  t,
  dataStats,
  onRequestDelete,
}) => (
  <SettingsPageStack>
    <SettingsSection title={t('dataManagementPanel.selective-data-deletion')}>
      <SettingsCard>
        {dataStats.map((stat, index) => (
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
              className="transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant"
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
