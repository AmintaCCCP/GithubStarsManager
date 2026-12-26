import type {
  ElectronPluginAPI,
  ElectronVaultSyncAPI,
  PluginListResult,
  PluginOperationResult,
  RunPluginActionRequest,
  RunPluginActionResult,
} from './types';
import {
  BUILTIN_KNOWLEDGE_BASE_EXPORTER_ID,
  BUILTIN_KNOWLEDGE_BASE_PLUGIN_ID,
  runBuiltinKnowledgeBaseExporter,
  type KnowledgeBaseExportOptions,
} from './builtinKnowledgeBaseExporter';

const unavailableError = () =>
  ({
    success: false,
    error: {
      code: 'PLUGIN_API_UNAVAILABLE',
      message: 'Plugin API is available only in the desktop app',
    },
  }) as const;

const unavailable = (): PluginOperationResult => unavailableError();

const unavailableAction = (): RunPluginActionResult => unavailableError();

function api(): ElectronPluginAPI | undefined {
  return typeof window === 'undefined' ? undefined : window.electronAPI?.plugins;
}

export const pluginClient = {
  isSupported(): boolean {
    return typeof window !== 'undefined' && !!window.electronAPI?.plugins;
  },
  async list(): Promise<PluginListResult> {
    return api()?.list() ?? { plugins: [], invalidPlugins: [] };
  },
  async installFromDirectory(): ReturnType<ElectronPluginAPI['installFromDirectory']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.installFromDirectory();
  },
  async enable(pluginId: string, grantedPermissions: string[]): Promise<PluginOperationResult> {
    return api()?.enable(pluginId, grantedPermissions) ?? unavailable();
  },
  async disable(pluginId: string): Promise<PluginOperationResult> {
    return api()?.disable(pluginId) ?? unavailable();
  },
  async uninstall(pluginId: string, removePluginData?: boolean): Promise<PluginOperationResult> {
    return api()?.uninstall(pluginId, removePluginData) ?? unavailable();
  },
  async runAction(request: RunPluginActionRequest): Promise<RunPluginActionResult> {
    return api()?.runAction(request) ?? unavailableAction();
  },
  async runProcessor(
    request: Parameters<ElectronPluginAPI['runProcessor']>[0],
  ): ReturnType<ElectronPluginAPI['runProcessor']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.runProcessor(request);
  },
  async pushSnapshot(
    snapshot: Parameters<ElectronPluginAPI['pushSnapshot']>[0],
  ): ReturnType<ElectronPluginAPI['pushSnapshot']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.pushSnapshot(snapshot);
  },
  async runReleaseProcessor(
    request: Parameters<ElectronPluginAPI['runReleaseProcessor']>[0],
  ): ReturnType<ElectronPluginAPI['runReleaseProcessor']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.runReleaseProcessor(request);
  },
  async downloadReleaseAsset(
    request: Parameters<ElectronPluginAPI['downloadReleaseAsset']>[0],
  ): ReturnType<ElectronPluginAPI['downloadReleaseAsset']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.downloadReleaseAsset(request);
  },
  async runExporter(
    request: Parameters<ElectronPluginAPI['runExporter']>[0] & {
      options?: KnowledgeBaseExportOptions;
    },
  ): ReturnType<ElectronPluginAPI['runExporter']> {
    if (
      request.pluginId === BUILTIN_KNOWLEDGE_BASE_PLUGIN_ID &&
      request.exporterId === BUILTIN_KNOWLEDGE_BASE_EXPORTER_ID
    ) {
      return {
        success: true,
        result: runBuiltinKnowledgeBaseExporter(request.repositories, request.options),
      };
    }
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.runExporter({
      pluginId: request.pluginId,
      exporterId: request.exporterId,
      repositories: request.repositories,
    });
  },
  async getPage(pluginId: string, pageId: string): ReturnType<ElectronPluginAPI['getPage']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.getPage(pluginId, pageId);
  },
  async requestPageCapability(
    request: Parameters<ElectronPluginAPI['requestPageCapability']>[0],
  ): ReturnType<ElectronPluginAPI['requestPageCapability']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.requestPageCapability(request);
  },
  async getSearchEndpoint(): ReturnType<ElectronPluginAPI['getSearchEndpoint']> {
    return api()?.getSearchEndpoint() ?? { endpoint: null };
  },
  async configureWebSearch(
    endpoint: string | null,
  ): ReturnType<ElectronPluginAPI['configureWebSearch']> {
    return api()?.configureWebSearch(endpoint) ?? unavailable();
  },
  async searchWeb(
    request: Parameters<ElectronPluginAPI['searchWeb']>[0],
  ): ReturnType<ElectronPluginAPI['searchWeb']> {
    const pluginApi = api();
    if (!pluginApi) return unavailableError();
    return pluginApi.searchWeb(request);
  },
};

