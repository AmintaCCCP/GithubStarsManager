import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SkipLinks } from './SkipLinks';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (s: { language: string }) => unknown) =>
    selector ? selector({ language: 'en' }) : { language: 'en' },
}));

describe('SkipLinks', () => {
  beforeEach(() => {
    window.location.hash = '#/repos';
  });

  it('renders only Skip to main content when no #workspace-sidebar exists and focuses #main-content without mutating hash', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <SkipLinks />
        <main id="main-content" tabIndex={-1}>
          <button type="button">First main control</button>
        </main>
      </div>,
    );

    const mainSkip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(mainSkip).toHaveAttribute('href', '#main-content');
    expect(screen.queryByRole('link', { name: 'Skip to sidebar' })).not.toBeInTheDocument();

    await user.click(mainSkip);
    expect(document.activeElement).toBe(document.getElementById('main-content'));
    expect(window.location.hash).toBe('#/repos');
  });

  it('renders Skip to sidebar when #workspace-sidebar is active and focuses it without mutating hash', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <SkipLinks />
        <aside id="workspace-sidebar" tabIndex={-1} aria-label="Categories">
          <button type="button">All repositories</button>
        </aside>
        <div id="main-content" tabIndex={-1}>
          <button type="button">Search</button>
        </div>
      </div>,
    );

    const sidebarSkip = await screen.findByRole('link', { name: 'Skip to sidebar' });
    expect(sidebarSkip).toHaveAttribute('href', '#workspace-sidebar');

    await user.click(sidebarSkip);
    expect(document.activeElement).toBe(document.getElementById('workspace-sidebar'));
    expect(window.location.hash).toBe('#/repos');
  });

  it('ignores hidden/inert keep-alive sidebars when determining sidebar link visibility', async () => {
    const { rerender } = render(
      <div>
        <SkipLinks />
        <div hidden aria-hidden="true">
          <aside id="workspace-sidebar" tabIndex={-1} aria-label="Hidden sidebar" />
        </div>
        <main id="main-content" tabIndex={-1} />
      </div>,
    );

    expect(screen.queryByRole('link', { name: 'Skip to sidebar' })).not.toBeInTheDocument();

    rerender(
      <div>
        <SkipLinks />
        <div>
          <aside id="workspace-sidebar" tabIndex={-1} aria-label="Active sidebar" />
        </div>
        <main id="main-content" tabIndex={-1} />
      </div>,
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Skip to sidebar' })).toBeInTheDocument();
    });
  });
});
