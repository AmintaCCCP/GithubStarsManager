import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InlineErrorState } from './inline-error-state';

describe('InlineErrorState', () => {
  it('renders panel variant with role="alert", title, message, and working retry action', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    render(
      <InlineErrorState
        variant="panel"
        title="Could not load Weekly channel"
        message="The request timed out."
        onRetry={onRetry}
        retryLabel="Retry"
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent('Could not load Weekly channel');
    expect(alert).toHaveTextContent('The request timed out.');
    expect(alert.className).toContain('bg-destructive-tint');
    expect(alert.className).toContain('text-destructive');
    expect(alert.className).not.toContain('dark:text-foreground');

    const retryButton = screen.getByRole('button', { name: 'Retry' });
    await user.click(retryButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders compact variant and disables retry button while retrying', () => {
    render(
      <InlineErrorState
        variant="compact"
        message="Translation failed."
        onRetry={vi.fn()}
        retryLabel="Retry"
        retrying
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Translation failed.');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeDisabled();
  });

  it('omits retry button when onRetry is not provided', () => {
    render(<InlineErrorState message="Something went wrong." />);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
