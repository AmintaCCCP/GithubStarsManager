import { describe, expect, it } from 'vitest';
import type { Category, Repository } from '../../../types';
import {
  buildStarGraphData,
  computeGraphBounds,
  createStarGraphLayoutContext,
  findRelatedRepositoriesInGraph,
  stepStarGraphLayout,
} from './starGraph';

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    owner: { login: 'owner', avatar_url: '' },
    description: `Description for repo ${id}`,
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: 100 * id,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    topics: [],
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-06-01T00:00:00Z',
    pushed_at: '2024-06-01T00:00:00Z',
    ...overrides,
  };
}

const CATEGORIES: Category[] = [
  { id: 'cat-ai', name: 'AI Tools', icon: 'Bot', keywords: [] },
  { id: 'cat-web', name: 'Web UI', icon: 'Globe', keywords: [] },
];

describe('starGraph', () => {
  it('builds category, tag, and topic hubs and computes degree & orphan counts', () => {
    const repos: Repository[] = [
      makeRepo(1, {
        custom_category: 'cat-ai',
        custom_tags: ['llm', 'agent'],
        topics: ['ai', 'typescript'],
      }),
      makeRepo(2, {
        custom_category: 'cat-ai',
        custom_tags: ['llm'],
        topics: ['ai'],
      }),
      makeRepo(3, {
        custom_category: undefined,
        custom_tags: ['unique-tag'],
        topics: ['unique-topic'],
      }),
    ];

    const graph = buildStarGraphData(repos, CATEGORIES);

    expect(graph.totalRepositories).toBe(3);
    expect(graph.displayedRepositories).toBe(3);
    expect(graph.isFolded).toBe(false);
    expect(graph.orphanCount).toBe(1);

    const catNode = graph.nodes.find((n) => n.kind === 'category' && n.categoryId === 'cat-ai');
    const llmTagNode = graph.nodes.find((n) => n.kind === 'tag' && n.label === '#llm');
    const aiTopicNode = graph.nodes.find((n) => n.kind === 'topic' && n.label === 'ai');
    const orphanRepoNode = graph.nodes.find((n) => n.kind === 'repository' && n.repoId === 3);

    expect(catNode).toBeDefined();
    expect(llmTagNode).toBeDefined();
    expect(aiTopicNode).toBeDefined();
    expect(orphanRepoNode?.isOrphan).toBe(true);
    expect(orphanRepoNode?.degree).toBe(0);
    expect(graph.edges.length).toBeGreaterThanOrEqual(6);
  });

  it('filters to orphansOnly when requested', () => {
    const repos: Repository[] = [
      makeRepo(1, { custom_category: 'cat-ai' }),
      makeRepo(2, { custom_category: undefined }),
    ];

    const graph = buildStarGraphData(repos, CATEGORIES, { orphansOnly: true });
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0].repoId).toBe(2);
    expect(graph.edges).toHaveLength(0);
  });

  it('filters by selectedClusterId', () => {
    const repos: Repository[] = [
      makeRepo(1, { custom_category: 'cat-ai' }),
      makeRepo(2, { custom_category: 'cat-web' }),
      makeRepo(3, { custom_category: 'cat-web' }),
    ];

    const graph = buildStarGraphData(repos, CATEGORIES, { selectedClusterId: 'cat-web' });
    const repoNodes = graph.nodes.filter((n) => n.kind === 'repository');
    expect(repoNodes.map((n) => n.repoId).sort()).toEqual([2, 3]);
    expect(graph.clusters).toHaveLength(2);
  });

  it('auto-folds large datasets above maxAutoFoldRepos unless expandAll is true', () => {
    const repos = Array.from({ length: 25 }, (_, i) =>
      makeRepo(i + 1, { stargazers_count: (i + 1) * 10, custom_category: 'cat-ai' }),
    );

    const folded = buildStarGraphData(repos, CATEGORIES, {
      maxAutoFoldRepos: 20,
      foldedRepoCap: 10,
    });
    expect(folded.isFolded).toBe(true);
    expect(folded.displayedRepositories).toBe(10);
    // Keeps highest starred repos
    const repoIds = folded.nodes.filter((n) => n.kind === 'repository').map((n) => n.repoId);
    expect(repoIds).toContain(25);
    expect(repoIds).not.toContain(1);

    const expanded = buildStarGraphData(repos, CATEGORIES, {
      maxAutoFoldRepos: 20,
      foldedRepoCap: 10,
      expandAll: true,
    });
    expect(expanded.isFolded).toBe(false);
    expect(expanded.displayedRepositories).toBe(25);
  });

  it('runs force layout steps and computes finite bounds', () => {
    const repos: Repository[] = [
      makeRepo(1, { custom_category: 'cat-ai', custom_tags: ['llm'] }),
      makeRepo(2, { custom_category: 'cat-ai', custom_tags: ['llm'] }),
      makeRepo(3, { custom_category: 'cat-web', custom_tags: ['ui'] }),
    ];
    const graph = buildStarGraphData(repos, CATEGORIES);
    const step1 = stepStarGraphLayout(graph.nodes, graph.edges);
    expect(Number.isFinite(step1.energy)).toBe(true);
    expect(Number.isFinite(step1.maxDisplacement)).toBe(true);

    for (let i = 0; i < 30; i += 1) {
      stepStarGraphLayout(graph.nodes, graph.edges);
    }
    const bounds = computeGraphBounds(graph.nodes);
    expect(bounds.width).toBeGreaterThanOrEqual(120);
    expect(bounds.height).toBeGreaterThanOrEqual(120);
    expect(Number.isFinite(bounds.centerX)).toBe(true);
    expect(Number.isFinite(bounds.centerY)).toBe(true);
  });

  it('ranks related repositories by shared category, tags, topics, and language', () => {
    const anchor = makeRepo(1, {
      custom_category: 'cat-ai',
      custom_tags: ['llm', 'rag'],
      topics: ['openai', 'embeddings'],
      language: 'TypeScript',
    });
    const strongMatch = makeRepo(2, {
      custom_category: 'cat-ai',
      custom_tags: ['llm'],
      topics: ['openai'],
      language: 'TypeScript',
    });
    const weakMatch = makeRepo(3, {
      custom_category: 'cat-web',
      custom_tags: [],
      topics: [],
      language: 'TypeScript',
    });
    const noMatch = makeRepo(4, {
      custom_category: 'cat-web',
      custom_tags: ['css'],
      topics: ['design'],
      language: 'CSS',
    });

    const related = findRelatedRepositoriesInGraph(anchor, [
      anchor,
      weakMatch,
      noMatch,
      strongMatch,
    ]);
    expect(related.map((r) => r.repository.id)).toEqual([2, 3]);
    expect(related[0].score).toBeGreaterThan(related[1].score);
    expect(related[0].sharedReasons.length).toBeGreaterThan(0);

    // Passing categoryNameById resolves friendly display names instead of internal IDs
    const categoryNameById = new Map([['cat-ai', 'AI & Agents']]);
    const relatedNamed = findRelatedRepositoriesInGraph(
      anchor,
      [anchor, strongMatch],
      5,
      categoryNameById,
    );
    expect(relatedNamed[0].sharedReasons).toContain('AI & Agents');
    expect(relatedNamed[0].sharedReasons).not.toContain('cat-ai');
  });

  it('reports displayedRepositories as 0 when orphansOnly filters out all connected repos and supports reusable layout context', () => {
    const connectedRepos = [
      makeRepo(1, { custom_category: 'cat-ai', language: 'Rust' }),
      makeRepo(2, { custom_category: 'cat-ai', language: 'Rust' }),
    ];
    const cats: Category[] = [{ id: 'cat-ai', name: 'AI', icon: 'cpu', keywords: [] }];
    const graph = buildStarGraphData(connectedRepos, cats, {
      includeCategoryEdges: true,
      includeLanguageEdges: true,
      orphansOnly: true,
    });
    expect(graph.totalRepositories).toBe(2);
    expect(graph.displayedRepositories).toBe(0);
    expect(graph.nodes).toHaveLength(0);

    const nonOrphanGraph = buildStarGraphData(connectedRepos, cats, {
      includeCategoryEdges: true,
      includeLanguageEdges: true,
      orphansOnly: false,
    });
    expect(nonOrphanGraph.displayedRepositories).toBe(2);
    const ctx = createStarGraphLayoutContext(nonOrphanGraph.nodes, nonOrphanGraph.edges);
    stepStarGraphLayout(nonOrphanGraph.nodes, nonOrphanGraph.edges, {
      context: ctx,
    });
    expect(nonOrphanGraph.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(
      true,
    );
  });
});
