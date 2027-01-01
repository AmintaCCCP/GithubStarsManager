import { useCallback, useEffect } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import * as DialogModule from '../../../hooks/useDialog';
import { useT } from '../../../i18n/useT';
import {
  createInitialBatchSyncState,
  createInitialLocalWorkspaceState,
  type DetectedLocalTool,
  type LocalRepoGitStatus,
  type LocalRepoMatch,
  type LocalRepoSyncItemResult,
  type LocalRepoSyncSkipReason,
  type LocalWorkspaceConfig,
} from '../../../store/slices/localWorkspaceSlice';

export const LOCAL_WORKSPACE_PLUGIN_ID = 'builtin.local-workspace';
const FALLBACK_LOCAL_WORKSPACE_STATE = createInitialLocalWorkspaceState();
const useSafeDialog = Object.prototype.hasOwnProperty.call(DialogModule, 'useOptionalDialog')
  ? DialogModule.useOptionalDialog
  : DialogModule.useDialog;

interface RawPluginConfig {
  roots: string[];
  preferredEditor: string;
  preferredTerminal: string;
  defaultCloneDir: string;
}

interface RawScannedRepo {
  fullName: string;
  localPath: string;
  branch: string;
  remoteUrl: string;
}

interface RawDetectedTools {
  editors: Array<{ id: string; label: string; available: boolean; command?: string }>;
  terminals: Array<{ id: string; label: string; available: boolean; command?: string }>;
}

interface LocalWorkspaceActionResponse<T> {
  success: boolean;
  result?: {
    type?: string;
    data?: T;
  };
  error?: {
    code?: string;
    message?: string;
  };
}

let workspaceInitStarted = false;
let batchSyncCancelRequested = false;

export function resetLocalWorkspacePluginInitForTests(): void {
  workspaceInitStarted = false;
  batchSyncCancelRequested = false;
}

export function isLocalWorkspaceSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const api = (window as unknown as { electronAPI?: { plugins?: { runAction?: unknown } } })
    .electronAPI;
  return typeof api?.plugins?.runAction === 'function';
}

async function invokeLocalWorkspaceAction<T>(
  actionId: string,
  payload: Record<string, unknown> = {},
): Promise<LocalWorkspaceActionResponse<T>> {
  if (!isLocalWorkspaceSupported()) {
    return {
      success: false,
      error: { code: 'UNSUPPORTED', message: 'Local workspace is only available on Desktop' },
    };
  }
  const api = (
    window as unknown as {
      electronAPI: {
        plugins: {
          runAction: (req: Record<string, unknown>) => Promise<LocalWorkspaceActionResponse<T>>;
        };
      };
    }
  ).electronAPI;

  return api.plugins.runAction({
    pluginId: LOCAL_WORKSPACE_PLUGIN_ID,
    actionId,
    payload,
  });
}

export function buildGitCloneUrl(htmlUrl: string): string {
  const trimmed = htmlUrl.trim().replace(/\/+$/, '');
  return trimmed.endsWith('.git') ? trimmed : `${trimmed}.git`;
}

function fromRawConfig(raw: RawPluginConfig): LocalWorkspaceConfig {
  return {
    dirs: Array.isArray(raw.roots) ? raw.roots : [],
    defaultEditor: raw.preferredEditor || 'vscode',
    customEditorCommand: '',
    defaultTerminal: raw.preferredTerminal || 'default',
    cloneProtocol: 'https',
  };
}

function toRawConfig(config: LocalWorkspaceConfig): RawPluginConfig {
  return {
    roots: config.dirs,
    preferredEditor: config.defaultEditor === 'auto' ? 'vscode' : config.defaultEditor,
    preferredTerminal: config.defaultTerminal === 'auto' ? 'default' : config.defaultTerminal,
    defaultCloneDir: config.dirs[0] || '',
  };
}

function fromRawRepo(raw: RawScannedRepo, scannedAt = Date.now()): LocalRepoMatch {
  return {
    repoFullName: raw.fullName,
    path: raw.localPath,
    branch: raw.branch || null,
    remoteUrl: raw.remoteUrl || '',
    scannedAt,
  };
}

