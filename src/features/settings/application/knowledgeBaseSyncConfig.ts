export const OBSIDIAN_EXPORTER_PLUGIN_ID = 'com.githubstarsmanager.obsidian-exporter';
export const OBSIDIAN_EXPORTER_ID = 'obsidian-by-category';
export const OBSIDIAN_EXPORTER_KEY = `${OBSIDIAN_EXPORTER_PLUGIN_ID}:${OBSIDIAN_EXPORTER_ID}`;
export const ANONYMOUS_ACCOUNT_SCOPE = 'anonymous';

export interface KnowledgeBaseAccountUser {
  id?: number | null;
}

export function buildKnowledgeBaseAccountKey(
  user: KnowledgeBaseAccountUser | null | undefined,
  profileId: string = 'default',
): string {
  const safeProfileId =
    typeof profileId === 'string' && profileId.trim() ? profileId.trim() : 'default';
  const userId =
    typeof user?.id === 'number' && Number.isFinite(user.id)
      ? `u${user.id}`
      : ANONYMOUS_ACCOUNT_SCOPE;
  return `${safeProfileId}:${userId}`;
}

export function buildKnowledgeBaseExporterKey(
  accountKey: string,
  exporter: { pluginId: string; id: string },
): string {
  return `${accountKey}:${exporter.pluginId}:${exporter.id}`;
}

export function resolveObsidianExporter<T extends { pluginId: string; id: string }>(
  exporters: readonly T[],
): T | null {
  const official = exporters.filter(
    (exporter) => exporter.pluginId === OBSIDIAN_EXPORTER_PLUGIN_ID,
  );
  if (official.length === 0) return null;
  return official.find((exporter) => exporter.id === OBSIDIAN_EXPORTER_ID) ?? official[0];
}

export type KnowledgeBaseUnstarredPolicy = 'none' | 'mark-unstarred' | 'move-archived';

export interface KnowledgeBaseSyncPreferences {
  groupByCategory: boolean;
  useWikilinks: boolean;
  autoSyncAfterStars: boolean;
  unstarredPolicy: KnowledgeBaseUnstarredPolicy;
}

export interface KnowledgeBaseLastSyncSummary {
  targetDir: string;
  fileCount: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  archivedCount: number;
  movedCount?: number;
  syncedAt: string;
  trigger: 'manual' | 'auto';
}

export interface KnowledgeBaseLastSyncError {
  errorCode: string;
  failedAt: string;
  trigger: 'manual' | 'auto';
  targetDir: string | null;
  message?: string;
}

export const DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS: KnowledgeBaseSyncPreferences = {
  groupByCategory: true,
  useWikilinks: true,
  autoSyncAfterStars: false,
  unstarredPolicy: 'mark-unstarred',
};

const PREFS_STORAGE_KEY = 'gsm:knowledge-base-sync-prefs:v1';
const LAST_SYNC_STORAGE_KEY = 'gsm:knowledge-base-last-sync:v1';
const LAST_SYNC_ERROR_STORAGE_KEY = 'gsm:knowledge-base-last-sync-error:v1';
const DEFAULT_ACCOUNT_KEY = buildKnowledgeBaseAccountKey(null);

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function subscribeKnowledgeBaseSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function normalizeUnstarredPolicy(value: unknown): KnowledgeBaseUnstarredPolicy {
  if (value === 'none' || value === 'mark-unstarred' || value === 'move-archived') {
    return value;
  }
  return DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS.unstarredPolicy;
}

export function normalizeKnowledgeBaseSyncPreferences(
  input: Partial<KnowledgeBaseSyncPreferences> | null | undefined,
): KnowledgeBaseSyncPreferences {
  return {
    groupByCategory:
      typeof input?.groupByCategory === 'boolean'
        ? input.groupByCategory
        : DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS.groupByCategory,
    useWikilinks:
      typeof input?.useWikilinks === 'boolean'
        ? input.useWikilinks
        : DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS.useWikilinks,
    autoSyncAfterStars:
      typeof input?.autoSyncAfterStars === 'boolean'
        ? input.autoSyncAfterStars
        : DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS.autoSyncAfterStars,
    unstarredPolicy: normalizeUnstarredPolicy(input?.unstarredPolicy),
  };
}

function scopedAccountStorageKey(base: string, accountKey: string): string {
  return `${base}__${accountKey}`;
}

