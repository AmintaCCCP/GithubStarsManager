import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AppShellSkeleton,
  CodeSearchSkeletonList,
  DiscoveryCardSkeletonList,
  DocumentSkeleton,
  PluginListSkeleton,
  SettingsSectionSkeleton,
  Skeleton,
  TimelineCardSkeletonList,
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

  it('renders TimelineCardSkeletonList in default and compact modes with polite status and motion-safe pulse', () => {
    const { container, unmount } = render(<TimelineCardSkeletonList label="Syncing releases…" />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Syncing releases…');
    expect(container.querySelectorAll('[data-slot="timeline-card-skeleton"]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(10);
    for (const el of container.querySelectorAll('[data-slot="skeleton"]')) {
      expect(el.className).toContain('motion-safe:animate-pulse');
      expect(el.className).not.toMatch(/(^|\s)animate-pulse(\s|$)/);
    }
    unmount();

    const compactResult = render(
      <TimelineCardSkeletonList compact label="Loading latest releases…" />,
    );
    const compactStatus = screen.getByRole('status');
    expect(compactStatus).toHaveAttribute('aria-live', 'polite');
    expect(compactStatus).toHaveTextContent('Loading latest releases…');
    expect(
      compactResult.container.querySelectorAll('[data-slot="timeline-card-skeleton"]'),
    ).toHaveLength(3);
  });

  it('renders SettingsSectionSkeleton with polite sr-only status and structured settings rows', () => {
    const { container } = render(<SettingsSectionSkeleton label="Loading settings…" />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading settings…')).toHaveClass('sr-only');
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(10);
  });

  it('renders PluginListSkeleton with polite status and configurable plugin rows', () => {
    const { container } = render(<PluginListSkeleton label="Scanning plugins…" count={4} />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Scanning plugins…');
    expect(container.querySelectorAll('[data-slot="plugin-list-skeleton-row"]')).toHaveLength(4);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(10);
  });
});
