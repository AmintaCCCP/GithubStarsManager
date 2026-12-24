import React from 'react';
import type { TranslateFn } from '../../../i18n/useT';
import { SettingsPageStack, SettingsSection } from '../SettingsPrimitives';
import { DataStatDeleteCard } from './DataStatSharedViews';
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
      <DataStatDeleteCard
        t={t}
        stats={dataStats}
        onRequestDelete={onRequestDelete}
        rowClassName="transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant"
      />
    </SettingsSection>
  </SettingsPageStack>
);