function mapDetectedTools(
  list: Array<{ id: string; label: string; available: boolean; command?: string }> | undefined,
): DetectedLocalTool[] {
  if (!Array.isArray(list)) return [];
  return list.map((item) => ({
    id: item.id,
    name: item.label,
    command: item.command || item.id,
    available: Boolean(item.available),
  }));
}

export interface LocalWorkspaceRootStatus {
  input: string;
  resolvedPath: string;
  valid: boolean;
  reason?: 'not_found' | 'not_directory' | 'permission_denied';
  repoCount: number;
}

export interface LocalWorkspacePreviewScanResult {
  success: boolean;
  matches: LocalRepoMatch[];
  rootStatuses: LocalWorkspaceRootStatus[];
  invalidRoots: LocalWorkspaceRootStatus[];
  errorMessage?: string;
}

interface RawScanResponse {
  repos: RawScannedRepo[];
  rootStatuses?: LocalWorkspaceRootStatus[];
  invalidRoots?: LocalWorkspaceRootStatus[];
  scannedAt: string;
}

interface RawGitStatusResponse extends LocalRepoGitStatus {
  localPath?: string;
}

interface RawBatchGitStatusResponse {
  statuses: Array<{
    repoFullName: string;
    localPath: string;
    gitStatus: RawGitStatusResponse;
  }>;
}

interface RawRepoSyncOutcome {
  status: 'updated' | 'up_to_date' | 'skipped' | 'failed';
  reason?: LocalRepoSyncSkipReason | 'git_error' | 'pull_failed';
  message?: string;
  gitStatus?: RawGitStatusResponse | null;
}

interface RawBatchSyncResponse {
  mode: 'fetch' | 'pull';
  results: Array<
    RawRepoSyncOutcome & {
      repoFullName: string;
      localPath: string;
    }
  >;
  summary: {
    total: number;
    updated: number;
    upToDate: number;
    skipped: number;
    failed: number;
  };
}

function normalizeGitStatus(
  raw: RawGitStatusResponse | null | undefined,
): LocalRepoGitStatus | null {
  if (!raw) return null;
  return {
    branch: raw.branch ?? null,
    upstream: raw.upstream ?? null,
    detached: Boolean(raw.detached),
    dirty: Boolean(raw.dirty),
    ahead: Number.isFinite(raw.ahead) ? raw.ahead : 0,
    behind: Number.isFinite(raw.behind) ? raw.behind : 0,
    stagedCount: Number.isFinite(raw.stagedCount) ? raw.stagedCount : 0,
    modifiedCount: Number.isFinite(raw.modifiedCount) ? raw.modifiedCount : 0,
    untrackedCount: Number.isFinite(raw.untrackedCount) ? raw.untrackedCount : 0,
    checkedAt: Number.isFinite(raw.checkedAt) ? raw.checkedAt : Date.now(),
    error: raw.error ?? null,
  };
}

