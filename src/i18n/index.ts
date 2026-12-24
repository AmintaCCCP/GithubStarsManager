import i18next, { type i18n as I18nInstance } from 'i18next';
import { desktopBridge } from '../services/electronProxy';
import { ensureDateFnsLocaleLoaded } from './format';
import {
  APP_LANGUAGES,
  FALLBACK_LANGUAGE,
  isAppLanguage,
  languageDefinition,
  type AppLanguage,
} from './languages';

/**
 * i18next 初始化。语言包按 core / deferred 两档合并为静态 JSON
 * （`dist/locales/{lang}/{core,deferred}.json`），Web/Docker 通过 fetch
 * 加载、Electron 桌面端通过只读 IPC 读取；zustand 的 `language` 是唯一事实源，
 * 本模块只负责资源装载与语言切换副作用。
 */
export const I18N_NAMESPACES = [
  'common',
  'app',
  'login',
  'repositories',
  'gists',
  'releases',
  'discovery',
  'chat',
  'search',
  'plugins',
  'settings',
  'ai',
  'services',
  'errors',
] as const;

export type I18nNamespace = (typeof I18N_NAMESPACES)[number];

export type LocaleTier = 'core' | 'deferred';

export const CORE_I18N_NAMESPACES = [
  'common',
  'app',
  'login',
  'repositories',
  'errors',
] as const satisfies readonly I18nNamespace[];

export const DEFERRED_I18N_NAMESPACES = [
  'gists',
  'releases',
  'discovery',
  'chat',
  'plugins',
  'settings',
  'search',
  'ai',
  'services',
] as const satisfies readonly I18nNamespace[];

export const LOCALE_TIER_NAMESPACES: Record<LocaleTier, readonly I18nNamespace[]> = {
  core: CORE_I18N_NAMESPACES,
  deferred: DEFERRED_I18N_NAMESPACES,
};

const DEFERRED_NAMESPACE_SET = new Set<I18nNamespace>(DEFERRED_I18N_NAMESPACES);

const loadedTiers = new Set<string>();
const inFlightTierLoads = new Map<string, Promise<void>>();
let deferredTierNeeded = false;

void i18next.init({
  lng: FALLBACK_LANGUAGE,
  fallbackLng: FALLBACK_LANGUAGE,
  resources: {},
  partialBundledLanguages: true,
  interpolation: { escapeValue: false },
  returnEmptyString: false,
});

function tierCacheKey(language: AppLanguage, tier: LocaleTier): string {
  return `${language}:${tier}`;
}

function hasTierInI18next(language: AppLanguage, tier: LocaleTier): boolean {
  return LOCALE_TIER_NAMESPACES[tier].every((namespace) =>
    i18next.hasResourceBundle(language, namespace),
  );
}

/** 检查指定命名空间是否属于延迟加载（deferred）档位。 */
export function isDeferredNamespace(namespace?: I18nNamespace): boolean {
  return Boolean(namespace && DEFERRED_NAMESPACE_SET.has(namespace));
}

/** 检查指定语言的某档位语言包是否已装载就绪。 */
export function hasLanguageTierLoaded(language: AppLanguage, tier: LocaleTier): boolean {
  if (!isAppLanguage(language)) {
    return false;
  }
  const key = tierCacheKey(language, tier);
  return loadedTiers.has(key) || hasTierInI18next(language, tier);
}

async function fetchLocaleBundle(
  language: AppLanguage,
  tier: LocaleTier,
): Promise<Record<string, Record<string, unknown>>> {
  if (desktopBridge.isSupported()) {
    const result = await desktopBridge.readLocaleBundle(language, tier);
    if (result.success && result.bundle) {
      return result.bundle;
    }
    const protocol = typeof window !== 'undefined' ? window.location?.protocol : undefined;
    if (protocol !== 'http:' && protocol !== 'https:') {
      throw new Error(
        result.error || `Failed to read locale bundle ${language}/${tier} via desktop IPC`,
      );
    }
  }

  const response = await fetch(`./locales/${language}/${tier}.json`);
  if (!response || !response.ok) {
    throw new Error(
      `Failed to fetch locale bundle ${language}/${tier}: ${response ? response.status : 'no response'}`,
    );
  }
  const payload = (await response.json()) as unknown;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`Invalid locale bundle payload for ${language}/${tier}`);
  }
  return payload as Record<string, Record<string, unknown>>;
}

