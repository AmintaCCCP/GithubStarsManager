import type {
  AIConfig,
  AppState,
  AssetFilter,
  Category,
  ProxyConfig,
  RpcDownloadConfig,
  WebDAVConfig,
} from '../../../types';

export const WORKSPACE_BACKUP_VERSION = '2.0';
const MASKED_SECRET = '***';

export interface WorkspaceBackupSummary {
  version: string;
  isV2: boolean;
  exportedAt: string | null;
  includeKeysInBackup: boolean;
  repositoryCount: number;
  releaseCount: number;
  customCategoryCount: number;
  aiConfigCount: number;
  webdavConfigCount: number;
  assetFilterCount: number;
  subscriptionChannelCount: number;
  hasUiPreferences: boolean;
  hasReleaseState: boolean;
}

export interface AtomicRestoreOptions {
  keepCurrentWebDAV?: boolean;
}

const BACKUP_VERSION_RE = /^\d+(?:\.\d+)*$/;

const BACKUP_RECORD_ARRAY_FIELDS = [
  'repositories',
  'releases',
  'customCategories',
  'assetFilters',
  'subscriptionChannels',
  'aiConfigs',
  'webdavConfigs',
  'headerMenuConfig',
] as const;

const BACKUP_SCALAR_ARRAY_FIELDS = [
  'hiddenDefaultCategoryIds',
  'categoryOrder',
  'releaseSubscriptions',
  'readReleases',
  'releaseSelectedFilters',
  'releaseExpandedRepositories',
] as const;

const BACKUP_ARRAY_FIELDS = [...BACKUP_RECORD_ARRAY_FIELDS, ...BACKUP_SCALAR_ARRAY_FIELDS] as const;

const BACKUP_RECORD_FIELDS = [
  'defaultCategoryOverrides',
  'releaseSourceSettings',
  'searchFilters',
  'aiCacheSettings',
  'proxyConfig',
  'rpcDownloadConfig',
  'pluginCustomIcons',
] as const;

const BACKUP_STRING_PREFERENCE_FIELDS = [
  'theme',
  'themeMode',
  'themePreset',
  'themePresetLight',
  'themePresetDark',
  'language',
  'routeMode',
  'releaseViewMode',
  'releaseSearchQuery',
] as const;

const BACKUP_BOOLEAN_PREFERENCE_FIELDS = ['isSidebarCollapsed'] as const;

export type WorkspaceBackupValidationResult =
  | { valid: true; payload: Record<string, unknown> }
  | {
      valid: false;
      reason: 'not_object' | 'invalid_version' | 'invalid_field_type' | 'empty_payload';
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates that a parsed JSON value is a structurally valid workspace backup payload
 * (v1.x or v2.x). Rejects primitives, arrays, empty objects, arbitrary non-backup
 * objects, invalid version formats, and corrupted core field types.
 */
export function validateWorkspaceBackupPayload(raw: unknown): WorkspaceBackupValidationResult {
  if (!isRecord(raw)) {
    return { valid: false, reason: 'not_object' };
  }

  if (raw.version !== undefined) {
    if (typeof raw.version !== 'string' || !BACKUP_VERSION_RE.test(raw.version.trim())) {
      return { valid: false, reason: 'invalid_version' };
    }
  }

  let hasRecognizedCoreField = false;

  for (const field of BACKUP_ARRAY_FIELDS) {
    if (raw[field] !== undefined) {
      if (!Array.isArray(raw[field])) {
        return { valid: false, reason: 'invalid_field_type' };
      }
      hasRecognizedCoreField = true;
    }
  }

  for (const field of BACKUP_RECORD_ARRAY_FIELDS) {
    const value = raw[field];
    if (Array.isArray(value) && !value.every(isRecord)) {
      return { valid: false, reason: 'invalid_field_type' };
    }
  }

  for (const field of BACKUP_RECORD_FIELDS) {
    if (raw[field] !== undefined) {
      if (!isRecord(raw[field])) {
        return { valid: false, reason: 'invalid_field_type' };
      }
      hasRecognizedCoreField = true;
    }
  }

  for (const field of BACKUP_STRING_PREFERENCE_FIELDS) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== 'string') {
        return { valid: false, reason: 'invalid_field_type' };
      }
      hasRecognizedCoreField = true;
    }
  }

  for (const field of BACKUP_BOOLEAN_PREFERENCE_FIELDS) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== 'boolean') {
        return { valid: false, reason: 'invalid_field_type' };
      }
      hasRecognizedCoreField = true;
    }
  }

  if (!hasRecognizedCoreField) {
    return { valid: false, reason: 'empty_payload' };
  }

  return { valid: true, payload: raw };
}

