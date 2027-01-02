import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const mocks = vi.hoisted(() => ({
  getRepository: vi.fn(),
  getRepositoryCount: vi.fn(),
  getRepositories: vi.fn(),
  getRepoEvidence: vi.fn(),
  getStats: vi.fn(),
  getVectorAvailability: vi.fn(),
  listCategories: vi.fn(),
  loadAllRepositories: vi.fn(),
  searchRepos: vi.fn(),
  vectorSearch: vi.fn(),
  findSimilarRepositories: vi.fn(),
}));

vi.mock('../../src/mcp/provider.js', () => mocks);

const { registerMcpTools } = await import('../../src/mcp/tools.js');
const { MCP_SERVER_VERSION } = await import('../../src/mcp/version.js');
const rootPackage = createRequire(import.meta.url)('../../../package.json') as { version: string };

function captureRegistrations(vectorAvailable = true) {
  mocks.getVectorAvailability.mockReturnValue(
    vectorAvailable ? { available: true } : { available: false, reason: 'disabled' },
  );
  const registrations: Array<{
    name: string;
    config: { inputSchema?: Record<string, unknown> };
    handler: (args: Record<string, unknown>) => Promise<unknown>;
  }> = [];
  const server = {
    registerTool(
      name: string,
      config: { inputSchema?: Record<string, unknown> },
      handler: (args: Record<string, unknown>) => Promise<unknown>,
    ) {
      registrations.push({ name, config, handler });
    },
  };
  registerMcpTools(server as never);
  return registrations;
}

