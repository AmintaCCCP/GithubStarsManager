import { useCallback, useEffect } from 'react';
import { useAppStore } from '../../../store/useAppStore';
import * as DialogModule from '../../../hooks/useDialog';
import { useT } from '../../../i18n/useT';
import {
  createInitialLocalWorkspaceState,
  type DetectedLocalTool,
  type LocalRepoMatch,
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

export function resetLocalWorkspacePluginInitForTests(): void {
  workspaceInitStarted = false;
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
