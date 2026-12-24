import type { ToastOptions, ToastType } from '../components/ui/Toast';
import { getCurrentAppLanguage } from '../i18n';
import { makeT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import type { AIConfig, WebDAVConfig } from '../types';
import { navigateToSettingsTab } from './settingsNavigation';

type ToastFn = (message: string, type?: ToastType, options?: ToastOptions) => void;

export interface RequireActiveAIConfigParams {
  aiConfigs: AIConfig[];
  activeAIConfig: string | null | undefined;
  toast: ToastFn;
  language?: string;
}

export interface RequireActiveWebDAVConfigParams {
  activeConfig?: WebDAVConfig | null;
  webdavConfigs?: WebDAVConfig[];
  activeWebDAVConfig?: string | null;
  toast: ToastFn;
  language?: string;
}

function resolveGuardLanguage(language?: string): string {
  if (language) return language;
  const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
  return store?.language ?? getCurrentAppLanguage();
}

/** A config field is only usable when it contains non-whitespace text. */
function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Mirrors the requirements enforced when a WebDAV config is saved
 * (`WebDAVService.validateConfig`) so a config that is present in the store but
 * cannot actually connect is not treated as usable.
 */
function isUsableWebDAVConfig(config: WebDAVConfig): boolean {
  if (
    !hasText(config.url) ||
    !hasText(config.username) ||
    !hasText(config.password) ||
    !hasText(config.path)
  ) {
    return false;
  }
  return /^https?:\/\//i.test(config.url.trim()) && config.path.trim().startsWith('/');
}

export type AIConfigStatusReason = 'ready' | 'missing' | 'key_invalid' | 'incomplete';

export interface AIConfigStatus {
  isConfigured: boolean;
  reason: AIConfigStatusReason;
  activeConfig: AIConfig | null;
}

/**
 * Pure check for whether an active AI configuration is present and usable.
 * Shared by UI hooks (to show proactive inline setup prompts) and by
 * `requireActiveAIConfig` (the defensive programmatic fallback).
 */
export function getAIConfigStatus(
  aiConfigs: AIConfig[] | null | undefined,
  activeAIConfig: string | null | undefined,
): AIConfigStatus {
  const configs = Array.isArray(aiConfigs) ? aiConfigs : [];
  const activeConfig = configs.find((config) => config.id === activeAIConfig) ?? null;
  if (!activeConfig) {
    return { isConfigured: false, reason: 'missing', activeConfig: null };
  }

  const baseUrl = activeConfig.baseUrl?.trim() ?? '';
  const apiKey = activeConfig.apiKey?.trim() ?? '';
  const model = activeConfig.model?.trim() ?? '';

  // apiKeyStatus only describes the backend-synced secret. A non-empty local
  // apiKey (e.g. just re-entered in Settings) takes precedence, matching the
  // autoSync repair path; otherwise a stale decrypt_failed/empty status would
  // keep blocking a configuration that is now usable.
  if (
    !apiKey &&
    (activeConfig.apiKeyStatus === 'decrypt_failed' || activeConfig.apiKeyStatus === 'empty')
  ) {
    return { isConfigured: false, reason: 'key_invalid', activeConfig: null };
  }

  if (!baseUrl || !apiKey || !model) {
    return { isConfigured: false, reason: 'incomplete', activeConfig: null };
  }

  return { isConfigured: true, reason: 'ready', activeConfig };
}

/**
 * Validates that an active AI configuration exists, has a usable API key, and
 * has all required fields (`baseUrl`, `apiKey`, `model`). Emits an error toast
 * with a direct "Open AI Settings" action button when invalid.
 */
export function requireActiveAIConfig({
  aiConfigs,
  activeAIConfig,
  toast,
  language,
}: RequireActiveAIConfigParams): AIConfig | null {
  const status = getAIConfigStatus(aiConfigs, activeAIConfig);
  if (status.isConfigured && status.activeConfig) {
    return status.activeConfig;
  }

  const t = makeT(resolveGuardLanguage(language), 'common');
  const openAISettingsAction = {
    action: {
      label: t('configGuards.open-ai-settings'),
      onClick: () => navigateToSettingsTab('ai'),
    },
  };

  if (status.reason === 'missing') {
    toast(t('configGuards.ai-not-configured'), 'error', openAISettingsAction);
    return null;
  }

  if (status.reason === 'key_invalid') {
    toast(t('configGuards.ai-key-invalid'), 'error', openAISettingsAction);
    return null;
  }

  toast(t('configGuards.ai-config-incomplete'), 'error', openAISettingsAction);
  return null;
}

/**
 * Validates that an active WebDAV configuration exists and has the fields the
 * service needs to connect. Emits an error toast with a direct "Configure
 * WebDAV" action button when missing or incomplete.
 */
export function requireActiveWebDAVConfig({
  activeConfig,
  webdavConfigs,
  activeWebDAVConfig,
  toast,
  language,
}: RequireActiveWebDAVConfigParams): WebDAVConfig | null {
  const resolved =
    activeConfig ?? webdavConfigs?.find((config) => config.id === activeWebDAVConfig);
  if (resolved && isUsableWebDAVConfig(resolved)) {
    return resolved;
  }

  const t = makeT(resolveGuardLanguage(language), 'common');
  toast(t('configGuards.webdav-not-configured'), 'error', {
    action: {
      label: t('configGuards.configure-webdav'),
      onClick: () => navigateToSettingsTab('webdav'),
    },
  });
  return null;
}
