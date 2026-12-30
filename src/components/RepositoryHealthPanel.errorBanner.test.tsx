import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { RepositoryHealthPanel } from './RepositoryHealthPanel';

const repo: Repository = {
  id: 1,
  name: 'demo',
  full_name: 'octo/demo',
  description: 'Demo repository',
  html_url: 'https://github.com/octo/demo',
  stargazers_count: 120,
  forks: 15,
  forks_count: 15,
  open_issues_count: 4,
  language: 'TypeScript',
  topics: [],
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: { login: 'octo', avatar_url: 'https://example.com/avatar.png' },
};

describe('RepositoryHealthPanel error recovery banner', () => {
  it('renders inline role=alert banner with Open Settings and Retry actions when enrichmentError is present', () => {
    const onRefresh = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <RepositoryHealthPanel
        repository={repo}
        language="en"
        enrichmentError={{
          category: 'auth',
          message: 'GitHub token expired or invalid.',
          recoveryAction: 'open-settings',
        }}
        onRefreshEnrichment={onRefresh}
        onOpenSettings={onOpenSettings}
      />,
    );

    const banner = screen.getByTestId('health-panel-enrichment-error');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('GitHub token expired or invalid.');

    fireEvent.click(screen.getByTestId('health-panel-open-settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('health-panel-retry-enrichment'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('shows cached-snapshot fallback status text when enrichmentError occurs with an existing snapshot', () => {
    render(
      <RepositoryHealthPanel
        repository={repo}
        language="en"
        enrichment={{
          fetchedAt: '2026-01-01T00:00:00Z',
          hasSecurityPolicy: true,
        }}
        enrichmentError={{
          category: 'network',
          message: 'Network error.',
          recoveryAction: 'retry',
        }}
        onRefreshEnrichment={vi.fn()}
      />,
    );

    expect(screen.getByTestId('health-panel-enrichment-error')).toBeInTheDocument();
    expect(screen.queryByTestId('health-panel-open-settings')).not.toBeInTheDocument();
    expect(screen.getByTestId('health-panel-retry-enrichment')).toBeInTheDocument();
    expect(screen.getByTestId('health-panel-enrichment-status')).toBeInTheDocument();
  });
});
