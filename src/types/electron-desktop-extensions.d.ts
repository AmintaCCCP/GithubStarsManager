/**
 * Ambient TypeScript augmentations for Batch 5 Electron desktop IPC bridges.
 * Kept separate from src/types/index.ts to maintain zero-conflict file boundaries.
 */

export interface ElectronChecksumManifestFetchRequest {
  url: string;
  authToken?: string;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface ElectronChecksumManifestFetchResult {
  success: boolean;
  text?: string;
  error?: string;
  code?: string;
  errorCode?: string;
  errorMeta?: Record<string, string | number>;
  httpStatus?: number;
}

export interface ElectronRecoveryState {
  incidentType: 'render-crash' | 'load-failed' | 'gpu-crash' | string;
  reason?: string;
  exitCode?: number | null;
  language?: string;
  theme?: 'dark' | 'light';
  timestamp?: string;
}

export interface ElectronForkMonitorConfigPayload {
  accountKey: string;
  enabled: boolean;
  intervalMinutes: number;
  desktopNotificationEnabled: boolean;
  aggregateSummary: boolean;
  quietHours: {
    enabled: boolean;
    start: string;
    end: string;
  };
  forks: Array<{
    id: number;
    full_name: string;
    default_branch?: string;
    tracked_branches?: string[];
    parent_default_branch?: string;
    archived?: boolean;
    parent?: { full_name?: string; html_url?: string; archived?: boolean } | null;
    source?: { full_name?: string; html_url?: string; archived?: boolean } | null;
  }>;
  authToken?: string | null;
  previousSyncMap?: Record<number, { status?: string; behindBy?: number }>;
  language?: string;
}

export interface ElectronForkMonitorStatus {
  running: boolean;
  enabled: boolean;
  accountKey: string | null;
  intervalMinutes: number;
  nextRunAt: string | null;
  lastSummary: {
    checkedAt: string;
    checkedCount: number;
    behindCount: number;
    divergedCount: number;
    failedCount: number;
    newlyDetectedRepos: string[];
    rateLimited?: boolean;
  } | null;
}

export interface ElectronForkMonitorSnapshotEntry {
  status: string;
  behindBy: number;
  aheadBy: number;
  checkedAt: string;
  checkedBranch: string;
  compareUrl?: string;
  errorReason?: string;
}

export interface ElectronForkMonitorRunEvent {
  accountKey: string;
  summary: NonNullable<ElectronForkMonitorStatus['lastSummary']>;
  snapshots: Record<number, ElectronForkMonitorSnapshotEntry>;
  branchSnapshots?: Record<number, Record<string, ElectronForkMonitorSnapshotEntry>>;
}

export interface ElectronForkMonitorBridge {
  syncConfig: (
    payload: ElectronForkMonitorConfigPayload,
  ) => Promise<{ success: boolean; status?: ElectronForkMonitorStatus; error?: string }>;
  getStatus: () => Promise<ElectronForkMonitorStatus>;
  runNow: () => Promise<{
    success: boolean;
    summary?: ElectronForkMonitorStatus['lastSummary'];
    error?: string;
  }>;
  clearAuth: () => Promise<{ success: boolean }>;
  onResult: (listener: (event: ElectronForkMonitorRunEvent) => void) => () => void;
  onFocusForks: (listener: () => void) => () => void;
}

export interface ElectronRecoveryBridge {
  getState: () => Promise<ElectronRecoveryState>;
  reload: () => Promise<{ success: boolean }>;
  relaunch: () => Promise<{ success: boolean }>;
  openLogs: () => Promise<{ success: boolean; error?: string }>;
}

export interface ElectronLocalAppInfo {
  type: 'macos_app' | 'windows_registry' | 'executable';
  display_name: string;
  bundle_id?: string;
  registry_key?: string;
  version?: string;
  install_path?: string;
  team_id?: string;
}

export interface ElectronLocalAppBackup {
  id: string;
  repoFullName: string;
  targetPath: string;
  targetName: string;
  previousVersion: string;
  createdAt: string;
}

export interface ElectronLocalAppApplyResult {
  ok: boolean;
  mode?: 'macos_app_replaced' | 'installer_launched' | 'portable_replaced' | 'file_opened';
  installedVersion?: string;
  targetVersion?: string;
  backupId?: string;
  targetPath?: string;
  launchedPath?: string;
  errorCode?: string;
  error?: string;
  expectedBundleId?: string;
  actualBundleId?: string;
  requiresSignatureConfirmation?: boolean;
  expectedTeamId?: string;
  actualTeamId?: string;
  appRunning?: boolean;
}

export interface ElectronLocalAppRollbackResult {
  ok: boolean;
  restoredVersion?: string;
  targetPath?: string;
  backupId?: string;
  errorCode?: string;
  error?: string;
  appRunning?: boolean;
}

export interface ElectronLocalAppHookResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  errorCode?: string;
}