export function useLocalWorkspaceActions() {
  const t = useT('repositories');
  const dialog = useSafeDialog();
  const toast = useCallback(
    (message: string, type: 'success' | 'error' | 'info' = 'info') => {
      dialog?.toast(message, type);
    },
    [dialog],
  );

  const setLocalWorkspaceState = useAppStore((state) => state.setLocalWorkspaceState);
  const setLocalWorkspaceRepoMap = useAppStore((state) => state.setLocalWorkspaceRepoMap);
  const upsertLocalWorkspaceRepo = useAppStore((state) => state.upsertLocalWorkspaceRepo);
  const setLocalWorkspaceConfigModalOpen = useAppStore(
    (state) => state.setLocalWorkspaceConfigModalOpen,
  );

  const previewScanWorkspace = useCallback(
    async (dirs: string[]): Promise<LocalWorkspacePreviewScanResult> => {
      if (!isLocalWorkspaceSupported()) {
        return {
          success: false,
          matches: [],
          rootStatuses: [],
          invalidRoots: [],
          errorMessage: t('localWorkspace.toast-scan-failed'),
        };
      }
      try {
        const res = await invokeLocalWorkspaceAction<RawScanResponse>('scan', { roots: dirs });
        if (!res.success || !res.result?.data) {
          return {
            success: false,
            matches: [],
            rootStatuses: [],
            invalidRoots: [],
            errorMessage: res.error?.message || t('localWorkspace.toast-scan-failed'),
          };
        }
        const now = Date.now();
        const matches = (res.result.data.repos ?? []).map((repo) => fromRawRepo(repo, now));
        const rootStatuses = Array.isArray(res.result.data.rootStatuses)
          ? res.result.data.rootStatuses
          : [];
        const invalidRoots = Array.isArray(res.result.data.invalidRoots)
          ? res.result.data.invalidRoots
          : rootStatuses.filter((status) => !status.valid);
        return {
          success: true,
          matches,
          rootStatuses,
          invalidRoots,
        };
      } catch (error) {
        return {
          success: false,
          matches: [],
          rootStatuses: [],
          invalidRoots: [],
          errorMessage:
            error instanceof Error && error.message
              ? error.message
              : t('localWorkspace.toast-scan-failed'),
        };
      }
    },
    [t],
  );

  const scanWorkspace = useCallback(
    async (dirsOverride?: string[], options: { silent?: boolean } = {}) => {
      if (!isLocalWorkspaceSupported()) return [];
      setLocalWorkspaceState?.({ isScanning: true });
      try {
        const res = await invokeLocalWorkspaceAction<RawScanResponse>(
          'scan',
          dirsOverride ? { roots: dirsOverride } : {},
        );
        if (!res.success || !res.result?.data) {
          throw new Error(res.error?.message || t('localWorkspace.toast-scan-failed'));
        }
        const now = Date.now();
        const map: Record<string, LocalRepoMatch> = {};
        const matches: LocalRepoMatch[] = [];
        for (const repo of res.result.data.repos) {
          const match = fromRawRepo(repo, now);
          map[match.repoFullName.toLowerCase()] = match;
          matches.push(match);
        }
        setLocalWorkspaceRepoMap?.(map, now);
        setLocalWorkspaceState?.({ isScanning: false });
        if (matches.length > 0) {
          void invokeLocalWorkspaceAction<RawBatchGitStatusResponse>('getGitStatus', {
            repos: matches.map((m) => ({ repoFullName: m.repoFullName, localPath: m.path })),
            concurrency: 4,
          })
            .then((statusRes) => {
              if (!statusRes.success || !statusRes.result?.data?.statuses) return;
              const currentMap = useAppStore.getState().localWorkspace?.repoPathMap ?? {};
              const nextMap: Record<string, LocalRepoMatch> = { ...currentMap };
              let changed = false;
              for (const item of statusRes.result.data.statuses) {
                const key = item.repoFullName.toLowerCase();
                const existing = nextMap[key];
                if (!existing) continue;
                const normalized = normalizeGitStatus(item.gitStatus);
                nextMap[key] = {
                  ...existing,
                  branch: normalized?.branch ?? existing.branch,
                  gitStatus: normalized,
                };
                changed = true;
              }
              if (changed) {
                setLocalWorkspaceState?.({ repoPathMap: nextMap });
              }
            })
            .catch(() => {
              // Non-blocking status probe after scan
            });
        }
        return matches;
      } catch (error) {
        setLocalWorkspaceState?.({ isScanning: false });
        if (!options.silent) {
          const message =
            error instanceof Error && error.message
              ? error.message
              : t('localWorkspace.toast-scan-failed');
          toast(message, 'error');
        }
        return [];
      }
    },
    [setLocalWorkspaceRepoMap, setLocalWorkspaceState, t, toast],
  );

  const initializeWorkspace = useCallback(async () => {
    const supported = isLocalWorkspaceSupported();
    setLocalWorkspaceState?.({ supported, initialized: true });
    if (!supported) return;

    const [configRes, toolsRes] = await Promise.all([
      invokeLocalWorkspaceAction<RawPluginConfig>('getConfig'),
      invokeLocalWorkspaceAction<RawDetectedTools>('detectTools'),
    ]);

    const config =
      configRes.success && configRes.result?.data ? fromRawConfig(configRes.result.data) : null;
    const tools = toolsRes.success && toolsRes.result?.data ? toolsRes.result.data : null;

    setLocalWorkspaceState?.({
      ...(config ? { config } : {}),
      ...(tools
        ? {
            detectedEditors: mapDetectedTools(tools.editors),
            detectedTerminals: mapDetectedTools(tools.terminals),
          }
        : {}),
    });

    if (config && config.dirs.length > 0) {
      await scanWorkspace(config.dirs, { silent: true });
    }
  }, [scanWorkspace, setLocalWorkspaceState]);

  const selectDirectory = useCallback(async (): Promise<string | null> => {
    const res = await invokeLocalWorkspaceAction<{ canceled: boolean; path: string | null }>(
      'selectDirectory',
    );
    if (!res.success || !res.result?.data || res.result.data.canceled) {
      return null;
    }
    return res.result.data.path;
  }, []);

  const saveWorkspaceConfig = useCallback(
    async (nextConfig: LocalWorkspaceConfig) => {
      const res = await invokeLocalWorkspaceAction<RawPluginConfig>(
        'saveConfig',
        toRawConfig(nextConfig) as unknown as Record<string, unknown>,
      );
      if (!res.success || !res.result?.data) {
        toast(res.error?.message || t('localWorkspace.toast-save-failed'), 'error');
        return null;
      }
      const saved = fromRawConfig(res.result.data);
      setLocalWorkspaceState({ config: saved });
      if (saved.dirs.length > 0) {
        await scanWorkspace(saved.dirs);
      } else {
        setLocalWorkspaceRepoMap({}, Date.now());
      }
      toast(t('localWorkspace.toast-config-saved'), 'success');
      return saved;
    },
    [scanWorkspace, setLocalWorkspaceRepoMap, setLocalWorkspaceState, t, toast],
  );

  const openInEditor = useCallback(
    async (localPath: string, editorId?: string) => {
      const res = await invokeLocalWorkspaceAction('openInEditor', { localPath, editorId });
      if (!res.success) {
        toast(res.error?.message || t('localWorkspace.toast-launch-failed'), 'error');
        return false;
      }
      return true;
    },
    [t, toast],
  );

  const openInTerminal = useCallback(
    async (localPath: string, terminalId?: string) => {
      const res = await invokeLocalWorkspaceAction('openInTerminal', { localPath, terminalId });
      if (!res.success) {
        toast(res.error?.message || t('localWorkspace.toast-launch-failed'), 'error');
        return false;
      }
      return true;
    },
    [t, toast],
  );

  const revealInFolder = useCallback(
    async (localPath: string) => {
      const res = await invokeLocalWorkspaceAction('revealInFolder', { localPath });
      if (!res.success) {
        toast(res.error?.message || t('localWorkspace.toast-launch-failed'), 'error');
        return false;
      }
      return true;
    },
    [t, toast],
  );

  const cloneRepo = useCallback(
    async (params: { htmlUrl: string; repoName: string; fullName: string }) => {
      const state = useAppStore.getState().localWorkspace;
      if (state.config.dirs.length === 0) {
        setLocalWorkspaceConfigModalOpen(true);
        toast(t('localWorkspace.toast-configure-root-first'), 'info');
        return null;
      }
      const cloneUrl = buildGitCloneUrl(params.htmlUrl);
      setLocalWorkspaceState({ cloningRepoFullName: params.fullName });
      toast(t('localWorkspace.toast-cloning', { name: params.fullName }), 'info');
      try {
        const res = await invokeLocalWorkspaceAction<RawScannedRepo>('cloneRepo', {
          cloneUrl,
          repoName: params.repoName,
          targetParentDir: state.config.dirs[0],
        });
        if (!res.success || !res.result?.data) {
          toast(res.error?.message || t('localWorkspace.toast-clone-failed'), 'error');
          return null;
        }
        const match = fromRawRepo(res.result.data);
        upsertLocalWorkspaceRepo(match);
        toast(
          t('localWorkspace.toast-clone-success', {
            name: params.fullName,
            path: match.path,
          }),
          'success',
        );
        return match;
      } finally {
        setLocalWorkspaceState({ cloningRepoFullName: null });
      }
    },
    [setLocalWorkspaceConfigModalOpen, setLocalWorkspaceState, t, toast, upsertLocalWorkspaceRepo],
  );

  const copyCloneCommand = useCallback(
    async (htmlUrl: string) => {
      const cmd = `git clone ${buildGitCloneUrl(htmlUrl)}`;
      try {
        await navigator.clipboard.writeText(cmd);
        toast(t('localWorkspace.toast-clone-cmd-copied'), 'success');
        return true;
      } catch {
        toast(t('localWorkspace.toast-copy-failed'), 'error');
        return false;
      }
    },
    [t, toast],
  );

  const refreshGitStatus = useCallback(
    async (target?: LocalRepoMatch | LocalRepoMatch[]) => {
      if (!isLocalWorkspaceSupported()) return false;
      const stateMap = useAppStore.getState().localWorkspace?.repoPathMap ?? {};
      const targets = target
        ? Array.isArray(target)
          ? target
          : [target]
        : Object.values(stateMap);
      if (targets.length === 0) return true;

      setLocalWorkspaceState?.({ checkingGitStatus: true });
      try {
        const res = await invokeLocalWorkspaceAction<RawBatchGitStatusResponse>('getGitStatus', {
          repos: targets.map((repo) => ({
            repoFullName: repo.repoFullName,
            localPath: repo.path,
          })),
          concurrency: 4,
        });
        if (!res.success || !res.result?.data?.statuses) {
          toast(res.error?.message || t('localWorkspace.toast-git-status-failed'), 'error');
          return false;
        }
        const currentMap = useAppStore.getState().localWorkspace?.repoPathMap ?? {};
        const nextMap: Record<string, LocalRepoMatch> = { ...currentMap };
        for (const item of res.result.data.statuses) {
          const key = item.repoFullName.toLowerCase();
          const existing = nextMap[key];
          if (!existing) continue;
          const normalized = normalizeGitStatus(item.gitStatus);
          nextMap[key] = {
            ...existing,
            branch: normalized?.branch ?? existing.branch,
            gitStatus: normalized,
          };
        }
        setLocalWorkspaceState?.({ repoPathMap: nextMap });
        return true;
      } finally {
        setLocalWorkspaceState?.({ checkingGitStatus: false });
      }
    },
    [setLocalWorkspaceState, t, toast],
  );

  const fetchLocalRepo = useCallback(
    async (repo: LocalRepoMatch) => {
      if (!isLocalWorkspaceSupported()) return null;
      setLocalWorkspaceState?.({ syncingRepoFullName: repo.repoFullName });
      try {
        const res = await invokeLocalWorkspaceAction<RawRepoSyncOutcome>('fetchRepo', {
          localPath: repo.path,
        });
        if (!res.success || !res.result?.data) {
          toast(res.error?.message || t('localWorkspace.toast-fetch-failed'), 'error');
          return null;
        }
        const outcome = res.result.data;
        const normalized = normalizeGitStatus(outcome.gitStatus);
        if (normalized) {
          upsertLocalWorkspaceRepo({
            ...repo,
            branch: normalized.branch ?? repo.branch,
            gitStatus: normalized,
          });
        }
        if (outcome.status === 'failed') {
          toast(outcome.message || t('localWorkspace.toast-fetch-failed'), 'error');
        }
        return outcome;
      } finally {
        setLocalWorkspaceState?.({ syncingRepoFullName: null });
      }
    },
    [setLocalWorkspaceState, t, toast, upsertLocalWorkspaceRepo],
  );

  const pullLocalRepo = useCallback(
    async (repo: LocalRepoMatch) => {
      if (!isLocalWorkspaceSupported()) return null;
      setLocalWorkspaceState?.({ syncingRepoFullName: repo.repoFullName });
      try {
        const res = await invokeLocalWorkspaceAction<RawRepoSyncOutcome>('pullRepo', {
          localPath: repo.path,
          fetchFirst: true,
        });
        if (!res.success || !res.result?.data) {
          toast(res.error?.message || t('localWorkspace.toast-pull-failed'), 'error');
          return null;
        }
        const outcome = res.result.data;
        const normalized = normalizeGitStatus(outcome.gitStatus);
        if (normalized) {
          upsertLocalWorkspaceRepo({
            ...repo,
            branch: normalized.branch ?? repo.branch,
            gitStatus: normalized,
          });
        }

        if (outcome.status === 'updated') {
          toast(t('localWorkspace.toast-pull-updated', { name: repo.repoFullName }), 'success');
        } else if (outcome.status === 'up_to_date') {
          toast(t('localWorkspace.toast-pull-up-to-date', { name: repo.repoFullName }), 'info');
        } else if (outcome.status === 'skipped') {
          const reasonKey =
            outcome.reason === 'dirty_worktree'
              ? 'localWorkspace.skip-reason-dirty'
              : outcome.reason === 'diverged'
                ? 'localWorkspace.skip-reason-diverged'
                : outcome.reason === 'no_upstream'
                  ? 'localWorkspace.skip-reason-no-upstream'
                  : 'localWorkspace.skip-reason-detached';
          toast(
            t('localWorkspace.toast-pull-skipped', {
              name: repo.repoFullName,
              reason: t(reasonKey),
            }),
            'info',
          );
        } else {
          toast(outcome.message || t('localWorkspace.toast-pull-failed'), 'error');
        }
        return outcome;
      } finally {
        setLocalWorkspaceState?.({ syncingRepoFullName: null });
      }
    },
    [setLocalWorkspaceState, t, toast, upsertLocalWorkspaceRepo],
  );

  const cancelBatchSync = useCallback(() => {
    batchSyncCancelRequested = true;
    const current = useAppStore.getState().localWorkspace?.batchSync;
    if (current?.running) {
      setLocalWorkspaceState?.({
        batchSync: {
          ...current,
          canceled: true,
        },
      });
    }
  }, [setLocalWorkspaceState]);

  const clearBatchSync = useCallback(() => {
    batchSyncCancelRequested = false;
    setLocalWorkspaceState?.({
      batchSync: createInitialBatchSyncState(),
    });
  }, [setLocalWorkspaceState]);

  const batchSyncLocalRepos = useCallback(
    async (repos: LocalRepoMatch[], mode: 'fetch' | 'pull' = 'pull') => {
      if (!isLocalWorkspaceSupported() || repos.length === 0) return null;
      batchSyncCancelRequested = false;

      const initialResults: LocalRepoSyncItemResult[] = repos.map((repo) => ({
        repoFullName: repo.repoFullName,
        path: repo.path,
        status: 'pending',
        gitStatus: repo.gitStatus ?? null,
      }));
      const startedAt = Date.now();
      setLocalWorkspaceState?.({
        batchSync: {
          running: true,
          mode,
          total: repos.length,
          completed: 0,
          canceled: false,
          results: initialResults,
          startedAt,
          finishedAt: null,
        },
      });

      const CHUNK_SIZE = 4;
      const workingResults = [...initialResults];
      let completed = 0;

      for (let offset = 0; offset < repos.length; offset += CHUNK_SIZE) {
        if (batchSyncCancelRequested) {
          for (let i = offset; i < repos.length; i += 1) {
            workingResults[i] = {
              ...workingResults[i],
              status: 'skipped',
              reason: 'canceled',
            };
            completed += 1;
          }
          break;
        }

        const chunk = repos.slice(offset, offset + CHUNK_SIZE);
        for (let i = 0; i < chunk.length; i += 1) {
          workingResults[offset + i] = {
            ...workingResults[offset + i],
            status: 'running',
          };
        }
        setLocalWorkspaceState?.({
          batchSync: {
            running: true,
            mode,
            total: repos.length,
            completed,
            canceled: batchSyncCancelRequested,
            results: [...workingResults],
            startedAt,
            finishedAt: null,
          },
        });

        const res = await invokeLocalWorkspaceAction<RawBatchSyncResponse>('batchSyncRepos', {
          mode,
          concurrency: CHUNK_SIZE,
          fetchFirst: true,
          repos: chunk.map((repo) => ({
            repoFullName: repo.repoFullName,
            localPath: repo.path,
          })),
        });

        const currentMap = useAppStore.getState().localWorkspace?.repoPathMap ?? {};
        const nextMap: Record<string, LocalRepoMatch> = { ...currentMap };
        let mapChanged = false;

        if (res.success && Array.isArray(res.result?.data?.results)) {
          res.result.data.results.forEach((item, idx) => {
            const targetIdx = offset + idx;
            const repo = chunk[idx];
            const normalized = normalizeGitStatus(item.gitStatus);
            workingResults[targetIdx] = {
              repoFullName: repo.repoFullName,
              path: repo.path,
              status: item.status,
              reason: item.reason,
              message: item.message,
              gitStatus: normalized,
            };
            if (normalized) {
              const key = repo.repoFullName.toLowerCase();
              const existing = nextMap[key];
              if (existing) {
                nextMap[key] = {
                  ...existing,
                  branch: normalized.branch ?? existing.branch,
                  gitStatus: normalized,
                };
                mapChanged = true;
              }
            }
            completed += 1;
          });
        } else {
          const errorMessage =
            res.error?.message ||
            (mode === 'fetch'
              ? t('localWorkspace.toast-fetch-failed')
              : t('localWorkspace.toast-pull-failed'));
          chunk.forEach((repo, idx) => {
            workingResults[offset + idx] = {
              repoFullName: repo.repoFullName,
              path: repo.path,
              status: 'failed',
              reason: 'git_error',
              message: errorMessage,
            };
            completed += 1;
          });
        }

        setLocalWorkspaceState?.({
          ...(mapChanged ? { repoPathMap: nextMap } : {}),
          batchSync: {
            running: true,
            mode,
            total: repos.length,
            completed,
            canceled: batchSyncCancelRequested,
            results: [...workingResults],
            startedAt,
            finishedAt: null,
          },
        });
      }

      const finalState = {
        running: false,
        mode,
        total: repos.length,
        completed,
        canceled: batchSyncCancelRequested,
        results: [...workingResults],
        startedAt,
        finishedAt: Date.now(),
      };
      setLocalWorkspaceState?.({ batchSync: finalState });
      return finalState;
    },
    [setLocalWorkspaceState, t],
  );

  return {
    initializeWorkspace,
    scanWorkspace,
    previewScanWorkspace,
    selectDirectory,
    saveWorkspaceConfig,
    openInEditor,
    openInTerminal,
    revealInFolder,
    cloneRepo,
    copyCloneCommand,
    refreshGitStatus,
    fetchLocalRepo,
    pullLocalRepo,
    batchSyncLocalRepos,
    cancelBatchSync,
    clearBatchSync,
    setConfigModalOpen: setLocalWorkspaceConfigModalOpen,
  };
}

export function useLocalWorkspaceAutoInit(): void {
  const { initializeWorkspace } = useLocalWorkspaceActions();

  useEffect(() => {
    if (workspaceInitStarted) return;
    workspaceInitStarted = true;
    void initializeWorkspace();
  }, [initializeWorkspace]);
}

export function useLocalWorkspacePlugin(options: { autoInit?: boolean } = {}) {
  const { autoInit = false } = options;
  const localWorkspace =
    useAppStore((state) => state.localWorkspace) ?? FALLBACK_LOCAL_WORKSPACE_STATE;
  const actions = useLocalWorkspaceActions();
  const { initializeWorkspace } = actions;

  useEffect(() => {
    if (!autoInit || workspaceInitStarted) return;
    workspaceInitStarted = true;
    void initializeWorkspace();
  }, [autoInit, initializeWorkspace]);

  return {
    localWorkspace,
    ...actions,
  };
}
