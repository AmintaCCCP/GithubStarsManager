import React from 'react';
import {
  FolderSearch,
  Globe,
  HardDrive,
  LoaderCircle,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Input } from './ui/input';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { SkillPreviewDrawer } from './SkillPreviewDrawer';
import { useAiSkillsWorkbench } from '../features/skills/hooks/useAiSkillsWorkbench';
import { useT } from '../i18n/useT';
import type { SkillSyncStatus } from '../types/aiSkills';

const STATUS_TABS: Array<'all' | SkillSyncStatus> = [
  'all',
  'update_available',
  'local_modified',
  'synced',
  'local_only',
  'remote_only',
];

export const AiSkillsWorkbench: React.FC = () => {
  const t = useT('app');
  const wb = useAiSkillsWorkbench();

  const statusBadgeVariant = (status: SkillSyncStatus) => {
    switch (status) {
      case 'synced':
        return 'success' as const;
      case 'local_modified':
        return 'destructive' as const;
      default:
        return 'secondary' as const;
    }
  };

  const statusBadgeClassName = (status: SkillSyncStatus) =>
    status === 'update_available'
      ? 'shrink-0 bg-warning-tint text-caption text-warning'
      : 'shrink-0 text-caption';

  return (
    <div className="min-w-0 flex-1 space-y-4 px-4 py-4 sm:px-5" data-testid="ai-skills-workbench">
      <WorkspacePageHeader
        eyebrow={t('aiSkills.eyebrow')}
        section={t('header.menu-repositories')}
        title={t('aiSkills.title')}
        description={t('aiSkills.description')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {wb.isDesktop && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={wb.scanningLocal}
                  onClick={() => void wb.scanLocal()}
                >
                  <RefreshCw className={`size-3.5 ${wb.scanningLocal ? 'animate-spin' : ''}`} />
                  <span>{t('aiSkills.scan-local')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void wb.scanWorkspace()}
                >
                  <FolderSearch className="size-3.5" />
                  <span>{t('aiSkills.scan-workspace')}</span>
                </Button>
              </>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wb.batchAnalyzing}
              onClick={() => void wb.analyzeBatchSkills()}
            >
              {wb.batchAnalyzing ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Sparkles className="size-3.5 text-accent-text" />
              )}
              <span>{t('aiSkills.batch-ai-analyze')}</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={wb.probingRemote}
              onClick={() => void wb.probeRemote()}
              data-testid="ai-skills-probe-remote-btn"
            >
              {wb.probingRemote ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Globe className="size-3.5" />
              )}
              <span>{t('aiSkills.probe-starred')}</span>
            </Button>
          </div>
        }
      />

      {wb.probeProgress && (
        <div className="flex items-center gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption text-secondary">
          <LoaderCircle className="size-3.5 animate-spin text-accent-text" />
          <span>
            {t('aiSkills.probing-progress', {
              completed: wb.probeProgress.completed,
              total: wb.probeProgress.total,
              repo: wb.probeProgress.repoFullName,
            })}
          </span>
        </div>
      )}

      {/* Search & Status Filters */}
      <div className="flex flex-col gap-3 rounded-md border border-subtle bg-paper p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[240px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              type="text"
              value={wb.searchQuery}
              onChange={(e) => wb.setSearchQuery(e.target.value)}
              placeholder={t('aiSkills.search-placeholder')}
              aria-label={t('aiSkills.search-placeholder')}
              className="w-full pl-8 pr-8"
            />
            {wb.searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute right-1 top-1/2 -translate-y-1/2"
                onClick={() => wb.setSearchQuery('')}
                aria-label={t('aiSkills.clear-search')}
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {STATUS_TABS.map((status) => (
              <Button
                key={status}
                type="button"
                size="sm"
                variant={wb.statusFilter === status ? 'primary' : 'ghost'}
                onClick={() => wb.setStatusFilter(status)}
                className="h-7 gap-1 px-2.5 text-caption"
              >
                <span>{t(`aiSkills.status-${status}`)}</span>
                <span className="opacity-75 tabular-nums">{wb.statusCounts[status]}</span>
              </Button>
            ))}
          </div>
        </div>

        {/* AI Tag Filter Pills */}
        {wb.availableTags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-subtle pt-2.5">
            <span className="text-caption font-medium text-tertiary">
              {t('aiSkills.ai-tags-filter')}:
            </span>
            <Button
              type="button"
              size="sm"
              variant={wb.tagFilter === null ? 'secondary' : 'ghost'}
              className="h-6 px-2 text-caption"
              onClick={() => wb.setTagFilter(null)}
            >
              {t('aiSkills.status-all')}
            </Button>
            {wb.availableTags.map(({ tag, count }) => (
              <Button
                key={tag}
                type="button"
                size="sm"
                variant={wb.tagFilter === tag ? 'primary' : 'outline'}
                className="h-6 gap-1 px-2 text-caption"
                onClick={() => wb.setTagFilter(wb.tagFilter === tag ? null : tag)}
              >
                <span>{tag}</span>
                <span className="opacity-70 tabular-nums">{count}</span>
              </Button>
            ))}
          </div>
        )}
      </div>

      {/* Skills Grid */}
      {wb.filteredSkills.length === 0 ? (
        <div className="ui-empty-state app-empty-state border border-subtle bg-paper py-12">
          <Sparkles className="size-9 stroke-[1.5] text-tertiary" aria-hidden="true" />
          <div className="app-empty-copy">
            <h2 className="app-empty-title">{t('aiSkills.empty-title')}</h2>
            <p className="app-empty-description">{t('aiSkills.empty-description')}</p>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
            {wb.isDesktop && (
              <Button type="button" variant="outline" onClick={() => void wb.scanLocal()}>
                <HardDrive className="size-3.5" />
                <span>{t('aiSkills.scan-local')}</span>
              </Button>
            )}
            <Button type="button" variant="primary" onClick={() => void wb.probeRemote()}>
              <Globe className="size-3.5" />
              <span>{t('aiSkills.probe-starred')}</span>
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {wb.filteredSkills.map((skill) => {
            const isAnalyzing = wb.analyzingSkillIds.has(skill.id);
            return (
              <div
                key={skill.id}
                role="button"
                tabIndex={0}
                onClick={() => wb.selectSkill(skill)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    wb.selectSkill(skill);
                  }
                }}
                className="ui-card flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-accent-solid/50 hover:bg-fill-hover/30"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate text-label-lg font-semibold text-foreground">
                      {skill.name}
                    </h3>
                    <Badge
                      variant={statusBadgeVariant(skill.status)}
                      className={statusBadgeClassName(skill.status)}
                    >
                      {t(`aiSkills.status-${skill.status}`)}
                    </Badge>
                  </div>
                  <p className="line-clamp-2 text-label-sm text-secondary">
                    {skill.description || skill.slug}
                  </p>
                  {skill.aiAnalysis?.tags && skill.aiAnalysis.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {skill.aiAnalysis.tags.map((tag) => (
                        <Badge key={tag} variant="secondary" className="text-caption">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-subtle pt-2.5 text-caption text-tertiary">
                  <div className="flex min-w-0 items-center gap-1.5 truncate">
                    {skill.local && (
                      <span className="inline-flex items-center gap-1 truncate">
                        <HardDrive className="size-3 shrink-0" />
                        <span className="truncate">{skill.local.rootLabel}</span>
                      </span>
                    )}
                    {skill.remote && (
                      <span className="inline-flex items-center gap-1 truncate font-mono">
                        <Globe className="size-3 shrink-0" />
                        <span className="truncate">{skill.remote.repoFullName}</span>
                      </span>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-2 text-caption"
                    disabled={isAnalyzing}
                    onClick={(e) => {
                      e.stopPropagation();
                      void wb.analyzeSingleSkill(skill);
                    }}
                  >
                    {isAnalyzing ? (
                      <LoaderCircle className="size-3 animate-spin" />
                    ) : (
                      <Sparkles className="size-3 text-accent-text" />
                    )}
                    <span>{t('aiSkills.ai-analyze-short')}</span>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <SkillPreviewDrawer
        skill={wb.selectedSkill}
        onClose={() => wb.selectSkill(null)}
        isDesktop={wb.isDesktop}
        roots={wb.roots}
        previewFiles={wb.previewFiles}
        localEntryContent={wb.localEntryContent}
        loadingPreview={wb.loadingPreview}
        backups={wb.backups}
        isAnalyzing={wb.selectedSkill ? wb.analyzingSkillIds.has(wb.selectedSkill.id) : false}
        isSyncing={wb.selectedSkill ? wb.syncingSkillId === wb.selectedSkill.id : false}
        isRollingBack={wb.selectedSkill ? wb.rollingBackSlug === wb.selectedSkill.slug : false}
        isStarring={
          wb.selectedSkill?.sourceRepo ? wb.starringRepo === wb.selectedSkill.sourceRepo : false
        }
        onAnalyze={(skill, content) => void wb.analyzeSingleSkill(skill, content)}
        onInstallOrSync={(skill, rootId) => void wb.installOrSyncSkill(skill, rootId)}
        onRollback={(skill, backupId) => void wb.rollbackSkill(skill, backupId)}
        onOpenDir={(dirPath) => void wb.openSkillDir(dirPath)}
        onQuickStar={(repo) => void wb.quickStarSourceRepo(repo)}
      />
    </div>
  );
};
