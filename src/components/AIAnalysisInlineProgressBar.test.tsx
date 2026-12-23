import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AIAnalysisInlineProgressBar } from './AIAnalysisInlineProgressBar';

vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector?: (state: { language: 'en' }) => unknown) => {
      const state = { language: 'en' as const };
      return selector ? selector(state) : state;
    }),
    {
      getState: () => ({ language: 'en' as const }),
    },
  ),
}));

describe('AIAnalysisInlineProgressBar', () => {
  it('renders nothing when total is zero', () => {
    const { container } = render(
      <AIAnalysisInlineProgressBar
        current={0}
        total={0}
        isPaused={false}
        onTogglePause={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('displays progress percentage, active label, and wires pause/resume and stop actions', () => {
    const onTogglePause = vi.fn();
    const onStop = vi.fn();

    const { rerender } = render(
      <AIAnalysisInlineProgressBar
        current={3}
        total={10}
        isPaused={false}
        onTogglePause={onTogglePause}
        onStop={onStop}
      />,
    );

    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '3');
    expect(screen.getByText('3/10 · 30%')).toBeTruthy();
    expect(screen.getByText(/Runs in foreground/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);

    rerender(
      <AIAnalysisInlineProgressBar
        current={3}
        total={10}
        isPaused={true}
        onTogglePause={onTogglePause}
        onStop={onStop}
      />,
    );

    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });
});
