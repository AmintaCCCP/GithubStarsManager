import React, { Component, ReactNode } from 'react';
import { TriangleAlert, Check, ChevronDown, Copy } from 'lucide-react';
import { Button } from './ui/button';
import { PROJECT_ISSUES_URL } from '../constants/project';
import { i18n } from '../i18n';
import { isElectron } from '../services/electronProxy';
import { logger } from '../services/logger';

export interface ErrorBoundaryProps {
  children: ReactNode;
  /** 'view' keeps the fallback inside the workspace below the header; 'page' fills the viewport. */
  scope?: 'page' | 'view';
  /** Changing resetKey automatically clears the error state so navigation recovers cleanly. */
  resetKey?: string | number;
  /** Optional callback invoked when the user clicks Try Again. */
  onReset?: () => void;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
  showDetails: boolean;
  copied: boolean;
}

type ErrorBoundaryStringKey =
  | 'title'
  | 'description'
  | 'viewTitle'
  | 'viewDescription'
  | 'tryAgain'
  | 'reload'
  | 'reportIssue'
  | 'showDetails'
  | 'hideDetails'
  | 'errorDetails'
  | 'stackTrace'
  | 'componentStack'
  | 'noStackTrace'
  | 'browserHint'
  | 'copyError'
  | 'copied';

type LocalizedErrorStrings = Record<ErrorBoundaryStringKey, string>;

const COPY_FEEDBACK_DURATION_MS = 2000;
const RECOMMENDED_BROWSERS = 'Chrome 80+ / Firefox 75+ / Safari 13+ / Edge 80+';

const FALLBACK_STRINGS: Record<'en' | 'zh', LocalizedErrorStrings> = {
  en: {
    title: 'Application Error',
    description:
      'Sorry, the application encountered an issue. Please see the error details below or report the issue to us.',
    viewTitle: 'Workspace display error',
    viewDescription:
      'This view encountered an unexpected error. Your navigation bar and data are unaffected.',
    tryAgain: 'Try Again',
    reload: 'Reload Page',
    reportIssue: 'Report Issue on GitHub',
    showDetails: 'Show technical details',
    hideDetails: 'Hide technical details',
    errorDetails: 'Error Details',
    stackTrace: 'Stack Trace',
    componentStack: 'Component Stack',
    noStackTrace: 'No stack trace available',
    browserHint: 'Recommended browsers:',
    copyError: 'Copy Error Info',
    copied: 'Copied!',
  },
  zh: {
    title: '应用加载出错',
    description: '应用遇到了问题。请查看下方错误详情或将问题反馈给我们。',
    viewTitle: '工作区显示出错',
    viewDescription: '当前视图遇到了意外错误。顶部导航栏和您的数据未受影响。',
    tryAgain: '重试',
    reload: '重新加载页面',
    reportIssue: '在 GitHub 上反馈问题',
    showDetails: '显示技术详情',
    hideDetails: '隐藏技术详情',
    errorDetails: '错误详情',
    stackTrace: '堆栈跟踪',
    componentStack: '组件堆栈',
    noStackTrace: '暂无可用堆栈跟踪',
    browserHint: '建议使用的浏览器：',
    copyError: '复制错误信息',
    copied: '已复制！',
  },
};

const ERROR_STRING_KEYS = Object.keys(FALLBACK_STRINGS.en) as ErrorBoundaryStringKey[];

let nextErrorBoundaryId = 0;

const getLocalizedStrings = (): LocalizedErrorStrings => {
  const activeLang =
    i18n?.language || (typeof navigator !== 'undefined' ? navigator.language : '') || '';
  const fallbackLang: 'en' | 'zh' = activeLang.startsWith('zh') ? 'zh' : 'en';
  const fallback = FALLBACK_STRINGS[fallbackLang];

  const resolved = {} as LocalizedErrorStrings;
  for (const key of ERROR_STRING_KEYS) {
    const fullKey = `errorBoundary.${key}`;
    let value: string | undefined;
    try {
      if (
        i18n?.isInitialized &&
        typeof i18n.exists === 'function' &&
        i18n.exists(fullKey, { ns: 'errors' })
      ) {
        const translated = i18n.t(fullKey, { ns: 'errors' });
        if (
          typeof translated === 'string' &&
          translated.trim().length > 0 &&
          translated !== fullKey
        ) {
          value = translated;
        }
      }
    } catch {
      // Fall back to inline en/zh strings if i18next is unavailable.
    }
    resolved[key] = value ?? fallback[key];
  }
  return resolved;
};

