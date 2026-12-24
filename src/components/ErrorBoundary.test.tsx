import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';
import { i18n } from '../i18n';
import enErrors from '../locales/en/errors.json';
import jaErrors from '../locales/ja/errors.json';
import zhErrors from '../locales/zh/errors.json';

const mocks = vi.hoisted(() => ({
  isElectron: vi.fn(() => false),
  loggerErrorFromError: vi.fn(),
}));

vi.mock('../services/electronProxy', () => ({
  isElectron: mocks.isElectron,
  desktopBridge: {
    isSupported: () => false,
    setLanguage: vi.fn(),
  },
}));

vi.mock('../services/logger', () => ({
  logger: {
    errorFromError: mocks.loggerErrorFromError,
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
  },
}));

function ThrowOnRender({
  shouldThrow,
  message = 'Boom!',
}: {
  shouldThrow: boolean;
  message?: string;
}) {
  if (shouldThrow) {
    throw new Error(message);
  }
  return <div data-testid="recovered-content">Healthy workspace</div>;
}

describe('ErrorBoundary', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.isElectron.mockReturnValue(false);
    mocks.loggerErrorFromError.mockReset();

    i18n.addResourceBundle('en', 'errors', enErrors, true, true);
    i18n.addResourceBundle('zh', 'errors', zhErrors, true, true);
    i18n.addResourceBundle('ja', 'errors', jaErrors, true, true);
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders view-scoped layout without min-h-screen and uses workspace copy', () => {
    const { container } = render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow message="Cannot read properties of undefined" />
      </ErrorBoundary>,
    );

    const wrapper = container.querySelector('[data-error-boundary-scope="view"]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.className).not.toContain('min-h-screen');
    expect(wrapper?.className).toContain('min-h-[calc(100dvh-var(--app-header-offset))]');
    expect(
      screen.getByRole('heading', { name: enErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();
    expect(screen.getByText(enErrors.errorBoundary.viewDescription)).toBeInTheDocument();
    expect(screen.getByText('Cannot read properties of undefined')).toBeInTheDocument();
  });

  it('renders full-page layout by default with min-h-screen', () => {
    const { container } = render(
      <ErrorBoundary>
        <ThrowOnRender shouldThrow message="Root crash" />
      </ErrorBoundary>,
    );

    const wrapper = container.querySelector('[data-error-boundary-scope="page"]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.className).toContain('min-h-screen');
    expect(screen.getByRole('heading', { name: enErrors.errorBoundary.title })).toBeInTheDocument();
  });

  it('recovers in place when Try Again is clicked without calling window.location.reload', () => {
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    let shouldThrow = true;
    const DynamicChild = () => <ThrowOnRender shouldThrow={shouldThrow} />;
    const onReset = vi.fn(() => {
      shouldThrow = false;
    });

    render(
      <ErrorBoundary scope="view" onReset={onReset}>
        <DynamicChild />
      </ErrorBoundary>,
    );

    expect(
      screen.getByRole('heading', { name: enErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(screen.getByRole('button', { name: enErrors.errorBoundary.tryAgain }));

    expect(onReset).toHaveBeenCalledTimes(1);
    expect(reloadSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('recovered-content')).toBeInTheDocument();
  });

  it('calls window.location.reload when Reload Page is clicked', () => {
    const reloadSpy = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...window.location, reload: reloadSpy },
    });

    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    fireEvent.click(screen.getByRole('button', { name: enErrors.errorBoundary.reload }));
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('automatically resets error state when resetKey changes', () => {
    const { rerender } = render(
      <ErrorBoundary scope="view" resetKey="repositories:all">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    expect(
      screen.getByRole('heading', { name: enErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();

    rerender(
      <ErrorBoundary scope="view" resetKey="repositories:frontend">
        <ThrowOnRender shouldThrow={false} />
      </ErrorBoundary>,
    );

    expect(screen.getByTestId('recovered-content')).toBeInTheDocument();
  });

  it('copies error info, shows Copied! for 2 seconds, and clears timer on unmount', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const { unmount } = render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow message="Clipboard test error" />
      </ErrorBoundary>,
    );

    const copyBtn = screen.getByRole('button', { name: enErrors.errorBoundary.copyError });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('Error: Clipboard test error');
    expect(screen.getByRole('button', { name: enErrors.errorBoundary.copied })).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(
      screen.getByRole('button', { name: enErrors.errorBoundary.copyError }),
    ).toBeInTheDocument();

    // Trigger copy again and unmount before timer completes to ensure timer cleanup
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: enErrors.errorBoundary.copyError }));
    });
    expect(screen.getByRole('button', { name: enErrors.errorBoundary.copied })).toBeInTheDocument();
    unmount();
    act(() => {
      vi.advanceTimersByTime(2500);
    });
  });

  it('recovers cleanly when clipboard write fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow message="Copy failure error" />
      </ErrorBoundary>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: enErrors.errorBoundary.copyError }));
    });

    expect(mocks.loggerErrorFromError).toHaveBeenCalledWith(
      'ui.errorBoundary',
      'Failed to copy',
      expect.any(Error),
    );
    expect(
      screen.getByRole('button', { name: enErrors.errorBoundary.copyError }),
    ).toBeInTheDocument();
  });

  it('updates localized copy from app i18n language instead of navigator.language', async () => {
    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    expect(
      screen.getByRole('heading', { name: enErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();

    await act(async () => {
      await i18n.changeLanguage('ja');
    });

    expect(
      screen.getByRole('heading', { name: jaErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: jaErrors.errorBoundary.tryAgain }),
    ).toBeInTheDocument();
  });

  it('falls back to inline strings when errors i18n bundle is not loaded', () => {
    i18n.removeResourceBundle('en', 'errors');
    i18n.removeResourceBundle('zh', 'errors');

    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('button', { name: /Try Again|重试/ })).toBeInTheDocument();
  });

  it('hides browser upgrade recommendations in Electron and shows them in web builds', () => {
    mocks.isElectron.mockReturnValue(true);
    const { unmount } = render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.queryByText(/Chrome 80\+/)).not.toBeInTheDocument();
    expect(screen.queryByText(enErrors.errorBoundary.browserHint)).not.toBeInTheDocument();
    unmount();

    mocks.isElectron.mockReturnValue(false);
    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow />
      </ErrorBoundary>,
    );

    expect(screen.getByText(/Chrome 80\+/)).toBeInTheDocument();
    expect(screen.getByText(enErrors.errorBoundary.browserHint)).toBeInTheDocument();
  });

  it('toggles technical details panel with aria-expanded', () => {
    render(
      <ErrorBoundary scope="view">
        <ThrowOnRender shouldThrow message="Stack details test" />
      </ErrorBoundary>,
    );

    const toggle = screen.getByRole('button', { name: enErrors.errorBoundary.showDetails });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(`${enErrors.errorBoundary.stackTrace}:`)).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(
      screen.getByRole('button', { name: enErrors.errorBoundary.hideDetails }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(`${enErrors.errorBoundary.stackTrace}:`)).toBeInTheDocument();
  });

  it('assigns unique ARIA heading and details IDs per ErrorBoundary instance', () => {
    render(
      <div>
        <ErrorBoundary scope="view">
          <ThrowOnRender shouldThrow message="First failure" />
        </ErrorBoundary>
        <ErrorBoundary scope="view">
          <ThrowOnRender shouldThrow message="Second failure" />
        </ErrorBoundary>
      </div>,
    );

    const headings = screen.getAllByRole('heading');
    expect(headings).toHaveLength(2);
    expect(headings[0].id).not.toBe(headings[1].id);

    const toggles = screen.getAllByRole('button', { name: enErrors.errorBoundary.showDetails });
    expect(toggles).toHaveLength(2);
    expect(toggles[0].getAttribute('aria-controls')).not.toBe(
      toggles[1].getAttribute('aria-controls'),
    );
  });

  it('prefers i18n.language over navigator.language for inline fallback strings', async () => {
    await i18n.changeLanguage('zh');
    i18n.removeResourceBundle('en', 'errors');
    i18n.removeResourceBundle('zh', 'errors');
    i18n.removeResourceBundle('ja', 'errors');

    const originalLanguage = navigator.language;
    Object.defineProperty(navigator, 'language', {
      configurable: true,
      value: 'en-US',
    });

    try {
      render(
        <ErrorBoundary scope="view">
          <ThrowOnRender shouldThrow />
        </ErrorBoundary>,
      );
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'language', {
        configurable: true,
        value: originalLanguage,
      });
    }
  });
});
