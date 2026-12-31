export type ReleaseMonitorStatus = 'ok' | 'no_releases' | 'error';

export type ReleasePrereleaseMode = 'inherit' | 'include' | 'exclude';

export type LocalAppTargetType = 'macos_app' | 'windows_registry' | 'executable' | 'manual';

export interface LocalAppTarget {
  type: LocalAppTargetType;
  display_name?: string;
  bundle_id?: string;
  registry_key?: string;
  install_path?: string;
  team_id?: string;
  version_args?: string[];
}

export type PostDownloadHookType = 'brew' | 'winget' | 'scoop' | 'custom';

export interface PostDownloadHookConfig {
  enabled: boolean;
  type: PostDownloadHookType;
  command: string;
  auto_sync_version?: boolean;
}

export interface RepoReleaseRule {
  prerelease_mode: ReleasePrereleaseMode;
  version_include_regex: string;
  version_exclude_regex: string;
  installed_version?: string;
  installed_at?: string;
  local_target?: LocalAppTarget | null;
  post_download_hook?: PostDownloadHookConfig | null;
}

export const DEFAULT_REPO_RELEASE_RULE: RepoReleaseRule = {
  prerelease_mode: 'inherit',
  version_include_regex: '',
  version_exclude_regex: '',
};

export interface RepoMonitorHealth {
  monitor_status: ReleaseMonitorStatus;
  last_etag?: string;
  last_checked_at?: string;
  last_error_message?: string;
}

export type WebhookTemplateType = 'generic' | 'bark' | 'ntfy' | 'telegram' | 'wecom' | 'dingtalk';

export interface WebhookChannelConfig {
  id: string;
  name: string;
  enabled: boolean;
  template: WebhookTemplateType;
  url: string;
  method?: 'POST' | 'PUT';
  headers?: Record<string, string>;
  bodyTemplate?: string;
  /** Optional secret / token / chat_id for templates like Telegram or Bark */
  token?: string;
  chatId?: string;
  lastTestStatus?: 'ok' | 'error';
  lastTestCode?: number;
  lastTestMessage?: string;
  lastTestedAt?: string;
}

export interface WebhookDeliveryFailure {
  id: string;
  channelId: string;
  channelName: string;
  repoFullName: string;
  tagName: string;
  releaseName: string;
  releaseUrl: string;
  publishedAt: string;
  summary: string;
  error: string;
  statusCode?: number;
  failedAt: string;
}

export type QuietHoursWebhookPolicy = 'skip' | 'digest_after';

export interface QuietHoursConfig {
  enabled: boolean;
  /** HH:mm 24-hour format, e.g. "23:00" */
  start: string;
  /** HH:mm 24-hour format, e.g. "08:00" */
  end: string;
  webhookPolicy: QuietHoursWebhookPolicy;
}

export type PeriodicDigestCadence = 'daily' | 'weekly';

export interface PeriodicDigestConfig {
  enabled: boolean;
  cadence: PeriodicDigestCadence;
  /** HH:mm 24-hour format, e.g. "09:00" */
  time: string;
  /** 0 (Sunday) - 6 (Saturday), used when cadence === 'weekly' */
  weekday: number;
  includeUnreadOnly: boolean;
  deliverToWebhooks: boolean;
  deliverDesktopNotification: boolean;
  lastGeneratedAt?: string;
}

export const DEFAULT_PERIODIC_DIGEST_CONFIG: PeriodicDigestConfig = {
  enabled: false,
  cadence: 'daily',
  time: '09:00',
  weekday: 1,
  includeUnreadOnly: false,
  deliverToWebhooks: true,
  deliverDesktopNotification: true,
};

export interface ReleaseMonitorConfig {
  enabled: boolean;
  /** Polling interval in minutes (15 | 30 | 60 | 180) */
  intervalMinutes: number;
  desktopNotificationEnabled: boolean;
  aggregateSummary: boolean;
  quietHours: QuietHoursConfig;
  webhooks: WebhookChannelConfig[];
  periodicDigest?: PeriodicDigestConfig;
}

export const DEFAULT_RELEASE_MONITOR_CONFIG: ReleaseMonitorConfig = {
  enabled: false,
  intervalMinutes: 30,
  desktopNotificationEnabled: true,
  aggregateSummary: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
    webhookPolicy: 'skip',
  },
  webhooks: [],
  periodicDigest: { ...DEFAULT_PERIODIC_DIGEST_CONFIG },
};

export interface ReleaseMonitorStorageSnapshot {
  config: ReleaseMonitorConfig;
  repoRules: Record<string, RepoReleaseRule>;
  repoHealth: Record<string, RepoMonitorHealth>;
  failedDeliveries: WebhookDeliveryFailure[];
}