export interface ElectronLocalAppsBridge {
  scan: () => Promise<{ ok: boolean; apps: ElectronLocalAppInfo[]; error?: string }>;
  probeVersion: (target: {
    type: string;
    install_path?: string;
    registry_key?: string;
    version_args?: string[];
  }) => Promise<{
    ok: boolean;
    version?: string;
    bundleId?: string;
    teamId?: string;
    displayName?: string;
    rawOutput?: string;
    error?: string;
  }>;
  selectPath: (mode?: 'app' | 'executable' | 'directory') => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    appInfo?: ElectronLocalAppInfo;
  }>;
  applyUpdate: (request: {
    task: {
      id: string;
      repoFullName: string;
      tagName?: string;
      assetName?: string;
      finalPath?: string;
      checksumStatus?: string;
    };
    rule?: unknown;
    forceSignatureOverride?: boolean;
    quitRunningApp?: boolean;
  }) => Promise<ElectronLocalAppApplyResult>;
  rollback: (request: {
    repoFullName: string;
    backupId?: string;
    quitRunningApp?: boolean;
  }) => Promise<ElectronLocalAppRollbackResult>;
  listBackups: (
    repoFullName: string,
  ) => Promise<{ ok: boolean; backups: ElectronLocalAppBackup[] }>;
  listAllBackups?: () => Promise<{
    ok: boolean;
    backupsByRepo: Record<string, ElectronLocalAppBackup[]>;
  }>;
  runHook: (request: {
    task: {
      repoFullName: string;
      tagName?: string;
      assetName?: string;
      finalPath?: string;
      checksumStatus?: string;
    };
    hook: {
      enabled: boolean;
      type: string;
      command: string;
      auto_sync_version?: boolean;
    };
  }) => Promise<ElectronLocalAppHookResult>;
}

export type ElectronMcpOutdatedReason =
  'token' | 'url' | 'bridge_path' | 'redact_sensitive' | 'runtime_command';

export interface ElectronMcpBridgeRuntimeInfo {
  available: boolean;
  command: string;
  source: 'path' | 'common_path' | 'override' | 'missing';
  error?: string | null;
}

export interface ElectronMcpClientInfo {
  id: string;
  name: string;
  installed: boolean;
  configPath: string;
  configDir: string;
  configDirExists?: boolean;
  recommendedTransport: 'stdio' | 'http';
  status: 'not_installed' | 'not_configured' | 'configured' | 'token_outdated';
  outdatedReasons?: ElectronMcpOutdatedReason[];
  configError?: string | null;
}

export interface ElectronMcpConfigPreview {
  ok: boolean;
  clientId?: string;
  clientName?: string;
  configPath?: string;
  configDir?: string;
  backupPath?: string | null;
  recommendedTransport?: 'stdio' | 'http';
  beforeJson?: string;
  afterJson?: string;
  diffLines?: Array<{ type: 'added' | 'removed' | 'context'; text: string }>;
  errorCode?: string;
  error?: string;
}

export interface ElectronMcpBridgeTestResult {
  ok: boolean;
  latencyMs: number;
  toolCount: number;
  serverName?: string;
  runtimeCommand?: string;
  runtimeSource?: 'path' | 'common_path' | 'override' | 'missing';
  error?: string;
}