export function isValidWorkspaceBackupPayload(raw: unknown): raw is Record<string, unknown> {
  return validateWorkspaceBackupPayload(raw).valid;
}

function isRealSecret(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value !== MASKED_SECRET;
}

function maskSecret(value: string | null | undefined, includeKeys: boolean): string {
  if (!value) return '';
  return includeKeys ? value : MASKED_SECRET;
}

/**
 * Builds a unified v2.0 workspace backup payload for WebDAV snapshots.
 * Keeps top-level fields compatible with legacy v1.2 readers while covering
 * the full workspace state (categories, ordering, overrides, active AI config,
 * asset filters, subscription channels, and UI preferences).
 */
export function buildWorkspaceBackupPayload(
  state: AppState,
  nowIso: string = new Date().toISOString(),
): Record<string, unknown> {
  const includeKeys = state.includeKeysInBackup;

  return {
    version: WORKSPACE_BACKUP_VERSION,
    exportedAt: nowIso,
    includeKeysInBackup: includeKeys,

    // Core data
    repositories: state.repositories,
    releases: state.releases,
    customCategories: state.customCategories,
    hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
    defaultCategoryOverrides: state.defaultCategoryOverrides,
    categoryOrder: state.categoryOrder,
    assetFilters: state.assetFilters,

    // Subscriptions & filters
    releaseSubscriptions: Array.from(state.releaseSubscriptions),
    releaseSourceSettings: state.releaseSourceSettings,
    readReleases: Array.from(state.readReleases),
    subscriptionChannels: state.subscriptionChannels,
    searchFilters: state.searchFilters,

    // AI, WebDAV, Network & RPC configs
    aiConfigs: state.aiConfigs.map((config) => ({
      ...config,
      apiKey: maskSecret(config.apiKey, includeKeys),
    })),
    activeAIConfig: state.activeAIConfig,
    aiCacheSettings: state.aiCacheSettings,
    webdavConfigs: state.webdavConfigs.map((config) => ({
      ...config,
      password: maskSecret(config.password, includeKeys),
    })),
    activeWebDAVConfig: state.activeWebDAVConfig,
    proxyConfig: {
      ...state.proxyConfig,
      password: maskSecret(state.proxyConfig.password, includeKeys),
    },
    rpcDownloadConfig: {
      ...state.rpcDownloadConfig,
      secret: maskSecret(state.rpcDownloadConfig.secret, includeKeys),
    },
    routeMode: state.routeMode,
    backendApiSecret: state.backendApiSecret
      ? includeKeys
        ? state.backendApiSecret
        : MASKED_SECRET
      : null,

    // UI & workspace preferences
    themeMode: state.themeMode,
    themePresetLight: state.themePresetLight,
    themePresetDark: state.themePresetDark,
    language: state.language,
    headerMenuConfig: state.headerMenuConfig,
    pluginCustomIcons: state.pluginCustomIcons,
    isSidebarCollapsed: state.isSidebarCollapsed,
    releaseViewMode: state.releaseViewMode,
    releaseSelectedFilters: state.releaseSelectedFilters,
    releaseSearchQuery: state.releaseSearchQuery,
    releaseExpandedRepositories: Array.from(state.releaseExpandedRepositories),
  };
}

/**
 * Extracts a lightweight, user-facing summary from a downloaded backup snapshot
 * (supports both v2.0 and legacy v1.2 payloads).
 */
