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

    expect(screen.getByTestId('ai-analysis-inline-progress')).toHaveAttribute(
      'data-paused',
      'true',
    );
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.queryByText(/Runs in foreground/)).toBeNull();
    expect(screen.getByText(/Progress is saved/)).toBeTruthy();

    const resumeButton = screen.getByRole('button', { name: 'Resume' });
    expect(resumeButton).toHaveTextContent('Resume');
    fireEvent.click(resumeButton);
    expect(onTogglePause).toHaveBeenCalledTimes(2);
  });

  it('renders full-width card mode with currentItemLabel and neutral progress fill when paused', () => {
    const onTogglePause = vi.fn();
    const onStop = vi.fn();

    const { rerender } = render(
      <AIAnalysisInlineProgressBar
        variant="card"
        current={2}
        total={12}
        isPaused={false}
        currentItemLabel="facebook/react"
        onTogglePause={onTogglePause}
        onStop={onStop}
      />,
    );

    const progressBar = screen.getByRole('progressbar');
    expect(progressBar.firstElementChild?.className).toContain('bg-accent-solid');
    expect(screen.getByText(/Runs in foreground/)).toBeTruthy();
    expect(screen.queryByText(/Paused at facebook\/react/)).toBeNull();

    rerender(
      <AIAnalysisInlineProgressBar
        variant="card"
        current={2}
        total={12}
        isPaused={true}
        currentItemLabel="facebook/react"
        onTogglePause={onTogglePause}
        onStop={onStop}
      />,
    );

    expect(screen.getByTestId('ai-analysis-inline-progress')).toHaveAttribute(
      'data-paused',
      'true',
    );
    expect(screen.getByRole('progressbar').firstElementChild?.className).toContain(
      'bg-border-strong',
    );
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText(/Paused at facebook\/react/)).toBeTruthy();
    expect(screen.getByText(/Progress is saved/)).toBeTruthy();
    expect(screen.queryByText(/Runs in foreground/)).toBeNull();

    const resumeButton = screen.getByRole('button', { name: 'Resume' });
    expect(resumeButton).toHaveTextContent('Resume');
    fireEvent.click(resumeButton);
    expect(onTogglePause).toHaveBeenCalledTimes(1);
  });
});
