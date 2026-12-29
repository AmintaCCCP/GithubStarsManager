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

declare global {
  interface Window {
    electronAPI?: {
      downloads?: {
        fetchChecksumManifest?: (
          request: ElectronChecksumManifestFetchRequest,
        ) => Promise<ElectronChecksumManifestFetchResult>;
      };
      forkMonitor?: ElectronForkMonitorBridge;
      recovery?: ElectronRecoveryBridge;
    };
  }
}

export {};
