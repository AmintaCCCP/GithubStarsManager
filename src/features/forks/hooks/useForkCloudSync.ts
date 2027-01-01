import { useCallback, useRef, useState } from 'react';
import type { ForkRepo } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { logger } from '../../../services/logger';
import {
  MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
  classifyCloudSyncError,
  generateCloudSyncWorkflowYaml,
  getForkCloudSyncSkipReason,
  getForkUpstreamFullName,
  type ClassifiedCloudSyncError,
  type CloudSyncConflictStrategy,
  type CloudSyncSkipReason,
  type CloudSyncWorkflowConfig,
} from '../application/forkCloudSyncWorkflow';

export type WorkflowScopeStatus = 'idle' | 'checking' | 'granted' | 'missing' | 'unknown';

export interface WorkflowScopeState {
  status: WorkflowScopeStatus;
  scopes: string[] | null;
}

export interface RemoteWorkflowState {
  isLoading: boolean;
  exists: boolean;
  sha: string | null;
  content: string | null;
  htmlUrl: string | null;
  error: ClassifiedCloudSyncError | null;
}

export type BatchCloudSyncItemStatus =
  'pending' | 'running' | 'installed' | 'updated' | 'skipped' | 'permission_denied' | 'failed';

export interface BatchCloudSyncItemResult {
  forkId: number;
  fullName: string;
  branch: string;
  status: BatchCloudSyncItemStatus;
  skipReason?: CloudSyncSkipReason;
  errorKind?: ClassifiedCloudSyncError['kind'];
  errorMessage?: string;
}

export interface BatchCloudSyncState {
  isRunning: boolean;
  items: BatchCloudSyncItemResult[];
  completedCount: number;
  totalCount: number;
}

const INITIAL_REMOTE_STATE: RemoteWorkflowState = {
  isLoading: false,
  exists: false,
  sha: null,
  content: null,
  htmlUrl: null,
  error: null,
};

const INITIAL_BATCH_STATE: BatchCloudSyncState = {
  isRunning: false,
  items: [],
  completedCount: 0,
  totalCount: 0,
};

