import React from 'react';
import { TriangleAlert, CircleCheckBig, FileWarning, Trash2, CircleX } from 'lucide-react';
import type { TranslateFn } from '../../../i18n/useT';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../ui/table';
import { SettingsCard, SettingsPageStack, SettingsSection } from '../SettingsPrimitives';
import type { OperationLog } from './types';

interface DestructiveResetSubPanelProps {
  t: TranslateFn;
  operationLogs: OperationLog[];
  onRequestDeleteAll: () => void;
}

export const DestructiveResetSubPanel: React.FC<DestructiveResetSubPanelProps> = ({
  t,
  operationLogs,
  onRequestDeleteAll,
}) => (
  <SettingsPageStack>
    <SettingsSection
      title={
        <span className="inline-flex items-center gap-1.5 text-destructive">
          <TriangleAlert className="size-3.5" />
          <span>{t('dataManagementPanel.danger-zone')}</span>
        </span>
      }
    >
      <SettingsCard className="ring-1 ring-destructive/25">
        <div className="flex flex-col gap-3 px-3.5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-destructive-tint text-destructive">
              <FileWarning className="size-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-label font-medium text-foreground">
                {t('dataManagementPanel.delete-all-data-2')}
              </h3>
              <p className="mt-px text-label-sm leading-[18px] text-secondary">
                {t('dataManagementPanel.this-will-permanently-delete-all-application-dat')}
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="danger-solid"
            size="sm"
            onClick={onRequestDeleteAll}
            className="shrink-0 self-start sm:self-center"
          >
            <Trash2 className="size-3.5" />
            <span>{t('dataManagementPanel.delete-all-data-2')}</span>
          </Button>
        </div>
      </SettingsCard>
    </SettingsSection>

    {operationLogs.length > 0 && (
      <SettingsSection title={t('dataManagementPanel.operation-logs')}>
        <SettingsCard>
          <Table
            regionLabel={t('settings:dataManagementPanel.operation-logs-region')}
            containerClassName="max-h-64 overflow-y-auto scroll-pt-10"
            className="w-full text-label-sm"
          >
            <TableCaption srOnly>
              {t('settings:dataManagementPanel.operation-logs-caption')}
            </TableCaption>
            <TableHeader className="sticky top-0 border-b border-subtle bg-sunken">
              <TableRow className="border-0 hover:bg-transparent">
                <TableHead
                  scope="col"
                  className="h-auto px-3.5 py-2 text-left font-medium text-tertiary"
                >
                  {t('dataManagementPanel.time')}
                </TableHead>
                <TableHead
                  scope="col"
                  className="h-auto px-3.5 py-2 text-left font-medium text-tertiary"
                >
                  {t('dataManagementPanel.operation')}
                </TableHead>
                <TableHead
                  scope="col"
                  className="h-auto px-3.5 py-2 text-left font-medium text-tertiary"
                >
                  {t('dataManagementPanel.status')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-subtle">
              {operationLogs.map((log) => (
                <TableRow key={log.id} className="border-0 hover:bg-fill-hover">
                  <TableCell className="px-3.5 py-2 text-tertiary tabular-nums">
                    {log.timestamp}
                  </TableCell>
                  <TableCell className="px-3.5 py-2 text-foreground">{log.operation}</TableCell>
                  <TableCell className="px-3.5 py-2">
                    {log.success ? (
                      <Badge variant="success">
                        <CircleCheckBig className="mr-1 size-3" />
                        {t('dataManagementPanel.success')}
                      </Badge>
                    ) : (
                      <Badge variant="destructive">
                        <CircleX className="mr-1 size-3" />
                        {t('dataManagementPanel.failed')}
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SettingsCard>
      </SettingsSection>
    )}
  </SettingsPageStack>
);
