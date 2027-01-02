import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Broom,
  CheckSquare,
  Download,
  Filter,
  FolderSearch,
  Globe,
  HardDrive,
  History,
  Languages,
  Layers,
  LoaderCircle,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  SquareStop,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Input } from './ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { SkillPreviewDrawer } from './SkillPreviewDrawer';
import { SkillScenarioEditDialog } from './SkillScenarioEditDialog';
import { SkillBackupsDrawer } from './SkillBackupsDrawer';
import { useAiSkillsWorkbench } from '../features/skills/hooks/useAiSkillsWorkbench';
import { useSkillScenarios } from '../features/skills/hooks/useSkillScenarios';
import {
  estimateScenarioTokens,
  pickCardTags,
  type SkillScenario,
} from '../features/skills/application/skillScenarios';
import { useTranslatedDescription } from '../hooks/useTranslatedDescription';
import { useT } from '../i18n/useT';
import type { SkillDescriptionMode, SkillSyncStatus, UnifiedSkillItem } from '../types/aiSkills';

const STATUS_TABS: Array<'all' | SkillSyncStatus> = [
  'all',
  'update_available',
  'local_modified',
  'synced',
  'local_only',
  'remote_only',
];

const DESC_MODE_STORAGE_KEY = 'gsm:ai-skills-desc-mode:v1';

const AGENT_SHORT_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  agents: 'Agents',
  workspace: 'Workspace',
};

function loadStoredDescMode(): SkillDescriptionMode {
  try {
    const raw = localStorage.getItem(DESC_MODE_STORAGE_KEY);
    if (raw === 'original' || raw === 'translated' || raw === 'ai') return raw;
  } catch {
    // ignore storage errors
  }
  return 'ai';
}

