import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  getRepository,
  getRepositoryCount,
  getRepositories,
  getRepoEvidence,
  getReleaseNotes,
  getSnippet,
  getStats,
  getVectorAvailability,
  findSimilarRepositories,
  listCategories,
  listReleases,
  saveLocalSnippet,
  searchRepos,
  searchSnippets,
  updateRepoCuration,
  vectorSearch,
} from './provider.js';
import { projectRepoForAgent } from './repoSearch.js';
import { redactMcpPayload } from './redact.js';
import {
  DEFAULT_BACKEND_MCP_DOMAINS,
  SUPPORTED_BACKEND_MCP_WRITE_POLICIES,
  getMcpDomains,
  getMcpWritePolicy,
  isMcpRedactSensitive,
  type McpToolDomainConfig,
  type McpWriteApprovalPolicy,
} from './settings.js';
import { MCP_SERVER_VERSION } from './version.js';

const REPOS_MCP_TOOLS = [
  'gsm_search_repos',
  'gsm_get_repo',
  'gsm_get_repos',
  'gsm_get_repo_evidence',
  'gsm_list_categories',
  'gsm_list_repos_by_category',
  'gsm_stats',
] as const;
const CONDITIONAL_MCP_TOOLS = ['gsm_find_similar_repos', 'gsm_vector_search'] as const;
const RELEASES_MCP_TOOLS = ['gsm_list_releases', 'gsm_get_release_notes'] as const;
const SNIPPETS_MCP_TOOLS = ['gsm_search_snippets', 'gsm_get_snippet'] as const;
const CURATION_WRITE_MCP_TOOLS = ['gsm_update_repo_curation', 'gsm_save_local_snippet'] as const;

export interface McpToolAvailabilityOptions {
  domains?: Partial<McpToolDomainConfig>;
  writePolicy?: McpWriteApprovalPolicy;
}

/**
 * conditionalTools lists vector-gated tools even when they are unavailable;
 * availableTools is the exact set registered for the current configuration.
 */
export function getMcpToolAvailability(
  vectorAvailable: boolean,
  options?: McpToolAvailabilityOptions,
): {
  availableTools: string[];
  conditionalTools: string[];
  enabledDomains: string[];
  unavailableDomains: string[];
} {
  const domains: McpToolDomainConfig = {
    ...DEFAULT_BACKEND_MCP_DOMAINS,
    ...(options?.domains ?? getMcpDomains()),
    localWorkspace: false,
  };
  const writePolicy = options?.writePolicy ?? getMcpWritePolicy();
  const writeEnabled = domains.curationWrite && writePolicy === 'safe_auto';

  const availableTools: string[] = ['gsm_status'];
  const enabledDomains: string[] = [];

  if (domains.repos) {
    enabledDomains.push('repos');
    availableTools.push(...REPOS_MCP_TOOLS);
    if (vectorAvailable) {
      availableTools.push(...CONDITIONAL_MCP_TOOLS);
    }
  }
  if (domains.releases) {
    enabledDomains.push('releases');
    availableTools.push(...RELEASES_MCP_TOOLS);
  }
  if (domains.snippets) {
    enabledDomains.push('snippets');
    availableTools.push(...SNIPPETS_MCP_TOOLS);
  }
  if (writeEnabled) {
    enabledDomains.push('curationWrite');
    availableTools.push(...CURATION_WRITE_MCP_TOOLS);
  }

  return {
    availableTools,
    conditionalTools: [...CONDITIONAL_MCP_TOOLS],
    enabledDomains,
    unavailableDomains: ['localWorkspace'],
  };
}

function textResult(data: unknown) {
  const payload = isMcpRedactSensitive() ? redactMcpPayload(data) : data;
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

function errorResult(data: unknown) {
  const payload = isMcpRedactSensitive() ? redactMcpPayload(data) : data;
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    isError: true as const,
  };
}

function checkDomainAccess(
  domain: 'repos' | 'releases' | 'snippets' | 'curationWrite',
  tool: string,
) {
  const currentDomains = getMcpDomains();
  if (!currentDomains[domain]) {
    return errorResult({
      error: 'domain_disabled',
      domain,
      tool,
      message: `MCP tool domain "${domain}" is currently disabled.`,
    });
  }
  if (domain === 'curationWrite') {
    const currentWritePolicy = getMcpWritePolicy();
    if (currentWritePolicy === 'disabled') {
      return errorResult({
        error: 'write_disabled',
        domain: 'curationWrite',
        tool,
        writePolicy: currentWritePolicy,
        message: 'Controlled curation write mode is disabled by writePolicy ("disabled").',
      });
    }
    if (currentWritePolicy === 'confirm') {
      return errorResult({
        error: 'write_confirmation_required',
        domain: 'curationWrite',
        tool,
        writePolicy: currentWritePolicy,
        message:
          'Direct backend MCP connections do not support the interactive approval queue. Switch writePolicy to "safe_auto" or use Desktop Electron local mode to review and confirm changes.',
      });
    }
  }
  return null;
}

