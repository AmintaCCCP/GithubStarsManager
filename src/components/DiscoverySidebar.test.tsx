import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DiscoverySidebar } from './DiscoverySidebar';
import type { DiscoveryChannel, DiscoveryChannelId } from '../types';

describe('DiscoverySidebar code search count', () => {
  it('does not show the unsupported code-search volume as zero', () => {
    const channels: DiscoveryChannel[] = [
      {
        id: 'code-search',
        name: '代码搜索',
        nameEn: 'Code Search',
        icon: 'search',
        description: 'Search code',
        enabled: true,
      },
    ];
    const emptyCounts = {
      trending: 0,
      'hot-release': 0,
      'most-popular': 0,
      topic: 0,
      'x-tweet': 0,
      telegram: 0,
      weekly: 0,
      search: 0,
      'code-search': 0,
    } as Record<DiscoveryChannelId, number>;

    render(
      <DiscoverySidebar
        channels={channels}
        selectedChannel="code-search"
        onChannelSelect={vi.fn()}
        onToggleChannel={vi.fn()}
        onRefreshAll={vi.fn()}
        totalCount={emptyCounts}
        isLoading={{} as Record<DiscoveryChannelId, boolean>}
        lastRefresh={{} as Record<DiscoveryChannelId, string | null>}
        isAnalyzing={false}
        language="zh"
      />,
    );

    const channelButton = screen.getByRole('button', { name: '代码搜索' });
    expect(within(channelButton).queryByText('0')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 条内容/)).not.toBeInTheDocument();
  });

  it('shows per-channel count badge for loaded channels without rendering a duplicate sidebar footer count', () => {
    const channels: DiscoveryChannel[] = [
      {
        id: 'trending',
        name: '趋势',
        nameEn: 'Trending',
        icon: 'trending',
        description: '',
        enabled: true,
      },
      {
        id: 'hot-release',
        name: '热门发布',
        nameEn: 'Hot Release',
        icon: 'rocket',
        description: '',
        enabled: true,
      },
    ];
    const counts = {
      trending: 25,
      'hot-release': 18,
    } as Record<DiscoveryChannelId, number>;

    const { container } = render(
      <DiscoverySidebar
        channels={channels}
        selectedChannel="trending"
        onChannelSelect={vi.fn()}
        onToggleChannel={vi.fn()}
        onRefreshAll={vi.fn()}
        totalCount={counts}
        isLoading={{} as Record<DiscoveryChannelId, boolean>}
        lastRefresh={
          { trending: new Date().toISOString() } as Record<DiscoveryChannelId, string | null>
        }
        isAnalyzing={false}
        language="en"
        showFooter={false}
      />,
    );

    expect(
      within(screen.getByRole('button', { name: /Trending/ })).getByText('25'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('button', { name: /Hot Release/ })).getByText('18'),
    ).toBeInTheDocument();
    expect(container.querySelector('.context-sidebar-foot')).toBeNull();
    expect(screen.queryByText(/25 items/i)).not.toBeInTheDocument();
  });
});