function saveStoredDescMode(mode: SkillDescriptionMode): void {
  try {
    localStorage.setItem(DESC_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage errors
  }
}

interface SkillCardProps {
  skill: UnifiedSkillItem;
  isDesktop: boolean;
  isSelectedForPreview: boolean;
  isBatchSelected: boolean;
  isAnalyzing: boolean;
  descMode: SkillDescriptionMode;
  onSelectPreview: (skill: UnifiedSkillItem) => void;
  onToggleBatchSelect: (skillId: string) => void;
  onAnalyzeSingle: (skill: UnifiedSkillItem) => void;
  statusBadgeVariant: (status: SkillSyncStatus) => 'success' | 'destructive' | 'secondary';
  statusBadgeClassName: (status: SkillSyncStatus) => string;
}

const SkillCard: React.FC<SkillCardProps> = React.memo(
  ({
    skill,
    isDesktop,
    isSelectedForPreview,
    isBatchSelected,
    isAnalyzing,
    descMode,
    onSelectPreview,
    onToggleBatchSelect,
    onAnalyzeSingle,
    statusBadgeVariant,
    statusBadgeClassName,
  }) => {
    const t = useT('app');
    const isDisabled = skill.local?.enabled === false;
    const canBatchSelect = Boolean(isDesktop && skill.local && !skill.local.isReadOnly);
    const cardTags = pickCardTags(skill.aiAnalysis?.tags, 3);

    const originalDesc =
      skill.originalDescription ||
      skill.local?.description ||
      skill.remote?.description ||
      skill.description ||
      skill.slug;

    const translatedDesc = useTranslatedDescription(
      descMode === 'translated' ? originalDesc : null,
      { forceEnabled: true },
    );

    const displayedDescription = useMemo(() => {
      if (descMode === 'original') return originalDesc;
      if (descMode === 'translated') return translatedDesc || originalDesc;
      return skill.aiAnalysis?.description || originalDesc;
    }, [descMode, originalDesc, skill.aiAnalysis?.description, translatedDesc]);

    const injectedAgents = useMemo(() => {
      const instances = skill.localInstances ?? [];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const inst of instances) {
        if (inst.enabled === false) continue;
        if (seen.has(inst.rootId)) continue;
        seen.add(inst.rootId);
        out.push(AGENT_SHORT_LABELS[inst.rootId] || inst.rootId);
      }
      return out;
    }, [skill.localInstances]);

    const extraRemoteCount =
      skill.remoteSources && skill.remoteSources.length > 1 ? skill.remoteSources.length - 1 : 0;

    return (
      <article
        data-testid={`skill-card-${skill.id}`}
        className={`ui-card group relative flex flex-col justify-between gap-3 p-4 text-left transition-all duration-150 hover:border-accent-solid/60 hover:bg-fill-hover/35 hover:shadow-sm ${
          isBatchSelected
            ? 'border-accent-solid ring-2 ring-accent-solid/35 bg-accent-solid/5'
            : isSelectedForPreview
              ? 'border-accent-solid bg-accent-solid/5'
              : ''
        } ${isDisabled ? 'opacity-70' : ''}`}
      >
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {canBatchSelect && (
                <input
                  type="checkbox"
                  checked={isBatchSelected}
                  onChange={() => onToggleBatchSelect(skill.id)}
                  aria-label={t('aiSkills.select-skill-for-batch', { name: skill.name })}
                  data-testid={`skill-batch-checkbox-${skill.id}`}
                  className="relative z-10 size-3.5 shrink-0 cursor-pointer rounded-xs accent-accent-solid outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                />
              )}
              <h3 className="min-w-0 flex-1 text-label-lg font-semibold text-foreground">
                <button
                  type="button"
                  onClick={() => onSelectPreview(skill)}
                  data-testid={`skill-preview-trigger-${skill.id}`}
                  className="block max-w-full cursor-pointer truncate rounded-xs text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {skill.name}
                </button>
              </h3>
            </div>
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

          <p className="line-clamp-2 text-label-sm text-secondary" data-testid="skill-card-desc">
            {displayedDescription}
          </p>

          {(injectedAgents.length > 0 || cardTags.length > 0) && (
            <div className="flex flex-wrap gap-1">
              {injectedAgents.map((agentLabel) => (
                <Badge
                  key={`agent-${agentLabel}`}
                  variant="outline"
                  className="border-accent-solid/30 bg-accent-solid/5 text-[11px] text-accent-text"
                >
                  {agentLabel}
                </Badge>
              ))}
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
                {extraRemoteCount > 0 && (
                  <Badge variant="secondary" className="ml-0.5 h-4 px-1 text-[10px] tabular-nums">
                    +{extraRemoteCount}
                  </Badge>
                )}
              </span>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="relative z-10 h-6 shrink-0 px-2 text-caption"
            disabled={isAnalyzing}
            onClick={() => {
              onAnalyzeSingle(skill);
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
      </article>
    );
  },
);
SkillCard.displayName = 'SkillCard';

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

  const prevScenariosCleanupSeqRef = useRef(wb.scenariosCleanupSeq);
  useEffect(() => {
    if (wb.scenariosCleanupSeq !== prevScenariosCleanupSeqRef.current) {
      prevScenariosCleanupSeqRef.current = wb.scenariosCleanupSeq;
      sc.reloadScenarios();
    }
  }, [sc, wb.scenariosCleanupSeq]);

  // Collapsible AI tag filter
  const [showTagFilter, setShowTagFilter] = useState(false);

  // Description display mode (persisted)
  const [descMode, setDescMode] = useState<SkillDescriptionMode>(() => loadStoredDescMode());
  const handleDescModeChange = (mode: SkillDescriptionMode) => {
    setDescMode(mode);
    saveStoredDescMode(mode);
  };

  // Scenario creation & edit dialog
  const [creatingScenarioOpen, setCreatingScenarioOpen] = useState(false);
  // Prefill is snapshotted when the dialog opens so that later list refreshes
  // (background scans, batch AI analysis) cannot re-seed the in-progress draft.
  const [createScenarioPrefillIds, setCreateScenarioPrefillIds] = useState<string[]>([]);
  const [editingScenario, setEditingScenario] = useState<SkillScenario | null>(null);
  const [backupsDrawerOpen, setBackupsDrawerOpen] = useState(false);

  // Local batch selection
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(new Set());

  // 1. Tag filter -> 2. Scenario filter -> 3. Intent search filter (BEFORE status filter so status tab counts reflect active scope)
  const tagFilteredSkills = useMemo(
    () =>
      wb.unifiedSkills.filter((item) => {
        if (wb.tagFilter) {
          const tags = item.aiAnalysis?.tags ?? [];
          if (!tags.some((tag) => tag.toLowerCase() === wb.tagFilter!.toLowerCase())) {
            return false;
          }
        }
        return true;
      }),
    [wb.unifiedSkills, wb.tagFilter],
  );
  const scenarioScopedSkills = useMemo(
    () => sc.applyScenarioAndIntentFilter(tagFilteredSkills, ''),
    [sc, tagFilteredSkills],
  );
  const scopedSkillsBeforeStatus = useMemo(
    () => sc.applyScenarioAndIntentFilter(scenarioScopedSkills, wb.searchQuery),
    [sc, scenarioScopedSkills, wb.searchQuery],
  );

  const scopedStatusCounts = useMemo(() => {
    const counts: Record<'all' | SkillSyncStatus, number> = {
      all: scopedSkillsBeforeStatus.length,
      update_available: 0,
      local_modified: 0,
      synced: 0,
      local_only: 0,
      remote_only: 0,
    };
    for (const item of scopedSkillsBeforeStatus) {
      counts[item.status] += 1;
    }
    return counts;
  }, [scopedSkillsBeforeStatus]);

  const displayedSkills = useMemo(
    () =>
      wb.statusFilter === 'all'
        ? scopedSkillsBeforeStatus
        : scopedSkillsBeforeStatus.filter((item) => item.status === wb.statusFilter),
    [scopedSkillsBeforeStatus, wb.statusFilter],
  );

  const aiRerankActive = sc.aiRerankActive && sc.aiRerankQuery === wb.searchQuery.trim();

  const selectableDisplayedSkills = useMemo(
    () =>
      wb.isDesktop ? displayedSkills.filter((s) => Boolean(s.local && !s.local.isReadOnly)) : [],
    [displayedSkills, wb.isDesktop],
  );

  const selectableDisplayedIdSet = useMemo(
    () => new Set(selectableDisplayedSkills.map((s) => s.id)),
    [selectableDisplayedSkills],
  );

  // Auto-prune hidden skills from batch selection whenever visible selectable set changes
  useEffect(() => {
    setSelectedBatchIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (selectableDisplayedIdSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectableDisplayedIdSet]);

  const selectedBatchSkills = useMemo(
    () => selectableDisplayedSkills.filter((s) => selectedBatchIds.has(s.id)),
    [selectableDisplayedSkills, selectedBatchIds],
  );

  const updatableBatchSkills = useMemo(
    () =>
      selectedBatchSkills.filter((skill) => {
        if (skill.status !== 'update_available' || !skill.remote) return false;
        if (skill.localInstances && skill.localInstances.length > 0) {
          return skill.localInstances.some(
            (inst) => !inst.isReadOnly && !inst.isSymlink && inst.enabled !== false,
          );
        }
        return Boolean(
          skill.local &&
          !skill.local.isReadOnly &&
          !skill.local.isSymlink &&
          skill.local.enabled !== false,
        );
      }),
    [selectedBatchSkills],
  );

  const activeScenario = useMemo(
    () =>
      sc.activeScenarioId ? (sc.scenarios.find((s) => s.id === sc.activeScenarioId) ?? null) : null,
    [sc.activeScenarioId, sc.scenarios],
  );

  const handleResetAllFilters = () => {
    wb.setStatusFilter('all');
    wb.setTagFilter(null);
    wb.setSearchQuery('');
    sc.setActiveScenarioId(null);
    sc.clearAiRerank();
  };

  const { isDesktop, loadAllBackups } = wb;
  useEffect(() => {
    if (isDesktop) {
      void loadAllBackups?.();
    }
  }, [isDesktop, loadAllBackups]);

  const handleOpenBackupsDrawer = () => {
    setBackupsDrawerOpen(true);
    void wb.loadAllBackups?.();
  };

  const allDisplayedSelected =
    selectableDisplayedSkills.length > 0 &&
    selectableDisplayedSkills.every((s) => selectedBatchIds.has(s.id));

  const toggleBatchSelect = (skillId: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(skillId)) {
        next.delete(skillId);
      } else {
        next.add(skillId);
      }
      return next;
    });
  };

  const toggleSelectAllDisplayed = () => {
    if (allDisplayedSelected) {
      setSelectedBatchIds((prev) => {
        const next = new Set(prev);
        for (const s of selectableDisplayedSkills) next.delete(s.id);
        return next;
      });
    } else {
      setSelectedBatchIds((prev) => {
        const next = new Set(prev);
        for (const s of selectableDisplayedSkills) next.add(s.id);
        return next;
      });
    }
  };

  const clearBatchSelection = () => setSelectedBatchIds(new Set());

  const handleBatchDelete = async () => {
    const ok = await wb.batchDeleteLocalSkills(selectedBatchSkills);
    if (ok) {
      clearBatchSelection();
    }
  };

  const handleCleanInvalidCache = () => {
    wb.cleanupInvalidCache();
    sc.reloadScenarios();
  };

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

  const handleOpenCreateScenario = () => {
    setCreateScenarioPrefillIds(selectedBatchSkills.map((s) => s.id));
    setCreatingScenarioOpen(true);
  };

  const probePercent =
    wb.probeProgress && wb.probeProgress.total > 0
      ? Math.min(100, Math.round((wb.probeProgress.completed / wb.probeProgress.total) * 100))
      : 0;

  return (
    <div className="min-w-0 flex-1 space-y-4 px-4 py-4 sm:px-5" data-testid="ai-skills-workbench">
      <WorkspacePageHeader
        eyebrow={t('aiSkills.eyebrow')}
        section={t('header.menu-repositories')}
        title={t('aiSkills.title')}
        description={t('aiSkills.description')}
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {wb.isDesktop && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={wb.scanningLocal}
                onClick={() => void wb.scanLocal({ showToast: true })}
              >
                <RefreshCw className={`size-3.5 ${wb.scanningLocal ? 'animate-spin' : ''}`} />
                <span>{t('aiSkills.scan-local')}</span>
              </Button>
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
            {wb.isDesktop && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleOpenBackupsDrawer}
                data-testid="ai-skills-backups-btn"
              >
                <History className="size-3.5" />
                <span>{t('aiSkills.history-backups')}</span>
                {(wb.allBackups?.length ?? 0) > 0 && (
                  <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px] tabular-nums">
                    {wb.allBackups.length}
                  </Badge>
                )}
              </Button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t('aiSkills.more-actions')}
                  title={t('aiSkills.more-actions')}
                  data-testid="ai-skills-more-actions-btn"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {wb.isDesktop && (
                  <>
                    <DropdownMenuLabel>{t('aiSkills.menu-group-discovery')}</DropdownMenuLabel>
                    <DropdownMenuGroup>
                      <DropdownMenuItem
                        disabled={Boolean(wb.scanningWorkspace)}
                        onSelect={() => void wb.scanWorkspace()}
                        data-testid="ai-skills-scan-workspace-btn"
                      >
                        {wb.scanningWorkspace ? (
                          <LoaderCircle className="size-3.5 animate-spin" />
                        ) : (
                          <FolderSearch className="size-3.5" />
                        )}
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate">{t('aiSkills.scan-workspace')}</span>
                          <span className="truncate text-[11px] text-tertiary">
                            {t('aiSkills.scan-workspace-hint')}
                          </span>
                        </div>
                      </DropdownMenuItem>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuLabel>{t('aiSkills.menu-group-maintenance')}</DropdownMenuLabel>
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    disabled={wb.batchAnalyzing}
                    onSelect={() =>
                      void wb.analyzeBatchSkills({ forceRerun: true, skills: displayedSkills })
                    }
                    data-testid="ai-skills-rerun-analyze-btn"
                  >
                    <RotateCcw className="size-3.5" />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{t('aiSkills.rerun-analyze')}</span>
                      <span className="truncate text-[11px] text-tertiary">
                        {t('aiSkills.rerun-analyze-hint')}
                      </span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={wb.probingRemote}
                    onSelect={() => void wb.probeRemote({ forceFull: true })}
                    data-testid="ai-skills-force-probe-btn"
                  >
                    <RefreshCw className="size-3.5" />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{t('aiSkills.force-full-probe')}</span>
                      <span className="truncate text-[11px] text-tertiary">
                        {t('aiSkills.force-full-probe-hint')}
                      </span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={wb.probingRemote}
                    onSelect={handleCleanInvalidCache}
                    data-testid="ai-skills-clean-cache-btn"
                  >
                    <Broom className="size-3.5" />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate">{t('aiSkills.clean-cache')}</span>
                      <span className="truncate text-[11px] text-tertiary">
                        {t('aiSkills.clean-cache-hint')}
                      </span>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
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
              onClick={handleOpenCreateScenario}
              data-testid="ai-skills-new-scenario-btn"
            >
              <Plus className="size-3.5" />
              <span>{t('aiSkills.new-scenario')}</span>
            </Button>
          </div>
        </div>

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
              const writableLocalCount = sc.getScenarioWritableLocalCount(scenario);
              const canToggleScenario = wb.isDesktop && writableLocalCount > 0;
              return (
                <div
                  key={scenario.id}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-caption transition-colors ${
                    isSelected
                      ? 'border-accent-solid bg-accent-solid/10 text-foreground'
                      : 'border-subtle bg-sunken/40 text-secondary'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => sc.setActiveScenarioId(isSelected ? null : scenario.id)}
                    className="inline-flex items-center gap-1 rounded-xs font-medium text-foreground outline-none hover:text-accent-text focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>{scenario.name}</span>
                    <span className="text-tertiary tabular-nums">({scenario.skillIds.length})</span>
                    <span className="text-[11px] text-tertiary tabular-nums">
                      ~{Math.round(tokens / 100) / 10}k
                    </span>
                  </button>

                  {/* Independent [ON/OFF] Toggle Switch (disabled when no writable local skills) */}
                  <button
                    type="button"
                    disabled={!canToggleScenario || sc.togglingScenarioId !== null}
                    onClick={() => void sc.toggleScenarioEnabled(scenario, !scenario.enabled)}
                    title={!canToggleScenario ? t('aiSkills.scenario-filter-only-hint') : undefined}
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                      !canToggleScenario
                        ? 'cursor-not-allowed bg-sunken text-tertiary/70 opacity-75'
                        : scenario.enabled
                          ? 'bg-success-tint text-success'
                          : 'bg-sunken text-tertiary'
                    }`}
                    aria-pressed={canToggleScenario ? scenario.enabled : false}
                    aria-label={`${scenario.name} ${
                      !canToggleScenario
                        ? t('aiSkills.scenario-filter-only')
                        : scenario.enabled
                          ? t('aiSkills.toggle-on')
                          : t('aiSkills.toggle-off')
                    }`}
                    data-testid={`scenario-toggle-${scenario.id}`}
                  >
                    {isToggling
                      ? '…'
                      : !canToggleScenario
                        ? t('aiSkills.scenario-filter-only')
                        : scenario.enabled
                          ? t('aiSkills.toggle-on')
                          : t('aiSkills.toggle-off')}
                  </button>

                  <button
                    type="button"
                    onClick={() => setEditingScenario(scenario)}
                    className="inline-flex min-h-6 min-w-6 items-center justify-center rounded p-1.5 text-tertiary outline-none transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={t('aiSkills.edit-scenario')}
                    data-testid={`scenario-edit-btn-${scenario.id}`}
                  >
                    <Pencil className="size-3" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-caption text-tertiary">{t('aiSkills.scenarios-empty-hint')}</p>
        )}
      </div>

      {/* Probe Progress & Task Controls (aria-live="polite", no role="status") */}
      {wb.probeProgress && (
        <div
          aria-live="polite"
          className="space-y-2 rounded-md border border-subtle bg-paper px-3 py-2.5 text-caption text-secondary"
          data-testid="probe-progress-banner"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {wb.probeStatus === 'running' ? (
                <LoaderCircle className="size-3.5 shrink-0 animate-spin text-accent-text" />
              ) : (
                <Pause className="size-3.5 shrink-0 text-warning" />
              )}
              <span className="truncate">
                {wb.probeStatus === 'paused'
                  ? t('aiSkills.probe-paused-summary', {
                      completed: wb.probeProgress.completed,
                      total: wb.probeProgress.total,
                      discovered: wb.probeProgress.discovered,
                    })
                  : t('aiSkills.probing-progress-detailed', {
                      completed: wb.probeProgress.completed,
                      total: wb.probeProgress.total,
                      skipped: wb.probeProgress.skipped,
                      discovered: wb.probeProgress.discovered,
                      repo: wb.probeProgress.repoFullName,
                    })}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {wb.probeStatus === 'running' ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-caption"
                  onClick={wb.pauseProbe}
                  data-testid="probe-pause-btn"
                >
                  <Pause className="size-3" />
                  <span>{t('aiSkills.probe-pause')}</span>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="h-6 px-2 text-caption"
                  disabled={wb.probingRemote}
                  onClick={() => void wb.resumeProbe()}
                  data-testid="probe-resume-btn"
                >
                  <Play className="size-3" />
                  <span>{t('aiSkills.probe-resume')}</span>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-caption text-destructive hover:text-destructive"
                onClick={wb.stopProbe}
                data-testid="probe-stop-btn"
              >
                <SquareStop className="size-3" />
                <span>{t('aiSkills.probe-stop')}</span>
              </Button>
            </div>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
            <div
              className={`h-full rounded-full transition-all duration-200 ${
                wb.probeStatus === 'paused' ? 'bg-warning' : 'bg-accent-solid'
              }`}
              style={{ width: `${probePercent}%` }}
            />
          </div>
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

      {/* Search, Intent Rerank, Description Mode, Status Filters & Collapsible Tag Filter Toggle */}
      <div className="flex flex-col gap-3 rounded-md border border-subtle bg-paper p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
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

          {/* Description Display Mode Segmented Toggle */}
          <div
            className="inline-flex items-center rounded-md border border-subtle bg-sunken/40 p-0.5"
            role="group"
            aria-label={t('aiSkills.desc-mode-label')}
            data-testid="ai-skills-desc-mode-toggle"
          >
            <Languages className="mx-1.5 size-3 text-tertiary" aria-hidden="true" />
            {(['original', 'translated', 'ai'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={descMode === mode}
                onClick={() => handleDescModeChange(mode)}
                data-testid={`desc-mode-${mode}`}
                className={`rounded px-2 py-0.5 text-caption transition-colors ${
                  descMode === mode
                    ? 'bg-paper font-medium text-foreground shadow-xs'
                    : 'text-tertiary hover:text-foreground'
                }`}
              >
                {t(`aiSkills.desc-mode-${mode}`)}
              </button>
            ))}
          </div>

          {/* Select All Filtered (Desktop Local Skills) */}
          {wb.isDesktop && selectableDisplayedSkills.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant={allDisplayedSelected ? 'secondary' : 'outline'}
              onClick={toggleSelectAllDisplayed}
              className="h-7 gap-1 px-2.5 text-caption"
              data-testid="ai-skills-select-all-btn"
            >
              {allDisplayedSelected ? (
                <CheckSquare className="size-3" />
              ) : (
                <Square className="size-3" />
              )}
              <span>
                {allDisplayedSelected
                  ? t('aiSkills.clear-selection')
                  : t('aiSkills.select-all-filtered')}
              </span>
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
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
                <span className="opacity-75 tabular-nums">{scopedStatusCounts[status]}</span>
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

      {/* Batch Action Bar for Selected Local Skills */}
      {wb.isDesktop && selectedBatchSkills.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent-solid/40 bg-accent-solid/10 px-3 py-2 text-caption"
          data-testid="ai-skills-batch-bar"
        >
          <div className="flex items-center gap-2 font-medium text-foreground">
            <span>{t('aiSkills.batch-selected-count', { count: selectedBatchSkills.length })}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={wb.batchOperating || updatableBatchSkills.length === 0}
              onClick={() => void wb.batchUpdateLocalSkills(updatableBatchSkills)}
              data-testid="batch-update-btn"
            >
              {wb.batchOperating ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              <span>
                {updatableBatchSkills.length > 0
                  ? t('aiSkills.batch-update-count', { count: updatableBatchSkills.length })
                  : t('aiSkills.batch-update')}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={wb.batchOperating}
              onClick={() => void wb.batchSetLocalSkillsEnabled(selectedBatchSkills, true)}
              data-testid="batch-enable-btn"
            >
              <Power className="size-3.5 text-success" />
              <span>{t('aiSkills.batch-enable')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={wb.batchOperating}
              onClick={() => void wb.batchSetLocalSkillsEnabled(selectedBatchSkills, false)}
              data-testid="batch-disable-btn"
            >
              <PowerOff className="size-3.5 text-warning" />
              <span>{t('aiSkills.batch-disable')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="border-destructive/40 text-destructive hover:bg-destructive-tint/40"
              disabled={wb.batchOperating}
              onClick={() => void handleBatchDelete()}
              data-testid="batch-delete-btn"
            >
              <Trash2 className="size-3.5" />
              <span>{t('aiSkills.batch-delete')}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={clearBatchSelection}
              data-testid="batch-clear-btn"
            >
              <X className="size-3.5" />
              <span>{t('aiSkills.clear-selection')}</span>
            </Button>
          </div>
        </div>
      )}

      {/* Skills Grid */}
      {displayedSkills.length === 0 ? (
        wb.unifiedSkills.length === 0 ? (
          <div
            className="ui-empty-state app-empty-state border border-subtle bg-paper py-12"
            data-testid="ai-skills-cold-empty"
          >
            <Sparkles className="size-9 stroke-[1.5] text-tertiary" aria-hidden="true" />
            <div className="app-empty-copy">
              <h2 className="app-empty-title">{t('aiSkills.empty-title')}</h2>
              <p className="app-empty-description">{t('aiSkills.empty-description')}</p>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              {wb.isDesktop && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void wb.scanLocal({ showToast: true })}
                >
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
        ) : activeScenario && activeScenario.skillIds.length === 0 ? (
          <div
            className="ui-empty-state app-empty-state border border-subtle bg-paper py-12"
            data-testid="ai-skills-empty-scenario"
          >
            <Layers className="size-9 stroke-[1.5] text-tertiary" aria-hidden="true" />
            <div className="app-empty-copy">
              <h2 className="app-empty-title">
                {t('aiSkills.empty-scenario-title', { name: activeScenario.name })}
              </h2>
              <p className="app-empty-description">{t('aiSkills.empty-scenario-description')}</p>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="primary"
                onClick={() => setEditingScenario(activeScenario)}
                data-testid="empty-scenario-edit-btn"
              >
                <Pencil className="size-3.5" />
                <span>{t('aiSkills.edit-scenario-add-skills')}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => sc.setActiveScenarioId(null)}
                data-testid="empty-scenario-all-btn"
              >
                <span>{t('aiSkills.all-scenarios')}</span>
              </Button>
            </div>
          </div>
        ) : (
          <div
            className="ui-empty-state app-empty-state border border-subtle bg-paper py-12"
            data-testid="ai-skills-filtered-empty"
          >
            <Filter className="size-9 stroke-[1.5] text-tertiary" aria-hidden="true" />
            <div className="app-empty-copy">
              <h2 className="app-empty-title">{t('aiSkills.filtered-empty-title')}</h2>
              <p className="app-empty-description">{t('aiSkills.filtered-empty-description')}</p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {activeScenario && (
                <Badge variant="secondary" className="text-caption">
                  {t('aiSkills.filter-chip-scenario', { name: activeScenario.name })}
                </Badge>
              )}
              {wb.statusFilter !== 'all' && (
                <Badge variant="secondary" className="text-caption">
                  {t('aiSkills.filter-chip-status', {
                    status: t(`aiSkills.status-${wb.statusFilter}`),
                  })}
                </Badge>
              )}
              {wb.tagFilter && (
                <Badge variant="secondary" className="text-caption">
                  {t('aiSkills.filter-chip-tag', { tag: wb.tagFilter })}
                </Badge>
              )}
              {wb.searchQuery.trim() && (
                <Badge variant="secondary" className="text-caption">
                  {t('aiSkills.filter-chip-query', { query: wb.searchQuery.trim() })}
                </Badge>
              )}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="primary"
                onClick={handleResetAllFilters}
                data-testid="reset-all-filters-btn"
              >
                <RotateCcw className="size-3.5" />
                <span>{t('aiSkills.reset-all-filters')}</span>
              </Button>
              {activeScenario && wb.statusFilter !== 'all' && scopedStatusCounts.all > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => wb.setStatusFilter('all')}
                  data-testid="view-all-in-scenario-btn"
                >
                  <span>
                    {t('aiSkills.view-all-in-scenario', { count: scopedStatusCounts.all })}
                  </span>
                </Button>
              )}
            </div>
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {displayedSkills.map((skill) => (
            <SkillCard
              key={skill.id}
              skill={skill}
              isDesktop={wb.isDesktop}
              isSelectedForPreview={wb.selectedSkill?.id === skill.id}
              isBatchSelected={selectedBatchIds.has(skill.id)}
              isAnalyzing={wb.analyzingSkillIds.has(skill.id)}
              descMode={descMode}
              onSelectPreview={wb.selectSkill}
              onToggleBatchSelect={toggleBatchSelect}
              onAnalyzeSingle={(s) => void wb.analyzeSingleSkill(s)}
              statusBadgeVariant={statusBadgeVariant}
              statusBadgeClassName={statusBadgeClassName}
            />
          ))}
        </div>
      )}

      <SkillScenarioEditDialog
        mode={creatingScenarioOpen ? 'create' : 'edit'}
        open={creatingScenarioOpen || Boolean(editingScenario)}
        scenario={creatingScenarioOpen ? null : editingScenario}
        initialSkillIds={creatingScenarioOpen ? createScenarioPrefillIds : undefined}
        allSkills={wb.unifiedSkills}
        onClose={() => {
          setCreatingScenarioOpen(false);
          setEditingScenario(null);
        }}
        onCreate={(payload) =>
          sc.createCustomScenario(payload.name, payload.skillIds, payload.description)
        }
        onSave={(scenarioId, patch) => sc.updateScenario(scenarioId, patch)}
        onDelete={(scenarioId) => sc.deleteScenario(scenarioId)}
      />

      {wb.isDesktop && (
        <SkillBackupsDrawer
          open={backupsDrawerOpen}
          onClose={() => setBackupsDrawerOpen(false)}
          backups={wb.allBackups ?? []}
          loading={Boolean(wb.loadingBackups)}
          rollingBackId={wb.rollingBackBackupId ?? null}
          language={wb.language}
          onRefresh={() => void wb.loadAllBackups?.()}
          onRestore={(backup) => void wb.restoreBackupById?.(backup.id)}
        />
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
        togglingAgentKey={wb.togglingAgentKey}
        onAnalyze={(skill, content) => void wb.analyzeSingleSkill(skill, content)}
        onInstallOrSync={(skill, rootId) => void wb.installOrSyncSkill(skill, rootId)}
        onRollback={(skill, backupId) => void wb.rollbackSkill(skill, backupId)}
        onOpenDir={(dirPath) => void wb.openSkillDir(dirPath)}
        onQuickStar={(repo) => void wb.quickStarSourceRepo(repo)}
        onLoadRemoteFile={wb.loadRemotePreviewFile}
        onToggleAgentInjection={(skill, agentId, enabled) =>
          void wb.setAgentInjection(skill, agentId, enabled)
        }
        onUndoDelete={wb.undoDeleteSnapshots}
        onSkillMutated={() => {
          void wb.scanLocal();
          void wb.loadAllBackups?.();
        }}
      />
    </div>
  );
};