export function parseWorkspaceBackupSummary(raw: unknown): WorkspaceBackupSummary | null {
  const validation = validateWorkspaceBackupPayload(raw);
  if (!validation.valid) return null;
  const payload = validation.payload;

  const version =
    typeof payload.version === 'string' && payload.version.trim() ? payload.version.trim() : '1.0';
  const isV2 = version.startsWith('2.');
  const exportedAt = typeof payload.exportedAt === 'string' ? payload.exportedAt : null;
  const includeKeysInBackup =
    typeof payload.includeKeysInBackup === 'boolean' ? payload.includeKeysInBackup : true;

  const repositoryCount = Array.isArray(payload.repositories) ? payload.repositories.length : 0;
  const releaseCount = Array.isArray(payload.releases) ? payload.releases.length : 0;
  const customCategoryCount = Array.isArray(payload.customCategories)
    ? payload.customCategories.length
    : 0;
  const aiConfigCount = Array.isArray(payload.aiConfigs) ? payload.aiConfigs.length : 0;
  const webdavConfigCount = Array.isArray(payload.webdavConfigs) ? payload.webdavConfigs.length : 0;
  const assetFilterCount = Array.isArray(payload.assetFilters) ? payload.assetFilters.length : 0;
  const subscriptionChannelCount = Array.isArray(payload.subscriptionChannels)
    ? payload.subscriptionChannels.length
    : 0;

  const hasUiPreferences =
    payload.theme !== undefined ||
    payload.themeMode !== undefined ||
    payload.themePreset !== undefined ||
    payload.themePresetLight !== undefined ||
    payload.themePresetDark !== undefined ||
    payload.language !== undefined ||
    payload.headerMenuConfig !== undefined ||
    payload.pluginCustomIcons !== undefined;

  const hasReleaseState =
    Array.isArray(payload.releaseSubscriptions) ||
    Array.isArray(payload.readReleases) ||
    isRecord(payload.releaseSourceSettings);

  return {
    version,
    isV2,
    exportedAt,
    includeKeysInBackup,
    repositoryCount,
    releaseCount,
    customCategoryCount,
    aiConfigCount,
    webdavConfigCount,
    assetFilterCount,
    subscriptionChannelCount,
    hasUiPreferences,
    hasReleaseState,
  };
}

/**
 * Builds a single atomic Zustand state patch from a downloaded backup payload.
 * Never invokes store actions with side-effects (such as `deleteCustomCategory`),
 * preserving repository `custom_category` and `category_locked` values intact.
 */
