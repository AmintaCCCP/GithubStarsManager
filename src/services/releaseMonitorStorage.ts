import {
  DEFAULT_RELEASE_MONITOR_CONFIG,
  DEFAULT_REPO_RELEASE_RULE,
  type ReleaseMonitorConfig,
  type ReleaseMonitorStorageSnapshot,
  type RepoMonitorHealth,
  type RepoReleaseRule,
  type WebhookDeliveryFailure,
} from '../types/releaseMonitor';

const STORAGE_PREFIX = 'gsm:release-monitor:v1:';
const MAX_FAILED_DELIVERIES = 50;

const normalizeAccountScope = (accountKey: string | null | undefined): string => {
  const trimmed = typeof accountKey === 'string' ? accountKey.trim() : '';
  return trimmed || 'default';
};

const normalizeRepoKey = (fullName: string): string => fullName.trim().toLowerCase();

const getStorageKey = (accountKey: string | null | undefined): string =>
  `${STORAGE_PREFIX}${normalizeAccountScope(accountKey)}`;

const createEmptySnapshot = (): ReleaseMonitorStorageSnapshot => ({
  config: {
    ...DEFAULT_RELEASE_MONITOR_CONFIG,
    quietHours: { ...DEFAULT_RELEASE_MONITOR_CONFIG.quietHours },
    webhooks: [],
  },
  repoRules: {},
  repoHealth: {},
  failedDeliveries: [],
});

const sanitizeConfig = (raw: unknown): ReleaseMonitorConfig => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptySnapshot().config;
  }
  const obj = raw as Record<string, unknown>;
  const intervalRaw = typeof obj.intervalMinutes === 'number' ? obj.intervalMinutes : 30;
  const intervalMinutes = [15, 30, 60, 180].includes(intervalRaw) ? intervalRaw : 30;
  const quietRaw =
    obj.quietHours && typeof obj.quietHours === 'object' && !Array.isArray(obj.quietHours)
      ? (obj.quietHours as Record<string, unknown>)
      : {};
  const webhooks = Array.isArray(obj.webhooks)
    ? obj.webhooks.filter(
        (item): item is ReleaseMonitorConfig['webhooks'][number] =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).id === 'string' &&
          typeof (item as Record<string, unknown>).url === 'string',
      )
    : [];

  return {
    enabled: Boolean(obj.enabled),
    intervalMinutes,
    desktopNotificationEnabled:
      typeof obj.desktopNotificationEnabled === 'boolean' ? obj.desktopNotificationEnabled : true,
    aggregateSummary: typeof obj.aggregateSummary === 'boolean' ? obj.aggregateSummary : true,
    quietHours: {
      enabled: Boolean(quietRaw.enabled),
      start: typeof quietRaw.start === 'string' && quietRaw.start ? quietRaw.start : '23:00',
      end: typeof quietRaw.end === 'string' && quietRaw.end ? quietRaw.end : '08:00',
      webhookPolicy: quietRaw.webhookPolicy === 'digest_after' ? 'digest_after' : 'skip',
    },
    webhooks,
  };
};

export const loadReleaseMonitorSnapshot = (
  accountKey: string | null | undefined,
): ReleaseMonitorStorageSnapshot => {
  try {
    if (typeof localStorage === 'undefined') return createEmptySnapshot();
    const raw = localStorage.getItem(getStorageKey(accountKey));
    if (!raw) return createEmptySnapshot();
    const parsed = JSON.parse(raw) as Partial<ReleaseMonitorStorageSnapshot>;
    return {
      config: sanitizeConfig(parsed.config),
      repoRules:
        parsed.repoRules && typeof parsed.repoRules === 'object' && !Array.isArray(parsed.repoRules)
          ? parsed.repoRules
          : {},
      repoHealth:
        parsed.repoHealth &&
        typeof parsed.repoHealth === 'object' &&
        !Array.isArray(parsed.repoHealth)
          ? parsed.repoHealth
          : {},
      failedDeliveries: Array.isArray(parsed.failedDeliveries)
        ? parsed.failedDeliveries.slice(0, MAX_FAILED_DELIVERIES)
        : [],
    };
  } catch {
    return createEmptySnapshot();
  }
};

