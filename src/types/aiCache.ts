export const AI_CACHE_RETENTION_OPTIONS = [7, 30, 90, 180, 365, 0] as const;

const POSITIVE_AI_CACHE_RETENTION_OPTIONS = AI_CACHE_RETENTION_OPTIONS.filter(
  (days): days is Exclude<(typeof AI_CACHE_RETENTION_OPTIONS)[number], 0> => days > 0,
);

/** 将任意保留天数对齐到受支持的下拉选项（0 表示按容量上限清理，不按时间过期）。 */
export const snapAICacheRetentionDays = (days: number): number => {
  if (!Number.isFinite(days)) return 30;
  const clamped = Math.min(365, Math.max(0, Math.round(days)));
  if (clamped <= 0) return 0;
  if ((AI_CACHE_RETENTION_OPTIONS as readonly number[]).includes(clamped)) {
    return clamped;
  }
  let closest = POSITIVE_AI_CACHE_RETENTION_OPTIONS[0];
  let minDiff = Math.abs(closest - clamped);
  for (const option of POSITIVE_AI_CACHE_RETENTION_OPTIONS) {
    const diff = Math.abs(option - clamped);
    if (diff < minDiff) {
      minDiff = diff;
      closest = option;
    }
  }
  return closest;
};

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