describe('MCP tool registration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRepositoryCount.mockReturnValue(0);
    mocks.loadAllRepositories.mockReturnValue([]);
    mocks.getVectorAvailability.mockReturnValue({ available: true });
  });

  it('lists fourteen tools when vector search is available and twelve otherwise', () => {
    expect(captureRegistrations(true).map((tool) => tool.name)).toEqual([
      'gsm_status',
      'gsm_search_repos',
      'gsm_get_repo',
      'gsm_get_repos',
      'gsm_get_repo_evidence',
      'gsm_list_categories',
      'gsm_list_repos_by_category',
      'gsm_stats',
      'gsm_find_similar_repos',
      'gsm_vector_search',
      'gsm_list_releases',
      'gsm_get_release_notes',
      'gsm_search_snippets',
      'gsm_get_snippet',
    ]);
    expect(captureRegistrations(false).map((tool) => tool.name)).toEqual([
      'gsm_status',
      'gsm_search_repos',
      'gsm_get_repo',
      'gsm_get_repos',
      'gsm_get_repo_evidence',
      'gsm_list_categories',
      'gsm_list_repos_by_category',
      'gsm_stats',
      'gsm_list_releases',
      'gsm_get_release_notes',
      'gsm_search_snippets',
      'gsm_get_snippet',
    ]);
  });

  it('exposes the approved input properties for discovery and vector tools', () => {
    const tools = new Map(captureRegistrations(true).map((tool) => [tool.name, tool]));
    expect(Object.keys(tools.get('gsm_search_repos')?.config.inputSchema ?? {})).toEqual([
      'query',
      'languages',
      'tags',
      'platforms',
      'licenses',
      'category',
      'minStars',
      'maxStars',
      'isAnalyzed',
      'isSubscribed',
      'healthArchived',
      'healthRecentActivity',
      'healthHasLicense',
      'sortBy',
      'sortOrder',
      'limit',
      'offset',
    ]);
    expect(Object.keys(tools.get('gsm_get_repos')?.config.inputSchema ?? {})).toEqual([
      'idsOrFullNames',
    ]);
    expect(Object.keys(tools.get('gsm_get_repo_evidence')?.config.inputSchema ?? {})).toEqual([
      'idOrFullName',
    ]);
    expect(Object.keys(tools.get('gsm_find_similar_repos')?.config.inputSchema ?? {})).toEqual([
      'idOrFullName',
      'topK',
      'threshold',
    ]);
    expect(Object.keys(tools.get('gsm_vector_search')?.config.inputSchema ?? {})).toEqual([
      'query',
      'topK',
      'threshold',
      'languages',
      'tags',
      'platforms',
      'licenses',
      'category',
      'minStars',
      'maxStars',
      'isAnalyzed',
      'isSubscribed',
    ]);
    expect(Object.keys(tools.get('gsm_list_repos_by_category')?.config.inputSchema ?? {})).toEqual([
      'category',
      'limit',
      'offset',
      'healthArchived',
      'healthRecentActivity',
      'healthHasLicense',
      'sortBy',
      'sortOrder',
    ]);

    const getReposSchema = tools.get('gsm_get_repos')?.config.inputSchema as Record<
      string,
      { safeParse: (value: unknown) => { success: boolean } }
    >;
    expect(getReposSchema.idsOrFullNames.safeParse(['acme/alpha']).success).toBe(true);
    expect(
      getReposSchema.idsOrFullNames.safeParse(
        Array.from({ length: 51 }, (_, index) => `acme/repo-${index}`),
      ).success,
    ).toBe(false);
    expect(getReposSchema.idsOrFullNames.safeParse(['']).success).toBe(false);
  });

  it('accurately describes both vector tools when vector search is unavailable', async () => {
    mocks.getVectorAvailability.mockReturnValue({ available: false, reason: 'disabled' });
    const status = captureRegistrations(false).find((tool) => tool.name === 'gsm_status');
    const result = await status!.handler({});
    const payload = JSON.parse(
      (result as { content: Array<{ text: string }> }).content[0].text,
    ) as {
      version: string;
      toolsNote: string;
      availableTools: string[];
      conditionalTools: string[];
    };

    expect(MCP_SERVER_VERSION).toBe(rootPackage.version);
    expect(payload.version).toBe(rootPackage.version);
    expect(payload.toolsNote).toBe(
      'gsm_find_similar_repos and gsm_vector_search are not listed until vector search is configured and enabled; localWorkspace domain is desktop Electron-only',
    );
    expect(payload.availableTools).toEqual([
      'gsm_status',
      'gsm_search_repos',
      'gsm_get_repo',
      'gsm_get_repos',
      'gsm_get_repo_evidence',
      'gsm_list_categories',
      'gsm_list_repos_by_category',
      'gsm_stats',
      'gsm_list_releases',
      'gsm_get_release_notes',
      'gsm_search_snippets',
      'gsm_get_snippet',
    ]);
    expect(payload.conditionalTools).toEqual(['gsm_find_similar_repos', 'gsm_vector_search']);
  });

  it('reports the exact registered and conditional tools when vector search is available', async () => {
    const status = captureRegistrations(true).find((tool) => tool.name === 'gsm_status');
    const result = await status!.handler({});
    const payload = JSON.parse(
      (result as { content: Array<{ text: string }> }).content[0].text,
    ) as { availableTools: string[]; conditionalTools: string[]; toolsNote: string };

    expect(payload.availableTools).toEqual(captureRegistrations(true).map((tool) => tool.name));
    expect(payload.conditionalTools).toEqual(['gsm_find_similar_repos', 'gsm_vector_search']);
    expect(payload.toolsNote).toBe(
      'gsm_vector_search is available; localWorkspace domain is desktop Electron-only',
    );
  });

  it('reports repositoryCount via getRepositoryCount without calling loadAllRepositories', async () => {
    mocks.getRepositoryCount.mockReturnValue(4231);
    const status = captureRegistrations(true).find((tool) => tool.name === 'gsm_status');
    const result = await status!.handler({});
    const payload = JSON.parse(
      (result as { content: Array<{ text: string }> }).content[0].text,
    ) as { repositoryCount: number };

    expect(payload.repositoryCount).toBe(4231);
    expect(mocks.getRepositoryCount).toHaveBeenCalledTimes(1);
    expect(mocks.loadAllRepositories).not.toHaveBeenCalled();
  });

  it('routes the three new handlers without mutating the provider inputs', async () => {
    mocks.getRepositories.mockReturnValue({ requested: 1 });
    mocks.getRepoEvidence.mockReturnValue({ evidence: {} });
    mocks.findSimilarRepositories.mockResolvedValue({ available: true, matches: [] });
    const tools = new Map(captureRegistrations(true).map((tool) => [tool.name, tool]));

    await tools.get('gsm_get_repos')!.handler({ idsOrFullNames: ['acme/alpha'] });
    await tools.get('gsm_get_repo_evidence')!.handler({ idOrFullName: 'acme/alpha' });
    await tools.get('gsm_find_similar_repos')!.handler({
      idOrFullName: 'acme/alpha',
      topK: 3,
      threshold: 0.5,
    });
    await tools.get('gsm_vector_search')!.handler({
      query: 'retrieval',
      languages: ['Rust'],
      isAnalyzed: true,
    });

    expect(mocks.getRepositories).toHaveBeenCalledWith(['acme/alpha']);
    expect(mocks.getRepoEvidence).toHaveBeenCalledWith('acme/alpha');
    expect(mocks.findSimilarRepositories).toHaveBeenCalledWith('acme/alpha', {
      topK: 3,
      threshold: 0.5,
    });
    expect(mocks.vectorSearch).toHaveBeenCalledWith('retrieval', {
      topK: undefined,
      threshold: undefined,
      languages: ['Rust'],
      tags: undefined,
      platforms: undefined,
      licenses: undefined,
      category: undefined,
      minStars: undefined,
      maxStars: undefined,
      isAnalyzed: true,
      isSubscribed: undefined,
    });
  });
});
