export const AI_CACHE_RETENTION_OPTIONS = [7, 30, 90, 180, 365, 0] as const;

export interface AICachePolicy {
  enabled: boolean;
  retentionDays: number;
}

export interface AICacheSettings {
  releaseSummary: AICachePolicy;
  discoveryAnalysis: AICachePolicy;
}

export const DEFAULT_AI_CACHE_SETTINGS: AICacheSettings = {
  releaseSummary: { enabled: true, retentionDays: 30 },
  discoveryAnalysis: { enabled: true, retentionDays: 30 },
};