/** 装载指定语言与档位（core / deferred）的静态 JSON 语言包（幂等且并发去重）。 */
export async function ensureLanguageTierLoaded(
  language: AppLanguage,
  tier: LocaleTier,
): Promise<void> {
  if (!isAppLanguage(language)) {
    return;
  }
  if (tier === 'deferred') {
    deferredTierNeeded = true;
  }
  const key = tierCacheKey(language, tier);
  if (loadedTiers.has(key)) {
    return;
  }
  if (hasTierInI18next(language, tier)) {
    loadedTiers.add(key);
    return;
  }
  const existing = inFlightTierLoads.get(key);
  if (existing) {
    return existing;
  }

  const loadPromise = (async () => {
    const bundle = await fetchLocaleBundle(language, tier);
    const allowedNamespaces = new Set<string>(LOCALE_TIER_NAMESPACES[tier]);
    for (const [namespace, resources] of Object.entries(bundle)) {
      if (!allowedNamespaces.has(namespace)) continue;
      if (!resources || typeof resources !== 'object' || Array.isArray(resources)) continue;
      i18next.addResourceBundle(language, namespace, resources, true, true);
    }
    loadedTiers.add(key);
  })().finally(() => {
    inFlightTierLoads.delete(key);
  });

  inFlightTierLoads.set(key, loadPromise);
  return loadPromise;
}

/** 装载指定语言的延迟（deferred）档位语言包（复用 ensureLanguageTierLoaded 的幂等与去重能力）。 */
export async function ensureDeferredTierLoaded(
  language: AppLanguage | null | undefined,
): Promise<void> {
  if (!language || !isAppLanguage(language)) {
    return;
  }
  await ensureLanguageTierLoaded(language, 'deferred');
}

/** 装载某语言的全部命名空间资源与对应 date-fns locale（幂等，兼容旧调用方）。 */
export async function ensureLanguageLoaded(language: AppLanguage): Promise<void> {
  await Promise.all([
    ensureLanguageTierLoaded(language, 'core'),
    ensureLanguageTierLoaded(language, 'deferred'),
    ensureDateFnsLocaleLoaded(language),
  ]);
}

/** 同步读取当前已装载语言（供 React 外的调用方使用）。 */
export function getCurrentAppLanguage(): AppLanguage {
  const current = i18next.language;
  return isAppLanguage(current) ? current : FALLBACK_LANGUAGE;
}

/**
 * 切换应用语言：装载目标语言 core（及已激活二级视图时的 deferred）包 →
 * 切换 i18next → 更新 <html lang>/<html dir> → 同步桌面托盘语言。
 * 回退语言非阻塞补载，由 App 的 language 副作用调用；zustand 仍是事实源。
 */
let languageSwitchSeq = 0;

export async function changeAppLanguage(
  language: AppLanguage,
  options?: { includeDeferred?: boolean },
): Promise<void> {
  if (!isAppLanguage(language)) {
    return;
  }
  const requestId = ++languageSwitchSeq;
  const shouldLoadDeferred = options?.includeDeferred ?? deferredTierNeeded;
  const requiredLoads: Array<Promise<unknown>> = [
    ensureLanguageTierLoaded(language, 'core'),
    ensureDateFnsLocaleLoaded(language),
  ];
  if (shouldLoadDeferred) {
    requiredLoads.push(ensureLanguageTierLoaded(language, 'deferred'));
  }
  await Promise.all(requiredLoads);

  if (language !== FALLBACK_LANGUAGE) {
    void ensureLanguageTierLoaded(FALLBACK_LANGUAGE, 'core').catch(() => {});
    if (shouldLoadDeferred) {
      void ensureLanguageTierLoaded(FALLBACK_LANGUAGE, 'deferred').catch(() => {});
    }
  }

  // 快速连续切换时仅应用最后一次请求，避免旧请求晚到覆盖新语言
  if (requestId !== languageSwitchSeq) return;
  await i18next.changeLanguage(language);
  if (requestId !== languageSwitchSeq) return;
  const definition = languageDefinition(language);
  document.documentElement.lang = definition.intlLocale;
  document.documentElement.dir = definition.dir ?? 'ltr';
  if (desktopBridge.isSupported()) {
    void desktopBridge.setLanguage(language);
  }
}

/** 仅供单元测试重置内存装载状态与（可选）清空 i18next 资源。 */
export function __resetLocaleLoaderForTests(options?: { clearResources?: boolean }): void {
  loadedTiers.clear();
  inFlightTierLoads.clear();
  deferredTierNeeded = false;
  languageSwitchSeq = 0;
  if (options?.clearResources) {
    for (const { code } of APP_LANGUAGES) {
      for (const namespace of I18N_NAMESPACES) {
        if (i18next.hasResourceBundle(code, namespace)) {
          i18next.removeResourceBundle(code, namespace);
        }
      }
    }
  }
}

export const i18n: I18nInstance = i18next;

export { APP_LANGUAGES };
export * from './languages';
