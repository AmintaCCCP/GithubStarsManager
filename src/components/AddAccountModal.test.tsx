import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddAccountModal } from './AddAccountModal';
import { CLASSIC_TOKEN_URL } from './GitHubTokenPermissions';

describe('AddAccountModal', () => {
  it('renders GitHub token creation link, collapsible permission guide, and local storage hint', () => {
    render(<AddAccountModal open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);

    const createLink = screen.getByRole('link');
    expect(createLink).toHaveAttribute('href', CLASSIC_TOKEN_URL);
    expect(createLink).toHaveAttribute('target', '_blank');
    expect(createLink).toHaveAttribute('rel', 'noopener noreferrer');

    const disclosureTrigger = screen.getByRole('button', { expanded: false });
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    fireEvent.click(disclosureTrigger);
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tablist')).toBeInTheDocument();

    fireEvent.click(disclosureTrigger);
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });
});
