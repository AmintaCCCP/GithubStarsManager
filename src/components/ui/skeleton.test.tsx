import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AppShellSkeleton,
  CodeSearchSkeletonList,
  DiscoveryCardSkeletonList,
  DocumentSkeleton,
  Skeleton,
  ViewContentSkeleton,
} from './skeleton';

describe('Skeleton primitives', () => {
  it('uses motion-safe pulse and surface fill tokens while hiding decorative blocks from screen readers', () => {
    const { container } = render(<Skeleton className="h-4 w-32" />);
    const el = container.querySelector('[data-slot="skeleton"]');
    expect(el).not.toBeNull();
    expect(el?.className).toContain('motion-safe:animate-pulse');
    expect(el?.className).toContain('bg-fill-hover');
    expect(el?.className).not.toMatch(/(^|\s)animate-pulse(\s|$)/);
    expect(el).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders AppShellSkeleton and ViewContentSkeleton with polite status regions', () => {
    const { unmount } = render(<AppShellSkeleton label="Loading workspace" />);
    const appStatus = screen.getByRole('status');
    expect(appStatus).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading workspace')).toBeInTheDocument();
    expect(appStatus.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(10);
    unmount();

    render(<ViewContentSkeleton label="Loading view" />);
    const viewStatus = screen.getByRole('status');
    expect(viewStatus).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading view')).toBeInTheDocument();
    expect(viewStatus.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(5);
  });

  it('renders DiscoveryCardSkeletonList with inline primary and secondary status text and 4 skeleton cards', () => {
    render(
      <DiscoveryCardSkeletonList
        primaryStatus="Fetching data…"
        secondaryStatus="Waiting for GitHub API response"
      />,
    );

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Fetching data…');
    expect(status).toHaveTextContent('Waiting for GitHub API response');
    expect(status.querySelectorAll('.app-discovery-card')).toHaveLength(4);
  });

  it('renders CodeSearchSkeletonList and DocumentSkeleton with localized status labels', () => {
    const { unmount } = render(<CodeSearchSkeletonList label="Searching code…" />);
    expect(screen.getByRole('status')).toHaveTextContent('Searching code…');
    unmount();

    render(<DocumentSkeleton label="Loading document…" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading document…');
  });
});