export const saveReleaseMonitorSnapshot = (
  accountKey: string | null | undefined,
  snapshot: ReleaseMonitorStorageSnapshot,
): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    const trimmed: ReleaseMonitorStorageSnapshot = {
      ...snapshot,
      failedDeliveries: snapshot.failedDeliveries.slice(0, MAX_FAILED_DELIVERIES),
    };
    localStorage.setItem(getStorageKey(accountKey), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
};

export const saveReleaseMonitorConfig = (
  accountKey: string | null | undefined,
  config: ReleaseMonitorConfig,
): ReleaseMonitorStorageSnapshot => {
  const current = loadReleaseMonitorSnapshot(accountKey);
  const next: ReleaseMonitorStorageSnapshot = {
    ...current,
    config: sanitizeConfig(config),
  };
  saveReleaseMonitorSnapshot(accountKey, next);
  return next;
};

const normalizeLocalTarget = (
  target: RepoReleaseRule['local_target'],
): NonNullable<RepoReleaseRule['local_target']> | undefined => {
  if (!target || typeof target !== 'object') return undefined;
  const type = target.type;
  if (
    type !== 'macos_app' &&
    type !== 'windows_registry' &&
    type !== 'executable' &&
    type !== 'manual'
  ) {
    return undefined;
  }
  const normalized = {
    type,
    ...(target.display_name?.trim() ? { display_name: target.display_name.trim() } : {}),
    ...(target.bundle_id?.trim() ? { bundle_id: target.bundle_id.trim() } : {}),
    ...(target.registry_key?.trim() ? { registry_key: target.registry_key.trim() } : {}),
    ...(target.install_path?.trim() ? { install_path: target.install_path.trim() } : {}),
    ...(target.team_id?.trim() ? { team_id: target.team_id.trim() } : {}),
    ...(Array.isArray(target.version_args) && target.version_args.length > 0
      ? { version_args: target.version_args.map((arg) => String(arg).trim()).filter(Boolean) }
      : {}),
  };
  return normalized;
};

const normalizePostDownloadHook = (
  hook: RepoReleaseRule['post_download_hook'],
): NonNullable<RepoReleaseRule['post_download_hook']> | undefined => {
  if (!hook || typeof hook !== 'object') return undefined;
  const type =
    hook.type === 'brew' ||
    hook.type === 'winget' ||
    hook.type === 'scoop' ||
    hook.type === 'custom'
      ? hook.type
      : 'custom';
  const command = typeof hook.command === 'string' ? hook.command.trim() : '';
  const enabled = Boolean(hook.enabled);
  if (!enabled && !command) return undefined;
  return {
    enabled,
    type,
    command,
    auto_sync_version: hook.auto_sync_version !== false,
  };
};

export const saveRepoReleaseRule = (
  accountKey: string | null | undefined,
  repoFullName: string,
  rule: RepoReleaseRule,
): ReleaseMonitorStorageSnapshot => {
  const current = loadReleaseMonitorSnapshot(accountKey);
  const key = normalizeRepoKey(repoFullName);
  const existing = current.repoRules[key];

  const installedVersion =
    rule.installed_version !== undefined
      ? rule.installed_version.trim()
      : existing?.installed_version?.trim() || '';
  const installedAt =
    rule.installed_at !== undefined
      ? rule.installed_at.trim()
      : installedVersion
        ? existing?.installed_at?.trim() || ''
        : '';
  const localTarget =
    rule.local_target !== undefined
      ? normalizeLocalTarget(rule.local_target)
      : normalizeLocalTarget(existing?.local_target ?? null);
  const postDownloadHook =
    rule.post_download_hook !== undefined
      ? normalizePostDownloadHook(rule.post_download_hook)
      : normalizePostDownloadHook(existing?.post_download_hook ?? null);

  const isDefault =
    rule.prerelease_mode === DEFAULT_REPO_RELEASE_RULE.prerelease_mode &&
    !rule.version_include_regex.trim() &&
    !rule.version_exclude_regex.trim() &&
    !installedVersion &&
    !localTarget &&
    !postDownloadHook;

  const nextRules = { ...current.repoRules };
  if (isDefault) {
    delete nextRules[key];
  } else {
    nextRules[key] = {
      prerelease_mode: rule.prerelease_mode,
      version_include_regex: rule.version_include_regex.trim(),
      version_exclude_regex: rule.version_exclude_regex.trim(),
      ...(installedVersion ? { installed_version: installedVersion } : {}),
      ...(installedVersion && installedAt ? { installed_at: installedAt } : {}),
      ...(localTarget ? { local_target: localTarget } : {}),
      ...(postDownloadHook ? { post_download_hook: postDownloadHook } : {}),
    };
  }

  const next: ReleaseMonitorStorageSnapshot = {
    ...current,
    repoRules: nextRules,
  };
  saveReleaseMonitorSnapshot(accountKey, next);
  return next;
};