interface RawElectronVaultSyncAPI {
  selectDirectory: (defaultPath?: string) => Promise<{
    success: boolean;
    path?: string;
    canceled?: boolean;
    error?: string;
  }>;
  checkDirectory: (targetDir: string) => Promise<{
    ok: boolean;
    path?: string;
    error?: string;
  }>;
  sync: (payload: {
    targetDir: string;
    files: Array<{ relativePath: string; content: string }>;
    preserveManualNotes?: boolean;
    dryRun?: boolean;
  }) => Promise<{
    success: boolean;
    error?: string;
    summary?: {
      targetDir: string;
      added: number;
      updated: number;
      skipped: number;
      total: number;
      dryRun: boolean;
    };
  }>;
}

function vaultSyncApi(): RawElectronVaultSyncAPI | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { electronAPI?: { vaultSync?: RawElectronVaultSyncAPI } })
    .electronAPI?.vaultSync;
}

export const vaultSyncClient = {
  isSupported(): boolean {
    return !!vaultSyncApi();
  },
  async selectDirectory(): ReturnType<ElectronVaultSyncAPI['selectDirectory']> {
    const apiRef = vaultSyncApi();
    if (!apiRef) return { canceled: true, directoryPath: null };
    const result = await apiRef.selectDirectory();
    if (!result.success || !result.path) {
      return { canceled: Boolean(result.canceled), directoryPath: null };
    }
    return { canceled: false, directoryPath: result.path };
  },
  async checkDirectory(directoryPath: string): ReturnType<ElectronVaultSyncAPI['checkDirectory']> {
    const apiRef = vaultSyncApi();
    if (!apiRef) {
      return {
        exists: false,
        writable: false,
        isDirectory: false,
        error: 'Vault sync is available only in the desktop app',
      };
    }
    const result = await apiRef.checkDirectory(directoryPath);
    return {
      exists: result.ok,
      writable: result.ok,
      isDirectory: result.ok,
      ...(result.error ? { error: result.error } : {}),
    };
  },
  async sync(
    payload: Parameters<ElectronVaultSyncAPI['sync']>[0],
  ): ReturnType<ElectronVaultSyncAPI['sync']> {
    const apiRef = vaultSyncApi();
    if (!apiRef) {
      return {
        success: false,
        created: 0,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        failed: 0,
        errors: [],
        error: 'Vault sync is available only in the desktop app',
      };
    }
    const result = await apiRef.sync({
      targetDir: payload.vaultPath,
      files: payload.files,
      preserveManualNotes: payload.preserveManualNotes,
      dryRun: payload.dryRun,
    });
    if (!result.success || !result.summary) {
      return {
        success: false,
        created: 0,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        failed: 0,
        errors: [],
        error: result.error,
      };
    }
    return {
      success: true,
      vaultPath: result.summary.targetDir,
      created: result.summary.added,
      updated: result.summary.updated,
      unchanged: result.summary.skipped,
      skipped: result.summary.skipped,
      failed: 0,
      errors: [],
      dryRun: result.summary.dryRun,
    };
  },
};
