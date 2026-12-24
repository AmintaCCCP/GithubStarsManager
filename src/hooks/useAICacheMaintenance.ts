import { useEffect } from 'react';
import { discoveryAnalysisStorage } from '../services/discoveryAnalysisStorage';
import { releaseSummaryCacheStorage } from '../services/releaseSummaryCacheStorage';
import { useAppStore } from '../store/useAppStore';
import { DEFAULT_AI_CACHE_SETTINGS } from '../types';

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Runs expired AI cache cleanup after store hydration and repeats every 6 hours.
 */
export const useAICacheMaintenance = (hasHydrated: boolean): void => {
  const releaseSummaryRetentionDays = useAppStore(
    (state) =>
      state.aiCacheSettings?.releaseSummary?.retentionDays ??
      DEFAULT_AI_CACHE_SETTINGS.releaseSummary.retentionDays,
  );
  const discoveryAnalysisRetentionDays = useAppStore(
    (state) =>
      state.aiCacheSettings?.discoveryAnalysis?.retentionDays ??
      DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis.retentionDays,
  );

  useEffect(() => {
    if (!hasHydrated) return;

    const runSweep = () => {
      if (releaseSummaryRetentionDays > 0) {
        void releaseSummaryCacheStorage.purgeExpired(releaseSummaryRetentionDays).catch(() => {
          // Non-fatal background cache maintenance
        });
      }
      if (discoveryAnalysisRetentionDays > 0) {
        void discoveryAnalysisStorage.purgeExpired(discoveryAnalysisRetentionDays).catch(() => {
          // Non-fatal background cache maintenance
        });
      }
    };

    runSweep();

    if (releaseSummaryRetentionDays <= 0 && discoveryAnalysisRetentionDays <= 0) {
      return;
    }

    const timer = setInterval(runSweep, SWEEP_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [hasHydrated, releaseSummaryRetentionDays, discoveryAnalysisRetentionDays]);
};
