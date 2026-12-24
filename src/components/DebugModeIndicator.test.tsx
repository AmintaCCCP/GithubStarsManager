import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebugModeIndicator } from './DebugModeIndicator';
import { useAppStore } from '../store/useAppStore';

vi.mock('../features/settings/hooks/useDebugActions', () => ({
  useDebugActions: () => ({
    disableBackendDebug: vi.fn().mockResolvedValue(undefined),
  }),
}));

describe('DebugModeIndicator', () => {
  beforeEach(() => {
    sessionStorage.setItem('gsm:frontend-debug', 'true');
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('renders localized title attribute matching the current UI language', () => {
    render(<DebugModeIndicator />);
    const button = screen.getByRole('button', { name: /DEBUG/i });
    expect(button).toHaveAttribute('title', '点击关闭调试模式并打开日志');
  });

  it('uses Japanese translation when store language is ja', () => {
    vi.mocked(useAppStore).mockImplementation((selector) => {
      const state = {
        language: 'ja',
        setCurrentView: vi.fn(),
      } as unknown as Parameters<NonNullable<typeof selector>>[0];
      return selector ? selector(state) : state;
    });

    render(<DebugModeIndicator />);
    const button = screen.getByRole('button', { name: /DEBUG/i });
    expect(button).toHaveAttribute('title', 'クリックしてデバッグモードを無効にし、ログを開く');
  });
});
