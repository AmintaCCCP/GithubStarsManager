import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultDiscoveryChannels } from '../store/schema';
import { useAppStore } from '../store/useAppStore';
import { DiscoveryChannelMenu } from './DiscoveryChannelMenu';

afterEach(() => vi.unstubAllGlobals());

describe('DiscoveryChannelMenu (Unified Manage Sources)', () => {
  it('lets the user toggle built-in optional and default channels in the unified dialog', async () => {
    const onToggleChannel = vi.fn();
    const user = userEvent.setup();
    render(
      <DiscoveryChannelMenu
        channels={defaultDiscoveryChannels}
        language="zh"
        onToggleChannel={onToggleChannel}
      />,
    );

    await user.click(screen.getByRole('button', { name: '管理来源' }));
    const telegram = screen.getByRole('checkbox', { name: 'Telegram 频道' });
    expect(telegram).toHaveAttribute('aria-checked', 'false');
    await user.click(telegram);

    expect(onToggleChannel).toHaveBeenCalledWith('telegram');
  });

  it('keeps the last visible channel enabled', async () => {
    const user = userEvent.setup();
    const channels = defaultDiscoveryChannels.map((channel) => ({
      ...channel,
      enabled: channel.id === 'trending',
    }));
    render(<DiscoveryChannelMenu channels={channels} language="zh" onToggleChannel={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: '管理来源' }));
    expect(screen.getByRole('checkbox', { name: '趋势' })).toBeDisabled();
  });

  it('adds a readable JSON feed and auto-detects RSS feeds in the same unified dialog', async () => {
    const storeMock = vi.mocked(useAppStore);
    const originalImplementation = storeMock.getMockImplementation();
    const addChannel = vi.fn().mockReturnValue('external:example');
    storeMock.mockImplementation((selector) =>
      selector({
        language: 'zh',
        discoveryChannels: defaultDiscoveryChannels,
        addExternalDiscoveryChannel: addChannel,
        removeExternalDiscoveryChannel: vi.fn(),
      } as never),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.endsWith('.xml')) {
          return Promise.resolve(
            new Response(
              '<rss><channel><item><link>https://github.com/owner/rss-repo</link></item></channel></rss>',
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              repositories: ['https://github.com/owner/repo'],
            }),
            { status: 200 },
          ),
        );
      }),
    );
    const user = userEvent.setup();
    try {
      render(
        <DiscoveryChannelMenu
          channels={defaultDiscoveryChannels}
          language="zh"
          onToggleChannel={vi.fn()}
        />,
      );
      await user.click(screen.getByRole('button', { name: '管理来源' }));
      await user.type(screen.getByRole('textbox', { name: '频道名称' }), '我的来源');
      await user.type(
        screen.getByRole('textbox', { name: 'HTTPS 地址' }),
        'https://example.com/feed.json',
      );
      await user.click(screen.getByRole('button', { name: '添加频道' }));
      await waitFor(() =>
        expect(addChannel).toHaveBeenCalledWith(
          '我的来源',
          'https://example.com/feed.json',
          'json',
        ),
      );

      await user.type(screen.getByRole('textbox', { name: '频道名称' }), 'RSS 订阅');
      await user.type(
        screen.getByRole('textbox', { name: 'HTTPS 地址' }),
        'https://example.com/feed.xml',
      );
      await user.click(screen.getByRole('button', { name: '添加频道' }));
      await waitFor(() =>
        expect(addChannel).toHaveBeenCalledWith('RSS 订阅', 'https://example.com/feed.xml', 'rss'),
      );
    } finally {
      storeMock.mockImplementation(originalImplementation!);
    }
  });
});
