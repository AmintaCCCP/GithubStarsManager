import { beforeEach, describe, expect, it, vi } from 'vitest';

const providerMocks = vi.hoisted(() => ({
  getRepository: vi.fn(),
  getRepositoryCount: vi.fn(() => 0),
  getRepositories: vi.fn(),
  getRepoEvidence: vi.fn(),
  getStats: vi.fn(),
  getVectorAvailability: vi.fn((): { available: boolean; reason?: string } => ({
    available: true,
  })),
  listCategories: vi.fn(),
  loadAllRepositories: vi.fn(() => []),
  searchRepos: vi.fn(),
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
}));

vi.mock('../../src/mcp/provider.js', () => providerMocks);
vi.mock('../../src/mcp/settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/mcp/settings.js')>();
  return {
    ...actual,
    getMcpDomains: vi.fn(() => ({ ...settingsMocks.domains })),
    getMcpWritePolicy: vi.fn(() => settingsMocks.writePolicy),
  };
});

const { registerMcpTools } = await import('../../src/mcp/tools.js');
const { getMcpToolAvailability: getBackendToolAvailability } =
  await import('../../src/mcp/tools.js');
const { buildRepoEvidence: buildBackendRepoEvidence } = await import('../../src/mcp/evidence.js');
const { searchRepositories: backendSearch } = await import('../../src/mcp/repoSearch.js');
const electronModule = await import('../../../electron/mcpLocalServer.js');
const electronDiscovery = await import('../../../electron/mcpDiscovery.js');
const getElectronTools = (electronModule.getMcpToolDefinitions ||
  electronModule.default.getMcpToolDefinitions) as (
  vectorAvailable: boolean,
  options?: { domains?: Record<string, boolean>; writePolicy?: string },
) => Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>;
const getElectronToolAvailability = (electronModule.getMcpToolAvailability ||
  electronModule.default.getMcpToolAvailability) as (
  vectorAvailable: boolean,
  options?: { domains?: Record<string, boolean>; writePolicy?: string },
) => {
  availableTools: string[];
  conditionalTools: string[];
  enabledDomains: string[];
  unavailableDomains: string[];
};

function getBackendTools() {
  const registrations: Array<{ name: string; inputSchema?: Record<string, unknown> }> = [];
  registerMcpTools({
    registerTool(name: string, config: { inputSchema?: Record<string, unknown> }) {
      registrations.push({ name, inputSchema: config.inputSchema });
    },
  } as never);
  return registrations;
}

function contract(tool: { name: string; inputSchema?: Record<string, unknown> }) {
  return {
    name: tool.name,
    properties: Object.keys(tool.inputSchema || {}),
  };
}

