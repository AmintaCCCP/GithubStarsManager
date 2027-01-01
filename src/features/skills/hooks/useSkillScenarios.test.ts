import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillScenario } from '../application/skillScenarios';
import type { LocalSkillInstance, UnifiedSkillItem } from '../../../types/aiSkills';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  classifySkillsToScenariosWithAi: vi.fn(),
  rerankSkillsByIntentWithAi: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('../../../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

vi.mock('../../../services/skillsService', () => ({
  classifySkillsToScenariosWithAi: mocks.classifySkillsToScenariosWithAi,
  rerankSkillsByIntentWithAi: mocks.rerankSkillsByIntentWithAi,
}));

import { useSkillScenarios } from './useSkillScenarios';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeLocalSkill(id: string, enabled: boolean): UnifiedSkillItem {
  return {
    id,
    name: `Skill ${id}`,
    slug: `skill-${id}`,
    description: '',
    status: 'local_only',
    local: {
      id,
      name: `Skill ${id}`,
      slug: `skill-${id}`,
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: `/tmp/${id}`,
      entryFilePath: `/tmp/${id}/SKILL.md`,
      entryFileName: 'SKILL.md',
      contentHash: `hash-${id}`,
      content: '# Skill',
      isManaged: false,
      enabled,
      files: ['SKILL.md'],
      updatedAt: '2026-01-01T00:00:00Z',
    },
  };
}

function makeLocalInstance(
  id: string,
  enabled: boolean,
  overrides: Partial<LocalSkillInstance> = {},
): LocalSkillInstance {
  return {
    id,
    rootId: 'claude',
    rootLabel: 'Claude',
    rootDir: '/tmp',
    dirPath: `/tmp/${id}`,
    entryFilePath: `/tmp/${id}/SKILL.md`,
    entryFileName: 'SKILL.md',
    enabled,
    isManaged: false,
    isReadOnly: false,
    isSymlink: false,
    contentHash: `hash-${id}`,
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeScenario(id: string, skillIds: string[], enabled = true): SkillScenario {
  return {
    id,
    name: id,
    skillIds,
    enabled,
    isCustom: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

describe('useSkillScenarios', () => {
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    localStorage.clear();
    mocks.toast.mockClear();
    mocks.classifySkillsToScenariosWithAi.mockReset();
    mocks.rerankSkillsByIntentWithAi.mockReset();
    window.electronAPI = undefined;
  });

  afterEach(() => {
    window.electronAPI = originalElectronAPI;
  });

  it('discards a stale AI classification result after a newer classification starts', async () => {
    const first = createDeferred<SkillScenario[]>();
    const second = createDeferred<SkillScenario[]>();
    let firstSignal: AbortSignal | undefined;
    mocks.classifySkillsToScenariosWithAi
      .mockImplementationOnce((params: { signal?: AbortSignal }) => {
        firstSignal = params.signal;
        return first.promise;
      })
      .mockImplementationOnce(() => second.promise);

    const skills = [makeLocalSkill('s1', true)];
    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: skills,
        isDesktop: false,
        activeAiConfig: { id: 'ai-1' } as never,
        language: 'en',
        onLocalChanged: vi.fn().mockResolvedValue(undefined),
      }),
    );

    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    act(() => {
      firstRun = result.current.autoClassifyScenarios();
    });
    expect(result.current.classifyingScenarios).toBe(true);
    act(() => {
      secondRun = result.current.autoClassifyScenarios();
    });
    expect(firstSignal?.aborted).toBe(true);

    await act(async () => {
      second.resolve([makeScenario('new-scenario', ['s1'])]);
      await secondRun;
    });
    await act(async () => {
      first.resolve([makeScenario('old-scenario', ['s1'])]);
      await firstRun;
    });

    expect(result.current.scenarios.map((s) => s.id)).toEqual(['new-scenario']);
    expect(result.current.classifyingScenarios).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.scenario-classify-success', 'success');
  });

  it('clears stale AI rerank results and aborts in-flight requests', async () => {
    const deferred = createDeferred<string[]>();
    let capturedSignal: AbortSignal | undefined;
    mocks.rerankSkillsByIntentWithAi.mockImplementationOnce((params: { signal?: AbortSignal }) => {
      capturedSignal = params.signal;
      return deferred.promise;
    });

    const skills = [makeLocalSkill('s1', true), makeLocalSkill('s2', true)];
    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: skills,
        isDesktop: false,
        activeAiConfig: { id: 'ai-1' } as never,
        language: 'en',
        onLocalChanged: vi.fn().mockResolvedValue(undefined),
      }),
    );

    let run!: Promise<void>;
    act(() => {
      run = result.current.runAiIntentRerank('review', skills);
    });
    expect(result.current.rerankingIntent).toBe(true);

    act(() => {
      result.current.clearAiRerank();
    });
    expect(capturedSignal?.aborted).toBe(true);
    expect(result.current.rerankingIntent).toBe(false);
    expect(result.current.aiRerankActive).toBe(false);

    await act(async () => {
      deferred.resolve(['s1']);
      await run;
    });
    expect(result.current.aiRerankActive).toBe(false);
    expect(result.current.aiRerankQuery).toBe('');
  });

  it('derives scenario enabled state from local members on create and update', () => {
    const skills = [makeLocalSkill('enabled-skill', true), makeLocalSkill('disabled-skill', false)];
    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: skills,
        isDesktop: false,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged: vi.fn().mockResolvedValue(undefined),
      }),
    );

    act(() => {
      result.current.createCustomScenario('Mixed', ['enabled-skill', 'disabled-skill']);
    });
    expect(result.current.scenarios[0].enabled).toBe(true);

    act(() => {
      result.current.createCustomScenario('Only Disabled', ['disabled-skill']);
    });
    expect(result.current.scenarios[1].enabled).toBe(false);

    act(() => {
      result.current.updateScenarioSkills(result.current.scenarios[0].id, ['disabled-skill']);
    });
    expect(result.current.scenarios[0].enabled).toBe(false);
  });

  it('does not flip scenario enabled state when IPC setSkillEnabled fails', async () => {
    const setSkillEnabled = vi.fn().mockResolvedValue({ ok: false, error: 'disk error' });
    window.electronAPI = { skills: { setSkillEnabled } } as unknown as typeof window.electronAPI;
    const onLocalChanged = vi.fn().mockResolvedValue(undefined);

    const skills = [makeLocalSkill('s1', true)];
    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: skills,
        isDesktop: true,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged,
      }),
    );

    act(() => {
      result.current.createCustomScenario('My Scenario', ['s1']);
    });
    const scenario = result.current.scenarios[0];
    expect(scenario.enabled).toBe(true);

    await act(async () => {
      await result.current.toggleScenarioEnabled(scenario, false);
    });

    expect(setSkillEnabled).toHaveBeenCalledTimes(1);
    expect(result.current.scenarios[0].enabled).toBe(true);
    expect(result.current.togglingScenarioId).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith('disk error', 'error');
  });

  it('remaps stored scenario ids to merged unified skill ids after dedup', () => {
    localStorage.setItem(
      'gsm:ai-skills-scenarios:v1',
      JSON.stringify([makeScenario('merged-scenario', ['local-old-id'])]),
    );
    const skill: UnifiedSkillItem = {
      ...makeLocalSkill('local-old-id', true),
      id: 'remote-primary-id',
      localInstances: [makeLocalInstance('local-old-id', true)],
    };

    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: [skill],
        isDesktop: false,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged: vi.fn().mockResolvedValue(undefined),
      }),
    );

    expect(result.current.scenarios[0].skillIds).toEqual(['remote-primary-id']);
    const persisted = JSON.parse(
      localStorage.getItem('gsm:ai-skills-scenarios:v1') || '[]',
    ) as SkillScenario[];
    expect(persisted[0].skillIds).toEqual(['remote-primary-id']);
  });

  it('toggles every writable local instance of a merged skill', async () => {
    const setSkillEnabled = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI = { skills: { setSkillEnabled } } as unknown as typeof window.electronAPI;
    const onLocalChanged = vi.fn().mockResolvedValue(undefined);
    const skill: UnifiedSkillItem = {
      ...makeLocalSkill('claude-id', true),
      id: 'merged-id',
      localInstances: [
        makeLocalInstance('claude-id', true),
        makeLocalInstance('codex-id', true, { rootId: 'codex', isSymlink: true }),
        makeLocalInstance('readonly-id', true, { isReadOnly: true }),
      ],
    };

    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: [skill],
        isDesktop: true,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged,
      }),
    );
    act(() => {
      result.current.createCustomScenario('Merged', ['merged-id']);
    });

    await act(async () => {
      await result.current.toggleScenarioEnabled(result.current.scenarios[0], false);
    });

    expect(setSkillEnabled).toHaveBeenCalledWith(
      [
        expect.objectContaining({ dirPath: '/tmp/claude-id' }),
        expect.objectContaining({ dirPath: '/tmp/codex-id' }),
      ],
      false,
    );
    expect(onLocalChanged).toHaveBeenCalledTimes(1);
  });

  it('does not flip scenario enabled state when scenario has zero writable local skills', async () => {
    const setSkillEnabled = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI = { skills: { setSkillEnabled } } as unknown as typeof window.electronAPI;
    const onLocalChanged = vi.fn().mockResolvedValue(undefined);

    const remoteOnlySkill: UnifiedSkillItem = {
      id: 'remote-1',
      name: 'Remote Only',
      slug: 'remote-only',
      description: '',
      status: 'remote_only',
    };
    const readonlyLocalSkill: UnifiedSkillItem = {
      ...makeLocalSkill('ro-1', true),
      local: {
        ...makeLocalSkill('ro-1', true).local!,
        isReadOnly: true,
      },
    };

    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: [remoteOnlySkill, readonlyLocalSkill],
        isDesktop: true,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged,
      }),
    );

    act(() => {
      result.current.createCustomScenario('Filter Only', ['remote-1', 'ro-1']);
    });
    const scenario = result.current.scenarios[0];
    expect(result.current.getScenarioWritableLocalCount(scenario)).toBe(0);
    const initialEnabled = scenario.enabled;

    await act(async () => {
      await result.current.toggleScenarioEnabled(scenario, !initialEnabled);
    });

    expect(setSkillEnabled).not.toHaveBeenCalled();
    expect(onLocalChanged).not.toHaveBeenCalled();
    expect(result.current.scenarios[0].enabled).toBe(initialEnabled);
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.scenario-toggle-no-writable', 'info');
  });

  it('does not flip scenario enabled state when running outside desktop', async () => {
    const skills = [makeLocalSkill('s1', true)];
    const { result } = renderHook(() =>
      useSkillScenarios({
        unifiedSkills: skills,
        isDesktop: false,
        activeAiConfig: null,
        language: 'en',
        onLocalChanged: vi.fn().mockResolvedValue(undefined),
      }),
    );

    act(() => {
      result.current.createCustomScenario('Web Scenario', ['s1']);
    });
    expect(result.current.scenarios[0].enabled).toBe(true);

    await act(async () => {
      await result.current.toggleScenarioEnabled(result.current.scenarios[0], false);
    });

    expect(result.current.scenarios[0].enabled).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.scenario-toggle-desktop-only', 'info');
  });
});
