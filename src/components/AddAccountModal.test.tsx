import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddAccountModal } from './AddAccountModal';
import { CLASSIC_TOKEN_URL } from './GitHubTokenPermissions';

describe('AddAccountModal', () => {
  it('renders GitHub token creation link, collapsible permission guide, and deduplicated local storage hint', () => {
    render(<AddAccountModal open onOpenChange={vi.fn()} onSubmit={vi.fn()} />);

    const createLink = screen.getByRole('link');
    expect(createLink).toHaveAttribute('href', CLASSIC_TOKEN_URL);
    expect(createLink).toHaveAttribute('target', '_blank');
    expect(createLink).toHaveAttribute('rel', 'noopener noreferrer');

    const disclosureTrigger = screen.getByRole('button', { expanded: false });
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    // Collapsed: shows the standalone local-storage hint
    expect(document.querySelectorAll('svg.lucide-shield-check')).toHaveLength(1);

    // Expanded: hides standalone local-storage hint so only GitHubTokenPermissions shows it
    fireEvent.click(disclosureTrigger);
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tablist')).toBeInTheDocument();
    expect(document.querySelectorAll('svg.lucide-shield-check')).toHaveLength(1);

    fireEvent.click(disclosureTrigger);
    expect(disclosureTrigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(document.querySelectorAll('svg.lucide-shield-check')).toHaveLength(1);
  });

  it('links the fixed footer submit button to the form and disables controls while submitting', () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<AddAccountModal open onOpenChange={vi.fn()} onSubmit={onSubmit} />);

    const form = document.querySelector('form') as HTMLFormElement;
    expect(form).not.toBeNull();
    expect(form.id).toBeTruthy();

    const submitButton = screen.getByRole('button', { name: /add & switch|添加并切换/i });
    expect(submitButton).toHaveAttribute('type', 'submit');
    expect(submitButton).toHaveAttribute('form', form.id);
    expect(submitButton).toBeDisabled();

    const tokenInput = document.getElementById('add-account-pat') as HTMLInputElement;
    expect(tokenInput).not.toBeNull();
    fireEvent.change(tokenInput, { target: { value: 'ghp_test_token_123' } });
    expect(submitButton).toBeEnabled();
  });
});
