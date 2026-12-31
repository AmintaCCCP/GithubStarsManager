import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildDefaultHeuristicScenarios,
  computeContextBudget,
  normalizeSkillTags,
  searchSkillsByIntent,
  type SkillScenario,
} from '../application/skillScenarios';
import { loadSkillScenarios, saveSkillScenarios } from '../../../services/skillScenariosStorage';
import {
  classifySkillsToScenariosWithAi,
  rerankSkillsByIntentWithAi,
} from '../../../services/skillsService';
import { useDialog } from '../../../hooks/useDialog';
import { useT } from '../../../i18n/useT';
import type { AIConfig } from '../../../types';
import type { UnifiedSkillItem } from '../../../types/aiSkills';
import type { ElectronSkillMutationTarget } from '../../../types/electron-desktop-extensions';

interface UseSkillScenariosParams {
  unifiedSkills: UnifiedSkillItem[];
  isDesktop: boolean;
  activeAiConfig: AIConfig | null;
  language: string;
  onLocalChanged: () => Promise<void>;
}

export function useSkillScenarios({
  unifiedSkills,
  isDesktop,
  activeAiConfig,
  language,
  onLocalChanged,
}: UseSkillScenariosParams) {
  const t = useT('app');
  const { toast } = useDialog();

  const [scenarios, setScenarios] = useState<SkillScenario[]>(() => loadSkillScenarios());
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [classifyingScenarios, setClassifyingScenarios] = useState(false);
  const [togglingScenarioId, setTogglingScenarioId] = useState<string | null>(null);

  const [aiRerankIds, setAiRerankIds] = useState<string[] | null>(null);
  const [aiRerankQuery, setAiRerankQuery] = useState<string>('');
  const [rerankingIntent, setRerankingIntent] = useState(false);

  const skillById = useMemo(() => new Map(unifiedSkills.map((s) => [s.id, s])), [unifiedSkills]);

  const normalizedTags = useMemo(() => normalizeSkillTags(unifiedSkills), [unifiedSkills]);

  const contextBudget = useMemo(() => computeContextBudget(unifiedSkills), [unifiedSkills]);

  const persistScenarios = useCallback((next: SkillScenario[]) => {
    setScenarios(next);
    saveSkillScenarios(next);
  }, []);

  // Sync scenario enabled visual state with actual local skill states
  useEffect(() => {
    if (scenarios.length === 0 || unifiedSkills.length === 0) return;
    setScenarios((prev) => {
      let changed = false;
      const updated = prev.map((sc) => {
        const localMembers = sc.skillIds
          .map((id) => skillById.get(id))
          .filter((s): s is UnifiedSkillItem => Boolean(s?.local));
        if (localMembers.length === 0) return sc;
        const anyEnabled = localMembers.some((s) => s.local?.enabled !== false);
        if (anyEnabled !== sc.enabled) {
          changed = true;
          return { ...sc, enabled: anyEnabled };
        }
        return sc;
      });
      if (changed) {
        saveSkillScenarios(updated);
        return updated;
      }
      return prev;
    });
  }, [skillById, scenarios.length, unifiedSkills.length]);

  const autoClassifyScenarios = useCallback(async () => {
    if (unifiedSkills.length === 0) return;
    setClassifyingScenarios(true);
    try {
      let generated: SkillScenario[];
      if (activeAiConfig) {
        generated = await classifySkillsToScenariosWithAi({
          skills: unifiedSkills,
          aiConfig: activeAiConfig,
          language,
        });
      } else {
        generated = buildDefaultHeuristicScenarios(unifiedSkills, undefined, language);
      }
      const customScenarios = scenarios.filter((s) => s.isCustom);
      persistScenarios([...generated, ...customScenarios]);
      toast(t('aiSkills.scenario-classify-success', { count: generated.length }), 'success');
    } catch (error) {
      console.error('Failed to classify skill scenarios:', error);
      const fallback = buildDefaultHeuristicScenarios(unifiedSkills, undefined, language);
      const customScenarios = scenarios.filter((s) => s.isCustom);
      persistScenarios([...fallback, ...customScenarios]);
      toast(t('aiSkills.scenario-classify-fallback'), 'info');
    } finally {
      setClassifyingScenarios(false);
    }
  }, [activeAiConfig, language, persistScenarios, scenarios, t, toast, unifiedSkills]);

  const createCustomScenario = useCallback(
    (name: string, skillIds: string[] = []) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      const now = new Date().toISOString();
      const created: SkillScenario = {
        id: `scenario-custom-${Date.now()}`,
        name: cleanName,
        skillIds: Array.from(new Set(skillIds)),
        enabled: true,
        isCustom: true,
        createdAt: now,
        updatedAt: now,
      };
      persistScenarios([...scenarios, created]);
      toast(t('aiSkills.scenario-created', { name: cleanName }), 'success');
    },
    [persistScenarios, scenarios, t, toast],
  );

  const renameScenario = useCallback(
    (scenarioId: string, nextName: string) => {
      const cleanName = nextName.trim();
      if (!cleanName) return;
      const now = new Date().toISOString();
      persistScenarios(
        scenarios.map((sc) =>
          sc.id === scenarioId ? { ...sc, name: cleanName, updatedAt: now } : sc,
        ),
      );
    },
    [persistScenarios, scenarios],
  );

  const updateScenarioSkills = useCallback(
    (scenarioId: string, skillIds: string[]) => {
      const now = new Date().toISOString();
      persistScenarios(
        scenarios.map((sc) =>
          sc.id === scenarioId
            ? { ...sc, skillIds: Array.from(new Set(skillIds)), updatedAt: now }
            : sc,
        ),
      );
    },
    [persistScenarios, scenarios],
  );

  const deleteScenario = useCallback(
    (scenarioId: string) => {
      persistScenarios(scenarios.filter((sc) => sc.id !== scenarioId));
      if (activeScenarioId === scenarioId) {
        setActiveScenarioId(null);
      }
    },
    [activeScenarioId, persistScenarios, scenarios],
  );

  const toggleScenarioEnabled = useCallback(
    async (scenario: SkillScenario, nextEnabled: boolean) => {
      const localTargets: ElectronSkillMutationTarget[] = [];
      for (const skillId of scenario.skillIds) {
        const skill = skillById.get(skillId);
        if (!skill?.local || skill.local.isReadOnly) continue;
        const currentlyEnabled = skill.local.enabled !== false;
        if (currentlyEnabled === nextEnabled) continue;
        localTargets.push({
          dirPath: skill.local.dirPath,
          filePath: skill.local.entryFilePath,
          fileName: skill.local.entryFileName,
          scope: skill.local.rootId,
          relativePath: skill.local.files[0],
          name: skill.name,
          disabledId: skill.local.disabledId,
        });
      }

      if (isDesktop && window.electronAPI?.skills?.setSkillEnabled && localTargets.length > 0) {
        setTogglingScenarioId(scenario.id);
        let succeeded = false;
        try {
          const res = await window.electronAPI.skills.setSkillEnabled(localTargets, nextEnabled);
          if (!res.ok) {
            toast(res.error || t('aiSkills.scenario-toggle-failed'), 'error');
            return;
          }
          succeeded = true;
          toast(
            nextEnabled
              ? t('aiSkills.scenario-enabled-toast', {
                  name: scenario.name,
                  count: localTargets.length,
                })
              : t('aiSkills.scenario-disabled-toast', {
                  name: scenario.name,
                  count: localTargets.length,
                }),
            'success',
          );
        } catch (error) {
          console.error('Failed to toggle scenario skills:', error);
          toast(t('aiSkills.scenario-toggle-failed'), 'error');
          return;
        } finally {
          await onLocalChanged().catch(() => {});
          setTogglingScenarioId(null);
        }
        if (!succeeded) return;
      }

      persistScenarios(
        scenarios.map((sc) =>
          sc.id === scenario.id
            ? { ...sc, enabled: nextEnabled, updatedAt: new Date().toISOString() }
            : sc,
        ),
      );
    },
    [isDesktop, onLocalChanged, persistScenarios, scenarios, skillById, t, toast],
  );

  const runAiIntentRerank = useCallback(
    async (query: string, candidates: UnifiedSkillItem[]) => {
      const clean = query.trim();
      if (!clean) return;
      if (!activeAiConfig) {
        toast(t('aiSkills.ai-config-required'), 'error');
        return;
      }
      setRerankingIntent(true);
      try {
        const pool = candidates.length > 0 ? candidates : unifiedSkills;
        const rankedIds = await rerankSkillsByIntentWithAi({
          skills: pool,
          query: clean,
          aiConfig: activeAiConfig,
        });
        setAiRerankIds(rankedIds);
        setAiRerankQuery(clean);
        toast(t('aiSkills.intent-rerank-success', { count: rankedIds.length }), 'success');
      } catch (error) {
        console.error('Failed to rerank skills by intent:', error);
        toast(t('aiSkills.intent-rerank-failed'), 'error');
      } finally {
        setRerankingIntent(false);
      }
    },
    [activeAiConfig, t, toast, unifiedSkills],
  );

  const clearAiRerank = useCallback(() => {
    setAiRerankIds(null);
    setAiRerankQuery('');
  }, []);

  const applyScenarioAndIntentFilter = useCallback(
    (baseItems: UnifiedSkillItem[], query: string): UnifiedSkillItem[] => {
      let items = baseItems;
      if (activeScenarioId) {
        const sc = scenarios.find((s) => s.id === activeScenarioId);
        if (sc) {
          const idSet = new Set(sc.skillIds);
          items = items.filter((item) => idSet.has(item.id));
        }
      }
      const cleanQuery = query.trim();
      if (!cleanQuery) return items;

      if (aiRerankIds && aiRerankQuery === cleanQuery) {
        const rankMap = new Map(aiRerankIds.map((id, idx) => [id, idx]));
        const matched = items.filter((item) => rankMap.has(item.id));
        if (matched.length > 0) {
          return [...matched].sort(
            (a, b) => (rankMap.get(a.id) ?? 999) - (rankMap.get(b.id) ?? 999),
          );
        }
      }

      return searchSkillsByIntent(items, cleanQuery);
    },
    [activeScenarioId, aiRerankIds, aiRerankQuery, scenarios],
  );

  return {
    scenarios,
    activeScenarioId,
    setActiveScenarioId,
    classifyingScenarios,
    togglingScenarioId,
    normalizedTags,
    contextBudget,
    skillById,
    rerankingIntent,
    aiRerankActive: Boolean(aiRerankIds && aiRerankQuery),
    autoClassifyScenarios,
    createCustomScenario,
    renameScenario,
    updateScenarioSkills,
    deleteScenario,
    toggleScenarioEnabled,
    runAiIntentRerank,
    clearAiRerank,
    applyScenarioAndIntentFilter,
  };
}
