import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveLinkBanner } from '../features/repositories/hooks/useDesktopDeepLink';
import { ClipboardLinkBanner } from './ClipboardLinkBanner';
import { DeepLinkHost } from './DeepLinkHost';

const deepLinkMocks = vi.hoisted(() => ({
  previewRequest: null as { id: string; text: string } | null,
  closePreview: vi.fn(),
  snippetRequest: null as {
    id: string;
    gistUrl: string | null;
    gistId: string | null;
    title: string;
    filename: string;
    content: string;
    isPublic: boolean;
  } | null,
  closeSnippet: vi.fn(),
  fetchGistForSnippet: vi.fn(),
  saveQuickSnippet: vi.fn(),
  activeBanner: null as ActiveLinkBanner | null,
  dismissBanner: vi.fn(),
  handleBannerStarRepo: vi.fn(),
  handleBannerWatchRelease: vi.fn(),
  handleBannerOpenRepo: vi.fn(),
  handleBannerSaveSnippet: vi.fn(),
}));

vi.mock('../features/repositories/hooks/useDesktopDeepLink', () => ({
  useDesktopDeepLink: () => deepLinkMocks,
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (s: { language: string }) => unknown) => {
    const state = { language: 'zh' };
    return selector ? selector(state) : state;
  },
}));