export function registerMcpTools(server: McpServer): void {
  const domains = getMcpDomains();
  const writePolicy = getMcpWritePolicy();
  const writeEnabled = domains.curationWrite && writePolicy === 'safe_auto';

  server.registerTool(
    'gsm_status',
    {
      description:
        'Get GithubStarsManager MCP status: repo count, enabled domains, vector availability, and version.',
    },
    async () => {
      const repositoryCount = getRepositoryCount();
      const vector = getVectorAvailability();
      const currentDomains = getMcpDomains();
      const currentWritePolicy = getMcpWritePolicy();
      const toolAvailability = getMcpToolAvailability(vector.available, {
        domains: currentDomains,
        writePolicy: currentWritePolicy,
      });
      return textResult({
        name: 'github-stars-manager',
        version: MCP_SERVER_VERSION,
        mode: 'backend-sqlite',
        repositoryCount,
        redactSensitive: isMcpRedactSensitive(),
        domains: currentDomains,
        writePolicy: currentWritePolicy,
        supportedWritePolicies: [...SUPPORTED_BACKEND_MCP_WRITE_POLICIES],
        vector: {
          available: vector.available,
          reason: vector.reason,
          embeddingModel: vector.embeddingModel,
        },
        toolsNote: vector.available
          ? 'gsm_vector_search is available; localWorkspace domain is desktop Electron-only'
          : 'gsm_find_similar_repos and gsm_vector_search are not listed until vector search is configured and enabled; localWorkspace domain is desktop Electron-only',
        ...toolAvailability,
      });
    },
  );

  if (domains.repos) {
    server.registerTool(
      'gsm_search_repos',
      {
        description:
          'Keyword search over starred repositories including AI summaries/tags and custom fields. Supports filters and pagination.',
        inputSchema: {
          query: z.string().optional().describe('Keyword query (AND of words)'),
          languages: z.array(z.string()).optional(),
          tags: z.array(z.string()).optional(),
          platforms: z.array(z.string()).optional(),
          licenses: z
            .array(z.string())
            .optional()
            .describe(
              'SPDX id list (e.g. ["MIT","Apache-2.0"]); use "__NO_LICENSE__" for repos with no license',
            ),
          category: z.string().optional().describe('custom_category exact match'),
          minStars: z.number().optional(),
          maxStars: z.number().optional(),
          isAnalyzed: z.boolean().optional(),
          isSubscribed: z.boolean().optional(),
          healthArchived: z
            .boolean()
            .optional()
            .describe(
              'Repository Health fact filter: true = only archived repositories, false = only non-archived',
            ),
          healthRecentActivity: z
            .boolean()
            .optional()
            .describe('Repository Health fact filter: true = pushed within the last 12 months'),
          healthHasLicense: z
            .boolean()
            .optional()
            .describe(
              'Repository Health fact filter: true = has a declared SPDX license, false = no declared license',
            ),
          sortBy: z.enum(['stars', 'updated', 'name', 'starred', 'created']).optional(),
          sortOrder: z.enum(['asc', 'desc']).optional(),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().min(0).optional(),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('repos', 'gsm_search_repos');
        if (denied) return denied;
        const result = searchRepos({
          query: args.query,
          languages: args.languages,
          tags: args.tags,
          platforms: args.platforms,
          licenses: args.licenses,
          category: args.category,
          minStars: args.minStars,
          maxStars: args.maxStars,
          isAnalyzed: args.isAnalyzed,
          isSubscribed: args.isSubscribed,
          healthArchived: args.healthArchived,
          healthRecentActivity: args.healthRecentActivity,
          healthHasLicense: args.healthHasLicense,
          sortBy: args.sortBy,
          sortOrder: args.sortOrder,
          limit: args.limit,
          offset: args.offset,
        });
        return textResult(result);
      },
    );

    server.registerTool(
      'gsm_get_repo',
      {
        description:
          'Get one repository by numeric id or full_name (e.g. owner/repo). Returns processed AI fields, notes, alias, and adoption status.',
        inputSchema: {
          idOrFullName: z.string().describe('Repository id or full_name'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('repos', 'gsm_get_repo');
        if (denied) return denied;
        const repo = getRepository(args.idOrFullName);
        if (!repo) {
          return textResult({ error: 'not_found', idOrFullName: args.idOrFullName });
        }
        return textResult(projectRepoForAgent(repo, { summaryMaxChars: 2000 }));
      },
    );

    server.registerTool(
      'gsm_get_repos',
      {
        description:
          'Get multiple starred repositories by numeric id or full_name. Preserves input order and reports partial not_found results.',
        inputSchema: {
          idsOrFullNames: z
            .array(z.string().trim().min(1))
            .min(1)
            .max(50)
            .describe('One to 50 repository ids or full_name values'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('repos', 'gsm_get_repos');
        if (denied) return denied;
        return textResult(getRepositories(args.idsOrFullNames));
      },
    );

    server.registerTool(
      'gsm_get_repo_evidence',
      {
        description:
          'Get deterministic local evidence for one repository, including the latest cached release when present. Does not call GitHub or infer missing fields.',
        inputSchema: {
          idOrFullName: z.string().trim().min(1).describe('Repository id or full_name'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('repos', 'gsm_get_repo_evidence');
        if (denied) return denied;
        return textResult(getRepoEvidence(args.idOrFullName));
      },
    );

    server.registerTool(
      'gsm_list_categories',
      {
        description: 'List custom categories stored in GithubStarsManager.',
      },
      async () => {
        const denied = checkDomainAccess('repos', 'gsm_list_categories');
        if (denied) return denied;
        return textResult({ categories: listCategories() });
      },
    );

    server.registerTool(
      'gsm_list_repos_by_category',
      {
        description: 'List repositories in a custom_category with pagination.',
        inputSchema: {
          category: z.string().describe('custom_category value'),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().min(0).optional(),
          healthArchived: z
            .boolean()
            .optional()
            .describe(
              'Repository Health fact filter: true = only archived repositories, false = only non-archived',
            ),
          healthRecentActivity: z
            .boolean()
            .optional()
            .describe('Repository Health fact filter: true = pushed within the last 12 months'),
          healthHasLicense: z
            .boolean()
            .optional()
            .describe(
              'Repository Health fact filter: true = has a declared SPDX license, false = no declared license',
            ),
          sortBy: z.enum(['stars', 'updated', 'name', 'starred', 'created']).optional(),
          sortOrder: z.enum(['asc', 'desc']).optional(),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('repos', 'gsm_list_repos_by_category');
        if (denied) return denied;
        const result = searchRepos({
          category: args.category,
          limit: args.limit,
          offset: args.offset,
          healthArchived: args.healthArchived,
          healthRecentActivity: args.healthRecentActivity,
          healthHasLicense: args.healthHasLicense,
          sortBy: args.sortBy,
          sortOrder: args.sortOrder,
        });
        return textResult(result);
      },
    );

    server.registerTool(
      'gsm_stats',
      {
        description: 'Aggregate stats over starred repositories (language, analysis, tags).',
      },
      async () => {
        const denied = checkDomainAccess('repos', 'gsm_stats');
        if (denied) return denied;
        return textResult(getStats());
      },
    );

    // Only list vector tools when vector search is fully configured
    const vector = getVectorAvailability();
    if (vector.available) {
      server.registerTool(
        'gsm_find_similar_repos',
        {
          description:
            'Find semantically similar starred repositories using the existing vector index. The source repository is excluded and results use local structured metadata.',
          inputSchema: {
            idOrFullName: z.string().trim().min(1).describe('Source repository id or full_name'),
            topK: z.number().min(1).max(50).optional(),
            threshold: z.number().min(0).max(1).optional(),
          },
        },
        async (args) => {
          const denied = checkDomainAccess('repos', 'gsm_find_similar_repos');
          if (denied) return denied;
          return textResult(
            await findSimilarRepositories(args.idOrFullName, {
              topK: args.topK,
              threshold: args.threshold,
            }),
          );
        },
      );

      server.registerTool(
        'gsm_vector_search',
        {
          description:
            'Semantic vector search over indexed stars (requires vector search configured in the app).',
          inputSchema: {
            query: z.string().min(1).describe('Natural language query'),
            topK: z.number().min(1).max(50).optional(),
            threshold: z.number().min(0).max(1).optional(),
            languages: z.array(z.string()).optional(),
            tags: z.array(z.string()).optional(),
            platforms: z.array(z.string()).optional(),
            licenses: z
              .array(z.string())
              .optional()
              .describe('SPDX id list; use "__NO_LICENSE__" for repos with no license'),
            category: z.string().optional(),
            minStars: z.number().optional(),
            maxStars: z.number().optional(),
            isAnalyzed: z.boolean().optional(),
            isSubscribed: z.boolean().optional(),
          },
        },
        async (args) => {
          const denied = checkDomainAccess('repos', 'gsm_vector_search');
          if (denied) return denied;
          const result = await vectorSearch(args.query, {
            topK: args.topK,
            threshold: args.threshold,
            languages: args.languages,
            tags: args.tags,
            platforms: args.platforms,
            licenses: args.licenses,
            category: args.category,
            minStars: args.minStars,
            maxStars: args.maxStars,
            isAnalyzed: args.isAnalyzed,
            isSubscribed: args.isSubscribed,
          });
          return textResult(result);
        },
      );
    }
  }

  if (domains.releases) {
    server.registerTool(
      'gsm_list_releases',
      {
        description:
          'List cached GitHub releases for subscribed repositories with optional repository and prerelease filters.',
        inputSchema: {
          idOrFullName: z
            .string()
            .optional()
            .describe('Optional repository id or full_name filter'),
          prerelease: z.boolean().optional(),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().min(0).optional(),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('releases', 'gsm_list_releases');
        if (denied) return denied;
        return textResult(listReleases(args));
      },
    );

    server.registerTool(
      'gsm_get_release_notes',
      {
        description:
          'Get cached release changelog body and asset summaries by releaseId or repository + tagName (defaults to latest release).',
        inputSchema: {
          idOrFullName: z.string().optional().describe('Repository id or full_name'),
          tagName: z.string().optional().describe('Release tag_name (e.g. v1.2.0)'),
          releaseId: z.number().optional().describe('Numeric release id'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('releases', 'gsm_get_release_notes');
        if (denied) return denied;
        return textResult(getReleaseNotes(args));
      },
    );
  }

  if (domains.snippets) {
    server.registerTool(
      'gsm_search_snippets',
      {
        description:
          'Search personal GitHub Gists and local code snippets stored in GithubStarsManager.',
        inputSchema: {
          query: z
            .string()
            .optional()
            .describe('Keyword query across description, filenames, and content'),
          scope: z.enum(['all', 'github', 'local']).optional(),
          language: z.string().optional(),
          limit: z.number().min(1).max(100).optional(),
          offset: z.number().min(0).optional(),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('snippets', 'gsm_search_snippets');
        if (denied) return denied;
        return textResult(searchSnippets(args));
      },
    );

    server.registerTool(
      'gsm_get_snippet',
      {
        description: 'Get full content of a GitHub Gist or local code snippet by id.',
        inputSchema: {
          id: z.string().trim().min(1).describe('Gist or local snippet id'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('snippets', 'gsm_get_snippet');
        if (denied) return denied;
        return textResult(getSnippet(args.id));
      },
    );
  }

  if (writeEnabled) {
    server.registerTool(
      'gsm_update_repo_curation',
      {
        description:
          'Controlled local curation write: update local category, custom tags, custom notes, alias, or adoption status for a starred repository. Non-destructive; supports expectedUpdatedAt optimistic lock.',
        inputSchema: {
          idOrFullName: z.string().trim().min(1).describe('Repository id or full_name'),
          custom_category: z.string().optional(),
          custom_tags: z.array(z.string()).optional(),
          custom_notes: z.string().optional(),
          custom_alias: z.string().optional(),
          adoption_status: z.enum(['inbox', 'evaluating', 'adopted', 'rejected']).optional(),
          expectedUpdatedAt: z.string().optional().describe('Optional optimistic lock timestamp'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('curationWrite', 'gsm_update_repo_curation');
        if (denied) return denied;
        return textResult(updateRepoCuration(args));
      },
    );

    server.registerTool(
      'gsm_save_local_snippet',
      {
        description:
          'Controlled local curation write: create or update a local code snippet. Never deletes or modifies remote GitHub Gists.',
        inputSchema: {
          id: z.string().optional().describe('Optional existing local snippet id to update'),
          filename: z.string().trim().min(1),
          content: z.string().min(1),
          language: z.string().optional(),
          description: z.string().optional(),
          expectedUpdatedAt: z.string().optional().describe('Optional optimistic lock timestamp'),
        },
      },
      async (args) => {
        const denied = checkDomainAccess('curationWrite', 'gsm_save_local_snippet');
        if (denied) return denied;
        return textResult(saveLocalSnippet(args));
      },
    );
  }
}