export function useForkCloudSync() {
  const githubToken = useAppStore((state) => state.githubToken);
  const storeForks = useAppStore((state) => state.forks);

  const [scopeCheck, setScopeCheck] = useState<WorkflowScopeState>({
    status: 'idle',
    scopes: null,
  });
  const [remoteFile, setRemoteFile] = useState<RemoteWorkflowState>(INITIAL_REMOTE_STATE);
  const [branches, setBranches] = useState<string[]>([]);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUninstalling, setIsUninstalling] = useState(false);
  const [submitError, setSubmitError] = useState<ClassifiedCloudSyncError | null>(null);
  const [batchState, setBatchState] = useState<BatchCloudSyncState>(INITIAL_BATCH_STATE);

  const remoteRequestIdRef = useRef(0);
  const branchRequestIdRef = useRef(0);
  const scopeRequestIdRef = useRef(0);

  const checkScope = useCallback(async (): Promise<WorkflowScopeState> => {
    const requestId = ++scopeRequestIdRef.current;
    if (!githubToken) {
      const next: WorkflowScopeState = { status: 'missing', scopes: null };
      if (requestId === scopeRequestIdRef.current) {
        setScopeCheck(next);
      }
      return next;
    }
    setScopeCheck({ status: 'checking', scopes: null });
    try {
      const api = createGitHubApiService(githubToken);
      const result = await api.checkWorkflowScope();
      const next: WorkflowScopeState = { status: result.status, scopes: result.scopes };
      if (requestId === scopeRequestIdRef.current) {
        setScopeCheck(next);
      }
      return next;
    } catch (error) {
      logger.warn('forkCloudSync', 'Failed to preflight PAT workflow scope', error);
      const next: WorkflowScopeState = { status: 'unknown', scopes: null };
      if (requestId === scopeRequestIdRef.current) {
        setScopeCheck(next);
      }
      return next;
    }
  }, [githubToken]);

  const loadRemoteWorkflow = useCallback(
    async (fork: ForkRepo, branch?: string): Promise<RemoteWorkflowState> => {
      const requestId = ++remoteRequestIdRef.current;
      if (!githubToken) {
        const next: RemoteWorkflowState = {
          ...INITIAL_REMOTE_STATE,
          error: { kind: 'permission_missing', status: 403, message: 'Missing GitHub token' },
        };
        setRemoteFile(next);
        return next;
      }

      setRemoteFile((prev) => ({ ...prev, isLoading: true, error: null }));
      try {
        const api = createGitHubApiService(githubToken);
        const targetRef = branch || fork.default_branch || 'main';
        const snapshot = await api.getWorkflowFileContent(
          fork.owner.login,
          fork.name,
          MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
          targetRef,
        );
        const next: RemoteWorkflowState = {
          isLoading: false,
          exists: snapshot.exists,
          sha: snapshot.sha,
          content: snapshot.content,
          htmlUrl: snapshot.htmlUrl,
          error: null,
        };
        if (requestId === remoteRequestIdRef.current) {
          setRemoteFile(next);
        }
        return next;
      } catch (error) {
        const classified = classifyCloudSyncError(error);
        const next: RemoteWorkflowState = {
          isLoading: false,
          exists: false,
          sha: null,
          content: null,
          htmlUrl: null,
          error: classified,
        };
        if (requestId === remoteRequestIdRef.current) {
          setRemoteFile(next);
        }
        return next;
      }
    },
    [githubToken],
  );

  const loadBranches = useCallback(
    async (fork: ForkRepo): Promise<string[]> => {
      const requestId = ++branchRequestIdRef.current;
      const defaultBranch = fork.default_branch || 'main';
      if (!githubToken) {
        setBranches([defaultBranch]);
        return [defaultBranch];
      }
      setIsLoadingBranches(true);
      try {
        const api = createGitHubApiService(githubToken);
        const fetched = await api.getBranches(fork.owner.login, fork.name);
        const unique = Array.from(new Set([defaultBranch, ...fetched])).filter(Boolean);
        if (requestId === branchRequestIdRef.current) {
          setBranches(unique);
          setIsLoadingBranches(false);
        }
        return unique;
      } catch {
        if (requestId === branchRequestIdRef.current) {
          setBranches([defaultBranch]);
          setIsLoadingBranches(false);
        }
        return [defaultBranch];
      }
    },
    [githubToken],
  );

  const installOrUpdateSingle = useCallback(
    async (
      fork: ForkRepo,
      config: CloudSyncWorkflowConfig,
      currentSha?: string | null,
    ): Promise<
      { ok: true; sha: string; updated: boolean } | { ok: false; error: ClassifiedCloudSyncError }
    > => {
      if (!githubToken) {
        const err: ClassifiedCloudSyncError = {
          kind: 'permission_missing',
          status: 403,
          message: 'Missing GitHub token',
        };
        setSubmitError(err);
        return { ok: false, error: err };
      }

      setIsSubmitting(true);
      setSubmitError(null);
      try {
        const api = createGitHubApiService(githubToken);
        const yaml = generateCloudSyncWorkflowYaml(config);
        const isUpdate = Boolean(currentSha);
        const result = await api.upsertWorkflowFile(
          fork.owner.login,
          fork.name,
          MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
          {
            content: yaml,
            message: isUpdate
              ? 'chore(gsm): update cloud upstream sync workflow'
              : 'chore(gsm): add cloud upstream sync workflow',
            branch: config.targetBranch,
            sha: currentSha || undefined,
          },
        );
        setRemoteFile({
          isLoading: false,
          exists: true,
          sha: result.sha,
          content: yaml,
          htmlUrl: result.htmlUrl,
          error: null,
        });
        return { ok: true, sha: result.sha, updated: isUpdate };
      } catch (error) {
        const classified = classifyCloudSyncError(error);
        setSubmitError(classified);
        return { ok: false, error: classified };
      } finally {
        setIsSubmitting(false);
      }
    },
    [githubToken],
  );

  const uninstallSingle = useCallback(
    async (
      fork: ForkRepo,
      branch: string,
      sha: string,
    ): Promise<{ ok: true } | { ok: false; error: ClassifiedCloudSyncError }> => {
      if (!githubToken) {
        const err: ClassifiedCloudSyncError = {
          kind: 'permission_missing',
          status: 403,
          message: 'Missing GitHub token',
        };
        setSubmitError(err);
        return { ok: false, error: err };
      }

      setIsUninstalling(true);
      setSubmitError(null);
      try {
        const api = createGitHubApiService(githubToken);
        await api.deleteWorkflowFile(
          fork.owner.login,
          fork.name,
          MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
          {
            sha,
            branch,
            message: 'chore(gsm): remove cloud upstream sync workflow',
          },
        );
        setRemoteFile({
          isLoading: false,
          exists: false,
          sha: null,
          content: null,
          htmlUrl: null,
          error: null,
        });
        return { ok: true };
      } catch (error) {
        const classified = classifyCloudSyncError(error);
        setSubmitError(classified);
        return { ok: false, error: classified };
      } finally {
        setIsUninstalling(false);
      }
    },
    [githubToken],
  );

  const runBatchInstall = useCallback(
    async (
      targetForks: readonly ForkRepo[],
      options: {
        cron: string;
        conflictStrategy: CloudSyncConflictStrategy;
      },
    ): Promise<BatchCloudSyncItemResult[]> => {
      if (targetForks.length === 0) return [];

      const initialItems: BatchCloudSyncItemResult[] = targetForks.map((fork) => {
        const skipReason = getForkCloudSyncSkipReason(fork);
        return {
          forkId: fork.id,
          fullName: fork.full_name,
          branch: fork.default_branch || 'main',
          status: skipReason ? 'skipped' : 'pending',
          skipReason: skipReason ?? undefined,
        };
      });

      const initialCompleted = initialItems.filter((item) => item.status === 'skipped').length;
      setBatchState({
        isRunning: true,
        items: initialItems,
        completedCount: initialCompleted,
        totalCount: initialItems.length,
      });

      const results = [...initialItems];
      const api = githubToken ? createGitHubApiService(githubToken) : null;

      for (let i = 0; i < targetForks.length; i += 1) {
        const fork = targetForks[i];
        if (results[i].status === 'skipped') continue;

        results[i] = { ...results[i], status: 'running' };
        setBatchState((prev) => ({ ...prev, items: [...results] }));

        if (!api) {
          results[i] = {
            ...results[i],
            status: 'permission_denied',
            errorKind: 'permission_missing',
            errorMessage: 'Missing GitHub token',
          };
          setBatchState((prev) => ({
            ...prev,
            items: [...results],
            completedCount: prev.completedCount + 1,
          }));
          continue;
        }

        try {
          const targetBranch = fork.default_branch || 'main';
          const upstreamRepository = getForkUpstreamFullName(fork);
          const existing = await api.getWorkflowFileContent(
            fork.owner.login,
            fork.name,
            MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
            targetBranch,
          );
          const yaml = generateCloudSyncWorkflowYaml({
            upstreamRepository,
            targetBranch,
            cron: options.cron,
            conflictStrategy: options.conflictStrategy,
          });
          await api.upsertWorkflowFile(
            fork.owner.login,
            fork.name,
            MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
            {
              content: yaml,
              branch: targetBranch,
              sha: existing.exists && existing.sha ? existing.sha : undefined,
              message: existing.exists
                ? 'chore(gsm): update cloud upstream sync workflow'
                : 'chore(gsm): add cloud upstream sync workflow',
            },
          );
          results[i] = {
            ...results[i],
            status: existing.exists ? 'updated' : 'installed',
          };
        } catch (error) {
          const classified = classifyCloudSyncError(error);
          results[i] = {
            ...results[i],
            status: classified.kind === 'permission_missing' ? 'permission_denied' : 'failed',
            errorKind: classified.kind,
            errorMessage: classified.message,
          };
        }

        setBatchState((prev) => ({
          ...prev,
          items: [...results],
          completedCount: prev.completedCount + 1,
        }));
      }

      setBatchState((prev) => ({ ...prev, isRunning: false, items: [...results] }));
      return results;
    },
    [githubToken],
  );

  const resetState = useCallback(() => {
    setSubmitError(null);
    setRemoteFile(INITIAL_REMOTE_STATE);
    setBatchState(INITIAL_BATCH_STATE);
  }, []);

  return {
    hasToken: Boolean(githubToken),
    storeForks,
    scopeCheck,
    remoteFile,
    branches,
    isLoadingBranches,
    isSubmitting,
    isUninstalling,
    submitError,
    batchState,
    checkScope,
    loadRemoteWorkflow,
    loadBranches,
    installOrUpdateSingle,
    uninstallSingle,
    runBatchInstall,
    resetState,
    clearSubmitError: () => setSubmitError(null),
  };
}
