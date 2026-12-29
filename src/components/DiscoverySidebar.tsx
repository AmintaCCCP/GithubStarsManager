import { discoveryChannelName } from '../i18n/discoveryNames';
import { formatDate, parseValidDate } from '../i18n/format';
import { useT } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import React from 'react';
import {
  RefreshCw,
  LoaderCircle,
  TrendingUp,
  Rocket,
  Radar,
  Crown,
  Tag,
  Search,
  Newspaper,
} from 'lucide-react';
import { SiX, SiTelegram } from '@icons-pack/react-simple-icons';
import type { DiscoveryChannel, DiscoveryChannelId, DiscoveryChannelIcon } from '../types';
import { Button } from './ui/button';
import { DiscoveryChannelMenu } from './DiscoveryChannelMenu';
import { ContextSidebarBody } from './ContextSidebarBody';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';

const discoveryChannelIconMap: Record<
  DiscoveryChannelIcon,
  React.ComponentType<{ className?: string }>
> = {
  trending: TrendingUp,
  rocket: Rocket,
  radar: Radar,
  star: Crown,
  tag: Tag,
  tweet: SiX,
  telegram: SiTelegram,
  weekly: Newspaper,
  search: Search,
};

interface DiscoverySidebarProps {
  channels: DiscoveryChannel[];
  selectedChannel: DiscoveryChannelId;
  onChannelSelect: (channel: DiscoveryChannelId) => void;
  onToggleChannel: (channel: DiscoveryChannelId) => void;
  onRefreshAll: () => void;
  totalCount: Record<DiscoveryChannelId, number>;
  isLoading: Record<DiscoveryChannelId, boolean>;
  lastRefresh: Record<DiscoveryChannelId, string | null>;
  isAnalyzing: boolean;
  language: AppLanguage;
  showFooter?: boolean;
}

export const DiscoverySidebar: React.FC<DiscoverySidebarProps> = ({
  channels,
  selectedChannel,
  onChannelSelect,
  onToggleChannel,
  onRefreshAll,
  totalCount,
  isLoading,
  lastRefresh,
  isAnalyzing,
  language,
  showFooter = true,
}) => {
  const t = useT('discovery');
  const isViewActive = useKeepAliveViewActive();

  const formatLastRefresh = (timestamp: string | null | undefined) => {
    const date = parseValidDate(timestamp);
    if (!date) return '';
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMin = Math.floor(diffMs / (1000 * 60));
    if (diffMin < 1) return t('discoverySidebar.just-now');
    if (diffMin < 60) return t('app:discoverySidebar.minutes-ago', { count: diffMin });
    const diffHours = Math.floor(diffMin / 60);
    if (diffHours < 24) return t('app:discoverySidebar.hours-ago', { count: diffHours });
    return formatDate(date, language);
  };

  const enabledChannels = (channels || []).filter((ch) => ch.enabled);
  const sourceChannelIds = new Set<DiscoveryChannelId>(['x-tweet', 'telegram', 'weekly']);
  const isSourceChannel = (channel: DiscoveryChannel) =>
    sourceChannelIds.has(channel.id) || channel.id.startsWith('external:');
  const primaryChannels = enabledChannels.filter((channel) => !isSourceChannel(channel));
  const sourceChannels = enabledChannels.filter(isSourceChannel);
  const selectedChannelDefinition = channels.find((channel) => channel.id === selectedChannel);

  const anyLoading =
    isLoading && typeof isLoading === 'object'
      ? Object.values(isLoading).some((v): v is boolean => typeof v === 'boolean' && v)
      : false;

  return (
    <div
      id={isViewActive ? 'workspace-sidebar' : undefined}
      tabIndex={-1}
      className="flex h-full min-h-0 w-full shrink-0 flex-col focus:outline-none"
    >
      <div className="context-sidebar-head min-h-[44px]! px-4! pt-3! pb-1.5!">
        <div className="min-w-0">
          <h2 className="app-side-title truncate text-label-lg! font-semibold!">
            {t('discoverySidebar.discovery-channels')}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DiscoveryChannelMenu
            channels={channels}
            language={language}
            onToggleChannel={onToggleChannel}
            triggerClassName="size-control rounded-md text-secondary hover:bg-fill-hover hover:text-foreground"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onRefreshAll}
            disabled={anyLoading || isAnalyzing}
            aria-label={t('discoverySidebar.refresh-all')}
            title={t('discoverySidebar.refresh-all')}
            className="size-control rounded-md text-secondary hover:bg-fill-hover hover:text-foreground"
          >
            <RefreshCw className={`size-4 ${anyLoading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>
      <ContextSidebarBody>
        {[
          {
            key: 'channels',
            label: t('discoverySidebar.channels-section'),
            items: primaryChannels,
          },
          { key: 'sources', label: t('discoverySidebar.sources-section'), items: sourceChannels },
        ].map(
          (section, sectionIndex) =>
            section.items.length > 0 && (
              <React.Fragment key={section.key}>
                {sectionIndex > 0 && <div className="mx-2 my-1 h-px bg-separator" />}
                <section className="app-side-section" aria-label={section.label}>
                  {sourceChannels.length > 0 && (
                    <p className="app-section-label app-side-group-label text-label-sm font-medium text-tertiary">
                      {section.label}
                    </p>
                  )}
                  <div className="app-side-list">
                    {section.items.map((channel) => {
                      const isSelected = selectedChannel === channel.id;
                      const ChannelIcon = discoveryChannelIconMap[channel.icon] || Crown;
                      const channelLoading =
                        isLoading && typeof isLoading === 'object'
                          ? !!(isLoading as Record<string, unknown>)[channel.id]
                          : false;
                      const count = totalCount[channel.id] ?? 0;

                      return (
                        <Button
                          key={channel.id}
                          onClick={() => onChannelSelect(channel.id)}
                          variant="ghost"
                          aria-pressed={isSelected}
                          className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between text-left ${
                            isSelected
                              ? 'bg-fill-selected! text-foreground!'
                              : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                          }`}
                        >
                          <span className="app-side-item-label">
                            <ChannelIcon className="size-4 shrink-0" />
                            <span className="truncate">
                              {discoveryChannelName(channel, language)}
                            </span>
                          </span>
                          <span className="app-side-item-label shrink-0 justify-end">
                            {channelLoading ? (
                              <LoaderCircle className="size-3 animate-spin" />
                            ) : channel.id !== 'code-search' && count > 0 ? (
                              <span className="app-side-count tabular-nums">{count}</span>
                            ) : null}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                </section>
              </React.Fragment>
            ),
        )}
      </ContextSidebarBody>
      {showFooter && (
        <div className="context-sidebar-foot border-t border-subtle px-gutter py-2.5">
          <div className="app-side-foot-status">
            <span className="app-status-dot" aria-hidden="true" />
            <span>
              {selectedChannelDefinition
                ? discoveryChannelName(selectedChannelDefinition, language)
                : t('discoverySidebar.discovery-label')}
            </span>
          </div>
          <div className="app-side-foot-meta">
            {selectedChannel !== 'code-search' && (
              <span>
                {t('discoverySidebar.channel-count', {
                  count: totalCount[selectedChannel] ?? 0,
                })}
              </span>
            )}
            {lastRefresh[selectedChannel] && (
              <span>{formatLastRefresh(lastRefresh[selectedChannel])}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
