import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { DialogProvider } from './hooks/useDialog';
import { TooltipProvider } from './components/ui/tooltip';
import { logger } from './services/logger';
import { installFetchCapture } from './services/fetchCapture';
import { installDiagnosticsBridge } from './services/diagnosticsBridge';
import { installGlobalErrorHandlers } from './services/globalErrorHandlers';
import { ensureThemeStyleTag, observeInterFontAttribute } from './lib/themePresets';
import { useAppStore } from './store/useAppStore';
import { ensureLanguageTierLoaded, FALLBACK_LANGUAGE } from './i18n';
import { ensureDateFnsLocaleLoaded } from './i18n/format';

// Self-hosted monospace webfont for the base --font-mono token;
// preset-specific and optional UI fonts (paper / inter) load on demand.
import '@fontsource-variable/jetbrains-mono';

logger.info('app', 'Main.tsx loading');

// Diagnostics pipeline must be live before React renders so the fetch ledger,
// the journal bridge, and the global error handlers see every early request
// and error. All three are idempotent, no-ops in web mode where applicable,
// and never throw into the bootstrap path.
try {
  installFetchCapture();
  installDiagnosticsBridge();
  installGlobalErrorHandlers();
} catch (error) {
  logger.errorFromError('app', 'Failed to install diagnostics pipeline', error);
}

const bootstrap = async (): Promise<void> => {
  try {
    // Theme preset rules must exist before React renders so a persisted
    // non-default theme applies on first paint after hydration.
    ensureThemeStyleTag();
    observeInterFontAttribute();

    // 首帧前仅装载初始语言的 core 档位，单次读取即可完成首屏渲染；
    // 回退语言、date-fns locale 与 deferred 档位在挂载后非阻塞补载。
    const initialLanguage = useAppStore.getState().language;
    let activeInitialLanguage = initialLanguage;
    try {
      await ensureLanguageTierLoaded(initialLanguage, 'core');
      logger.info('app', 'Initial core language pack loaded', { initialLanguage });
    } catch (error) {
      if (initialLanguage === FALLBACK_LANGUAGE) {
        throw error;
      }
      logger.warn('i18n', 'Initial core locale load failed; falling back to default language', {
        initialLanguage,
        fallbackLanguage: FALLBACK_LANGUAGE,
        error,
      });
      await ensureLanguageTierLoaded(FALLBACK_LANGUAGE, 'core');
      activeInitialLanguage = FALLBACK_LANGUAGE;
      logger.info('app', 'Fallback core language pack loaded', {
        initialLanguage,
        fallbackLanguage: FALLBACK_LANGUAGE,
      });
    }

    const rootElement = document.getElementById('root');
    if (!rootElement) {
      throw new Error('Root element not found');
    }

    logger.info('app', 'Root element found, creating React root');

    const root = createRoot(rootElement);
    root.render(
      <StrictMode>
        <ErrorBoundary>
          <DialogProvider>
            <TooltipProvider delayDuration={300}>
              <App />
            </TooltipProvider>
          </DialogProvider>
        </ErrorBoundary>
      </StrictMode>,
    );

    logger.info('app', 'React app rendered');

    // Non-blocking post-mount loads: fallback core, date-fns locale, and idle deferred prefetch.
    if (activeInitialLanguage !== FALLBACK_LANGUAGE) {
      void ensureLanguageTierLoaded(FALLBACK_LANGUAGE, 'core').catch((err) => {
        logger.warn('i18n', 'Background fallback core locale load failed', { err });
      });
    }
    void ensureDateFnsLocaleLoaded(activeInitialLanguage).catch((err) => {
      logger.warn('i18n', 'Background date-fns locale load failed', {
        initialLanguage: activeInitialLanguage,
        err,
      });
    });
    const scheduleIdlePrefetch = (task: () => void) => {
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(task, { timeout: 3000 });
      } else {
        setTimeout(task, 200);
      }
    };
    scheduleIdlePrefetch(() => {
      const targetLanguage = useAppStore.getState().language || activeInitialLanguage;
      void ensureLanguageTierLoaded(targetLanguage, 'deferred').catch((err) => {
        logger.warn('i18n', 'Idle deferred locale prefetch failed', {
          targetLanguage,
          err,
        });
      });
    });
  } catch (error) {
    logger.error('app', 'Failed to render React app', error);
    const strings = (() => {
      const lang = navigator.language?.startsWith('zh') ? 'zh' : 'en';
      return {
        title: lang === 'zh' ? '应用加载失败' : 'Application Failed to Load',
        desc:
          lang === 'zh'
            ? '您的浏览器可能不支持运行此应用。请尝试使用最新版本的 Chrome、Firefox、Safari 或 Edge。'
            : 'Your browser may not support running this app. Please try using the latest version of Chrome, Firefox, Safari, or Edge.',
        button: lang === 'zh' ? '重新加载' : 'Reload',
      };
    })();
    const fallback =
      document.getElementById('root') ||
      (() => {
        const el = document.createElement('div');
        el.id = 'root';
        document.body.appendChild(el);
        return el;
      })();
    fallback.innerHTML = `
    <div style="min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; font-family: system-ui, -apple-system, sans-serif;">
      <div style="max-width: 400px; text-align: center;">
        <div style="font-size: 48px; margin-bottom: 16px;">😵</div>
        <h1 style="font-size: 20px; font-weight: bold; margin-bottom: 8px; color: hsl(var(--foreground, 222.2 84% 4.9%));">${strings.title}</h1>
        <p style="color: hsl(var(--muted-foreground, 215.4 16.3% 46.9%)); margin-bottom: 16px;">${strings.desc}</p>
        <button onclick="window.location.reload()" style="padding: 8px 16px; background: hsl(var(--primary, 222.2 47.4% 11.2%)); color: hsl(var(--primary-foreground, 210 40% 98%)); border: none; border-radius: 6px; cursor: pointer;">${strings.button}</button>
      </div>
    </div>
  `;
  }
};

void bootstrap();