export function buildAtomicRestorePatch(
  currentState: AppState,
  backupData: Record<string, unknown>,
  options: AtomicRestoreOptions = {},
): Partial<AppState> {
  const validation = validateWorkspaceBackupPayload(backupData);
  if (!validation.valid) {
    throw new Error(`Invalid workspace backup payload (${validation.reason})`);
  }

  const keepCurrentWebDAV = options.keepCurrentWebDAV ?? true;
  const backupIncludedKeys =
    typeof backupData.includeKeysInBackup === 'boolean' ? backupData.includeKeysInBackup : true;

  const patch: Partial<AppState> = {};

  // 1. Repositories & Releases
  if (Array.isArray(backupData.repositories)) {
    patch.repositories = backupData.repositories as AppState['repositories'];
  }
  if (Array.isArray(backupData.releases)) {
    patch.releases = backupData.releases as AppState['releases'];
  }

  // 2. Release subscriptions, sources & read state
  if (Array.isArray(backupData.releaseSubscriptions)) {
    const ids = backupData.releaseSubscriptions.filter(
      (id): id is number => typeof id === 'number',
    );
    patch.releaseSubscriptions = new Set(ids);
  }
  if (isRecord(backupData.releaseSourceSettings)) {
    patch.releaseSourceSettings =
      backupData.releaseSourceSettings as unknown as AppState['releaseSourceSettings'];
  }
  if (Array.isArray(backupData.readReleases)) {
    const ids = backupData.readReleases.filter((id): id is number => typeof id === 'number');
    patch.readReleases = new Set(ids);
  }

  // 3. Categories, overrides, ordering & asset filters (atomic, no repository side-effects)
  if (Array.isArray(backupData.customCategories)) {
    const validCategories: Category[] = [];
    for (const item of backupData.customCategories) {
      if (isRecord(item) && typeof item.id === 'string' && typeof item.name === 'string') {
        validCategories.push({
          ...(item as unknown as Category),
          isCustom: true,
        });
      }
    }
    patch.customCategories = validCategories;
  }
  if (Array.isArray(backupData.hiddenDefaultCategoryIds)) {
    patch.hiddenDefaultCategoryIds = backupData.hiddenDefaultCategoryIds.filter(
      (id): id is string => typeof id === 'string',
    );
  }
  if (isRecord(backupData.defaultCategoryOverrides)) {
    patch.defaultCategoryOverrides =
      backupData.defaultCategoryOverrides as AppState['defaultCategoryOverrides'];
  }
  if (Array.isArray(backupData.categoryOrder)) {
    patch.categoryOrder = backupData.categoryOrder.filter(
      (id): id is string => typeof id === 'string',
    );
  }
  if (Array.isArray(backupData.assetFilters)) {
    patch.assetFilters = backupData.assetFilters as AssetFilter[];
  }

  // 4. Subscription channels & search filters
  if (Array.isArray(backupData.subscriptionChannels)) {
    patch.subscriptionChannels =
      backupData.subscriptionChannels as AppState['subscriptionChannels'];
  }
  if (isRecord(backupData.searchFilters)) {
    patch.searchFilters = {
      ...currentState.searchFilters,
      ...(backupData.searchFilters as Partial<AppState['searchFilters']>),
    };
  }

  // 5. AI Configs & activeAIConfig
  if (Array.isArray(backupData.aiConfigs)) {
    const currentAiMap = new Map(currentState.aiConfigs.map((config) => [config.id, config]));
    const restoredAiConfigs: AIConfig[] = [];

    for (const rawConfig of backupData.aiConfigs) {
      if (!isRecord(rawConfig) || typeof rawConfig.id !== 'string' || !rawConfig.id) continue;
      const incoming = rawConfig as unknown as AIConfig;
      const existing = currentAiMap.get(incoming.id);
      const apiKey =
        backupIncludedKeys && isRealSecret(incoming.apiKey)
          ? incoming.apiKey
          : (existing?.apiKey ?? '');
      restoredAiConfigs.push({
        ...incoming,
        apiKey,
      });
    }

    const desiredActiveAiId =
      typeof backupData.activeAIConfig === 'string' &&
      restoredAiConfigs.some((config) => config.id === backupData.activeAIConfig)
        ? backupData.activeAIConfig
        : (restoredAiConfigs.find((config) => config.isActive)?.id ??
          (currentState.activeAIConfig &&
          restoredAiConfigs.some((config) => config.id === currentState.activeAIConfig)
            ? currentState.activeAIConfig
            : null));

    patch.aiConfigs = restoredAiConfigs.map((config) => ({
      ...config,
      isActive: config.id === desiredActiveAiId,
    }));
    patch.activeAIConfig = desiredActiveAiId;
  }

  if (isRecord(backupData.aiCacheSettings)) {
    patch.aiCacheSettings = {
      ...currentState.aiCacheSettings,
      ...(backupData.aiCacheSettings as Partial<AppState['aiCacheSettings']>),
    };
  }

  // 6. WebDAV Configs & activeWebDAVConfig (preserving current active connection by default)
  if (Array.isArray(backupData.webdavConfigs)) {
    const currentWebdavMap = new Map(
      currentState.webdavConfigs.map((config) => [config.id, config]),
    );
    const currentActiveId = currentState.activeWebDAVConfig;
    const currentActiveConfig = currentActiveId ? currentWebdavMap.get(currentActiveId) : undefined;

    const restoredWebdavConfigs: WebDAVConfig[] = [];
    const seenIds = new Set<string>();

    for (const rawConfig of backupData.webdavConfigs) {
      if (!isRecord(rawConfig) || typeof rawConfig.id !== 'string' || !rawConfig.id) continue;
      const incoming = rawConfig as unknown as WebDAVConfig;
      seenIds.add(incoming.id);

      if (keepCurrentWebDAV && currentActiveConfig && incoming.id === currentActiveConfig.id) {
        // Keep the active local WebDAV config untouched so the user never loses their live connection
        restoredWebdavConfigs.push({ ...currentActiveConfig, isActive: true });
        continue;
      }

      const existing = currentWebdavMap.get(incoming.id);
      const password =
        backupIncludedKeys && isRealSecret(incoming.password)
          ? incoming.password
          : (existing?.password ?? '');
      restoredWebdavConfigs.push({
        ...incoming,
        password,
        isActive: false,
      });
    }

    if (keepCurrentWebDAV && currentActiveConfig && !seenIds.has(currentActiveConfig.id)) {
      restoredWebdavConfigs.unshift({ ...currentActiveConfig, isActive: true });
    }

    let nextActiveWebdavId: string | null = null;
    if (keepCurrentWebDAV && currentActiveConfig) {
      nextActiveWebdavId = currentActiveConfig.id;
    } else if (
      typeof backupData.activeWebDAVConfig === 'string' &&
      restoredWebdavConfigs.some((config) => config.id === backupData.activeWebDAVConfig)
    ) {
      nextActiveWebdavId = backupData.activeWebDAVConfig;
    } else if (
      currentActiveId &&
      restoredWebdavConfigs.some((config) => config.id === currentActiveId)
    ) {
      nextActiveWebdavId = currentActiveId;
    }

    patch.webdavConfigs = restoredWebdavConfigs.map((config) => ({
      ...config,
      isActive: config.id === nextActiveWebdavId,
    }));
    patch.activeWebDAVConfig = nextActiveWebdavId;
  }

  // 7. Proxy, RPC, Route mode, Backend API secret
  if (isRecord(backupData.proxyConfig)) {
    const incoming = backupData.proxyConfig as unknown as ProxyConfig;
    patch.proxyConfig = {
      ...currentState.proxyConfig,
      ...incoming,
      password:
        backupIncludedKeys && isRealSecret(incoming.password)
          ? incoming.password
          : currentState.proxyConfig.password,
    };
  }

  if (isRecord(backupData.rpcDownloadConfig)) {
    const incoming = backupData.rpcDownloadConfig as unknown as RpcDownloadConfig;
    patch.rpcDownloadConfig = {
      ...currentState.rpcDownloadConfig,
      ...incoming,
      secret:
        backupIncludedKeys && isRealSecret(incoming.secret)
          ? incoming.secret
          : currentState.rpcDownloadConfig.secret,
    };
  }

  const restoredRouteMode = backupData.routeMode;
  if (
    restoredRouteMode === 'backend' ||
    restoredRouteMode === 'browser' ||
    restoredRouteMode === 'auto'
  ) {
    patch.routeMode = restoredRouteMode;
  }

  if (
    backupIncludedKeys &&
    backupData.backendApiSecret !== undefined &&
    backupData.backendApiSecret !== MASKED_SECRET
  ) {
    patch.backendApiSecret =
      typeof backupData.backendApiSecret === 'string' ? backupData.backendApiSecret : null;
  }

  // 8. UI & workspace preferences (v2.0+)
  if (
    backupData.themeMode === 'light' ||
    backupData.themeMode === 'dark' ||
    backupData.themeMode === 'system'
  ) {
    patch.themeMode = backupData.themeMode;
  }
  if (typeof backupData.themePresetLight === 'string') {
    patch.themePresetLight = backupData.themePresetLight as AppState['themePresetLight'];
  }
  if (typeof backupData.themePresetDark === 'string') {
    patch.themePresetDark = backupData.themePresetDark as AppState['themePresetDark'];
  }
  if (typeof backupData.language === 'string') {
    patch.language = backupData.language as AppState['language'];
  }
  if (Array.isArray(backupData.headerMenuConfig)) {
    patch.headerMenuConfig = backupData.headerMenuConfig as AppState['headerMenuConfig'];
  }
  if (isRecord(backupData.pluginCustomIcons)) {
    patch.pluginCustomIcons = backupData.pluginCustomIcons as AppState['pluginCustomIcons'];
  }
  if (typeof backupData.isSidebarCollapsed === 'boolean') {
    patch.isSidebarCollapsed = backupData.isSidebarCollapsed;
  }
  if (backupData.releaseViewMode === 'timeline' || backupData.releaseViewMode === 'repository') {
    patch.releaseViewMode = backupData.releaseViewMode;
  }
  if (Array.isArray(backupData.releaseSelectedFilters)) {
    patch.releaseSelectedFilters = backupData.releaseSelectedFilters.filter(
      (item): item is string => typeof item === 'string',
    );
  }
  if (typeof backupData.releaseSearchQuery === 'string') {
    patch.releaseSearchQuery = backupData.releaseSearchQuery;
  }
  if (Array.isArray(backupData.releaseExpandedRepositories)) {
    patch.releaseExpandedRepositories = new Set(
      backupData.releaseExpandedRepositories.filter((id): id is number => typeof id === 'number'),
    );
  }

  return patch;
}
