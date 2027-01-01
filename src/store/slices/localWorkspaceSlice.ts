import type { AppStoreSlice } from '../types';

export interface LocalRepoGitStatus {
  branch: string | null;
  upstream: string | null;
  detached: boolean;
  dirty: boolean;
  ahead: number;
  behind: number;
  stagedCount: number;
  modifiedCount: number;
  untrackedCount: number;
  checkedAt: number;
  error?: string | null;
}

export interface LocalRepoMatch {
  repoFullName: string;
  path: string;
  branch: string | null;
  remoteUrl: string;
  scannedAt: number;
  gitStatus?: LocalRepoGitStatus | null;
}

export type LocalRepoSyncSkipReason =
  'dirty_worktree' | 'diverged' | 'no_upstream' | 'detached_head' | 'canceled';

export interface LocalRepoSyncItemResult {
  repoFullName: string;
  path: string;
  status: 'pending' | 'running' | 'updated' | 'up_to_date' | 'skipped' | 'failed';
  reason?: LocalRepoSyncSkipReason | 'git_error' | 'pull_failed';
  message?: string;
  gitStatus?: LocalRepoGitStatus | null;
}

export interface LocalWorkspaceBatchSyncState {
  running: boolean;
  mode: 'fetch' | 'pull' | null;
  total: number;
  completed: number;
  canceled: boolean;
  results: LocalRepoSyncItemResult[];
  startedAt: number | null;
  finishedAt: number | null;
}

export interface LocalWorkspaceConfig {
  dirs: string[];
  defaultEditor: string;
  customEditorCommand: string;
  defaultTerminal: string;
  cloneProtocol: 'https' | 'ssh';
}

export interface DetectedLocalTool {
  id: string;
  name: string;
  command: string;
  available: boolean;
}

export interface LocalWorkspaceRuntimeState {
  supported: boolean;
  initialized: boolean;
  isScanning: boolean;
  cloningRepoFullName: string | null;
  lastScanAt: number | null;
  configModalOpen: boolean;
  config: LocalWorkspaceConfig;
  repoPathMap: Record<string, LocalRepoMatch>;
  detectedEditors: DetectedLocalTool[];
  detectedTerminals: DetectedLocalTool[];
  checkingGitStatus?: boolean;
  syncingRepoFullName?: string | null;
  batchSync?: LocalWorkspaceBatchSyncState;
}

export const createInitialBatchSyncState = (): LocalWorkspaceBatchSyncState => ({
  running: false,
  mode: null,
  total: 0,
  completed: 0,
  canceled: false,
  results: [],
  startedAt: null,
  finishedAt: null,
});

export const DEFAULT_LOCAL_WORKSPACE_CONFIG: LocalWorkspaceConfig = {
  dirs: [],
  defaultEditor: 'auto',
  customEditorCommand: '',
  defaultTerminal: 'auto',
  cloneProtocol: 'https',
};

export const createInitialLocalWorkspaceState = (): LocalWorkspaceRuntimeState => ({
  supported: false,
  initialized: false,
  isScanning: false,
  cloningRepoFullName: null,
  lastScanAt: null,
  configModalOpen: false,
  config: { ...DEFAULT_LOCAL_WORKSPACE_CONFIG, dirs: [] },
  repoPathMap: {},
  detectedEditors: [],
  detectedTerminals: [],
  checkingGitStatus: false,
  syncingRepoFullName: null,
  batchSync: createInitialBatchSyncState(),
});

export const createLocalWorkspaceSlice: AppStoreSlice<
  Pick<
    import('../types').AppActions,
    | 'setLocalWorkspaceState'
    | 'setLocalWorkspaceRepoMap'
    | 'upsertLocalWorkspaceRepo'
    | 'setLocalWorkspaceConfigModalOpen'
  >
> = (set) => ({
  setLocalWorkspaceState: (updates) =>
    set((state) => ({
      localWorkspace: {
        ...state.localWorkspace,
        ...updates,
      },
    })),
  setLocalWorkspaceRepoMap: (repoPathMap, lastScanAt) =>
    set((state) => ({
      localWorkspace: {
        ...state.localWorkspace,
        repoPathMap,
        lastScanAt: lastScanAt ?? Date.now(),
      },
    })),
  upsertLocalWorkspaceRepo: (match) =>
    set((state) => ({
      localWorkspace: {
        ...state.localWorkspace,
        repoPathMap: {
          ...state.localWorkspace.repoPathMap,
          [match.repoFullName.toLowerCase()]: match,
        },
      },
    })),
  setLocalWorkspaceConfigModalOpen: (open) =>
    set((state) => ({
      localWorkspace: {
        ...state.localWorkspace,
        configModalOpen: open,
      },
    })),
});
