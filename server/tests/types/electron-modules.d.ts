declare module '*/electron/mcpLocalServer.js' {
  export interface ElectronMcpToolDefinition {
    name: string;
    inputSchema?: { properties?: Record<string, unknown> };
  }
  export function getMcpToolDefinitions(vectorAvailable: boolean): ElectronMcpToolDefinition[];
  export function getMcpToolAvailability(vectorAvailable: boolean): Record<string, unknown>;
  const _default: {
    getMcpToolDefinitions: typeof getMcpToolDefinitions;
    getMcpToolAvailability: typeof getMcpToolAvailability;
  };
  export default _default;
}

declare module '*/electron/mcpDiscovery.js' {
  export function buildRepoEvidence(
    repo: Record<string, unknown>,
    latestRelease: Record<string, unknown> | null,
  ): {
    evidence: {
      evidenceFreshness: Record<string, unknown>;
    };
  };
  export function searchRepositories(
    repos: Array<Record<string, unknown>>,
    filters: Record<string, unknown>,
  ): {
    limit: number;
    items: Array<{ full_name: string }>;
  };
}

declare module '*/electron/repoHealth.js' {
  export function deriveRepositoryHealthFacts(
    repo: Record<string, unknown>,
    releases: Array<Record<string, unknown>> | undefined,
    now: number,
  ): {
    signals: string[];
    archived: boolean | null;
    release_count: number | null;
  };
}