export const updateRepoInstalledVersion = (
  accountKey: string | null | undefined,
  repoFullName: string,
  installedVersion: string | null | undefined,
  options?: {
    installedAt?: string;
    localTarget?: RepoReleaseRule['local_target'];
  },
): ReleaseMonitorStorageSnapshot => {
  const current = loadReleaseMonitorSnapshot(accountKey);
  const key = normalizeRepoKey(repoFullName);
  const existing = current.repoRules[key] ?? { ...DEFAULT_REPO_RELEASE_RULE };
  const trimmedVersion = typeof installedVersion === 'string' ? installedVersion.trim() : '';
  const nextRule: RepoReleaseRule = {
    ...existing,
    installed_version: trimmedVersion,
    installed_at: trimmedVersion ? options?.installedAt || new Date().toISOString() : '',
    ...(options?.localTarget !== undefined ? { local_target: options.localTarget } : {}),
  };
  return saveRepoReleaseRule(accountKey, repoFullName, nextRule);
};

export interface AutoBindLocalAppEntry {
  repoFullName: string;
  installedVersion: string;
  localTarget: NonNullable<RepoReleaseRule['local_target']>;
  installedAt?: string;
}

/**
 * 批量写入高置信度自动识别的本机应用版本基线。
 * 严格跳过已手工配置 installed_version 或 local_target 的仓库，绝不覆盖用户规则。
 */
export const applyAutoBoundLocalApps = (
  accountKey: string | null | undefined,
  entries: readonly AutoBindLocalAppEntry[],
): { snapshot: ReleaseMonitorStorageSnapshot; appliedRepoKeys: string[] } => {
  let snapshot = loadReleaseMonitorSnapshot(accountKey);
  const appliedRepoKeys: string[] = [];

  for (const entry of entries) {
    const key = normalizeRepoKey(entry.repoFullName);
    const version = entry.installedVersion.trim();
    if (!key || !version) continue;

    const existing = snapshot.repoRules[key];
    if (existing?.installed_version?.trim() || existing?.local_target) {
      continue;
    }

    snapshot = updateRepoInstalledVersion(accountKey, entry.repoFullName, version, {
      installedAt: entry.installedAt,
      localTarget: entry.localTarget,
    });
    appliedRepoKeys.push(key);
  }

  return { snapshot, appliedRepoKeys };
};

export interface RefreshBoundLocalAppEntry {
  repoFullName: string;
  installedVersion: string;
  localTarget?: NonNullable<RepoReleaseRule['local_target']>;
  installedAt?: string;
}

/**
 * 刷新已绑定具体本机目标（macos_app / windows_registry / executable）的仓库已安装版本。
 * 严格跳过未绑定 local_target 或仅手动标记（type === 'manual'）的仓库。
 */
