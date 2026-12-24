import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  getRepository,
  getRepositoryCount,
  getRepositories,
  getRepoEvidence,
  getStats,
  getVectorAvailability,
  findSimilarRepositories,
  listCategories,
  searchRepos,
  vectorSearch,
} from './provider.js';
import { projectRepoForAgent } from './repoSearch.js';
import { MCP_SERVER_VERSION } from './version.js';

const ALWAYS_AVAILABLE_MCP_TOOLS = [
  'gsm_status',
  'gsm_search_repos',
  'gsm_get_repo',
  'gsm_get_repos',
  'gsm_get_repo_evidence',
  'gsm_list_categories',
  'gsm_list_repos_by_category',
  'gsm_stats',
] as const;
const CONDITIONAL_MCP_TOOLS = ['gsm_find_similar_repos', 'gsm_vector_search'] as const;

/**
 * conditionalTools lists vector-gated tools even when they are unavailable;
 * availableTools is the exact set registered for the current configuration.
 */
export function getMcpToolAvailability(vectorAvailable: boolean): {
  availableTools: string[];
  conditionalTools: string[];
} {
  return {
    availableTools: [
      ...ALWAYS_AVAILABLE_MCP_TOOLS,
      ...(vectorAvailable ? CONDITIONAL_MCP_TOOLS : []),
    ],
    conditionalTools: [...CONDITIONAL_MCP_TOOLS],
  };
}

function textResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

export function registerMcpTools(server: McpServer): void {
  server.registerTool(
    'gsm_status',
    {
      description:
        'Get GithubStarsManager MCP status: repo count, vector availability, and version.',
    },
    async () => {
      const repositoryCount = getRepositoryCount();
      const vector = getVectorAvailability();
      const toolAvailability = getMcpToolAvailability(vector.available);
      return textResult({
        name: 'github-stars-manager',
        version: MCP_SERVER_VERSION,
        mode: 'backend-sqlite',
        repositoryCount,
        vector: {
          available: vector.available,
          reason: vector.reason,
          embeddingModel: vector.embeddingModel,
        },
        toolsNote: vector.available
          ? 'gsm_vector_search is available'
          : 'gsm_find_similar_repos and gsm_vector_search are not listed until vector search is configured and enabled',
        ...toolAvailability,
      });
    },
  );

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
        'Get one repository by numeric id or full_name (e.g. owner/repo). Returns processed AI fields.',
      inputSchema: {
        idOrFullName: z.string().describe('Repository id or full_name'),
      },
    },
    async (args) => {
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
    async (args) => textResult(getRepositories(args.idsOrFullNames)),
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
    async (args) => textResult(getRepoEvidence(args.idOrFullName)),
  );

  server.registerTool(
    'gsm_list_categories',
    {
      description: 'List custom categories stored in GithubStarsManager.',
    },
    async () => textResult({ categories: listCategories() }),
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
    async () => textResult(getStats()),
  );

  // Only list vector tool when vector search is fully configured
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
      async (args) =>
        textResult(
          await findSimilarRepositories(args.idOrFullName, {
            topK: args.topK,
            threshold: args.threshold,
          }),
        ),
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