export interface ElectronLocalSkillEntry {
  id: string;
  scope: 'claude' | 'codex' | 'cursor' | 'windsurf' | 'agents' | 'workspace';
  rootDir: string;
  filePath: string;
  relativePath: string;
  fileName: string;
  name: string;
  description: string;
  sourceRepo?: string;
  sourcePath?: string;
  remoteSha?: string;
  baseContentHash?: string;
  managed: boolean;
  enabled?: boolean;
  isSymlink?: boolean;
  canonicalPath?: string;
  disabledId?: string;
  disabledAt?: string;
  originalDir?: string;
  content: string;
  contentHash: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface ElectronSkillTreeNode {
  name: string;
  relativePath: string;
  type: 'dir' | 'file';
  ext?: string;
  sizeBytes?: number;
  tooLarge?: boolean;
  children?: ElectronSkillTreeNode[];
}

export interface ElectronSkillMutationTarget {
  dirPath: string;
  filePath?: string;
  fileName?: string;
  rootDir?: string;
  scope?: string;
  relativePath?: string;
  name?: string;
  sourceRepo?: string;
  disabledId?: string;
}

export interface ElectronSkillTargetDir {
  id: string;
  label: string;
  dirPath: string;
}

export interface ElectronSkillBackupEntry {
  id: string;
  type?: 'file' | 'directory';
  targetPath: string;
  relativePath: string;
  sourceRepo: string;
  fileCount?: number;
  reason?: string;
  createdAt: string;
}

export interface ElectronSkillsBridge {
  scanLocal: (options?: {
    workspaceRoots?: string[];
  }) => Promise<{ ok: boolean; skills: ElectronLocalSkillEntry[]; error?: string }>;
  getTargets: () => Promise<{ ok: boolean; targets: ElectronSkillTargetDir[] }>;
  installOrUpdate: (request: {
    targetDir: string;
    relativePath: string;
    content: string;
    sourceRepo?: string;
    sourcePath?: string;
    remoteSha?: string;
    forceOverwrite?: boolean;
  }) => Promise<{
    ok: boolean;
    targetPath?: string;
    snapshotId?: string | null;
    contentHash?: string;
    requiresConfirmation?: boolean;
    errorCode?: string;
    error?: string;
  }>;
  rollback: (snapshotId: string) => Promise<{
    ok: boolean;
    targetPath?: string;
    snapshotId?: string;
    type?: string;
    errorCode?: string;
    error?: string;
  }>;
  listBackups: () => Promise<{ ok: boolean; backups: ElectronSkillBackupEntry[] }>;
  openDir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  readSkillTree?: (skillDir: string) => Promise<{
    ok: boolean;
    rootDir?: string;
    nodes: ElectronSkillTreeNode[];
    fileCount?: number;
    truncated?: boolean;
    errorCode?: string;
    error?: string;
  }>;
  readSkillFile?: (
    skillDir: string,
    relativePath: string,
  ) => Promise<{
    ok: boolean;
    relativePath?: string;
    content?: string;
    sizeBytes?: number;
    ext?: string;
    errorCode?: string;
    error?: string;
  }>;
  setSkillEnabled?: (
    targets: ElectronSkillMutationTarget | ElectronSkillMutationTarget[],
    enabled: boolean,
  ) => Promise<{
    ok: boolean;
    results: Array<{
      ok: boolean;
      enabled?: boolean;
      disabledId?: string;
      dirPath?: string;
      originalDir?: string;
      targetPath?: string;
      errorCode?: string;
      error?: string;
    }>;
    succeeded?: number;
    failed?: number;
    errorCode?: string;
    error?: string;
  }>;
  deleteSkill?: (targets: ElectronSkillMutationTarget | ElectronSkillMutationTarget[]) => Promise<{
    ok: boolean;
    results: Array<{
      ok: boolean;
      dirPath?: string;
      snapshotId?: string;
      fileCount?: number;
      errorCode?: string;
      error?: string;
    }>;
    snapshotIds: string[];
    errorCode?: string;
    error?: string;
  }>;
  setAgentInjection?: (request: {
    skillSlug: string;
    sourceDirPath?: string;
    sourceFilePath?: string;
    agentId: string;
    enabled: boolean;
    name?: string;
    disabledId?: string;
  }) => Promise<{
    ok: boolean;
    agentId?: string;
    enabled?: boolean;
    mode?: 'symlink' | 'copy' | 'quarantined' | 'removed' | 'already_injected';
    targetPath?: string;
    canonicalPath?: string;
    quarantined?: boolean;
    errorCode?: string;
    error?: string;
  }>;
}

export interface ElectronVectorStoreVector {
  id: string;
  values: number[];
  metadata: {
    full_name: string;
    description: string;
    language: string;
    stars: number;
    tags: string[];
    license?: string;
  };
}

export interface ElectronVectorStoreQueryMatch {
  id: string;
  score: number;
  metadata: {
    full_name: string;
    description: string;
    language: string;
    stars: number;
    tags: string[];
    license?: string;
  };
}

export interface ElectronVectorStoreStatus {
  vectorCount: number;
  dimensions: number;
  modelId?: string;
  storageBytes: number;
  dbPath: string;
  engine: 'sqlite';
}

export interface ElectronVectorStoreBridge {
  upsert: (payload: {
    profileId: string;
    vectors: ElectronVectorStoreVector[];
    modelId?: string;
  }) => Promise<{ upserted: number }>;
  query: (payload: {
    profileId: string;
    vector: number[];
    topK?: number;
    threshold?: number;
    modelId?: string;
  }) => Promise<{ matches: ElectronVectorStoreQueryMatch[] }>;
  delete: (payload: { profileId: string; ids: string[]; modelId?: string }) => Promise<{
    deleted: number;
  }>;
  cleanup: (payload: { profileId: string; keepIds: string[]; modelId?: string }) => Promise<{
    deleted: number;
  }>;
  getStatus: (payload: {
    profileId: string;
    modelId?: string;
  }) => Promise<ElectronVectorStoreStatus>;
  clear: (payload: { profileId: string; modelId?: string }) => Promise<{ deleted: number }>;
  dropProfile: (payload: { profileId: string }) => Promise<{
    dropped: boolean;
    deletedFiles: number;
  }>;
}

export interface ElectronOnnxModelStatus {
  id: string;
  task: 'embedding' | 'rerank';
  hfRepoId: string;
  displayName: string;
  dimensions?: number;
  sizeMB: number;
  downloaded: boolean;
  diskBytes: number;
  modelDir: string;
  missingFiles?: string[];
}

export interface ElectronOnnxDownloadProgress {
  modelId: string;
  file: string;
  fileIndex: number;
  totalFiles: number;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'downloading' | 'verifying' | 'completed' | 'cancelled' | 'error';
  error?: string;
}

export interface ElectronOnnxModelsBridge {
  list: () => Promise<{
    ok: boolean;
    models: ElectronOnnxModelStatus[];
    modelsRoot: string;
    error?: string;
  }>;
  download: (payload: { modelId: string; mirrorBaseUrl?: string }) => Promise<{
    ok: boolean;
    model?: ElectronOnnxModelStatus;
    cancelled?: boolean;
    error?: string;
  }>;
  cancelDownload: (payload: { modelId: string }) => Promise<{ ok: boolean }>;
  delete: (payload: {
    modelId: string;
  }) => Promise<{ ok: boolean; freedBytes?: number; error?: string }>;
  embed: (payload: {
    requestId: string;
    modelId: string;
    texts: string[];
    purpose?: 'document' | 'query';
  }) => Promise<{
    ok: boolean;
    vectors?: number[][];
    dimensions?: number;
    error?: string;
    aborted?: boolean;
  }>;
  rerank: (payload: {
    requestId: string;
    modelId: string;
    query: string;
    documents: Array<{ id: string; text: string }>;
    topN?: number;
  }) => Promise<{
    ok: boolean;
    results?: Array<{ id: string; score: number; rank: number }>;
    error?: string;
    aborted?: boolean;
  }>;
  cancelInference: (payload: { requestId: string }) => Promise<{ ok: boolean }>;
  onDownloadProgress: (listener: (progress: ElectronOnnxDownloadProgress) => void) => () => void;
}

declare module '../services/electronProxy' {
  interface ElectronAPI {
    downloads?: {
      fetchChecksumManifest?: (
        request: ElectronChecksumManifestFetchRequest,
      ) => Promise<ElectronChecksumManifestFetchResult>;
    };
    forkMonitor?: ElectronForkMonitorBridge;
    recovery?: ElectronRecoveryBridge;
    vectorStore?: ElectronVectorStoreBridge;
    onnxModels?: ElectronOnnxModelsBridge;
  }
}

export {};