export class ErrorBoundary extends Component<ErrorBoundaryProps, State> {
  private readonly instanceId = ++nextErrorBoundaryId;
  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private isUnmounted = false;

  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      showDetails: false,
      copied: false,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      error,
      errorInfo: null,
      showDetails: false,
      copied: false,
    };
  }

  componentDidMount() {
    this.isUnmounted = false;
    try {
      i18n.on('languageChanged', this.handleLanguageChange);
      i18n.store?.on?.('added', this.handleLanguageChange);
    } catch {
      // Ignore if i18next failed to initialize before mount.
    }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.clearCopyTimer();
      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
        showDetails: false,
        copied: false,
      });
    }
  }

  componentWillUnmount() {
    this.isUnmounted = true;
    this.clearCopyTimer();
    try {
      i18n.off('languageChanged', this.handleLanguageChange);
      i18n.store?.off?.('added', this.handleLanguageChange);
    } catch {
      // Ignore teardown errors if i18next was unavailable.
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    logger.errorFromError('ui.errorBoundary', 'Caught error', error, {
      message: error.message,
      componentStack: errorInfo.componentStack,
    });
    this.setState({ error, errorInfo });
  }

  private clearCopyTimer = () => {
    if (this.copyTimer !== null) {
      clearTimeout(this.copyTimer);
      this.copyTimer = null;
    }
  };

  private handleLanguageChange = () => {
    if (this.state.hasError && !this.isUnmounted) {
      this.forceUpdate();
    }
  };

  handleRetry = () => {
    this.clearCopyTimer();
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      showDetails: false,
      copied: false,
    });
    this.props.onReset?.();
  };

  handleReload = () => {
    window.location.reload();
  };

  handleReportIssue = () => {
    window.open(PROJECT_ISSUES_URL, '_blank', 'noopener,noreferrer');
  };

  handleToggleDetails = () => {
    this.setState((prev) => ({ showDetails: !prev.showDetails }));
  };

  handleCopyError = async () => {
    const { error, errorInfo } = this.state;
    const errorText = [
      `Error: ${error?.message || String(error)}`,
      '',
      'Stack Trace:',
      error?.stack || '',
      '',
      'Component Stack:',
      errorInfo?.componentStack || '',
    ].join('\n');

    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(errorText);
      if (this.isUnmounted) return;
      this.clearCopyTimer();
      this.setState({ copied: true });
      this.copyTimer = setTimeout(() => {
        this.copyTimer = null;
        if (!this.isUnmounted) {
          this.setState({ copied: false });
        }
      }, COPY_FEEDBACK_DURATION_MS);
    } catch (e) {
      logger.errorFromError('ui.errorBoundary', 'Failed to copy', e);
      if (!this.isUnmounted) {
        this.clearCopyTimer();
        this.setState({ copied: false });
      }
    }
  };

  render() {
    if (this.state.hasError) {
      const strings = getLocalizedStrings();
      const { error, errorInfo, showDetails, copied } = this.state;
      const isViewScope = this.props.scope === 'view';
      const showBrowserHint = !isElectron();
      const headingText = isViewScope ? strings.viewTitle : strings.title;
      const descriptionText = isViewScope ? strings.viewDescription : strings.description;
      const headingId = `error-boundary-heading-${this.instanceId}`;
      const detailsId = `error-boundary-technical-details-${this.instanceId}`;

      return (
        <div
          data-error-boundary-scope={isViewScope ? 'view' : 'page'}
          className={
            isViewScope
              ? 'min-h-[calc(100dvh-var(--app-header-offset))] w-full bg-navigator flex items-center justify-center p-6 sm:p-8'
              : 'min-h-screen w-full bg-navigator flex items-center justify-center p-6 sm:p-8'
          }
        >
          <section
            role="alert"
            aria-labelledby={headingId}
            className="w-full max-w-[460px] bg-paper border border-default rounded-xl p-6 sm:p-8 shadow-elev-1"
          >
            {/* Warning Icon Badge */}
            <div className="flex justify-center mb-5">
              <div
                aria-hidden="true"
                className="w-12 h-12 rounded-lg bg-destructive-tint text-destructive flex items-center justify-center"
              >
                <TriangleAlert className="size-6" />
              </div>
            </div>

            {/* Heading & Subtitle */}
            <div className="text-center mb-6">
              <h1 id={headingId} className="text-title font-semibold text-foreground mb-2">
                {headingText}
              </h1>
              <p className="text-label text-secondary leading-relaxed">{descriptionText}</p>
            </div>

            {/* Recessed Error Summary Box */}
            {error && (
              <div className="bg-sunken border border-default rounded-lg p-3.5 mb-3 text-left">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-label-sm font-medium text-secondary">
                    {strings.errorDetails}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={this.handleCopyError}
                    className="bg-paper text-foreground shadow-none border border-default hover:bg-fill-hover"
                  >
                    {copied ? (
                      <Check className="size-3.5 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5 text-secondary" aria-hidden="true" />
                    )}
                    <span>{copied ? strings.copied : strings.copyError}</span>
                  </Button>
                </div>
                <div className="font-mono text-mono-ui text-foreground bg-paper border border-default rounded-sm px-2.5 py-2 overflow-x-auto whitespace-pre-wrap wrap-break-word">
                  {error?.message || error?.toString() || String(error)}
                </div>
              </div>
            )}

            {/* Technical Details Disclosure */}
            <div className="mb-6 text-left">
              <button
                type="button"
                onClick={this.handleToggleDetails}
                aria-expanded={showDetails}
                aria-controls={detailsId}
                className="inline-flex items-center gap-1 text-label-sm font-medium text-secondary hover:text-foreground transition-colors"
              >
                <span>{showDetails ? strings.hideDetails : strings.showDetails}</span>
                <ChevronDown
                  aria-hidden="true"
                  className={`size-4 transition-transform duration-150 ${showDetails ? 'rotate-180' : ''}`}
                />
              </button>
              {showDetails && (
                <div
                  id={detailsId}
                  className="mt-2.5 bg-sunken border border-default rounded-lg p-3 text-left overflow-auto max-h-60"
                >
                  <p className="text-caption font-semibold text-foreground mb-1.5">
                    {strings.stackTrace}:
                  </p>
                  <pre className="text-mono-ui text-secondary font-mono whitespace-pre-wrap wrap-break-word">
                    {error?.stack || strings.noStackTrace}
                  </pre>
                  {errorInfo?.componentStack && (
                    <>
                      <p className="text-caption font-semibold text-foreground mt-3 mb-1.5">
                        {strings.componentStack}:
                      </p>
                      <pre className="text-mono-ui text-secondary font-mono whitespace-pre-wrap wrap-break-word">
                        {errorInfo.componentStack}
                      </pre>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="space-y-2.5">
              <Button
                type="button"
                variant="default"
                size="xl"
                onClick={this.handleRetry}
                className="w-full"
              >
                {strings.tryAgain}
              </Button>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={this.handleReload}
                  className="w-full"
                >
                  {strings.reload}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={this.handleReportIssue}
                  className="w-full"
                >
                  {strings.reportIssue}
                </Button>
              </div>
            </div>

            {/* Browser Recommendation Footer (Web only) */}
            {showBrowserHint && (
              <div className="mt-5 pt-4 border-t border-subtle text-center text-label-sm text-tertiary">
                <p>{strings.browserHint}</p>
                <p className="mt-0.5">{RECOMMENDED_BROWSERS}</p>
              </div>
            )}
          </section>
        </div>
      );
    }

    return this.props.children;
  }
}
