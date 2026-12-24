import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CORE_I18N_NAMESPACES,
  DEFERRED_I18N_NAMESPACES,
  I18N_NAMESPACES,
  __resetLocaleLoaderForTests,
  changeAppLanguage,
  ensureDeferredTierLoaded,
  ensureLanguageTierLoaded,
  hasLanguageTierLoaded,
  i18n,
  isDeferredNamespace,
} from './index';
import { desktopBridge } from '../services/electronProxy';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeJsonResponse(body: Record<string, Record<string, unknown>>, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('tiered static JSON locale bundle loader', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    __resetLocaleLoaderForTests({ clearResources: true });
    vi.spyOn(desktopBridge, 'isSupported').mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads core and deferred tiers on demand and deduplicates concurrent requests per (language, tier)', async () => {
    const coreDeferred = createDeferred<Response>();
    const deferredTierDeferred = createDeferred<Response>();

    const fetchMock = vi.fn((url: string) => {
      if (url === './locales/fr/core.json') return coreDeferred.promise;
      if (url === './locales/fr/deferred.json') return deferredTierDeferred.promise;
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    // Fire two concurrent core loads — must deduplicate to 1 fetch.
    const p1 = ensureLanguageTierLoaded('fr', 'core');
    const p2 = ensureLanguageTierLoaded('fr', 'core');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('./locales/fr/core.json');

    coreDeferred.resolve(
      makeJsonResponse({
        common: { ok: 'D’accord' },
        app: { title: 'Gestionnaire' },
        login: { signIn: 'Connexion' },
        repositories: { empty: 'Aucun dépôt' },
        errors: { generic: 'Erreur' },
      }),
    );
    await Promise.all([p1, p2]);

    expect(i18n.hasResourceBundle('fr', 'common')).toBe(true);
    expect(i18n.hasResourceBundle('fr', 'app')).toBe(true);
    expect(i18n.hasResourceBundle('fr', 'settings')).toBe(false);

    // Subsequent call for already-loaded core tier does not re-fetch.
    await ensureLanguageTierLoaded('fr', 'core');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Fire two concurrent deferred loads — must deduplicate to 1 fetch.
    const d1 = ensureLanguageTierLoaded('fr', 'deferred');
    const d2 = ensureLanguageTierLoaded('fr', 'deferred');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledWith('./locales/fr/deferred.json');

    deferredTierDeferred.resolve(
      makeJsonResponse({
        gists: {},
        releases: {},
        discovery: {},
        chat: {},
        plugins: {},
        settings: { heading: 'Paramètres' },
        search: {},
        ai: {},
        services: {},
      }),
    );
    await Promise.all([d1, d2]);

    expect(i18n.hasResourceBundle('fr', 'settings')).toBe(true);
    expect(i18n.getFixedT('fr', 'settings')('heading')).toBe('Paramètres');

    // Subsequent deferred call hits cache.
    await ensureLanguageTierLoaded('fr', 'deferred');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads locale bundles through Electron desktopBridge IPC when supported', async () => {
    vi.spyOn(desktopBridge, 'isSupported').mockReturnValue(true);
    const readSpy = vi.spyOn(desktopBridge, 'readLocaleBundle').mockResolvedValue({
      success: true,
      bundle: {
        common: { ok: 'OK' },
        app: { title: 'App' },
        login: {},
        repositories: {},
        errors: {},
      },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await ensureLanguageTierLoaded('de', 'core');

    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledWith('de', 'core');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(i18n.getFixedT('de', 'common')('ok')).toBe('OK');
  });

  it('falls back silently to fetch over http when desktopBridge IPC returns success: false (e.g. dev mode)', async () => {
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, protocol: 'http:' },
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      vi.spyOn(desktopBridge, 'isSupported').mockReturnValue(true);
      const readSpy = vi.spyOn(desktopBridge, 'readLocaleBundle').mockResolvedValue({
        success: false,
        error: 'Disabled in development mode',
      });
      const fetchMock = vi.fn().mockResolvedValue(
        makeJsonResponse({
          common: { ok: 'OK' },
          app: { title: 'Dev App' },
          login: {},
          repositories: {},
          errors: {},
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await ensureLanguageTierLoaded('es', 'core');

      expect(readSpy).toHaveBeenCalledWith('es', 'core');
      expect(fetchMock).toHaveBeenCalledWith('./locales/es/core.json');
      expect(i18n.getFixedT('es', 'app')('title')).toBe('Dev App');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('rejects without calling fetch over file: protocol when desktopBridge IPC returns success: false', async () => {
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, protocol: 'file:' },
    });
    try {
      vi.spyOn(desktopBridge, 'isSupported').mockReturnValue(true);
      vi.spyOn(desktopBridge, 'readLocaleBundle').mockResolvedValue({
        success: false,
        error: 'Failed to read locale bundle: pt-BR/core.json',
      });
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(ensureLanguageTierLoaded('pt-BR', 'core')).rejects.toThrow(
        'Failed to read locale bundle: pt-BR/core.json',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('preserves sequence ordering during rapid changeAppLanguage calls and loads deferred when active', async () => {
    const jaCore = createDeferred<Response>();
    const arCore = createDeferred<Response>();
    const arDeferred = createDeferred<Response>();
    const enCore = createDeferred<Response>();
    const enDeferred = createDeferred<Response>();

    const fetchMock = vi.fn((url: string) => {
      if (url === './locales/ja/core.json') return jaCore.promise;
      if (url === './locales/ar/core.json') return arCore.promise;
      if (url === './locales/ar/deferred.json') return arDeferred.promise;
      if (url === './locales/en/core.json') return enCore.promise;
      if (url === './locales/en/deferred.json') return enDeferred.promise;
      return Promise.resolve(makeJsonResponse({}));
    });
    vi.stubGlobal('fetch', fetchMock);

    // Start slow switch to 'ja', then quickly switch to 'ar' (with deferred requested).
    const firstSwitch = changeAppLanguage('ja');
    const secondSwitch = changeAppLanguage('ar', { includeDeferred: true });

    // Resolve 'ar' first so it applies immediately.
    arCore.resolve(
      makeJsonResponse({
        common: { ok: 'حسناً' },
        app: {},
        login: {},
        repositories: {},
        errors: {},
      }),
    );
    arDeferred.resolve(makeJsonResponse({ settings: { title: 'الإعدادات' } }));
    await secondSwitch;

    expect(i18n.language).toBe('ar');
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(i18n.hasResourceBundle('ar', 'settings')).toBe(true);

    // Now resolve the stale 'ja' request — it must NOT overwrite 'ar'.
    jaCore.resolve(
      makeJsonResponse({
        common: { ok: 'はい' },
        app: {},
        login: {},
        repositories: {},
        errors: {},
      }),
    );
    enCore.resolve(makeJsonResponse({ common: { ok: 'OK' } }));
    enDeferred.resolve(makeJsonResponse({ settings: { title: 'Settings' } }));
    await firstSwitch;

    expect(i18n.language).toBe('ar');
    expect(document.documentElement.lang).toBe('ar');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('ignores unsupported or undefined language values without fetching or throwing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const readSpy = vi.spyOn(desktopBridge, 'readLocaleBundle');

    await ensureLanguageTierLoaded(undefined as unknown as 'en', 'core');
    await ensureLanguageTierLoaded('invalid-lang' as unknown as 'en', 'deferred');
    await changeAppLanguage(undefined as unknown as 'en');
    await changeAppLanguage('invalid-lang' as unknown as 'en');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(readSpy).not.toHaveBeenCalled();
  });

  it('identifies deferred namespaces and tracks loaded tier state via hasLanguageTierLoaded', async () => {
    expect(isDeferredNamespace('chat')).toBe(true);
    expect(isDeferredNamespace('releases')).toBe(true);
    expect(isDeferredNamespace('gists')).toBe(true);
    expect(isDeferredNamespace('common')).toBe(false);
    expect(isDeferredNamespace('repositories')).toBe(false);
    expect(isDeferredNamespace(undefined)).toBe(false);

    expect(hasLanguageTierLoaded('zh', 'core')).toBe(false);
    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(false);
    expect(hasLanguageTierLoaded('invalid' as unknown as 'zh', 'deferred')).toBe(false);

    const fetchMock = vi.fn((url: string) => {
      if (url === './locales/zh/deferred.json') {
        return Promise.resolve(
          makeJsonResponse({
            gists: {},
            releases: { title: '版本动态' },
            discovery: {},
            chat: { history: '问答历史' },
            plugins: {},
            settings: {},
            search: {},
            ai: {},
            services: {},
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    await ensureDeferredTierLoaded('zh');

    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(true);
    expect(hasLanguageTierLoaded('zh', 'core')).toBe(false);
    expect(i18n.getFixedT('zh', 'chat')('history')).toBe('问答历史');
    expect(i18n.getFixedT('zh', 'releases')('title')).toBe('版本动态');
  });

  it('loads post-hydration language deferred tier and deduplicates concurrent ensureDeferredTierLoaded calls', async () => {
    const zhDeferred = createDeferred<Response>();
    const fetchMock = vi.fn((url: string) => {
      if (url === './locales/en/core.json') {
        return Promise.resolve(
          makeJsonResponse({
            common: { ok: 'OK' },
            app: {},
            login: {},
            repositories: {},
            errors: {},
          }),
        );
      }
      if (url === './locales/zh/core.json') {
        return Promise.resolve(
          makeJsonResponse({
            common: { ok: '确定' },
            app: {},
            login: {},
            repositories: {},
            errors: {},
          }),
        );
      }
      if (url === './locales/zh/deferred.json') {
        return zhDeferred.promise;
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    // Simulate pre-hydration en core load followed by post-hydration switch to zh
    await ensureLanguageTierLoaded('en', 'core');
    await changeAppLanguage('zh');
    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(false);

    // Concurrent deferred loads for zh (e.g., idle prefetch + drawer open) deduplicate to 1 fetch
    const p1 = ensureDeferredTierLoaded('zh');
    const p2 = ensureDeferredTierLoaded('zh');
    const p3 = ensureDeferredTierLoaded(undefined);

    expect(fetchMock).toHaveBeenCalledWith('./locales/zh/deferred.json');
    expect(fetchMock).not.toHaveBeenCalledWith('./locales/en/deferred.json');
    const zhDeferredCalls = fetchMock.mock.calls.filter(
      ([url]) => url === './locales/zh/deferred.json',
    );
    expect(zhDeferredCalls).toHaveLength(1);

    zhDeferred.resolve(
      makeJsonResponse({
        gists: {},
        releases: {},
        discovery: {},
        chat: { title: '仓库问答' },
        plugins: {},
        settings: {},
        search: {},
        ai: {},
        services: {},
      }),
    );
    await Promise.all([p1, p2, p3]);

    expect(hasLanguageTierLoaded('zh', 'deferred')).toBe(true);
    expect(i18n.getFixedT('zh', 'chat')('title')).toBe('仓库问答');
  });

  it('regression guard: src/i18n/index.ts never reintroduces import.meta.glob for locales and tiers partition I18N_NAMESPACES', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const indexSource = fs.readFileSync(path.join(currentDir, 'index.ts'), 'utf-8');
    expect(indexSource).not.toContain("import.meta.glob('../locales/*/*.json')");
    expect(indexSource).not.toMatch(/import\.meta\.glob\s*[<(]/);

    const combined = [...CORE_I18N_NAMESPACES, ...DEFERRED_I18N_NAMESPACES];
    expect(new Set(combined).size).toBe(combined.length);
    expect([...combined].sort()).toEqual([...I18N_NAMESPACES].sort());

    // Keep vite.config.ts tier lists in sync with src/i18n/index.ts.
    const viteConfigSource = fs.readFileSync(
      path.resolve(currentDir, '../../vite.config.ts'),
      'utf-8',
    );
    const coreMatch = viteConfigSource.match(/core:\s*\[([^\]]+)\]/);
    const deferredMatch = viteConfigSource.match(/deferred:\s*\[([^\]]+)\]/);
    expect(coreMatch).toBeTruthy();
    expect(deferredMatch).toBeTruthy();
    const viteCore = [...coreMatch![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const viteDeferred = [...deferredMatch![1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(viteCore).toEqual([...CORE_I18N_NAMESPACES]);
    expect(viteDeferred).toEqual([...DEFERRED_I18N_NAMESPACES]);
  });
});
