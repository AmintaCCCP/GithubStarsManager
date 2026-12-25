import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Category, Repository } from '../../types';
import {
  buildAiBatchCommitPlan,
  buildAiBatchDraftItem,
  filterAiBatchDrafts,
} from './application/aiBatchReview';
import { parseStructuredSelectionResponse } from '../../services/aiService';
import {
  buildDeterministicMatchReason,
  buildDeterministicSearchOverview,
} from '../../utils/searchMatchReasons';

type ActualStoreModule = typeof import('../../store/useAppStore');
let useAppStore: ActualStoreModule['useAppStore'];

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `acme/repo-${id}`,
    description: 'A useful developer library',
    html_url: `https://github.com/acme/repo-${id}`,
    stargazers_count: 100,
    forks: 10,
    forks_count: 10,
    language: 'TypeScript',
    topics: ['cli', 'dev'],
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    owner: { login: 'acme', avatar_url: '' },
    ...overrides,
  };
}

const categories: Category[] = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'cat-dev', name: 'DevTools', icon: 'wrench', keywords: ['cli'] },
  { id: 'cat-ai', name: 'AI', icon: 'bot', keywords: ['llm'] },
];

describe('Feature 2: Structured Search Reasons & AI Batch Review', () => {
  beforeAll(async () => {
    const actualStore = await vi.importActual<ActualStoreModule>('../../store/useAppStore');
    useAppStore = actualStore.useAppStore;
  });

  beforeEach(() => {
    useAppStore.setState({
      repositories: [
        makeRepo(1, { ai_summary: 'Old 1', custom_category: 'DevTools' }),
        makeRepo(2, { ai_summary: 'Old 2', custom_category: 'DevTools', category_locked: true }),
      ],
      aiBatchDrafts: [],
      aiBatchReviewOpen: false,
      aiBatchUndoHistory: [],
    });
  });

  it('parses structured JSON selection responses and stays backward-compatible with legacy ID arrays', () => {
    const candidates = [makeRepo(10), makeRepo(20)];
    const structured = parseStructuredSelectionResponse(
      JSON.stringify({
        overview: 'Found 2 TypeScript CLI tools.',
        items: [
          { id: 10, reason: 'Matches CLI and TypeScript' },
          { id: 20, reason: 'Matches personal notes' },
        ],
      }),
      candidates,
    );
    expect(structured?.repositories.map((r) => r.id)).toEqual([10, 20]);
    expect(structured?.overview).toBe('Found 2 TypeScript CLI tools.');
    expect(structured?.matchReasons).toEqual({
      10: 'Matches CLI and TypeScript',
      20: 'Matches personal notes',
    });

    const legacy = parseStructuredSelectionResponse('[20, 10]', candidates);
    expect(legacy?.repositories.map((r) => r.id)).toEqual([20, 10]);
    expect(legacy?.overview).toBeUndefined();
    expect(legacy?.matchReasons).toEqual({});

    expect(parseStructuredSelectionResponse('not valid json', candidates)).toBeNull();
  });

  it('generates deterministic local match reasons and overview', () => {
    const repo = makeRepo(7, {
      custom_alias: 'RustGateway',
      custom_notes: 'Great for reverse proxy',
    });
    const reason = buildDeterministicMatchReason(repo, 'RustGateway', 'en');
    expect(reason.toLowerCase()).toContain('alias');

    const overview = buildDeterministicSearchOverview('RustGateway', [repo], 'en');
    expect(overview).toContain('RustGateway');
    expect(overview).toContain('1');
  });

  it('filters drafts, protects category_locked items, commits in one transaction, and supports up to 3 undo snapshots', () => {
    const repo1 = useAppStore.getState().repositories[0];
    const repo2 = useAppStore.getState().repositories[1];

    const draft1 = buildAiBatchDraftItem(
      {
        repo: repo1,
        success: true,
        summary: 'A comprehensive AI orchestration toolkit for teams',
        tags: ['llm', 'agent', 'workflow'],
        platforms: ['web'],
        resolvedCategory: 'AI',
        analyzedAt: '2026-12-25T00:00:00Z',
      },
      categories,
    );
    const draft2 = buildAiBatchDraftItem(
      {
        repo: repo2,
        success: true,
        summary: 'Short',
        tags: [],
        platforms: [],
        resolvedCategory: 'AI',
        analyzedAt: '2026-12-25T00:00:00Z',
      },
      categories,
    );

    expect(filterAiBatchDrafts([draft1, draft2], 'category-changed')).toHaveLength(1);
    expect(filterAiBatchDrafts([draft1, draft2], 'low-confidence')).toHaveLength(1);
    expect(filterAiBatchDrafts([draft1, draft2], 'locked')).toHaveLength(1);

    // Commit draft1 + draft2 (draft2 is category_locked, so its category must stay DevTools)
    const plan = buildAiBatchCommitPlan(
      [
        { ...draft1, selected: true },
        { ...draft2, selected: true },
      ],
      useAppStore.getState().repositories,
    );
    expect(plan.patches).toHaveLength(2);
    const patch2 = plan.patches.find((p) => p.id === 2);
    expect(patch2?.patch.custom_category).toBe('DevTools');

    useAppStore.getState().commitAiBatchReview(plan.patches, plan.snapshot);
    expect(useAppStore.getState().repositories.find((r) => r.id === 1)?.custom_category).toBe('AI');
    expect(useAppStore.getState().repositories.find((r) => r.id === 2)?.custom_category).toBe(
      'DevTools',
    );
    expect(useAppStore.getState().aiBatchUndoHistory).toHaveLength(1);

    // Undo restores original state
    const restored = useAppStore.getState().undoLastAiBatchReview();
    expect(restored?.affectedCount).toBe(2);
    expect(useAppStore.getState().repositories.find((r) => r.id === 1)?.custom_category).toBe(
      'DevTools',
    );

    // Push 4 snapshots and verify cap at 3
    for (let i = 0; i < 4; i += 1) {
      useAppStore.getState().commitAiBatchReview(plan.patches, {
        ...plan.snapshot,
        id: `snap-${i}`,
      });
    }
    expect(useAppStore.getState().aiBatchUndoHistory).toHaveLength(3);

    // Logout clears drafts and undo history
    useAppStore.getState().logout();
    expect(useAppStore.getState().aiBatchDrafts).toEqual([]);
    expect(useAppStore.getState().aiBatchUndoHistory).toEqual([]);
  });

  it('recomputes categoryChanged when clearing selectedCategory and restores failure state on undo', () => {
    const failedRepo = makeRepo(10, {
      full_name: 'org/flaky',
      name: 'flaky',
      custom_category: 'DevTools',
      category_locked: false,
      analysis_failed: true,
      analysis_error: 'rate limit',
    });
    useAppStore.setState({ repositories: [failedRepo], searchResults: [failedRepo] });

    const draft = buildAiBatchDraftItem(
      {
        repo: failedRepo,
        success: true,
        summary: 'Recovered repository summary with good detail.',
        tags: ['cli'],
        platforms: [],
        resolvedCategory: 'DevTools',
        analyzedAt: '2026-12-25T00:00:00Z',
      },
      categories,
    );
    expect(draft.categoryChanged).toBe(false);

    useAppStore.getState().setAiBatchDrafts([draft]);
    useAppStore.getState().updateAiBatchDraft(10, { selectedCategory: undefined });
    expect(useAppStore.getState().aiBatchDrafts[0].categoryChanged).toBe(true);

    const plan = buildAiBatchCommitPlan(
      [{ ...useAppStore.getState().aiBatchDrafts[0], selected: true }],
      useAppStore.getState().repositories,
    );
    useAppStore.getState().commitAiBatchReview(plan.patches, plan.snapshot);
    expect(useAppStore.getState().repositories[0].analysis_failed).toBe(false);
    expect(useAppStore.getState().repositories[0].analysis_error).toBeUndefined();

    useAppStore.getState().undoLastAiBatchReview();
    expect(useAppStore.getState().repositories[0].analysis_failed).toBe(true);
    expect(useAppStore.getState().repositories[0].analysis_error).toBe('rate limit');
  });
});
