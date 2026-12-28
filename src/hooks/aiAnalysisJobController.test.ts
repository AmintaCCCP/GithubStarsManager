import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIConfig, Category, Repository } from '../types';
import type { LocalAutoRule } from '../types/localRule';
import { makeT } from '../i18n/useT';
import { aiAnalysisJobController } from './aiAnalysisJobController';

const storeMocks = vi.hoisted(() => ({
  state: {
    localAutoRules: [] as LocalAutoRule[],
    localRuleSettings: {
      autoRunAfterSync: false,
      runBeforeAiAnalysis: true,
    },
    releaseSubscriptions: new Set<number>(),
    aiBatchDrafts: [],
    applyLocalRuleBatch: vi.fn(),
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: {
    getState: () => storeMocks.state,
  },
  getAllCategories: () => [],
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: vi.fn().mockResolvedValue(undefined),
}));

const aiConfig: AIConfig = {
  id: 'cfg-1',
  name: 'Test AI',
  apiKey: 'test-key-placeholder',
  baseUrl: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  isActive: true,
};

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'rust', name: 'Rust', icon: 'cpu', keywords: ['rust'] },
];

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme/repo-${id}`,
    description: 'Sample repository',
    html_url: `https://github.com/acme/repo-${id}`,
    stargazers_count: 100,
    forks: 5,
    forks_count: 5,
    language: 'Rust',
    topics: ['cli'],
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    owner: { login: 'acme', avatar_url: '' },
    ...overrides,
  };
}

function makeRustRule(): LocalAutoRule {
  return {
    id: 'rule-rust',
    name: 'Rust Repos',
    enabled: true,
    combinator: 'ALL',
    conditions: [{ id: 'c1', field: 'language', operator: 'equals', value: 'Rust' }],
    actions: {
      assignCategory: 'Rust',
      subscribeRelease: true,
    },
    stopOnMatch: true,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
  };
}

describe('aiAnalysisJobController local rules AI pre-pass', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeMocks.state.localAutoRules = [makeRustRule()];
    storeMocks.state.localRuleSettings = {
      autoRunAfterSync: false,
      runBeforeAiAnalysis: true,
    };
    storeMocks.state.releaseSubscriptions = new Set<number>();
  });

  it('passes { count } to localRules.ai-prepass-handled for singular pluralization and interpolation', async () => {
    const realTRepo = makeT('en', 'repositories');
    const tRepoSpy = vi.fn((key: string, params?: Record<string, unknown>) =>
      realTRepo(key, params),
    );
    const toast = vi.fn();
    const confirm = vi.fn().mockResolvedValue(false);

    const completed = await aiAnalysisJobController.runRepositoryJob({
      repositories: [makeRepo(1)],
      scope: 'unanalyzed',
      syncOnComplete: false,
      allCategories: categories,
      githubToken: 'token-placeholder',
      aiConfigs: [aiConfig],
      activeAIConfig: aiConfig.id,
      language: 'en',
      updateRepository: vi.fn(),
      setLoading: vi.fn(),
      setAnalysisProgress: vi.fn(),
      toast,
      confirm,
      tRepo: tRepoSpy,
    });

    expect(completed).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(tRepoSpy).toHaveBeenCalledWith('localRules.ai-prepass-handled', { count: 1 });
    expect(toast).toHaveBeenCalledWith(
      'Local rules pre-categorized 1 repository, saving AI tokens.',
      'info',
    );
  });

  it('passes { count } for plural repos and respects existingReleaseSubscriptions', async () => {
    storeMocks.state.releaseSubscriptions = new Set<number>([1]);
    const realTRepo = makeT('en', 'repositories');
    const tRepoSpy = vi.fn((key: string, params?: Record<string, unknown>) =>
      realTRepo(key, params),
    );
    const toast = vi.fn();
    const confirm = vi.fn().mockResolvedValue(false);

    const completed = await aiAnalysisJobController.runRepositoryJob({
      repositories: [makeRepo(1), makeRepo(2)],
      scope: 'unanalyzed',
      syncOnComplete: false,
      allCategories: categories,
      githubToken: 'token-placeholder',
      aiConfigs: [aiConfig],
      activeAIConfig: aiConfig.id,
      language: 'en',
      updateRepository: vi.fn(),
      setLoading: vi.fn(),
      setAnalysisProgress: vi.fn(),
      toast,
      confirm,
      tRepo: tRepoSpy,
    });

    expect(completed).toBe(true);
    expect(tRepoSpy).toHaveBeenCalledWith('localRules.ai-prepass-handled', { count: 2 });
    expect(toast).toHaveBeenCalledWith(
      'Local rules pre-categorized 2 repositories, saving AI tokens.',
      'info',
    );
    expect(storeMocks.state.applyLocalRuleBatch).toHaveBeenCalledTimes(1);
    const [, subscribeRepoIds] = storeMocks.state.applyLocalRuleBatch.mock.calls[0] as [
      unknown[],
      number[],
      unknown,
    ];
    // Repo 1 was already subscribed so only Repo 2 should be newly subscribed
    expect(subscribeRepoIds).toEqual([2]);
  });
});
