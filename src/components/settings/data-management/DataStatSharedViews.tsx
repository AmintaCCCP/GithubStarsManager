import React from 'react';
import { Trash2 } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { Button } from '../../ui/button';
import { SettingsCard, SettingsDivider, SettingsRow, SettingsSection } from '../SettingsPrimitives';
import type { DataStatItem, DeleteOperation } from './types';

interface DataOverviewSectionProps {
  t: TranslateFn;
  dataStats: DataStatItem[];
}

export const DataOverviewSection: React.FC<DataOverviewSectionProps> = ({ t, dataStats }) => (
  <SettingsSection title={t('dataManagementPanel.data-overview')}>
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
      {dataStats.map((stat) => (
        <SettingsCard key={stat.key} className="flex items-center gap-3 px-3.5 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-sunken text-tertiary [&_svg]:size-4">
            {stat.icon}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-label-sm text-secondary">{stat.label}</p>
            <p className="text-title font-semibold text-foreground tabular-nums">{stat.count}</p>
          </div>
        </SettingsCard>
      ))}
    </div>
  </SettingsSection>
);

interface DataStatDeleteCardProps {
  t: TranslateFn;
  stats: DataStatItem[];
  onRequestDelete: (operation: DeleteOperation) => void;
  rowClassName?: string;
}

export const DataStatDeleteCard: React.FC<DataStatDeleteCardProps> = ({
  t,
  stats,
  onRequestDelete,
  rowClassName,
}) => (
  <SettingsCard>
    {stats.map((stat, index) => (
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
          className={rowClassName}
        >
          <Button
            type="button"
            variant="danger"
            size="sm"
            onClick={() => onRequestDelete(stat.key)}
            disabled={
              stat.key !== 'discoveryData' && stat.key !== 'releaseSummaryCache' && stat.count === 0
            }
          >
            <Trash2 className="size-3.5" />
            <span>{t('dataManagementPanel.delete')}</span>
          </Button>
        </SettingsRow>
      </React.Fragment>
    ))}
  </SettingsCard>
);