describe('ClipboardLinkBanner & DeepLinkHost top-shell integration', () => {
  const sampleRepoEvent = {
    id: 'cb-1',
    source: 'clipboard' as const,
    kind: 'repo' as const,
    repositoryFullName: 'vercel/ai',
    repoUrl: 'https://github.com/vercel/ai',
    normalizedUrl: 'https://github.com/vercel/ai',
    displayLabel: 'vercel/ai',
    contentHash: 'hash1',
    detectedAt: '2026-06-01T00:00:00.000Z',
  };
  const sampleRepoBanner: ActiveLinkBanner = {
    mode: 'clipboard',
    event: sampleRepoEvent,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    deepLinkMocks.previewRequest = null;
    deepLinkMocks.snippetRequest = null;
    deepLinkMocks.activeBanner = null;
  });

  it('renders ClipboardLinkBanner as a document-flow single-row bar without fixed top-14 z-40', async () => {
    const user = userEvent.setup();
    const onStarRepo = vi.fn();
    const onDismiss = vi.fn();

    render(
      <ClipboardLinkBanner
        banner={sampleRepoBanner}
        onStarRepo={onStarRepo}
        onWatchRelease={vi.fn()}
        onOpenRepo={vi.fn()}
        onSaveSnippet={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    const banner = screen.getByTestId('clipboard-link-banner');
    expect(banner.className).not.toContain('fixed');
    expect(banner.className).not.toContain('top-14');
    expect(banner.className).not.toContain('z-40');

    await user.click(within(banner).getByRole('button', { name: '收藏并同步' }));
    expect(onStarRepo).toHaveBeenCalledWith('vercel/ai', 'https://github.com/vercel/ai');

    await user.click(within(banner).getByRole('button', { name: '忽略此链接' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('portals ClipboardLinkBanner into #app-top-shell-clipboard-slot when mounted inside app-top-shell', () => {
    deepLinkMocks.activeBanner = sampleRepoBanner;

    render(
      <div>
        <div data-testid="app-top-shell">
          <div id="app-top-shell-clipboard-slot" data-testid="clipboard-banner-slot" />
        </div>
        <DeepLinkHost hasHydrated />
      </div>,
    );

    const slot = screen.getByTestId('clipboard-banner-slot');
    const banner = screen.getByTestId('clipboard-link-banner');
    expect(slot.contains(banner)).toBe(true);
    expect(screen.queryByTestId('clipboard-banner-fallback')).toBeNull();
  });

  it('renders ClipboardLinkBanner inside a viewport-pinned fallback container when top-shell slot is absent', () => {
    deepLinkMocks.activeBanner = {
      mode: 'unstarred-repo',
      id: 'unstarred-1',
      repositoryFullName: 'sveltejs/svelte',
      repoUrl: 'https://github.com/sveltejs/svelte',
    };

    render(
      <div>
        {/* Logged-out views render DeepLinkHost after a min-h-screen sibling. */}
        <div data-testid="login-screen" className="min-h-screen" />
        <DeepLinkHost hasHydrated />
      </div>,
    );

    const fallback = screen.getByTestId('clipboard-banner-fallback');
    const banner = screen.getByTestId('clipboard-link-banner');
    expect(fallback.contains(banner)).toBe(true);
    // Must be pinned to the viewport: a sticky in-flow fallback would sit
    // below the min-h-screen login screen, off-screen.
    expect(fallback.className).toContain('fixed');
    expect(fallback.className).toContain('inset-x-0');
    expect(fallback.className).toContain('top-0');
    expect(fallback.className).toContain('z-header');
    expect(fallback.className).not.toContain('sticky');
  });

  it('adapts buttons and status badge for starred repo normal URL (locate primary, watch secondary, hides star)', async () => {
    const user = userEvent.setup();
    const onOpenRepo = vi.fn();
    const onWatchRelease = vi.fn();

    render(
      <ClipboardLinkBanner
        banner={{
          ...sampleRepoBanner,
          repoContext: { isStarred: true, isSubscribed: false },
        }}
        onStarRepo={vi.fn()}
        onWatchRelease={onWatchRelease}
        onOpenRepo={onOpenRepo}
        onSaveSnippet={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const banner = screen.getByTestId('clipboard-link-banner');
    expect(within(banner).getByTestId('clipboard-banner-status-badge')).toHaveTextContent('已收藏');
    expect(within(banner).queryByRole('button', { name: '收藏并同步' })).toBeNull();

    const buttons = within(banner).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent('定位仓库');
    expect(buttons[1]).toHaveTextContent('订阅 Release');
    expect(buttons[2]).toHaveAccessibleName('忽略此链接');

    await user.click(buttons[0]);
    expect(onOpenRepo).toHaveBeenCalledWith('vercel/ai', 'https://github.com/vercel/ai');
    await user.click(buttons[1]);
    expect(onWatchRelease).toHaveBeenCalledWith('vercel/ai', 'https://github.com/vercel/ai');
  });

  it('promotes watch-release to primary for starred repo /releases URL and hides star-and-sync', () => {
    render(
      <ClipboardLinkBanner
        banner={{
          mode: 'clipboard',
          event: {
            ...sampleRepoEvent,
            displayLabel: 'vercel/ai/releases',
            isReleaseUrl: true,
          },
          repoContext: { isStarred: true, isSubscribed: false },
        }}
        onStarRepo={vi.fn()}
        onWatchRelease={vi.fn()}
        onOpenRepo={vi.fn()}
        onSaveSnippet={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const banner = screen.getByTestId('clipboard-link-banner');
    expect(within(banner).queryByRole('button', { name: '收藏并同步' })).toBeNull();
    const buttons = within(banner).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent('订阅 Release');
    expect(buttons[1]).toHaveTextContent('定位仓库');
  });

  it('shows only locate-repo and ignore when repo is already starred and subscribed', () => {
    render(
      <ClipboardLinkBanner
        banner={{
          ...sampleRepoBanner,
          repoContext: { isStarred: true, isSubscribed: true },
        }}
        onStarRepo={vi.fn()}
        onWatchRelease={vi.fn()}
        onOpenRepo={vi.fn()}
        onSaveSnippet={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const banner = screen.getByTestId('clipboard-link-banner');
    expect(within(banner).getByTestId('clipboard-banner-status-badge')).toHaveTextContent(
      '已订阅 Release',
    );
    expect(within(banner).queryByRole('button', { name: '收藏并同步' })).toBeNull();
    expect(within(banner).queryByRole('button', { name: '订阅 Release' })).toBeNull();
    const buttons = within(banner).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveTextContent('定位仓库');
    expect(buttons[1]).toHaveAccessibleName('忽略此链接');
  });

  it('hides locate-repo for unstarred repo and promotes watch-release on /releases URL', () => {
    render(
      <ClipboardLinkBanner
        banner={{
          mode: 'clipboard',
          event: {
            ...sampleRepoEvent,
            isReleaseUrl: true,
          },
          repoContext: { isStarred: false, isSubscribed: false },
        }}
        onStarRepo={vi.fn()}
        onWatchRelease={vi.fn()}
        onOpenRepo={vi.fn()}
        onSaveSnippet={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const banner = screen.getByTestId('clipboard-link-banner');
    expect(within(banner).queryByTestId('clipboard-banner-status-badge')).toBeNull();
    expect(within(banner).queryByRole('button', { name: '定位仓库' })).toBeNull();
    const buttons = within(banner).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent('订阅 Release');
    expect(buttons[1]).toHaveTextContent('收藏并同步');
  });
});