export const refreshBoundLocalAppVersions = (
  accountKey: string | null | undefined,
  entries: readonly RefreshBoundLocalAppEntry[],
): { snapshot: ReleaseMonitorStorageSnapshot; updatedRepoKeys: string[] } => {
  let snapshot = loadReleaseMonitorSnapshot(accountKey);
  const updatedRepoKeys: string[] = [];

  for (const entry of entries) {
    const key = normalizeRepoKey(entry.repoFullName);
    const version = entry.installedVersion.trim();
    if (!key || !version) continue;

    const existing = snapshot.repoRules[key];
    const existingTarget = existing?.local_target;
    if (!existingTarget || existingTarget.type === 'manual') {
      continue;
    }

    const mergedTarget = entry.localTarget
      ? normalizeLocalTarget({
          ...entry.localTarget,
          ...(existingTarget.team_id && !entry.localTarget.team_id
            ? { team_id: existingTarget.team_id }
            : {}),
          ...(existingTarget.version_args?.length && !entry.localTarget.version_args?.length
            ? { version_args: existingTarget.version_args }
            : {}),
        })
      : undefined;

    const prevVersion = existing.installed_version?.trim() || '';
    const versionChanged = prevVersion !== version;
    const targetChanged =
      mergedTarget !== undefined &&
      JSON.stringify(mergedTarget) !== JSON.stringify(normalizeLocalTarget(existingTarget));

    if (!versionChanged && !targetChanged) {
      continue;
    }

    snapshot = updateRepoInstalledVersion(accountKey, entry.repoFullName, version, {
      installedAt: versionChanged
        ? entry.installedAt || new Date().toISOString()
        : existing.installed_at,
      ...(mergedTarget !== undefined ? { localTarget: mergedTarget } : {}),
    });
    updatedRepoKeys.push(key);
  }

  return { snapshot, updatedRepoKeys };
};

export const updateRepoMonitorHealthBatch = (
  accountKey: string | null | undefined,
  updates: Record<string, RepoMonitorHealth>,
): ReleaseMonitorStorageSnapshot => {
  const current = loadReleaseMonitorSnapshot(accountKey);
  const nextHealth = { ...current.repoHealth };
  for (const [fullName, health] of Object.entries(updates)) {
    const key = normalizeRepoKey(fullName);
    if (!key) continue;
    nextHealth[key] = {
      ...nextHealth[key],
      ...health,
    };
  }
  const next: ReleaseMonitorStorageSnapshot = {
    ...current,
    repoHealth: nextHealth,
  };
  saveReleaseMonitorSnapshot(accountKey, next);
  return next;
};

export const appendFailedWebhookDeliveries = (
  accountKey: string | null | undefined,
  failures: WebhookDeliveryFailure[],
): ReleaseMonitorStorageSnapshot => {
  if (failures.length === 0) return loadReleaseMonitorSnapshot(accountKey);
  const current = loadReleaseMonitorSnapshot(accountKey);
  const next: ReleaseMonitorStorageSnapshot = {
    ...current,
    failedDeliveries: [...failures, ...current.failedDeliveries].slice(0, MAX_FAILED_DELIVERIES),
  };
  saveReleaseMonitorSnapshot(accountKey, next);
  return next;
};

export const removeFailedWebhookDelivery = (
  accountKey: string | null | undefined,
  failureId: string,
): ReleaseMonitorStorageSnapshot => {
  const current = loadReleaseMonitorSnapshot(accountKey);
  const next: ReleaseMonitorStorageSnapshot = {
    ...current,
    failedDeliveries: current.failedDeliveries.filter((item) => item.id !== failureId),
  };
  saveReleaseMonitorSnapshot(accountKey, next);
  return next;
};

export const redactSensitiveUrl = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    for (const key of ['token', 'key', 'access_token', 'secret', 'password', 'api_key']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, '***');
      }
    }
    if (parsed.password) {
      parsed.password = '***';
    }
    // Redact Telegram bot token segment (/bot123456:ABC...)
    parsed.pathname = parsed.pathname.replace(/\/bot[^/]+/gi, '/bot***');
    return parsed.toString();
  } catch {
    return rawUrl.replace(/(token|key|secret|password)=([^&\s]+)/gi, '$1=***');
  }
};
