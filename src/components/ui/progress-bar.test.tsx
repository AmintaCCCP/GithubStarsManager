import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProgressBar } from './progress-bar';

describe('ProgressBar', () => {
  it('renders role="progressbar" with valid ARIA bounds and scaleX fill by default', () => {
    render(<ProgressBar value={25} max={100} ariaLabel="Indexing progress" />);

    const bar = screen.getByRole('progressbar', { name: 'Indexing progress' });
    expect(bar).toHaveAttribute('aria-valuemin', '0');
    expect(bar).toHaveAttribute('aria-valuemax', '100');
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    expect(bar).not.toHaveAttribute('aria-valuetext');

    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.style.transform).toBe('scaleX(0.25)');
  });

  it('supports width percentage mode and aria-valuetext', () => {
    render(
      <ProgressBar
        value={3}
        max={4}
        mode="width"
        ariaLabel="AI analysis"
        ariaValueText="3 of 4 (75%)"
      />,
    );

    const bar = screen.getByRole('progressbar', { name: 'AI analysis' });
    expect(bar).toHaveAttribute('aria-valuenow', '3');
    expect(bar).toHaveAttribute('aria-valuemax', '4');
    expect(bar).toHaveAttribute('aria-valuetext', '3 of 4 (75%)');

    const fill = bar.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe('75%');
  });

  it('clamps out-of-range values and handles zero max safely', () => {
    const { rerender } = render(<ProgressBar value={150} max={100} ariaLabel="Push progress" />);
    const bar = screen.getByRole('progressbar', { name: 'Push progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect((bar.firstElementChild as HTMLElement).style.transform).toBe('scaleX(1)');

    rerender(<ProgressBar value={-5} max={100} ariaLabel="Push progress" />);
    expect(bar).toHaveAttribute('aria-valuenow', '0');

    rerender(<ProgressBar value={5} max={0} ariaLabel="Push progress" />);
    expect(bar).toHaveAttribute('aria-valuemax', '0');
    expect(bar).toHaveAttribute('aria-valuenow', '0');
    expect((bar.firstElementChild as HTMLElement).style.transform).toBe('scaleX(0)');
  });
});
