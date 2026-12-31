import React, { useMemo, useState } from 'react';
import {
  Check,
  Filter,
  FolderSearch,
  Globe,
  HardDrive,
  Layers,
  LoaderCircle,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Input } from './ui/input';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { SkillPreviewDrawer } from './SkillPreviewDrawer';
import { useAiSkillsWorkbench } from '../features/skills/hooks/useAiSkillsWorkbench';
import { useSkillScenarios } from '../features/skills/hooks/useSkillScenarios';
import {
  estimateScenarioTokens,
  pickCardTags,
} from '../features/skills/application/skillScenarios';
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
  const sc = useSkillScenarios({
    unifiedSkills: wb.unifiedSkills,
    isDesktop: wb.isDesktop,
    activeAiConfig: wb.activeAiConfig,
    language: wb.language,
    onLocalChanged: wb.scanLocal,
  });

  // S3: AI tag filter bar is hidden by default
  const [showTagFilter, setShowTagFilter] = useState(false);

  // S3: Custom scenario creation & inline rename/member editing state
  const [creatingScenario, setCreatingScenario] = useState(false);
  const [newScenarioName, setNewScenarioName] = useState('');
  const [renamingScenarioId, setRenamingScenarioId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Combine status + tag filter with S3 scenario + intent search filter
  const statusAndTagFilteredSkills = useMemo(
    () =>
      wb.unifiedSkills.filter((item) => {
        if (wb.statusFilter !== 'all' && item.status !== wb.statusFilter) return false;
        if (wb.tagFilter) {
          const tags = item.aiAnalysis?.tags ?? [];
          if (!tags.some((tag) => tag.toLowerCase() === wb.tagFilter!.toLowerCase())) {
            return false;
          }
        }
        return true;
      }),
    [wb.unifiedSkills, wb.statusFilter, wb.tagFilter],
  );
  const scenarioScopedSkills = useMemo(
    () => sc.applyScenarioAndIntentFilter(statusAndTagFilteredSkills, ''),
    [sc, statusAndTagFilteredSkills],
  );
  const displayedSkills = useMemo(
    () => sc.applyScenarioAndIntentFilter(scenarioScopedSkills, wb.searchQuery),
    [sc, scenarioScopedSkills, wb.searchQuery],
  );
  const aiRerankActive = sc.aiRerankActive && sc.aiRerankQuery === wb.searchQuery.trim();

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

  const handleCreateScenarioSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newScenarioName.trim()) return;
    sc.createCustomScenario(
      newScenarioName,
      displayedSkills.slice(0, 6).map((s) => s.id),
    );
    setNewScenarioName('');
    setCreatingScenario(false);
  };

  const handleRenameSubmit = (scenarioId: string) => {
    if (renameDraft.trim()) {
      sc.renameScenario(scenarioId, renameDraft);
    }
    setRenamingScenarioId(null);
    setRenameDraft('');
  };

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
              onClick={() => void wb.analyzeBatchSkills({ skills: displayedSkills })}
              data-testid="ai-skills-batch-analyze-btn"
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
              variant="ghost"
              size="sm"
              disabled={wb.batchAnalyzing}
              onClick={() =>
                void wb.analyzeBatchSkills({ forceRerun: true, skills: displayedSkills })
              }
              title={t('aiSkills.rerun-analyze-hint')}
            >
              <RotateCcw className="size-3.5" />
              <span>{t('aiSkills.rerun-analyze')}</span>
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

      {/* S3: Scenario Profiles & Context Budget Bar */}
      <div
        className="space-y-2.5 rounded-md border border-subtle bg-paper p-3"
        data-testid="ai-skills-scenarios-bar"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-label-sm font-medium text-foreground">
              <Layers className="size-3.5 text-accent-text" />
              <span>{t('aiSkills.scenarios-title')}</span>
            </span>
            {sc.contextBudget.totalCount > 0 && (
              <span
                className="rounded-full bg-sunken px-2.5 py-0.5 text-caption text-secondary tabular-nums"
                data-testid="context-budget-summary"
              >
                {t('aiSkills.context-budget-summary', {
                  active: sc.contextBudget.activeCount,
                  total: sc.contextBudget.totalCount,
                  savedPercent: sc.contextBudget.savedPercent,
                })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={sc.classifyingScenarios || wb.unifiedSkills.length === 0}
              onClick={() => void sc.autoClassifyScenarios()}
              data-testid="ai-skills-auto-classify-btn"
            >
              {sc.classifyingScenarios ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Wand2 className="size-3.5 text-accent-text" />
              )}
              <span>{t('aiSkills.auto-classify-scenarios')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setCreatingScenario((v) => !v)}
              data-testid="ai-skills-new-scenario-btn"
            >
              <Plus className="size-3.5" />
              <span>{t('aiSkills.new-scenario')}</span>
            </Button>
          </div>
        </div>

        {creatingScenario && (
          <form onSubmit={handleCreateScenarioSubmit} className="flex items-center gap-2">
            <Input
              type="text"
              value={newScenarioName}
              onChange={(e) => setNewScenarioName(e.target.value)}
              placeholder={t('aiSkills.scenario-name-placeholder')}
              aria-label={t('aiSkills.scenario-name-placeholder')}
              className="h-8 max-w-xs text-caption"
            />
            <Button type="submit" size="sm" variant="primary" className="h-8">
              <Check className="size-3.5" />
              <span>{t('aiSkills.create-scenario')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8"
              onClick={() => setCreatingScenario(false)}
            >
              <X className="size-3.5" />
            </Button>
          </form>
        )}

        {sc.scenarios.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={sc.activeScenarioId === null ? 'secondary' : 'ghost'}
              className="h-7 px-2.5 text-caption"
              onClick={() => sc.setActiveScenarioId(null)}
            >
              {t('aiSkills.all-scenarios')}
            </Button>
            {sc.scenarios.map((scenario) => {
              const isSelected = sc.activeScenarioId === scenario.id;
              const isToggling = sc.togglingScenarioId === scenario.id;
              const tokens = estimateScenarioTokens(scenario, sc.skillById);
              const isRenaming = renamingScenarioId === scenario.id;
              return (
                <div
                  key={scenario.id}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-caption transition-colors ${
                    isSelected
                      ? 'border-accent-solid bg-accent-solid/10 text-foreground'
                      : 'border-subtle bg-sunken/40 text-secondary'
                  }`}
                >
                  {isRenaming ? (
                    <span className="inline-flex items-center gap-1">
                      <Input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        aria-label={t('aiSkills.rename-scenario')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRenameSubmit(scenario.id);
                          if (e.key === 'Escape') setRenamingScenarioId(null);
                        }}
                        className="h-6 w-28 px-1.5 text-caption"
                      />
                      <button
                        type="button"
                        onClick={() => handleRenameSubmit(scenario.id)}
                        className="text-accent-text hover:opacity-80"
                        aria-label={t('aiSkills.save-scenario-name')}
                      >
                        <Check className="size-3" />
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => sc.setActiveScenarioId(isSelected ? null : scenario.id)}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-accent-text"
                    >
                      <span>{scenario.name}</span>
                      <span className="text-tertiary tabular-nums">
                        ({scenario.skillIds.length})
                      </span>
                      <span className="text-[11px] text-tertiary tabular-nums">
                        ~{Math.round(tokens / 100) / 10}k
                      </span>
                    </button>
                  )}

                  {/* Independent [ON/OFF] Toggle Switch */}
                  <button
                    type="button"
                    disabled={sc.togglingScenarioId !== null}
                    onClick={() => void sc.toggleScenarioEnabled(scenario, !scenario.enabled)}
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold transition-colors ${
                      scenario.enabled ? 'bg-success-tint text-success' : 'bg-sunken text-tertiary'
                    }`}
                    aria-pressed={scenario.enabled}
                    aria-label={`${scenario.name} ${scenario.enabled ? t('aiSkills.toggle-on') : t('aiSkills.toggle-off')}`}
                    data-testid={`scenario-toggle-${scenario.id}`}
                  >
                    {isToggling
                      ? '…'
                      : scenario.enabled
                        ? t('aiSkills.toggle-on')
                        : t('aiSkills.toggle-off')}
                  </button>

                  {!isRenaming && (
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingScenarioId(scenario.id);
                        setRenameDraft(scenario.name);
                      }}
                      className="text-tertiary hover:text-foreground"
                      aria-label={t('aiSkills.rename-scenario')}
                    >
                      <Pencil className="size-3" />
                    </button>
                  )}
                  {scenario.isCustom && (
                    <button
                      type="button"
                      onClick={() => sc.deleteScenario(scenario.id)}
                      className="text-tertiary hover:text-destructive"
                      aria-label={t('aiSkills.delete-scenario')}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-caption text-tertiary">{t('aiSkills.scenarios-empty-hint')}</p>
        )}
      </div>

      {/* Probe / Batch AI Progress Bars (aria-live="polite", no role="status") */}
      {wb.probeProgress && (
        <div
          aria-live="polite"
          className="flex items-center gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption text-secondary"
        >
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

      {wb.batchProgress && (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-paper px-3 py-2 text-caption text-secondary"
          data-testid="batch-analysis-status"
        >
          <div className="flex items-center gap-2">
            {wb.batchAnalyzing && (
              <LoaderCircle className="size-3.5 animate-spin text-accent-text" />
            )}
            <span>
              {wb.batchAnalyzing
                ? t('aiSkills.batch-progress', {
                    completed: wb.batchProgress.completed,
                    total: wb.batchProgress.total,
                  })
                : wb.batchProgress.interrupted
                  ? t('aiSkills.batch-cancelled', {
                      completed: wb.batchProgress.completed,
                      total: wb.batchProgress.total,
                    })
                  : t('aiSkills.batch-partial-failed', {
                      completed: wb.batchProgress.completed,
                      total: wb.batchProgress.total,
                      failed: wb.batchProgress.failedIds.length,
                    })}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {wb.batchAnalyzing ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-caption"
                onClick={wb.cancelBatchAnalyze}
              >
                {t('aiSkills.cancel-batch')}
              </Button>
            ) : (
              <>
                {wb.batchProgress.failedIds.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-caption"
                    onClick={() => void wb.retryFailedBatchSkills()}
                  >
                    <RotateCcw className="size-3" />
                    <span>{t('aiSkills.retry-failed')}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-caption"
                  onClick={wb.dismissBatchProgress}
                  aria-label={t('syncModeChoiceModal.close')}
                >
                  <X className="size-3" />
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Search, Intent Rerank, Status Filters & Collapsible Tag Filter Toggle */}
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
              onChange={(e) => {
                wb.setSearchQuery(e.target.value);
                if (!e.target.value.trim()) sc.clearAiRerank();
              }}
              placeholder={t('aiSkills.intent-search-placeholder')}
              aria-label={t('aiSkills.intent-search-placeholder')}
              className="w-full pl-8 pr-8"
            />
            {wb.searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute right-1 top-1/2 -translate-y-1/2"
                onClick={() => {
                  wb.setSearchQuery('');
                  sc.clearAiRerank();
                }}
                aria-label={t('aiSkills.clear-search')}
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>

          {wb.searchQuery.trim() && (
            <Button
              type="button"
              size="sm"
              variant={aiRerankActive ? 'primary' : 'outline'}
              disabled={sc.rerankingIntent}
              onClick={() => void sc.runAiIntentRerank(wb.searchQuery, scenarioScopedSkills)}
              className="h-7 gap-1 px-2.5 text-caption"
              data-testid="ai-intent-rerank-btn"
            >
              {sc.rerankingIntent ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : (
                <Sparkles className="size-3" />
              )}
              <span>{t('aiSkills.ai-semantic-rerank')}</span>
            </Button>
          )}

          <div className="flex flex-wrap items-center gap-1">
            {STATUS_TABS.map((status) => (
              <Button
                key={status}
                type="button"
                size="sm"
                variant={wb.statusFilter === status ? 'primary' : 'ghost'}
                aria-pressed={wb.statusFilter === status}
                onClick={() => wb.setStatusFilter(status)}
                className="h-7 gap-1 px-2.5 text-caption"
              >
                <span>{t(`aiSkills.status-${status}`)}</span>
                <span className="opacity-75 tabular-nums">{wb.statusCounts[status]}</span>
              </Button>
            ))}
          </div>

          {/* S3: Lightweight Tag Filter Toggle Button (collapsed by default) */}
          {sc.normalizedTags.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={showTagFilter || wb.tagFilter ? 'secondary' : 'outline'}
              onClick={() => setShowTagFilter((v) => !v)}
              className="h-7 gap-1.5 px-2.5 text-caption"
              aria-expanded={showTagFilter}
              data-testid="ai-skills-tag-filter-toggle"
            >
              <Filter className="size-3" />
              <span>{t('aiSkills.ai-tags-filter')}</span>
              {wb.tagFilter && (
                <Badge variant="default" className="h-4 min-w-4 px-1 text-[10px]">
                  1
                </Badge>
              )}
            </Button>
          )}
        </div>

        {/* S3: Collapsible Normalized AI Tag Filter Pills */}
        {showTagFilter && sc.normalizedTags.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 border-t border-subtle pt-2.5"
            data-testid="ai-skills-tag-filter-panel"
          >
            <Button
              type="button"
              size="sm"
              variant={wb.tagFilter === null ? 'secondary' : 'ghost'}
              className="h-6 px-2 text-caption"
              onClick={() => wb.setTagFilter(null)}
            >
              {t('aiSkills.status-all')}
            </Button>
            {sc.normalizedTags.map(({ tag, count }) => (
              <Button
                key={tag}
                type="button"
                size="sm"
                variant={wb.tagFilter === tag ? 'primary' : 'outline'}
                aria-pressed={wb.tagFilter === tag}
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
      {displayedSkills.length === 0 ? (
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
          {displayedSkills.map((skill) => {
            const isAnalyzing = wb.analyzingSkillIds.has(skill.id);
            const isDisabled = skill.local?.enabled === false;
            const cardTags = pickCardTags(skill.aiAnalysis?.tags, 3);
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
                className={`ui-card flex cursor-pointer flex-col justify-between gap-3 p-4 text-left transition-colors hover:border-accent-solid/50 hover:bg-fill-hover/30 ${
                  isDisabled ? 'opacity-70' : ''
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate text-label-lg font-semibold text-foreground">
                      {skill.name}
                    </h3>
                    <div className="flex shrink-0 items-center gap-1">
                      {isDisabled && (
                        <Badge variant="secondary" className="text-caption">
                          {t('aiSkills.state-disabled')}
                        </Badge>
                      )}
                      <Badge
                        variant={statusBadgeVariant(skill.status)}
                        className={statusBadgeClassName(skill.status)}
                      >
                        {t(`aiSkills.status-${skill.status}`)}
                      </Badge>
                    </div>
                  </div>
                  <p className="line-clamp-2 text-label-sm text-secondary">
                    {skill.description || skill.slug}
                  </p>
                  {cardTags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {cardTags.map((tag) => (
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
        onSkillMutated={() => void wb.scanLocal()}
      />
    </div>
  );
};
