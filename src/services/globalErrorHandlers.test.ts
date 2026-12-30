import { beforeEach, describe, expect, it } from 'vitest';
import { installGlobalErrorHandlers, isBenignResizeObserverError } from './globalErrorHandlers';
import { logger } from './logger';

describe('globalErrorHandlers', () => {
  beforeEach(() => {
    logger.clear();
    logger.setLevel('info');
    installGlobalErrorHandlers();
  });

  it('recognizes benign ResizeObserver loop messages', () => {
    expect(
      isBenignResizeObserverError('ResizeObserver loop completed with undelivered notifications.'),
    ).toBe(true);
    expect(isBenignResizeObserverError('ResizeObserver loop limit exceeded')).toBe(true);
    expect(isBenignResizeObserverError('TypeError: Cannot read properties of undefined')).toBe(
      false,
    );
  });

  it('suppresses benign ResizeObserver loop script errors while still logging real errors', () => {
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'ResizeObserver loop completed with undelivered notifications.',
        filename: 'app.asar/dist/index.html',
      }),
    );
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'ResizeObserver loop limit exceeded',
      }),
    );

    expect(logger.getEntries({ module: 'ui.global' })).toHaveLength(0);

    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'ReferenceError: somethingWentWrong is not defined',
        filename: 'app.asar/dist/assets/index.js',
        lineno: 42,
        colno: 7,
      }),
    );

    const entries = logger.getEntries({ module: 'ui.global' });
    expect(entries).toHaveLength(1);
    expect(entries[0].level).toBe('error');
    expect(entries[0].message).toBe('Uncaught script error');
    expect((entries[0].data as { message?: string })?.message).toContain('somethingWentWrong');
  });
});
