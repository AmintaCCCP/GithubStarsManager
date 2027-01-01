import React, { useMemo, useState } from 'react';
import { FolderOpen, History, LoaderCircle, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { useT } from '../i18n/useT';
import type { ElectronSkillBackupEntry } from '../types/electron-desktop-extensions';

export type BackupFilterType = 'all' | 'delete' | 'overwrite';

export interface SkillBackupsDrawerProps {
  open: boolean;
  onClose: () => void;
  backups: ElectronSkillBackupEntry[];
  loading: boolean;
  rollingBackId: string | null;
  language: string;
  onRefresh: () => void;
  onRestore: (backup: ElectronSkillBackupEntry) => void;
}

function getBackupSkillLabel(backup: ElectronSkillBackupEntry): string {
  const cleanRel = String(backup.relativePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (cleanRel) {
    const firstSegment = cleanRel.split('/')[0];
    if (firstSegment && firstSegment.toLowerCase() !== 'skill.md') {
      return firstSegment;
    }
    return cleanRel;
  }
  const cleanTarget = String(backup.targetPath || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const parts = cleanTarget.split('/').filter(Boolean);
  return parts[parts.length - 1] || backup.id;
}

function formatBackupTimestamp(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(language || 'en', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export const SkillBackupsDrawer: React.FC<SkillBackupsDrawerProps> = ({
  open,
  onClose,
  backups,
  loading,
  rollingBackId,
  language,
  onRefresh,
  onRestore,
}) => {
  const t = useT('app');
  const [filter, setFilter] = useState<BackupFilterType>('all');

  const counts = useMemo(() => {
    let deleteCount = 0;
    let overwriteCount = 0;
    for (const item of backups) {
      if (item.reason === 'delete') deleteCount += 1;
      else overwriteCount += 1;
    }
    return {
      all: backups.length,
      delete: deleteCount,
      overwrite: overwriteCount,
    };
  }, [backups]);

  const filteredBackups = useMemo(() => {
    if (filter === 'delete') return backups.filter((b) => b.reason === 'delete');
    if (filter === 'overwrite') return backups.filter((b) => b.reason !== 'delete');
    return backups;
  }, [backups, filter]);

  return (
    <Sheet open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('syncModeChoiceModal.close')}
        aria-describedby={undefined}
        style={{ width: 'min(90vw, 560px)' }}
        className="flex max-w-none sm:max-w-none flex-col gap-0 p-0"
        data-testid="skill-backups-drawer"
      >
        <SheetHeader className="border-b border-subtle px-5 py-4 pr-12">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <History className="size-4 shrink-0 text-accent-text" aria-hidden="true" />
              <SheetTitle className="truncate text-title-sm font-semibold text-foreground">
                {t('aiSkills.backups-drawer-title')}
              </SheetTitle>
              <Badge variant="secondary" className="shrink-0 text-caption tabular-nums">
                {backups.length}
              </Badge>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={onRefresh}
              data-testid="skill-backups-refresh-btn"
            >
              <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('aiSkills.backups-refresh')}</span>
            </Button>
          </div>
          <p className="mt-1 text-caption text-tertiary">
            {t('aiSkills.backups-drawer-description')}
          </p>
        </SheetHeader>

        {/* Filter Bar */}
        <div className="flex items-center gap-1.5 border-b border-subtle bg-sunken/30 px-5 py-2.5">
          {(['all', 'delete', 'overwrite'] as const).map((tab) => (
            <Button
              key={tab}
              type="button"
              size="sm"
              variant={filter === tab ? 'primary' : 'ghost'}
              aria-pressed={filter === tab}
              onClick={() => setFilter(tab)}
              className="h-7 gap-1 px-2.5 text-caption"
              data-testid={`backups-filter-${tab}`}
            >
              <span>{t(`aiSkills.backups-filter-${tab}`)}</span>
              <span className="opacity-75 tabular-nums">{counts[tab]}</span>
            </Button>
          ))}
        </div>

        {/* Backup List */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading && backups.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-label-sm text-tertiary">
              <LoaderCircle className="mr-2 size-4 animate-spin" />
              <span>{t('aiSkills.backups-loading')}</span>
            </div>
          ) : filteredBackups.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2 rounded-md border border-subtle bg-paper px-4 py-12 text-center"
              data-testid="skill-backups-empty"
            >
              <History className="size-8 stroke-[1.5] text-tertiary" aria-hidden="true" />
              <p className="text-label-sm font-medium text-foreground">
                {t('aiSkills.backups-empty-title')}
              </p>
              <p className="max-w-sm text-caption text-tertiary">
                {t('aiSkills.backups-empty-description')}
              </p>
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="skill-backups-list">
              {filteredBackups.map((backup) => {
                const isDeleteBackup = backup.reason === 'delete';
                const isRestoring = rollingBackId === backup.id;
                const skillLabel = getBackupSkillLabel(backup);
                return (
                  <div
                    key={backup.id}
                    className="rounded-md border border-subtle bg-paper p-3.5 transition-colors hover:border-accent-solid/40"
                    data-testid={`backup-entry-${backup.id}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-label-sm font-semibold text-foreground">
                            {skillLabel}
                          </span>
                          <Badge
                            variant={isDeleteBackup ? 'destructive' : 'secondary'}
                            className="shrink-0 text-[10px]"
                          >
                            {isDeleteBackup ? (
                              <Trash2 className="mr-0.5 size-2.5" />
                            ) : (
                              <RotateCcw className="mr-0.5 size-2.5" />
                            )}
                            <span>
                              {isDeleteBackup
                                ? t('aiSkills.backup-reason-delete')
                                : t('aiSkills.backup-reason-overwrite')}
                            </span>
                          </Badge>
                          {typeof backup.fileCount === 'number' && backup.fileCount > 0 && (
                            <Badge variant="outline" className="shrink-0 text-[10px] tabular-nums">
                              {t('aiSkills.backup-file-count', { count: backup.fileCount })}
                            </Badge>
                          )}
                        </div>
                        <div
                          className="flex items-center gap-1 truncate font-mono text-[11px] text-tertiary"
                          title={backup.targetPath}
                        >
                          <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{backup.targetPath}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-tertiary">
                          <span>{formatBackupTimestamp(backup.createdAt, language)}</span>
                          {backup.sourceRepo && (
                            <span className="truncate font-mono">{backup.sourceRepo}</span>
                          )}
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={rollingBackId !== null}
                        onClick={() => onRestore(backup)}
                        className="shrink-0"
                        data-testid={`backup-restore-btn-${backup.id}`}
                      >
                        {isRestoring ? (
                          <LoaderCircle className="size-3.5 animate-spin" />
                        ) : (
                          <RotateCcw className="size-3.5" />
                        )}
                        <span>{t('aiSkills.backup-restore')}</span>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};
