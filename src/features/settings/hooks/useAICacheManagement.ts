import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { discoveryAnalysisStorage } from '../../../services/discoveryAnalysisStorage';
import { releaseSummaryCacheStorage } from '../../../services/releaseSummaryCacheStorage';
import { useAppStore } from '../../../store/useAppStore';
import {
  DEFAULT_AI_CACHE_SETTINGS,
  type AICachePolicy,
  type AICacheSettings,
} from '../../../types';

export interface AICacheManagementResult {
  aiCacheSettings: AICacheSettings;
  releaseSummaryCount: number;
  discoveryAnalysisCount: number;
  isClearingReleaseSummary: boolean;
  isClearingDiscoveryAnalysis: boolean;
  setReleaseSummaryPolicy: (patch: Partial<AICachePolicy>) => Promise<void>;
  setDiscoveryAnalysisPolicy: (patch: Partial<AICachePolicy>) => Promise<void>;
  clearReleaseSummaryCache: () => Promise<void>;
  clearDiscoveryAnalysisCache: () => Promise<void>;
}

/**
 * Coordinates AI cache policy updates, live entry counts, and manual cache
 * clearing across stores and IndexedDB storages for settings UI components.
 */
export const useAICacheManagement = (): AICacheManagementResult => {
  const { rawAICacheSettings, setAICacheSettings } = useAppStore(
    useShallow((state) => ({
      rawAICacheSettings: state.aiCacheSettings,
      setAICacheSettings: state.setAICacheSettings,
    })),
  );

  const aiCacheSettings: AICacheSettings = {
    releaseSummary: rawAICacheSettings?.releaseSummary ?? DEFAULT_AI_CACHE_SETTINGS.releaseSummary,
    discoveryAnalysis:
      rawAICacheSettings?.discoveryAnalysis ?? DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis,
  };

  const [releaseSummaryCount, setReleaseSummaryCount] = useState(0);
  const [discoveryAnalysisCount, setDiscoveryAnalysisCount] = useState(0);
  const [isClearingReleaseSummary, setIsClearingReleaseSummary] = useState(false);
  const [isClearingDiscoveryAnalysis, setIsClearingDiscoveryAnalysis] = useState(false);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshReleaseSummaryCount = useCallback(async () => {
    try {
      const count = await releaseSummaryCacheStorage.count();
      if (mountedRef.current) {
        setReleaseSummaryCount(count);
      }
    } catch {
      // Keep previous count on transient storage read failures
    }
  }, []);

  const refreshDiscoveryAnalysisCount = useCallback(async () => {
    try {
      const count = await discoveryAnalysisStorage.count();
      if (mountedRef.current) {
        setDiscoveryAnalysisCount(count);
      }
    } catch {
      // Keep previous count on transient storage read failures
    }
  }, []);

  useEffect(() => {
    void refreshReleaseSummaryCount();
    void refreshDiscoveryAnalysisCount();

    const unsubscribeRelease = releaseSummaryCacheStorage.subscribe(() => {
      void refreshReleaseSummaryCount();
    });
    const unsubscribeDiscovery = discoveryAnalysisStorage.subscribe(() => {
      void refreshDiscoveryAnalysisCount();
    });

    return () => {
      unsubscribeRelease();
      unsubscribeDiscovery();
    };
  }, [refreshReleaseSummaryCount, refreshDiscoveryAnalysisCount]);

  const setReleaseSummaryPolicy = useCallback(
    async (patch: Partial<AICachePolicy>) => {
      setAICacheSettings({ releaseSummary: patch });
      if (
        typeof patch.retentionDays === 'number' &&
        Number.isFinite(patch.retentionDays) &&
        patch.retentionDays > 0
      ) {
        try {
          await releaseSummaryCacheStorage.purgeExpired(patch.retentionDays);
          await refreshReleaseSummaryCount();
        } catch {
          // Non-fatal: periodic maintenance will sweep later
        }
      }
    },
    [setAICacheSettings, refreshReleaseSummaryCount],
  );

  const setDiscoveryAnalysisPolicy = useCallback(
    async (patch: Partial<AICachePolicy>) => {
      setAICacheSettings({ discoveryAnalysis: patch });
      if (
        typeof patch.retentionDays === 'number' &&
        Number.isFinite(patch.retentionDays) &&
        patch.retentionDays > 0
      ) {
        try {
          await discoveryAnalysisStorage.purgeExpired(patch.retentionDays);
          await refreshDiscoveryAnalysisCount();
        } catch {
          // Non-fatal: periodic maintenance will sweep later
        }
      }
    },
    [setAICacheSettings, refreshDiscoveryAnalysisCount],
  );

  const clearReleaseSummaryCache = useCallback(async () => {
    if (mountedRef.current) {
      setIsClearingReleaseSummary(true);
    }
    try {
      await releaseSummaryCacheStorage.clearAll();
      await refreshReleaseSummaryCount();
    } finally {
      if (mountedRef.current) {
        setIsClearingReleaseSummary(false);
      }
    }
  }, [refreshReleaseSummaryCount]);

  const clearDiscoveryAnalysisCache = useCallback(async () => {
    if (mountedRef.current) {
      setIsClearingDiscoveryAnalysis(true);
    }
    try {
      await discoveryAnalysisStorage.clearAll();
      await refreshDiscoveryAnalysisCount();
    } finally {
      if (mountedRef.current) {
        setIsClearingDiscoveryAnalysis(false);
      }
    }
  }, [refreshDiscoveryAnalysisCount]);

  return {
    aiCacheSettings,
    releaseSummaryCount,
    discoveryAnalysisCount,
    isClearingReleaseSummary,
    isClearingDiscoveryAnalysis,
    setReleaseSummaryPolicy,
    setDiscoveryAnalysisPolicy,
    clearReleaseSummaryCache,
    clearDiscoveryAnalysisCache,
  };
};
