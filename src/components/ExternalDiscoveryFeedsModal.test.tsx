import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalDiscoveryFeedsModal, detectFeedKindFromUrl } from './ExternalDiscoveryFeedsModal';
import { createDiscoverySlice } from '../store/slices/discoverySlice';
import type { DiscoveryChannel, DiscoveryChannelId } from '../types';

const { removeMock, restoreMock, toastUndoMock, safeWriteTextMock, storeState } = vi.hoisted(
  () => ({
    removeMock: vi.fn(),
    restoreMock: vi.fn(),
    toastUndoMock: vi.fn(),
    safeWriteTextMock: vi.fn(),
    storeState: {
      discoveryChannels: [] as DiscoveryChannel[],
    },
  }),
);

vi.mock('../utils/clipboardUtils', () => ({
  safeWriteText: (...args: unknown[]) => safeWriteTextMock(...args),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('../features/discovery/hooks/useExternalDiscoveryFeeds', () => ({
  useExternalDiscoveryFeeds: () => ({
    add: vi.fn(),
    remove: removeMock,
    restore: restoreMock,
    isChecking: false,
    error: '',
    clearError: vi.fn(),
  }),
}));

vi.mock('../hooks/useDialog', () => ({
  useOptionalDialog: () => ({
    toast: vi.fn(),
    toastUndo: toastUndoMock,
    confirm: vi.fn(),
  }),
}));

const makeExternalChannel = (index: number, kind: 'json' | 'rss' = 'json'): DiscoveryChannel => ({
  id: `external:feed-${index}` as DiscoveryChannelId,
  name: `Feed ${index}`,
  nameEn: `Feed ${index}`,
  icon: 'search',
  description: `https://example.com/feed-${index}.json`,
  sourceUrl: `https://example.com/feed-${index}.json`,
  sourceKind: kind === 'rss' ? 'rss' : undefined,
  enabled: true,
});

describe('ExternalDiscoveryFeedsModal', () => {
  beforeEach(() => {
    removeMock.mockReset();
    restoreMock.mockReset();
    toastUndoMock.mockReset();
    safeWriteTextMock.mockReset();
    safeWriteTextMock.mockResolvedValue({ success: true });
  });

  it('computes originalIndex against unfiltered store discoveryChannels rather than filtered channels prop', () => {
    const trending: DiscoveryChannel = {
      id: 'trending',
      name: 'Trending',
      nameEn: 'Trending',
      icon: 'search',
      description: 'Trending',
      enabled: true,
    };
    const hiddenX: DiscoveryChannel = {
      id: 'x-tweet',
      name: 'X',
      nameEn: 'X',
      icon: 'search',
      description: 'X',
      enabled: false,
    };
    const hiddenTg: DiscoveryChannel = {
      id: 'telegram',
      name: 'Telegram',
      nameEn: 'Telegram',
      icon: 'search',
      description: 'Telegram',
      enabled: false,
    };
    const targetFeed = makeExternalChannel(1);

    // Unfiltered store has 3 channels before targetFeed (index 3)
    storeState.discoveryChannels = [trending, hiddenX, hiddenTg, targetFeed];
    // Filtered prop omits x-tweet and telegram (targetFeed is at index 1 in prop)
    const filteredChannels = [trending, targetFeed];

    render(
      <ExternalDiscoveryFeedsModal
        isOpen
        onClose={vi.fn()}
        channels={filteredChannels}
        mode="json"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Feed 1/i }));

    expect(removeMock).toHaveBeenCalledWith(targetFeed.id);
    expect(toastUndoMock).toHaveBeenCalledTimes(1);

    const undoCallback = toastUndoMock.mock.calls[0][1] as () => void;
    undoCallback();

    expect(restoreMock).toHaveBeenCalledWith(targetFeed, 3);
  });

  it('auto-detects RSS/Atom vs JSON feed URLs and shows plain-language cross-site access copy without raw CORS jargon', () => {
    expect(detectFeedKindFromUrl('https://example.com/feed.xml')).toBe('rss');
    expect(detectFeedKindFromUrl('https://example.com/blog/rss')).toBe('rss');
    expect(detectFeedKindFromUrl('https://example.com/atom.xml')).toBe('rss');
    expect(detectFeedKindFromUrl('https://example.com/repos.json')).toBe('json');
    expect(detectFeedKindFromUrl('https://example.com/feed/repos.json')).toBe('json');
    expect(detectFeedKindFromUrl('https://example.com/rss/list.json')).toBe('json');
    expect(detectFeedKindFromUrl('not-a-url/feed/repos.json?v=1')).toBe('json');

    const jsonFeed = makeExternalChannel(1, 'json');
    const rssFeed = makeExternalChannel(2, 'rss');
    render(
      <ExternalDiscoveryFeedsModal
        isOpen
        onClose={vi.fn()}
        channels={[jsonFeed, rssFeed]}
        onToggleChannel={vi.fn()}
      />,
    );

    expect(screen.getByText('Feed 1')).toBeInTheDocument();
    expect(screen.getByText('Feed 2')).toBeInTheDocument();
    expect(screen.queryByText(/\bCORS\b/)).not.toBeInTheDocument();
  });

  it('collapses the JSON format example by default, expands/copies on demand, resets on close, and demotes footer Close to secondary', async () => {
    const { rerender } = render(
      <ExternalDiscoveryFeedsModal
        isOpen
        onClose={vi.fn()}
        channels={[]}
        onToggleChannel={vi.fn()}
      />,
    );

    const toggleButton = screen.getByRole('button', { name: 'View JSON format example' });
    expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
    expect(toggleButton).not.toHaveAttribute('aria-controls');
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();

    // Only "Add feed" uses primary variant; footer "Close" uses secondary variant
    const addButton = screen.getByRole('button', { name: 'Add feed' });
    expect(addButton).toHaveAttribute('data-ui-variant', 'primary');
    const footerClose = screen
      .getByTestId('modal-footer')
      .querySelector('button') as HTMLButtonElement;
    expect(footerClose).toHaveTextContent('Close');
    expect(footerClose).toHaveAttribute('data-ui-variant', 'secondary');

    // Expand JSON example and trigger copy
    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
    expect(toggleButton).toHaveTextContent('Hide JSON format example');
    const exampleId = toggleButton.getAttribute('aria-controls');
    expect(exampleId).toBeTruthy();
    expect(document.getElementById(exampleId as string)).toBeInTheDocument();
    const copyButton = screen.getByRole('button', { name: 'Copy' });
    expect(copyButton).toBeInTheDocument();

    fireEvent.click(copyButton);
    await waitFor(() => {
      expect(safeWriteTextMock).toHaveBeenCalledWith(expect.stringContaining('"repositories"'));
    });

    // Collapse via second click
    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
    expect(toggleButton).not.toHaveAttribute('aria-controls');
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();

    // Expand again, then close and reopen -> resets to collapsed
    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
    rerender(
      <ExternalDiscoveryFeedsModal
        isOpen={false}
        onClose={vi.fn()}
        channels={[]}
        onToggleChannel={vi.fn()}
      />,
    );
    rerender(
      <ExternalDiscoveryFeedsModal
        isOpen
        onClose={vi.fn()}
        channels={[]}
        onToggleChannel={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'View JSON format example' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  });

  it('uses semantic text-on-accent token on enabled built-in channel checkboxes instead of hardcoded text-white', () => {
    const trending: DiscoveryChannel = {
      id: 'trending',
      name: '趋势',
      nameEn: 'Trending',
      icon: 'trending',
      description: 'Trending',
      enabled: true,
    };
    const search: DiscoveryChannel = {
      id: 'search',
      name: '仓库搜索',
      nameEn: 'Repo Search',
      icon: 'search',
      description: 'Search',
      enabled: false,
    };

    render(
      <ExternalDiscoveryFeedsModal
        isOpen
        onClose={vi.fn()}
        channels={[trending, search]}
        onToggleChannel={vi.fn()}
      />,
    );

    const enabledCheckbox = screen.getByRole('checkbox', { name: /Trending|趋势/ });
    const indicator = enabledCheckbox.querySelector('span[aria-hidden="true"]');
    expect(indicator).not.toBeNull();
    expect(indicator?.className).toContain('text-on-accent');
    expect(indicator?.className).not.toContain('text-white');
  });
});

describe('discoverySlice restoreExternalDiscoveryChannel', () => {
  it('enforces the 10-external-feed cap when restoring a channel', () => {
    let state = {
      discoveryChannels: Array.from({ length: 10 }, (_, idx) => makeExternalChannel(idx + 1)),
      selectedDiscoveryChannel: 'trending' as DiscoveryChannelId,
    };
    const set = (updater: unknown) => {
      const patch =
        typeof updater === 'function'
          ? (updater as (s: typeof state) => Partial<typeof state>)(state)
          : (updater as Partial<typeof state>);
      state = { ...state, ...patch };
    };
    const get = () => state;
    const slice = createDiscoverySlice(set as never, get as never);

    const eleventh = makeExternalChannel(11);
    slice.restoreExternalDiscoveryChannel(eleventh, 2);

    expect(state.discoveryChannels).toHaveLength(10);
    expect(state.discoveryChannels.some((ch) => ch.id === eleventh.id)).toBe(false);

    // Removing one feed brings count to 9, allowing restore at the requested index
    slice.removeExternalDiscoveryChannel('external:feed-1');
    expect(state.discoveryChannels).toHaveLength(9);

    slice.restoreExternalDiscoveryChannel(eleventh, 2);
    expect(state.discoveryChannels).toHaveLength(10);
    expect(state.discoveryChannels[2].id).toBe(eleventh.id);
  });
});
