import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { isAbortError } from '../../../utils/abortUtils';
import type { AIConfig } from '../../../types';
import type { UnifiedSkillItem } from '../../../types/aiSkills';
import type { ElectronSkillMutationTarget } from '../../../types/electron-desktop-extensions';

export function isSkillWritableLocal(skill: UnifiedSkillItem | undefined): boolean {
  if (!skill?.local) return false;
  if (skill.localInstances && skill.localInstances.length > 0) {
    return skill.localInstances.some((inst) => !inst.isReadOnly);
  }
  return !skill.local.isReadOnly;
}

export function countScenarioWritableLocalSkills(
  scenario: Pick<SkillScenario, 'skillIds'>,
  skillById: Map<string, UnifiedSkillItem>,
): number {
  let count = 0;
  for (const skillId of scenario.skillIds) {
    if (isSkillWritableLocal(skillById.get(skillId))) {
      count += 1;
    }
  }
  return count;
}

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
  const scenariosRef = useRef(scenarios);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [classifyingScenarios, setClassifyingScenarios] = useState(false);
  const [togglingScenarioId, setTogglingScenarioId] = useState<string | null>(null);
  const classifyAbortRef = useRef<AbortController | null>(null);
  const classifySeqRef = useRef(0);

  const [aiRerankIds, setAiRerankIds] = useState<string[] | null>(null);
  const [aiRerankQuery, setAiRerankQuery] = useState<string>('');
  const [rerankingIntent, setRerankingIntent] = useState(false);
  const rerankAbortRef = useRef<AbortController | null>(null);
  const rerankSeqRef = useRef(0);

  const skillById = useMemo(() => new Map(unifiedSkills.map((s) => [s.id, s])), [unifiedSkills]);

  const normalizedTags = useMemo(() => normalizeSkillTags(unifiedSkills), [unifiedSkills]);

  const contextBudget = useMemo(() => computeContextBudget(unifiedSkills), [unifiedSkills]);

  const persistScenarios = useCallback(
    (nextOrUpdater: SkillScenario[] | ((prev: SkillScenario[]) => SkillScenario[])) => {
      const prev = scenariosRef.current;
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
      scenariosRef.current = next;
      setScenarios(next);
      saveSkillScenarios(next);
    },
    [],
  );

  useEffect(
    () => () => {
      classifyAbortRef.current?.abort();
      classifyAbortRef.current = null;
      rerankAbortRef.current?.abort();
      rerankAbortRef.current = null;
    },
    [],
  );

  // Remap scenario references that pointed at pre-dedup duplicate local/remote ids.
  useEffect(() => {
    if (unifiedSkills.length === 0) return;
    const latest = loadSkillScenarios();
    if (latest.length === 0) return;
    const unifiedIds = new Set(unifiedSkills.map((skill) => skill.id));
    const mergedIdBySourceId = new Map<string, string>();
    for (const skill of unifiedSkills) {
      for (const instance of skill.localInstances ?? []) {
        mergedIdBySourceId.set(instance.id, skill.id);
      }
      if (skill.local) mergedIdBySourceId.set(skill.local.id, skill.id);
      for (const remote of skill.remoteSources ?? []) {
        mergedIdBySourceId.set(remote.id, skill.id);
      }
      if (skill.remote) mergedIdBySourceId.set(skill.remote.id, skill.id);
    }
    let changed = false;
    const remapped = latest.map((scenario) => {
      let scenarioChanged = false;
      const nextIds = scenario.skillIds.map((id) => {
        if (unifiedIds.has(id)) return id;
        const mergedId = mergedIdBySourceId.get(id);
        if (!mergedId || mergedId === id) return id;
        scenarioChanged = true;
        return mergedId;
      });
      if (!scenarioChanged) return scenario;
      changed = true;
      return { ...scenario, skillIds: Array.from(new Set(nextIds)) };
    });
    if (changed) {
      persistScenarios(remapped);
    }
  }, [persistScenarios, unifiedSkills]);

  // Sync scenario enabled visual state with actual local skill states
  useEffect(() => {
    const current = scenariosRef.current;
    if (current.length === 0 || skillById.size === 0) return;
    const updated = current.map((sc) => {
      const localMembers = sc.skillIds
        .map((id) => skillById.get(id))
        .filter((s): s is UnifiedSkillItem => Boolean(s?.local));
      if (localMembers.length === 0) return sc;
      const anyEnabled = localMembers.some((s) => s.local?.enabled !== false);
      return anyEnabled === sc.enabled ? sc : { ...sc, enabled: anyEnabled };
    });
    if (updated.some((sc, index) => sc !== current[index])) {
      persistScenarios(updated);
    }
  }, [persistScenarios, scenarios, skillById]);

  const autoClassifyScenarios = useCallback(async () => {
    if (unifiedSkills.length === 0) return;
    classifyAbortRef.current?.abort();
    const controller = new AbortController();
    classifyAbortRef.current = controller;
    const seq = ++classifySeqRef.current;
    const isCurrent = () =>
      !controller.signal.aborted &&
      classifyAbortRef.current === controller &&
      seq === classifySeqRef.current;
    setClassifyingScenarios(true);
    try {
      let generated: SkillScenario[];
      if (activeAiConfig) {
        generated = await classifySkillsToScenariosWithAi({
          skills: unifiedSkills,
          aiConfig: activeAiConfig,
          language,
          signal: controller.signal,
        });
      } else {
        generated = buildDefaultHeuristicScenarios(unifiedSkills, undefined, language);
      }
      if (!isCurrent()) return;
      const customScenarios = scenariosRef.current.filter((s) => s.isCustom);
      persistScenarios([...generated, ...customScenarios]);
      toast(t('aiSkills.scenario-classify-success', { count: generated.length }), 'success');
    } catch (error) {
      if (isAbortError(error, controller.signal) || !isCurrent()) return;
      console.error('Failed to classify skill scenarios:', error);
      const fallback = buildDefaultHeuristicScenarios(unifiedSkills, undefined, language);
      const customScenarios = scenariosRef.current.filter((s) => s.isCustom);
      persistScenarios([...fallback, ...customScenarios]);
      toast(t('aiSkills.scenario-classify-fallback'), 'info');
    } finally {
      if (isCurrent()) {
        classifyAbortRef.current = null;
        setClassifyingScenarios(false);
      }
    }
  }, [activeAiConfig, language, persistScenarios, t, toast, unifiedSkills]);

  const createCustomScenario = useCallback(
    (name: string, skillIds: string[] = [], description?: string) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      const cleanDescription = description?.trim() || undefined;
      const now = new Date().toISOString();
      const uniqueSkillIds = Array.from(new Set(skillIds));
      const localMembers = uniqueSkillIds
        .map((id) => skillById.get(id))
        .filter((skill): skill is UnifiedSkillItem => isSkillWritableLocal(skill));
      const enabled =
        localMembers.length === 0
          ? false
          : localMembers.some((skill) => skill.local?.enabled !== false);
      const created: SkillScenario = {
        id: `scenario-custom-${Date.now()}`,
        name: cleanName,
        description: cleanDescription,
        skillIds: uniqueSkillIds,
        enabled,
        isCustom: true,
        createdAt: now,
        updatedAt: now,
      };
      persistScenarios((prev) => [...prev, created]);
      toast(t('aiSkills.scenario-created', { name: cleanName }), 'success');
    },
    [persistScenarios, skillById, t, toast],
  );

  const renameScenario = useCallback(
    (scenarioId: string, nextName: string) => {
      const cleanName = nextName.trim();
      if (!cleanName) return;
      const now = new Date().toISOString();
      persistScenarios((prev) =>
        prev.map((sc) => (sc.id === scenarioId ? { ...sc, name: cleanName, updatedAt: now } : sc)),
      );
    },
    [persistScenarios],
  );

  const updateScenarioSkills = useCallback(
    (scenarioId: string, skillIds: string[]) => {
      const now = new Date().toISOString();
      const uniqueSkillIds = Array.from(new Set(skillIds));
      persistScenarios((prev) =>
        prev.map((sc) => {
          if (sc.id !== scenarioId) return sc;
          const localMembers = uniqueSkillIds
            .map((id) => skillById.get(id))
            .filter((skill): skill is UnifiedSkillItem => Boolean(skill?.local));
          const enabled =
            localMembers.length === 0
              ? sc.enabled
              : localMembers.some((skill) => skill.local?.enabled !== false);
          return { ...sc, skillIds: uniqueSkillIds, enabled, updatedAt: now };
        }),
      );
    },
    [persistScenarios, skillById],
  );

  const updateScenario = useCallback(
    (scenarioId: string, updates: { name: string; description?: string; skillIds: string[] }) => {
      const cleanName = updates.name.trim();
      if (!cleanName) return;
      const cleanDescription = updates.description?.trim() || undefined;
      const uniqueSkillIds = Array.from(new Set(updates.skillIds));
      const now = new Date().toISOString();
      persistScenarios((prev) =>
        prev.map((sc) => {
          if (sc.id !== scenarioId) return sc;
          const localMembers = uniqueSkillIds
            .map((id) => skillById.get(id))
            .filter((skill): skill is UnifiedSkillItem => Boolean(skill?.local));
          const enabled =
            localMembers.length === 0
              ? sc.enabled
              : localMembers.some((skill) => skill.local?.enabled !== false);
          return {
            ...sc,
            name: cleanName,
            description: cleanDescription,
            skillIds: uniqueSkillIds,
            enabled,
            updatedAt: now,
          };
        }),
      );
      toast(t('aiSkills.scenario-updated', { name: cleanName }), 'success');
    },
    [persistScenarios, skillById, t, toast],
  );

  const reloadScenarios = useCallback(() => {
    const loaded = loadSkillScenarios();
    scenariosRef.current = loaded;
    setScenarios(loaded);
  }, []);

  const deleteScenario = useCallback(
    (scenarioId: string) => {
      persistScenarios((prev) => prev.filter((sc) => sc.id !== scenarioId));
      if (activeScenarioId === scenarioId) {
        setActiveScenarioId(null);
      }
    },
    [activeScenarioId, persistScenarios],
  );

  const getScenarioWritableLocalCount = useCallback(
    (scenario: Pick<SkillScenario, 'skillIds'>) =>
      countScenarioWritableLocalSkills(scenario, skillById),
    [skillById],
  );

  const toggleScenarioEnabled = useCallback(
    async (scenario: SkillScenario, nextEnabled: boolean) => {
      if (!isDesktop || !window.electronAPI?.skills?.setSkillEnabled) {
        toast(t('aiSkills.scenario-toggle-desktop-only'), 'info');
        return;
      }

      const localTargets: ElectronSkillMutationTarget[] = [];
      let totalWritableInstances = 0;
      for (const skillId of scenario.skillIds) {
        const skill = skillById.get(skillId);
        if (!skill?.local) continue;
        const instances =
          skill.localInstances && skill.localInstances.length > 0
            ? skill.localInstances
            : [
                {
                  id: skill.local.id,
                  rootId: skill.local.rootId,
                  rootLabel: skill.local.rootLabel,
                  rootDir: skill.local.rootDir,
                  dirPath: skill.local.dirPath,
                  entryFilePath: skill.local.entryFilePath,
                  entryFileName: skill.local.entryFileName,
                  enabled: skill.local.enabled !== false,
                  isManaged: skill.local.isManaged,
                  isReadOnly: skill.local.isReadOnly,
                  isSymlink: skill.local.isSymlink,
                  canonicalPath: skill.local.canonicalPath,
                  disabledId: skill.local.disabledId,
                  disabledAt: skill.local.disabledAt,
                  originalDir: skill.local.originalDir,
                  contentHash: skill.local.contentHash,
                  updatedAt: skill.local.updatedAt,
                },
              ];
        for (const instance of instances) {
          if (instance.isReadOnly) continue;
          totalWritableInstances += 1;
          const currentlyEnabled = instance.enabled !== false;
          if (currentlyEnabled === nextEnabled) continue;
          localTargets.push({
            dirPath: instance.dirPath,
            filePath: instance.entryFilePath,
            fileName: instance.entryFileName,
            scope: instance.rootId,
            relativePath: instance.entryFileName,
            name: skill.name,
            disabledId: instance.disabledId,
          });
        }
      }

      if (totalWritableInstances === 0) {
        toast(t('aiSkills.scenario-toggle-no-writable'), 'info');
        return;
      }

      if (localTargets.length > 0) {
        setTogglingScenarioId(scenario.id);
        try {
          const res = await window.electronAPI.skills.setSkillEnabled(localTargets, nextEnabled);
          if (!res.ok) {
            toast(res.error || t('aiSkills.scenario-toggle-failed'), 'error');
            return;
          }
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
      }

      persistScenarios((prev) =>
        prev.map((sc) =>
          sc.id === scenario.id
            ? { ...sc, enabled: nextEnabled, updatedAt: new Date().toISOString() }
            : sc,
        ),
      );
    },
    [isDesktop, onLocalChanged, persistScenarios, skillById, t, toast],
  );

  const runAiIntentRerank = useCallback(
    async (query: string, candidates: UnifiedSkillItem[]) => {
      const clean = query.trim();
      if (!clean) return;
      if (!activeAiConfig) {
        toast(t('aiSkills.ai-config-required'), 'error');
        return;
      }
      rerankAbortRef.current?.abort();
      const controller = new AbortController();
      rerankAbortRef.current = controller;
      const seq = ++rerankSeqRef.current;
      const isCurrent = () =>
        !controller.signal.aborted &&
        rerankAbortRef.current === controller &&
        seq === rerankSeqRef.current;
      setRerankingIntent(true);
      try {
        const pool = candidates.length > 0 ? candidates : unifiedSkills;
        const rankedIds = await rerankSkillsByIntentWithAi({
          skills: pool,
          query: clean,
          aiConfig: activeAiConfig,
          signal: controller.signal,
        });
        if (!isCurrent()) return;
        setAiRerankIds(rankedIds);
        setAiRerankQuery(clean);
        toast(t('aiSkills.intent-rerank-success', { count: rankedIds.length }), 'success');
      } catch (error) {
        if (isAbortError(error, controller.signal) || !isCurrent()) return;
        console.error('Failed to rerank skills by intent:', error);
        toast(t('aiSkills.intent-rerank-failed'), 'error');
      } finally {
        if (isCurrent()) {
          rerankAbortRef.current = null;
          setRerankingIntent(false);
        }
      }
    },
    [activeAiConfig, t, toast, unifiedSkills],
  );

  const clearAiRerank = useCallback(() => {
    rerankAbortRef.current?.abort();
    rerankAbortRef.current = null;
    rerankSeqRef.current += 1;
    setRerankingIntent(false);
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
    aiRerankQuery,
    aiRerankActive: Boolean(aiRerankIds && aiRerankQuery),
    autoClassifyScenarios,
    createCustomScenario,
    renameScenario,
    updateScenarioSkills,
    updateScenario,
    reloadScenarios,
    deleteScenario,
    getScenarioWritableLocalCount,
    toggleScenarioEnabled,
    runAiIntentRerank,
    clearAiRerank,
    applyScenarioAndIntentFilter,
  };
}
