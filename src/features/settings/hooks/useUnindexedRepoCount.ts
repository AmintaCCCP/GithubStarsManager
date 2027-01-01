import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { EMBEDDING_FORMAT_VERSION, needsReindex } from '../../../services/vectorSearchService';
import { resolveVectorIndexIdentity } from '../../../constants/builtinOnnxModels';
import {
  LEGACY_EMBEDDING_FORMAT_VERSION,
  isKnownEmbeddingFormatVersion,
  useAppStore,
} from '../../../store/useAppStore';

export interface VectorIndexCounts {
  incrementalTargetCount: number;
  unindexedRepoCount: number;
}

/**
 * Lightweight selector hook computing vector indexing counts without pulling
 * embedding/indexing action dependencies into SettingsPanel's initial chunk.
 */
export const useVectorIndexCounts = (): VectorIndexCounts => {
  const {
    repositories,
    embeddingFormatVersion,
    enabled,
    vectorSearchConfig,
    embeddingConfigs,
    activeEmbeddingConfig,
  } = useAppStore(
    useShallow((store) => ({
      repositories: store.repositories,
      embeddingFormatVersion: store.vectorSearchConfig.embeddingFormatVersion,
      enabled: store.vectorSearchConfig.enabled,
      vectorSearchConfig: store.vectorSearchConfig,
      embeddingConfigs: store.embeddingConfigs,
      activeEmbeddingConfig: store.activeEmbeddingConfig,
    })),
  );

  const currentIdentity = useMemo(() => {
    const activeConfig = embeddingConfigs?.find(
      (config) =>
        config.id === (vectorSearchConfig.embeddingConfigId || activeEmbeddingConfig || ''),
    );
    return resolveVectorIndexIdentity(vectorSearchConfig, activeConfig);
  }, [activeEmbeddingConfig, embeddingConfigs, vectorSearchConfig]);

  const formatVersionChanged = useMemo(() => {
    const storedVersion = isKnownEmbeddingFormatVersion(embeddingFormatVersion)
      ? embeddingFormatVersion
      : LEGACY_EMBEDDING_FORMAT_VERSION;
    return storedVersion < EMBEDDING_FORMAT_VERSION;
  }, [embeddingFormatVersion]);

  return useMemo(() => {
    // 与 selectIndexableRepos 的顺序一致：先按增量谓词筛选，再按 id 去重，
    // 否则同 id 首条无需重建时会漏计第二条待索引记录。mode=null 表示全量目标，
    // 只做分析状态过滤（对应 formatVersionChanged 时的增量目标）。
    const countAfter = (mode: boolean | null): number => {
      const seen = new Set<number>();
      let count = 0;
      for (const repository of repositories) {
        if (!repository.analyzed_at || repository.analysis_failed) continue;
        if (mode !== null && !needsReindex(repository, mode, currentIdentity)) continue;
        if (seen.has(repository.id)) continue;
        seen.add(repository.id);
        count += 1;
      }
      return count;
    };
    return {
      incrementalTargetCount: formatVersionChanged ? countAfter(null) : countAfter(false),
      unindexedRepoCount: enabled ? countAfter(formatVersionChanged) : 0,
    };
  }, [currentIdentity, formatVersionChanged, repositories, enabled]);
};

export const useUnindexedRepoCount = (): number => useVectorIndexCounts().unindexedRepoCount;
