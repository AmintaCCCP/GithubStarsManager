import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { EmbeddingApiType } from '../../../types';
import { EmbeddingClient, VectorSearchService } from '../../../services/vectorSearchService';
import { useT } from '../../../i18n/useT';
import { useAppStore } from '../../../store/useAppStore';
import { vectorIndexingJobController } from '../../../hooks/vectorIndexingJobController';
import { useVectorIndexCounts } from './useUnindexedRepoCount';

export interface EmbeddingDraft {
  apiType: EmbeddingApiType;
  baseUrl: string;
  apiKey: string;
  model: string;
  dimensions: number;
}

export interface VectorWorkerDraft {
  workerUrl: string;
  authToken: string;
}

export interface VectorIndexDraft extends EmbeddingDraft, VectorWorkerDraft {
  indexMode: 'description' | 'readme';
  readmeMaxChars: number;
  /** 每个 embedding 请求的仓库数（缺省 32） */
  batchSize?: number;
  /** 同时发送的 embedding 请求数（缺省 1） */
  embedConcurrency?: number;
}

export interface EmbeddingTestResult {
  success: boolean;
  dimensions: number;
  error?: string;
}

export interface VectorSearchActions {
  testingEmbedding: boolean;
  embeddingTestResult: EmbeddingTestResult | null;
  testingWorker: boolean;
  workerTestResult: {
    success: boolean;
    vectorCount: number;
    dimensions: number;
    error?: string;
  } | null;
  incrementalTargetCount: number;
  unindexedRepoCount: number;
  testEmbedding: (draft: EmbeddingDraft) => Promise<EmbeddingTestResult>;
  resetEmbeddingTest: () => void;
  testWorker: (draft: VectorWorkerDraft) => Promise<void>;
  rebuildIndex: (draft: VectorIndexDraft) => Promise<void>;
  incrementalIndex: (draft: VectorIndexDraft) => Promise<void>;
  abortIndexing: () => void;
}

/**
 * Owns all vector service integration while delegating long-running indexing
 * lifecycle and abort control to the module-level vectorIndexingJobController.
 */
export const useVectorSearchActions = (): VectorSearchActions => {
  const t = useT('app');
  const { setVectorSearchStatus } = useAppStore(
    useShallow((store) => ({
      setVectorSearchStatus: store.setVectorSearchStatus,
    })),
  );
  const [testingEmbedding, setTestingEmbedding] = useState(false);
  const [embeddingTestResult, setEmbeddingTestResult] = useState<{
    success: boolean;
    dimensions: number;
    error?: string;
  } | null>(null);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerTestResult, setWorkerTestResult] = useState<{
    success: boolean;
    vectorCount: number;
    dimensions: number;
    error?: string;
  } | null>(null);
  const embeddingTestRequestRef = useRef(0);

  useEffect(() => vectorIndexingJobController.registerSettingsPanelMount(), []);

  const { incrementalTargetCount, unindexedRepoCount } = useVectorIndexCounts();

  /**
   * Drop any in-flight embedding probe's right to update local state. The
   * probe itself cannot be aborted, but its late result must not overwrite
   * the UI after the draft inputs changed.
   */
  const resetEmbeddingTest = useCallback(() => {
    embeddingTestRequestRef.current += 1;
    setTestingEmbedding(false);
    setEmbeddingTestResult(null);
  }, []);

  const testEmbedding = useCallback(async (draft: EmbeddingDraft): Promise<EmbeddingTestResult> => {
    const requestId = ++embeddingTestRequestRef.current;
    setTestingEmbedding(true);
    setEmbeddingTestResult(null);
    try {
      const result = await new EmbeddingClient({
        id: 'test',
        name: 'test',
        ...draft,
        isActive: true,
      }).testConnection();
      if (embeddingTestRequestRef.current === requestId) {
        setEmbeddingTestResult(result);
      }
      return result;
    } catch (reason) {
      const failedResult: EmbeddingTestResult = {
        success: false,
        dimensions: 0,
        error: reason instanceof Error ? reason.message : String(reason),
      };
      if (embeddingTestRequestRef.current === requestId) {
        setEmbeddingTestResult(failedResult);
      }
      return failedResult;
    } finally {
      if (embeddingTestRequestRef.current === requestId) {
        setTestingEmbedding(false);
      }
    }
  }, []);

  const testWorker = useCallback(
    async (draft: VectorWorkerDraft) => {
      setTestingWorker(true);
      setWorkerTestResult(null);
      try {
        const result = await new VectorSearchService(draft).testConnection();
        setWorkerTestResult(result);
        if (result.success) {
          setVectorSearchStatus({
            connected: true,
            vectorCount: result.vectorCount,
            dimensions: result.dimensions,
          });
        }
      } catch (reason) {
        setWorkerTestResult({
          success: false,
          vectorCount: 0,
          dimensions: 0,
          error: reason instanceof Error ? reason.message : String(reason),
        });
      } finally {
        setTestingWorker(false);
      }
    },
    [setVectorSearchStatus],
  );

  const rebuildIndex = useCallback(
    (draft: VectorIndexDraft) =>
      vectorIndexingJobController.startIndex({ draft, incremental: false, t }),
    [t],
  );
  const incrementalIndex = useCallback(
    (draft: VectorIndexDraft) =>
      vectorIndexingJobController.startIndex({ draft, incremental: true, t }),
    [t],
  );
  const abortIndexing = useCallback(() => {
    vectorIndexingJobController.abortIndexing();
  }, []);

  return {
    testingEmbedding,
    embeddingTestResult,
    testingWorker,
    workerTestResult,
    incrementalTargetCount,
    unindexedRepoCount,
    testEmbedding,
    resetEmbeddingTest,
    testWorker,
    rebuildIndex,
    incrementalIndex,
    abortIndexing,
  };
};
