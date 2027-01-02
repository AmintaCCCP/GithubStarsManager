import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const mocks = vi.hoisted(() => ({
  getRepository: vi.fn(),
  getRepositoryCount: vi.fn(),
  getRepositories: vi.fn(),
  getRepoEvidence: vi.fn(),
  getReleaseNotes: vi.fn(),
  getSnippet: vi.fn(),
  getStats: vi.fn(),
  getVectorAvailability: vi.fn(),
  listCategories: vi.fn(),
  listReleases: vi.fn(),
  loadAllRepositories: vi.fn(),
  saveLocalSnippet: vi.fn(),
  searchRepos: vi.fn(),
  searchSnippets: vi.fn(),
  updateRepoCuration: vi.fn(),
  vectorSearch: vi.fn(),
  findSimilarRepositories: vi.fn(),
}));

const settingsMocks = vi.hoisted(() => ({
  domains: {
    repos: true,
    releases: true,
    snippets: true,
    localWorkspace: false,
    curationWrite: false,
  },
  writePolicy: 'disabled' as 'disabled' | 'confirm' | 'safe_auto',
  redactSensitive: true,
}));

vi.mock('../../src/mcp/provider.js', () => mocks);
vi.mock('../../src/mcp/settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/mcp/settings.js')>();
  return {
    ...actual,
    getMcpDomains: vi.fn(() => ({ ...settingsMocks.domains })),
    getMcpWritePolicy: vi.fn(() => settingsMocks.writePolicy),
    isMcpRedactSensitive: vi.fn(() => settingsMocks.redactSensitive),
  };
});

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
    settingsMocks.domains = {
      repos: true,
      releases: true,
      snippets: true,
      localWorkspace: false,
      curationWrite: false,
    };
    settingsMocks.writePolicy = 'disabled';
    settingsMocks.redactSensitive = true;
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
      supportedWritePolicies?: string[];
      toolsNote: string;
      availableTools: string[];
      conditionalTools: string[];
    };

    expect(MCP_SERVER_VERSION).toBe(rootPackage.version);
    expect(payload.version).toBe(rootPackage.version);
    expect(payload.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);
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

  it('enforces dynamically disabled domains and writePolicy on an already-registered server instance', async () => {
    settingsMocks.domains.curationWrite = true;
    settingsMocks.writePolicy = 'safe_auto';
    const tools = new Map(captureRegistrations(true).map((tool) => [tool.name, tool]));

    // Disable releases and repos dynamically after registration (simulating an open SSE session)
    settingsMocks.domains.releases = false;
    settingsMocks.domains.repos = false;

    const releaseRes = (await tools.get('gsm_list_releases')!.handler({})) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(releaseRes.isError).toBe(true);
    expect(JSON.parse(releaseRes.content[0].text)).toMatchObject({
      error: 'domain_disabled',
      domain: 'releases',
      tool: 'gsm_list_releases',
    });
    expect(mocks.listReleases).not.toHaveBeenCalled();

    const repoRes = (await tools.get('gsm_search_repos')!.handler({ query: 'react' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(repoRes.isError).toBe(true);
    expect(JSON.parse(repoRes.content[0].text)).toMatchObject({
      error: 'domain_disabled',
      domain: 'repos',
      tool: 'gsm_search_repos',
    });
    expect(mocks.searchRepos).not.toHaveBeenCalled();

    // Disable writePolicy dynamically -> rejected with write_disabled
    settingsMocks.writePolicy = 'disabled';
    const writeRes = (await tools
      .get('gsm_update_repo_curation')!
      .handler({ idOrFullName: 'acme/alpha', custom_notes: 'blocked' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(writeRes.isError).toBe(true);
    expect(JSON.parse(writeRes.content[0].text)).toMatchObject({
      error: 'write_disabled',
      domain: 'curationWrite',
      tool: 'gsm_update_repo_curation',
      writePolicy: 'disabled',
    });
    expect(mocks.updateRepoCuration).not.toHaveBeenCalled();
  });

  it('omits write tools from registration and gsm_status when legacy writePolicy is confirm', async () => {
    settingsMocks.domains.curationWrite = true;
    settingsMocks.writePolicy = 'confirm';

    const registrations = captureRegistrations(true);
    const registeredNames = registrations.map((tool) => tool.name);
    expect(registeredNames).not.toContain('gsm_update_repo_curation');
    expect(registeredNames).not.toContain('gsm_save_local_snippet');

    const status = registrations.find((tool) => tool.name === 'gsm_status');
    const result = await status!.handler({});
    const payload = JSON.parse(
      (result as { content: Array<{ text: string }> }).content[0].text,
    ) as {
      writePolicy: string;
      supportedWritePolicies: string[];
      enabledDomains: string[];
      availableTools: string[];
    };

    expect(payload.writePolicy).toBe('confirm');
    expect(payload.supportedWritePolicies).toEqual(['disabled', 'safe_auto']);
    expect(payload.enabledDomains).not.toContain('curationWrite');
    expect(payload.availableTools).not.toContain('gsm_update_repo_curation');
    expect(payload.availableTools).not.toContain('gsm_save_local_snippet');
    expect(payload.availableTools).toEqual(registeredNames);
  });

  it('refuses direct SQLite writes when an active session switches to confirm and executes only under safe_auto', async () => {
    settingsMocks.domains.curationWrite = true;
    settingsMocks.writePolicy = 'safe_auto';
    const tools = new Map(captureRegistrations(true).map((tool) => [tool.name, tool]));

    // Simulate legacy/dynamic flip to confirm on an already-registered session
    settingsMocks.writePolicy = 'confirm';

    const statusRes = await tools.get('gsm_status')!.handler({});
    const statusPayload = JSON.parse(
      (statusRes as { content: Array<{ text: string }> }).content[0].text,
    ) as { enabledDomains: string[]; availableTools: string[] };
    expect(statusPayload.enabledDomains).not.toContain('curationWrite');
    expect(statusPayload.availableTools).not.toContain('gsm_update_repo_curation');
    expect(statusPayload.availableTools).not.toContain('gsm_save_local_snippet');

    const curationRes = (await tools
      .get('gsm_update_repo_curation')!
      .handler({ idOrFullName: 'acme/alpha', custom_notes: 'should not write' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(curationRes.isError).toBe(true);
    expect(JSON.parse(curationRes.content[0].text)).toMatchObject({
      error: 'write_confirmation_required',
      domain: 'curationWrite',
      tool: 'gsm_update_repo_curation',
      writePolicy: 'confirm',
    });
    expect(mocks.updateRepoCuration).not.toHaveBeenCalled();

    const snippetRes = (await tools
      .get('gsm_save_local_snippet')!
      .handler({ filename: 'demo.ts', content: 'export const x = 1;' })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(snippetRes.isError).toBe(true);
    expect(JSON.parse(snippetRes.content[0].text)).toMatchObject({
      error: 'write_confirmation_required',
      domain: 'curationWrite',
      tool: 'gsm_save_local_snippet',
      writePolicy: 'confirm',
    });
    expect(mocks.saveLocalSnippet).not.toHaveBeenCalled();

    // Switching to safe_auto permits execution and re-exposes write tools in gsm_status
    settingsMocks.writePolicy = 'safe_auto';
    const safeAutoStatusRes = await tools.get('gsm_status')!.handler({});
    const safeAutoStatusPayload = JSON.parse(
      (safeAutoStatusRes as { content: Array<{ text: string }> }).content[0].text,
    ) as { enabledDomains: string[]; availableTools: string[] };
    expect(safeAutoStatusPayload.enabledDomains).toContain('curationWrite');
    expect(safeAutoStatusPayload.availableTools).toContain('gsm_update_repo_curation');
    expect(safeAutoStatusPayload.availableTools).toContain('gsm_save_local_snippet');

    mocks.updateRepoCuration.mockReturnValue({ ok: true, applied: true });
    mocks.saveLocalSnippet.mockReturnValue({ ok: true, applied: true });

    const allowedCuration = (await tools
      .get('gsm_update_repo_curation')!
      .handler({ idOrFullName: 'acme/alpha', custom_notes: 'safe note' })) as {
      isError?: boolean;
    };
    expect(allowedCuration.isError).toBeUndefined();
    expect(mocks.updateRepoCuration).toHaveBeenCalledTimes(1);

    const allowedSnippet = (await tools
      .get('gsm_save_local_snippet')!
      .handler({ filename: 'demo.ts', content: 'export const x = 1;' })) as {
      isError?: boolean;
    };
    expect(allowedSnippet.isError).toBeUndefined();
    expect(mocks.saveLocalSnippet).toHaveBeenCalledTimes(1);
  });
});
