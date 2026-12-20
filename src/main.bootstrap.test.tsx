import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('src/main.tsx startup bootstrap locale loading', () => {
  const renderSpy = vi.fn();
  const createRootSpy = vi.fn(() => ({ render: renderSpy }));
  const ensureLanguageTierLoadedSpy = vi.fn();
  const ensureDateFnsLocaleLoadedSpy = vi.fn();
  const loggerWarnSpy = vi.fn();
  const loggerErrorSpy = vi.fn();
  let mockInitialLanguage = 'zh';

  beforeEach(() => {
    vi.resetModules();
    renderSpy.mockReset();
    createRootSpy.mockClear();
    ensureLanguageTierLoadedSpy.mockReset();
    ensureDateFnsLocaleLoadedSpy.mockReset();
    loggerWarnSpy.mockReset();
    loggerErrorSpy.mockReset();
    mockInitialLanguage = 'zh';

    document.body.innerHTML = '<div id="root"></div>';

    vi.doMock('react-dom/client', () => ({
      createRoot: createRootSpy,
    }));
    vi.doMock('./App.tsx', () => ({
      default: () => null,
    }));
    vi.doMock('./index.css', () => ({}));
    vi.doMock('@fontsource-variable/jetbrains-mono', () => ({}));
    vi.doMock('./components/ErrorBoundary.tsx', () => ({
      ErrorBoundary: ({ children }: { children: unknown }) => children,
    }));
    vi.doMock('./hooks/useDialog', () => ({
      DialogProvider: ({ children }: { children: unknown }) => children,
    }));
    vi.doMock('./components/ui/tooltip', () => ({
      TooltipProvider: ({ children }: { children: unknown }) => children,
    }));
    vi.doMock('./services/logger', () => ({
      logger: {
        info: vi.fn(),
        warn: loggerWarnSpy,
        error: loggerErrorSpy,
        errorFromError: vi.fn(),
      },
    }));
    vi.doMock('./services/fetchCapture', () => ({ installFetchCapture: vi.fn() }));
    vi.doMock('./services/diagnosticsBridge', () => ({ installDiagnosticsBridge: vi.fn() }));
    vi.doMock('./services/globalErrorHandlers', () => ({ installGlobalErrorHandlers: vi.fn() }));
    vi.doMock('./lib/themePresets', () => ({
      ensureThemeStyleTag: vi.fn(),
      observeInterFontAttribute: vi.fn(),
    }));
    vi.doMock('./store/useAppStore', () => ({
      useAppStore: {
        getState: () => ({ language: mockInitialLanguage }),
      },
    }));
    vi.doMock('./i18n', () => ({
      ensureLanguageTierLoaded: ensureLanguageTierLoadedSpy,
      FALLBACK_LANGUAGE: 'en',
    }));
    vi.doMock('./i18n/format', () => ({
      ensureDateFnsLocaleLoaded: ensureDateFnsLocaleLoadedSpy,
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('blocks first render on only 1 core locale read for initialLanguage, then schedules fallback non-blockingly', async () => {
    const coreDeferred = createDeferred<void>();
    const fallbackDeferred = createDeferred<void>();

    ensureLanguageTierLoadedSpy.mockImplementation((lang: string, tier: string) => {
      if (lang === 'zh' && tier === 'core') return coreDeferred.promise;
      if (lang === 'en' && tier === 'core') return fallbackDeferred.promise;
      return Promise.resolve();
    });
    ensureDateFnsLocaleLoadedSpy.mockResolvedValue({});

    // Import triggers `void bootstrap()` and yields at `await ensureLanguageTierLoaded(...)`.
    await import('./main');

    expect(ensureLanguageTierLoadedSpy).toHaveBeenCalledTimes(1);
    expect(ensureLanguageTierLoadedSpy).toHaveBeenCalledWith('zh', 'core');
    expect(createRootSpy).not.toHaveBeenCalled();

    // Resolving ONLY zh/core must unblock createRoot().render() even while en/core is still pending!
    coreDeferred.resolve();
    await new Promise((r) => setTimeout(r, 0));

    expect(createRootSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // Fallback 'en' core is triggered non-blockingly after mount.
    expect(ensureLanguageTierLoadedSpy).toHaveBeenCalledWith('en', 'core');
    fallbackDeferred.resolve();
  });

  it('skips redundant fallback core load when initialLanguage is already FALLBACK_LANGUAGE (en)', async () => {
    mockInitialLanguage = 'en';
    ensureLanguageTierLoadedSpy.mockResolvedValue(undefined);
    ensureDateFnsLocaleLoadedSpy.mockResolvedValue({});

    await import('./main');
    await new Promise((r) => setTimeout(r, 0));

    expect(createRootSpy).toHaveBeenCalledTimes(1);
    const coreCalls = ensureLanguageTierLoadedSpy.mock.calls.filter(([, tier]) => tier === 'core');
    expect(coreCalls).toEqual([['en', 'core']]);
  });

  it('warns and falls back to FALLBACK_LANGUAGE (en) core when initial non-en core load fails', async () => {
    mockInitialLanguage = 'zh';
    const zhError = new Error('HTTP 500 fetching zh/core.json');
    ensureLanguageTierLoadedSpy.mockImplementation((lang: string, tier: string) => {
      if (lang === 'zh' && tier === 'core') return Promise.reject(zhError);
      return Promise.resolve();
    });
    ensureDateFnsLocaleLoadedSpy.mockResolvedValue({});

    await import('./main');
    await new Promise((r) => setTimeout(r, 0));

    expect(loggerWarnSpy).toHaveBeenCalledWith(
      'i18n',
      'Initial core locale load failed; falling back to default language',
      expect.objectContaining({
        initialLanguage: 'zh',
        fallbackLanguage: 'en',
        error: zhError,
      }),
    );
    expect(loggerErrorSpy).not.toHaveBeenCalled();
    expect(createRootSpy).toHaveBeenCalledTimes(1);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    const coreCalls = ensureLanguageTierLoadedSpy.mock.calls.filter(([, tier]) => tier === 'core');
    expect(coreCalls).toEqual([
      ['zh', 'core'],
      ['en', 'core'],
    ]);
    expect(ensureDateFnsLocaleLoadedSpy).toHaveBeenCalledWith('en');
  });

  it('renders fatal bootstrap error screen when both initial and fallback core loads fail', async () => {
    mockInitialLanguage = 'zh';
    ensureLanguageTierLoadedSpy.mockRejectedValue(new Error('network offline'));
    ensureDateFnsLocaleLoadedSpy.mockResolvedValue({});

    await import('./main');
    await new Promise((r) => setTimeout(r, 0));

    expect(loggerWarnSpy).toHaveBeenCalledTimes(1);
    expect(loggerErrorSpy).toHaveBeenCalledTimes(1);
    expect(createRootSpy).not.toHaveBeenCalled();
    expect(ensureLanguageTierLoadedSpy.mock.calls.filter(([, tier]) => tier === 'core')).toEqual([
      ['zh', 'core'],
      ['en', 'core'],
    ]);
    expect(document.getElementById('root')?.textContent).toContain('Reload');
  });

  it('renders fatal bootstrap error screen immediately when initialLanguage is en and en/core fails', async () => {
    mockInitialLanguage = 'en';
    ensureLanguageTierLoadedSpy.mockRejectedValue(new Error('corrupt bundle'));
    ensureDateFnsLocaleLoadedSpy.mockResolvedValue({});

    await import('./main');
    await new Promise((r) => setTimeout(r, 0));

    expect(loggerWarnSpy).not.toHaveBeenCalled();
    expect(loggerErrorSpy).toHaveBeenCalledTimes(1);
    expect(createRootSpy).not.toHaveBeenCalled();
    expect(ensureLanguageTierLoadedSpy.mock.calls.filter(([, tier]) => tier === 'core')).toEqual([
      ['en', 'core'],
    ]);
  });
});
