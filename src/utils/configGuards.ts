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
  const t = makeT(resolveGuardLanguage(language), 'common');
  const openAISettingsAction = {
    action: {
      label: t('configGuards.open-ai-settings'),
      onClick: () => navigateToSettingsTab('ai'),
    },
  };

  const activeConfig = aiConfigs.find((config) => config.id === activeAIConfig);
  if (!activeConfig) {
    toast(t('configGuards.ai-not-configured'), 'error', openAISettingsAction);
    return null;
  }

  if (activeConfig.apiKeyStatus === 'decrypt_failed' || activeConfig.apiKeyStatus === 'empty') {
    toast(t('configGuards.ai-key-invalid'), 'error', openAISettingsAction);
    return null;
  }

  if (!activeConfig.baseUrl || !activeConfig.apiKey || !activeConfig.model) {
    toast(t('configGuards.ai-config-incomplete'), 'error', openAISettingsAction);
    return null;
  }

  return activeConfig;
}

/**
 * Validates that an active WebDAV configuration exists. Emits an error toast
 * with a direct "Configure WebDAV" action button when missing.
 */
export function requireActiveWebDAVConfig({
  activeConfig,
  webdavConfigs,
  activeWebDAVConfig,
  toast,
  language,
}: RequireActiveWebDAVConfigParams): WebDAVConfig | null {
  const resolved = activeConfig ?? webdavConfigs?.find((config) => config.id === activeWebDAVConfig);
  if (resolved) {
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