describe('backend/Electron MCP parity', () => {
  // registerMcpTools 在注册时读取 getVectorAvailability()，
  // 必须在每个用例前复位，避免上一个用例的覆写泄漏到后续注册。
  beforeEach(() => {
    providerMocks.getVectorAvailability.mockReturnValue({ available: true });
    settingsMocks.domains = {
      repos: true,
      releases: true,
      snippets: true,
      localWorkspace: false,
      curationWrite: false,
    };
    settingsMocks.writePolicy = 'disabled';
  });

  it('keeps the same names and input property sets for vector-enabled MCP across shared domains', () => {
    const backend = getBackendTools().map(contract);
    const electron = getElectronTools(true, { domains: { localWorkspace: false } }).map(
      (tool: { name: string; inputSchema?: { properties?: Record<string, unknown> } }) => ({
        name: tool.name,
        properties: Object.keys(tool.inputSchema?.properties || {}),
      }),
    );

    expect(electron).toEqual(backend);
  });

  it('keeps write tool names, input schemas, and enum values aligned when curationWrite is enabled with safe_auto', () => {
    settingsMocks.domains.curationWrite = true;
    settingsMocks.writePolicy = 'safe_auto';

    const backendTools = getBackendTools();
    const electronTools = getElectronTools(true, {
      domains: { localWorkspace: false, curationWrite: true },
      writePolicy: 'safe_auto',
    });

    expect(
      electronTools.map((tool) => ({
        name: tool.name,
        properties: Object.keys(tool.inputSchema?.properties || {}),
      })),
    ).toEqual(backendTools.map(contract));

    // Verify gsm_search_snippets scope enum parity
    const backendSearchSnippets = backendTools.find((t) => t.name === 'gsm_search_snippets');
    const electronSearchSnippets = electronTools.find((t) => t.name === 'gsm_search_snippets');
    const backendScopeSchema = backendSearchSnippets?.inputSchema?.scope as {
      unwrap?: () => { options?: string[] };
    };
    const backendScopeEnum = backendScopeSchema?.unwrap?.().options;
    const electronScopeEnum = (
      electronSearchSnippets?.inputSchema?.properties?.scope as { enum?: string[] } | undefined
    )?.enum;
    expect(backendScopeEnum).toEqual(['all', 'github', 'local']);
    expect(electronScopeEnum).toEqual(backendScopeEnum);

    // Verify gsm_update_repo_curation adoption_status enum parity
    const backendCuration = backendTools.find((t) => t.name === 'gsm_update_repo_curation');
    const electronCuration = electronTools.find((t) => t.name === 'gsm_update_repo_curation');
    const backendAdoptionSchema = backendCuration?.inputSchema?.adoption_status as {
      unwrap?: () => { options?: string[] };
    };
    const backendAdoptionEnum = backendAdoptionSchema?.unwrap?.().options;
    const electronAdoptionEnum = (
      electronCuration?.inputSchema?.properties?.adoption_status as { enum?: string[] } | undefined
    )?.enum;
    expect(backendAdoptionEnum).toEqual(['inbox', 'evaluating', 'adopted', 'rejected']);
    expect(electronAdoptionEnum).toEqual(backendAdoptionEnum);
  });

  it('keeps the same non-vector inventory when vector search is unavailable across shared domains', () => {
    providerMocks.getVectorAvailability.mockReturnValue({ available: false, reason: 'disabled' });
    const backend = getBackendTools().map((tool) => tool.name);
    expect(
      getElectronTools(false, { domains: { localWorkspace: false } }).map(
        (tool: { name: string }) => tool.name,
      ),
    ).toEqual(backend);
  });

  it('keeps structured availability metadata aligned and marks localWorkspace as Electron-only', () => {
    for (const vectorAvailable of [true, false]) {
      const electronShared = getElectronToolAvailability(vectorAvailable, {
        domains: { localWorkspace: false },
      });
      const backendMeta = getBackendToolAvailability(vectorAvailable);
      expect(electronShared.availableTools).toEqual(backendMeta.availableTools);
      expect(electronShared.conditionalTools).toEqual(backendMeta.conditionalTools);
      expect(electronShared.enabledDomains).toEqual(backendMeta.enabledDomains);
      expect(backendMeta.unavailableDomains).toEqual(['localWorkspace']);

      const electronFull = getElectronToolAvailability(vectorAvailable);
      expect(electronFull.availableTools).toContain('gsm_list_local_workspaces');
      expect(electronFull.availableTools).toContain('gsm_get_local_workspace');
      expect(electronFull.enabledDomains).toContain('localWorkspace');
    }
  });

  it('keeps evidence freshness metadata identical in both runtimes', () => {
    const fixture = parityRepo({
      id: 1,
      name: 'alpha',
      full_name: 'acme/alpha',
      stargazers_count: 10,
    });
    const backend = buildBackendRepoEvidence(fixture, null);
    const electron = electronDiscovery.buildRepoEvidence(fixture, null);
    expect(electron.evidence.evidenceFreshness).toEqual(backend.evidence.evidenceFreshness);
  });

  it('keeps Repository Health facts identical in both runtimes', async () => {
    // Health 事实是三份镜像实现（src/utils/repositoryHealth.ts、electron/repoHealth.js、
    // server/src/mcp/repoHealth.ts）。这里锁定 Electron 与后端两份，防止数字口径漂移。
    const electronHealth = await import('../../../electron/repoHealth.js');
    const backendHealth = await import('../../src/mcp/repoHealth.js');
    const now = Date.parse('2026-09-17T00:00:00.000Z');
    const fixture = {
      id: 1,
      name: 'alpha',
      full_name: 'acme/alpha',
      stargazers_count: 1500,
      forks_count: 120,
      created_at: '2020-09-17T00:00:00.000Z',
      updated_at: '2024-01-01T00:00:00.000Z',
      pushed_at: '2024-01-01T00:00:00.000Z',
      license: 'MIT',
      has_fetched_releases: true,
      archived: true,
      disabled: false,
      fork: false,
      is_template: false,
      open_issues_count: 32,
      default_branch: 'main',
    };
    const releases = [
      {
        repo_id: 1,
        tag_name: 'v1.0.0',
        published_at: '2025-01-01T00:00:00.000Z',
        prerelease: false,
      },
      {
        repo_id: 1,
        tag_name: 'v2.0.0-rc1',
        published_at: '2026-06-01T00:00:00.000Z',
        prerelease: true,
      },
      {
        repo_id: 99,
        tag_name: 'v9.0.0',
        published_at: '2026-07-01T00:00:00.000Z',
        prerelease: false,
      },
    ];

    const electron = electronHealth.deriveRepositoryHealthFacts(fixture, releases, now);
    const backend = backendHealth.deriveRepositoryHealthFacts(fixture, releases, now);

    expect(electron).toEqual(backend);
    expect(electron.signals).toEqual(['archived', 'no-recent-activity']);
  });

  it('keeps unknown health facts unknown in both runtimes', async () => {
    const electronHealth = await import('../../../electron/repoHealth.js');
    const backendHealth = await import('../../src/mcp/repoHealth.js');
    const fixture = parityRepo({
      id: 2,
      name: 'beta',
      full_name: 'acme/beta',
      stargazers_count: 5,
    });

    const electron = electronHealth.deriveRepositoryHealthFacts(fixture, undefined, 0);
    const backend = backendHealth.deriveRepositoryHealthFacts(fixture, undefined, 0);

    expect(electron).toEqual(backend);
    expect(electron.archived).toBeNull();
    expect(electron.release_count).toBeNull();
  });

  it('orders tied repos identically by full_name on both ends', () => {
    const fixtures = [
      parityRepo({ id: 1, name: 'zeta', full_name: 'acme/zeta', stargazers_count: 100 }),
      parityRepo({ id: 2, name: 'alpha', full_name: 'acme/alpha', stargazers_count: 100 }),
      parityRepo({ id: 3, name: 'mid', full_name: 'acme/mid', stargazers_count: 100 }),
      parityRepo({ id: 4, name: 'solo', full_name: 'other/solo', stargazers_count: 5 }),
    ];
    // 输入顺序与预期输出相反，证明 tie-break 真正生效而非继承输入顺序
    const expected = ['acme/alpha', 'acme/mid', 'acme/zeta', 'other/solo'];
    const backend = backendSearch(fixtures, {});
    const electron = electronDiscovery.searchRepositories(fixtures, {});
    expect(backend.items.map((repo: { full_name: string }) => repo.full_name)).toEqual(expected);
    expect(electron.items.map((repo: { full_name: string }) => repo.full_name)).toEqual(
      backend.items.map((repo: { full_name: string }) => repo.full_name),
    );
  });

  it('clamps a zero limit identically on both ends', () => {
    const fixtures = [
      parityRepo({ id: 1, name: 'alpha', full_name: 'acme/alpha', stargazers_count: 100 }),
      parityRepo({ id: 2, name: 'beta', full_name: 'acme/beta', stargazers_count: 50 }),
    ];
    const backend = backendSearch(fixtures, { limit: 0 });
    const electron = electronDiscovery.searchRepositories(fixtures, { limit: 0 });
    expect(backend.items).toHaveLength(1);
    expect(electron.limit).toBe(1);
    expect(electron.items.map((repo: { full_name: string }) => repo.full_name)).toEqual(
      backend.items.map((repo: { full_name: string }) => repo.full_name),
    );
  });

  it('orders repos identically across all sort modes and directions on both ends', () => {
    const fixtures = [
      {
        ...parityRepo({ id: 1, name: 'Zulu', full_name: 'acme/zulu', stargazers_count: 50 }),
        pushed_at: '2025-03-01T00:00:00.000Z',
        updated_at: '2025-03-01T00:00:00.000Z',
        starred_at: '2026-01-10T00:00:00.000Z',
        created_at: '2022-05-01T00:00:00.000Z',
      },
      {
        ...parityRepo({ id: 2, name: 'alpha', full_name: 'acme/alpha', stargazers_count: 200 }),
        pushed_at: null,
        updated_at: '2026-06-01T00:00:00.000Z',
        starred_at: null,
        created_at: '2024-01-01T00:00:00.000Z',
      },
      {
        ...parityRepo({ id: 3, name: 'Alpha', full_name: 'beta/alpha', stargazers_count: 200 }),
        pushed_at: '2026-06-01T00:00:00.000Z',
        updated_at: '2025-01-01T00:00:00.000Z',
        starred_at: '2026-05-01T00:00:00.000Z',
        created_at: null,
      },
      {
        ...parityRepo({ id: 4, name: 'mid', full_name: 'acme/mid', stargazers_count: 100 }),
        pushed_at: '2025-03-01T00:00:00.000Z',
        updated_at: '2025-03-01T00:00:00.000Z',
        starred_at: '2026-01-10T00:00:00.000Z',
        created_at: '2022-05-01T00:00:00.000Z',
      },
    ];

    for (const sortBy of ['stars', 'updated', 'name', 'starred', 'created'] as const) {
      for (const sortOrder of ['desc', 'asc'] as const) {
        const backend = backendSearch(fixtures, { sortBy, sortOrder, limit: 20 });
        const electron = electronDiscovery.searchRepositories(fixtures, {
          sortBy,
          sortOrder,
          limit: 20,
        });
        expect(electron.items.map((repo: { full_name: string }) => repo.full_name)).toEqual(
          backend.items.map((repo: { full_name: string }) => repo.full_name),
        );
      }
    }
  });
});

function parityRepo(partial: {
  id: number;
  name: string;
  full_name: string;
  stargazers_count: number;
}): {
  id: number;
  name: string;
  full_name: string;
  description: null;
  html_url: string;
  stargazers_count: number;
  language: string;
  topics: string[];
} {
  return {
    description: null,
    html_url: `https://github.com/${partial.full_name}`,
    language: 'TS',
    topics: [],
    ...partial,
  };
}