export function loadKnowledgeBaseSyncPreferences(
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseSyncPreferences {
  if (typeof localStorage === 'undefined') {
    return { ...DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS };
  }
  try {
    const raw = localStorage.getItem(scopedAccountStorageKey(PREFS_STORAGE_KEY, accountKey));
    if (!raw) return { ...DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS };
    const parsed = JSON.parse(raw) as Partial<KnowledgeBaseSyncPreferences>;
    return normalizeKnowledgeBaseSyncPreferences(parsed);
  } catch {
    return { ...DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS };
  }
}

export function saveKnowledgeBaseSyncPreferences(
  patch: Partial<KnowledgeBaseSyncPreferences>,
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseSyncPreferences {
  const next = normalizeKnowledgeBaseSyncPreferences({
    ...loadKnowledgeBaseSyncPreferences(accountKey),
    ...patch,
  });
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        scopedAccountStorageKey(PREFS_STORAGE_KEY, accountKey),
        JSON.stringify(next),
      );
    } catch {
      // Ignore quota / restricted storage errors
    }
  }
  notifyListeners();
  return next;
}

export function loadLastKnowledgeBaseSyncSummary(
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseLastSyncSummary | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(scopedAccountStorageKey(LAST_SYNC_STORAGE_KEY, accountKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KnowledgeBaseLastSyncSummary>;
    if (!parsed || typeof parsed.targetDir !== 'string' || !parsed.targetDir.trim()) {
      return null;
    }
    return {
      targetDir: parsed.targetDir,
      fileCount: Number.isFinite(parsed.fileCount) ? Number(parsed.fileCount) : 0,
      createdCount: Number.isFinite(parsed.createdCount) ? Number(parsed.createdCount) : 0,
      updatedCount: Number.isFinite(parsed.updatedCount) ? Number(parsed.updatedCount) : 0,
      skippedCount: Number.isFinite(parsed.skippedCount) ? Number(parsed.skippedCount) : 0,
      archivedCount: Number.isFinite(parsed.archivedCount) ? Number(parsed.archivedCount) : 0,
      movedCount: Number.isFinite(parsed.movedCount) ? Number(parsed.movedCount) : 0,
      syncedAt: typeof parsed.syncedAt === 'string' ? parsed.syncedAt : new Date().toISOString(),
      trigger: parsed.trigger === 'auto' ? 'auto' : 'manual',
    };
  } catch {
    return null;
  }
}

export function saveLastKnowledgeBaseSyncSummary(
  summary: KnowledgeBaseLastSyncSummary,
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseLastSyncSummary {
  const normalized: KnowledgeBaseLastSyncSummary = {
    ...summary,
    movedCount: Number.isFinite(summary.movedCount) ? Number(summary.movedCount) : 0,
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        scopedAccountStorageKey(LAST_SYNC_STORAGE_KEY, accountKey),
        JSON.stringify(normalized),
      );
    } catch {
      // Ignore storage errors
    }
  }
  notifyListeners();
  return normalized;
}

export function loadLastKnowledgeBaseSyncError(
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseLastSyncError | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(
      scopedAccountStorageKey(LAST_SYNC_ERROR_STORAGE_KEY, accountKey),
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<KnowledgeBaseLastSyncError>;
    if (!parsed || typeof parsed.errorCode !== 'string' || !parsed.errorCode.trim()) {
      return null;
    }
    return {
      errorCode: parsed.errorCode.trim(),
      failedAt: typeof parsed.failedAt === 'string' ? parsed.failedAt : new Date().toISOString(),
      trigger: parsed.trigger === 'auto' ? 'auto' : 'manual',
      targetDir:
        typeof parsed.targetDir === 'string' && parsed.targetDir.trim() ? parsed.targetDir : null,
      ...(typeof parsed.message === 'string' && parsed.message.trim()
        ? { message: parsed.message.trim() }
        : {}),
    };
  } catch {
    return null;
  }
}

export function saveLastKnowledgeBaseSyncError(
  error: KnowledgeBaseLastSyncError,
  accountKey: string = DEFAULT_ACCOUNT_KEY,
): KnowledgeBaseLastSyncError {
  const normalized: KnowledgeBaseLastSyncError = {
    errorCode: error.errorCode.trim() || 'PLUGIN_EXPORT_WRITE_FAILED',
    failedAt: error.failedAt || new Date().toISOString(),
    trigger: error.trigger === 'auto' ? 'auto' : 'manual',
    targetDir:
      typeof error.targetDir === 'string' && error.targetDir.trim() ? error.targetDir : null,
    ...(typeof error.message === 'string' && error.message.trim()
      ? { message: error.message.trim() }
      : {}),
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(
        scopedAccountStorageKey(LAST_SYNC_ERROR_STORAGE_KEY, accountKey),
        JSON.stringify(normalized),
      );
    } catch {
      // Ignore storage errors
    }
  }
  notifyListeners();
  return normalized;
}

export function clearLastKnowledgeBaseSyncError(accountKey: string = DEFAULT_ACCOUNT_KEY): void {
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(scopedAccountStorageKey(LAST_SYNC_ERROR_STORAGE_KEY, accountKey));
    } catch {
      // Ignore storage errors
    }
  }
  notifyListeners();
}
