import { scopedKey } from './profileStorage';

export interface AIPrivacySettings {
  excludePersonalNotesFromRemoteAI: boolean;
}

const STORAGE_KEY_BASE = 'gsm-ai-privacy-settings-v1';
export const AI_PRIVACY_SETTINGS_CHANGED_EVENT = 'gsm:ai-privacy-settings-changed';

export const DEFAULT_AI_PRIVACY_SETTINGS: AIPrivacySettings = {
  excludePersonalNotesFromRemoteAI: false,
};

function storageKey(): string {
  return scopedKey(STORAGE_KEY_BASE);
}

export function getAIPrivacySettings(): AIPrivacySettings {
  if (typeof window === 'undefined') return { ...DEFAULT_AI_PRIVACY_SETTINGS };
  try {
    const raw = window.localStorage.getItem(storageKey());
    if (!raw) return { ...DEFAULT_AI_PRIVACY_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AIPrivacySettings>;
    return {
      excludePersonalNotesFromRemoteAI: Boolean(parsed.excludePersonalNotesFromRemoteAI),
    };
  } catch {
    return { ...DEFAULT_AI_PRIVACY_SETTINGS };
  }
}

export function getExcludePersonalNotesFromRemoteAI(): boolean {
  return getAIPrivacySettings().excludePersonalNotesFromRemoteAI;
}

export function setExcludePersonalNotesFromRemoteAI(exclude: boolean): AIPrivacySettings {
  const next: AIPrivacySettings = {
    excludePersonalNotesFromRemoteAI: Boolean(exclude),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(storageKey(), JSON.stringify(next));
    } catch {
      // Ignore storage quota or sandbox restrictions.
    }
    window.dispatchEvent(
      new CustomEvent<AIPrivacySettings>(AI_PRIVACY_SETTINGS_CHANGED_EVENT, { detail: next }),
    );
  }
  return next;
}

export function subscribeAIPrivacySettings(
  listener: (settings: AIPrivacySettings) => void,
): () => void {
  if (typeof window === 'undefined') return () => undefined;

  const handleCustomEvent = (event: Event) => {
    const detail = (event as CustomEvent<AIPrivacySettings>).detail;
    listener(detail ?? getAIPrivacySettings());
  };

  const handleStorageEvent = (event: StorageEvent) => {
    if (event.key === null || event.key === storageKey()) {
      listener(getAIPrivacySettings());
    }
  };

  window.addEventListener(AI_PRIVACY_SETTINGS_CHANGED_EVENT, handleCustomEvent);
  window.addEventListener('storage', handleStorageEvent);

  return () => {
    window.removeEventListener(AI_PRIVACY_SETTINGS_CHANGED_EVENT, handleCustomEvent);
    window.removeEventListener('storage', handleStorageEvent);
  };
}
