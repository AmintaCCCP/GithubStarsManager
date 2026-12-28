import type { AppStoreSlice } from '../types';

export interface LocalRepoMatch {
  repoFullName: string;
  path: string;
  branch: string | null;
  remoteUrl: string;
  scannedAt: number;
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
}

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
