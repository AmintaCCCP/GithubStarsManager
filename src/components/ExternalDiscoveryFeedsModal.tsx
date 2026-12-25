import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { highlightCode, highlightCodeSync } from '../lib/highlightCore';
import { Check, ChevronRight, Copy, Trash2 } from 'lucide-react';
import type { AppLanguage } from '../i18n/languages';
import { discoveryChannelName } from '../i18n/discoveryNames';
import type { DiscoveryChannel, DiscoveryChannelId, ExternalFeedKind } from '../types';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { useExternalDiscoveryFeeds } from '../features/discovery/hooks/useExternalDiscoveryFeeds';
import { useOptionalDialog } from '../hooks/useDialog';
import { safeWriteText } from '../utils/clipboardUtils';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Modal } from './Modal';

const FEED_EXAMPLE_JSON = '{\n  "repositories": [\n    "https://github.com/owner/repo"\n  ]\n}';

type FeedKindSelection = 'auto' | ExternalFeedKind;

// eslint-disable-next-line react-refresh/only-export-components
export function detectFeedKindFromUrl(rawUrl: string): ExternalFeedKind {
  const trimmed = rawUrl.trim().toLowerCase();
  if (!trimmed) return 'json';
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.toLowerCase();
    const search = parsed.search.toLowerCase();
    if (pathname.endsWith('.json')) {
      return 'json';
    }
    if (
      /\.(xml|rss|atom)$/.test(pathname) ||
      /(^|\/)(rss|atom|feed)(\/|$)/.test(pathname) ||
      /(format|type)=(rss|atom|xml)/.test(search)
    ) {
      return 'rss';
    }
    return 'json';
  } catch {
    const withoutQueryOrHash = trimmed.split(/[?#]/, 1)[0] ?? trimmed;
    if (withoutQueryOrHash.endsWith('.json')) {
      return 'json';
    }
    if (
      /\.(xml|rss|atom)(\?|#|$)/.test(trimmed) ||
      /(^|\/)(rss|atom|feed)(\/|\?|#|$)/.test(trimmed)
    ) {
      return 'rss';
    }
    return 'json';
  }
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  channels: DiscoveryChannel[];
  mode?: ExternalFeedKind;
  language?: AppLanguage;
  onToggleChannel?: (channelId: DiscoveryChannelId) => void;
}

export function ExternalDiscoveryFeedsModal({
  isOpen,
  onClose,
  channels,
  mode,
  language,
  onToggleChannel,
}: Props) {
  const t = useT('discovery');
  const dialog = useOptionalDialog();
  const storeDiscoveryChannels = useAppStore((state) => state.discoveryChannels);
  const storeLanguage = useAppStore((state) => state.language);
  const resolvedLanguage = language ?? storeLanguage ?? 'en';
  const { add, remove, restore, isChecking, error, clearError } = useExternalDiscoveryFeeds();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [feedKindSelection, setFeedKindSelection] = useState<FeedKindSelection>(mode ?? 'auto');
  const [showJsonExample, setShowJsonExample] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jsonExampleId = useId();

  const isUnifiedMode = !mode;
  const effectiveKind: ExternalFeedKind = useMemo(() => {
    if (feedKindSelection === 'auto') {
      return detectFeedKindFromUrl(url);
    }
    return feedKindSelection;
  }, [feedKindSelection, url]);

  const builtinChannels = useMemo(
    () => channels.filter((channel) => !channel.sourceUrl),
    [channels],
  );
  const enabledCount = useMemo(
    () => channels.filter((channel) => channel.enabled).length,
    [channels],
  );
  const feeds = useMemo(
    () =>
      channels.filter((channel) => {
        if (!channel.sourceUrl) return false;
        if (!mode) return true;
        return (channel.sourceKind ?? 'json') === mode;
      }),
    [channels, mode],
  );

  const [highlightedExample, setHighlightedExample] = useState<string | null>(() =>
    effectiveKind === 'json' ? (highlightCodeSync(FEED_EXAMPLE_JSON, 'json')?.html ?? null) : null,
  );

  useEffect(() => {
    if (!isOpen) {
      setName('');
      setUrl('');
      setFeedKindSelection(mode ?? 'auto');
      setShowJsonExample(false);
      setCopied(false);
      clearError();
    }
  }, [clearError, isOpen, mode]);

  const hasUnsavedChanges = name.trim().length > 0 || url.trim().length > 0;

  useEffect(() => {
    if (!isOpen || effectiveKind !== 'json') return;
    const syncResult = highlightCodeSync(FEED_EXAMPLE_JSON, 'json');
    if (syncResult) {
      setHighlightedExample(syncResult.html);
      return;
    }
    let cancelled = false;
    void highlightCode(FEED_EXAMPLE_JSON, 'json').then((result) => {
      if (!cancelled) {
        setHighlightedExample(result.html);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, effectiveKind]);

  useEffect(
    () => () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    },
    [],
  );

  const handleAdd = async () => {
    if (await add(name, url, effectiveKind)) {
      setName('');
      setUrl('');
    }
  };

  const handleCopyExample = async () => {
    const result = await safeWriteText(FEED_EXAMPLE_JSON);
    if (!result.success) return;
    setCopied(true);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
  };

  const handleRemove = (feed: DiscoveryChannel) => {
    const unfilteredChannels = Array.isArray(storeDiscoveryChannels)
      ? storeDiscoveryChannels
      : channels;
    const originalIndex = unfilteredChannels.findIndex((channel) => channel.id === feed.id);
    remove(feed.id);
    dialog?.toastUndo(t('externalFeeds.removed', { name: feed.name }), () => {
      restore(feed, originalIndex >= 0 ? originalIndex : undefined);
    });
  };

  const modalTitle = isUnifiedMode
    ? t('externalFeeds.manage-sources')
    : mode === 'rss'
      ? t('externalFeeds.manageRss')
      : t('externalFeeds.manage');

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={modalTitle}
      maxWidth="max-w-lg"
      hasUnsavedChanges={hasUnsavedChanges}
      closeDisabled={isChecking}
      scrollable
      footer={({ requestClose }) => (
        <div className="flex justify-end">
          <Button type="button" variant="secondary" onClick={requestClose} disabled={isChecking}>
            {t('externalFeeds.close')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-5">
        {onToggleChannel && builtinChannels.length > 0 && (
          <section className="space-y-2.5" aria-label={t('externalFeeds.builtin-channels')}>
            <h4 className="text-label font-semibold text-foreground">
              {t('externalFeeds.builtin-channels')}
            </h4>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {builtinChannels.map((channel) => {
                const isLastEnabled = channel.enabled && enabledCount === 1;
                return (
                  <button
                    key={channel.id}
                    type="button"
                    role="checkbox"
                    aria-checked={channel.enabled}
                    disabled={isLastEnabled}
                    onClick={() => onToggleChannel(channel.id)}
                    className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-label transition-colors ${
                      channel.enabled
                        ? 'border-(--accent-tint-strong) bg-accent-tint/40 text-foreground'
                        : 'border-subtle bg-paper text-secondary hover:bg-fill-hover hover:text-foreground'
                    } ${isLastEnabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                  >
                    <span className="truncate font-medium">
                      {discoveryChannelName(channel, resolvedLanguage)}
                    </span>
                    <span
                      aria-hidden="true"
                      className={`flex size-4 shrink-0 items-center justify-center rounded-xs border ${
                        channel.enabled
                          ? 'border-accent-solid bg-accent-solid text-on-accent'
                          : 'border-default bg-transparent'
                      }`}
                    >
                      {channel.enabled && <Check className="size-3" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <section
          className={`space-y-3 ${onToggleChannel && builtinChannels.length > 0 ? 'border-t border-subtle pt-4' : ''}`}
          aria-label={t('externalFeeds.custom-feeds')}
        >
          {isUnifiedMode && (
            <h4 className="text-label font-semibold text-foreground">
              {t('externalFeeds.custom-feeds')}
            </h4>
          )}
          <div className="space-y-2">
            {isUnifiedMode && (
              <div className="flex items-center gap-2">
                <span className="text-label-sm text-secondary shrink-0">
                  {t('externalFeeds.feed-type')}
                </span>
                <Select
                  value={feedKindSelection}
                  onValueChange={(value) => {
                    setFeedKindSelection(value as FeedKindSelection);
                    clearError();
                  }}
                >
                  <SelectTrigger
                    aria-label={t('externalFeeds.feed-type')}
                    className="h-control w-auto min-w-36 px-2.5 text-label font-medium"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t('externalFeeds.feed-type-auto')}</SelectItem>
                    <SelectItem value="rss">{t('externalFeeds.feed-type-rss')}</SelectItem>
                    <SelectItem value="json">{t('externalFeeds.feed-type-json')}</SelectItem>
                  </SelectContent>
                </Select>
                {feedKindSelection === 'auto' && url.trim().length > 0 && (
                  <span className="text-label-sm text-tertiary">
                    {effectiveKind === 'rss'
                      ? t('externalFeeds.detected-as-rss')
                      : t('externalFeeds.detected-as-json')}
                  </span>
                )}
              </div>
            )}
            <p className="text-label text-secondary">
              {effectiveKind === 'rss' ? t('externalFeeds.rssFormat') : t('externalFeeds.format')}
            </p>
            {effectiveKind === 'json' && (
              <div className="space-y-2">
                <button
                  type="button"
                  aria-expanded={showJsonExample}
                  aria-controls={showJsonExample ? jsonExampleId : undefined}
                  onClick={() => setShowJsonExample((prev) => !prev)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-subtle bg-sunken/60 px-3 py-2 text-left text-label-sm font-medium text-secondary transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={`size-3.5 shrink-0 text-tertiary transition-transform duration-150 ${
                      showJsonExample ? 'rotate-90' : ''
                    }`}
                  />
                  <span>
                    {showJsonExample
                      ? t('externalFeeds.hide-json-example')
                      : t('externalFeeds.view-json-example')}
                  </span>
                </button>
                {showJsonExample && (
                  <div
                    id={jsonExampleId}
                    className="relative rounded-md border border-subtle bg-sunken"
                  >
                    <pre className="overflow-x-auto p-3 pr-11 font-mono text-mono-ui leading-relaxed text-foreground">
                      <code
                        dangerouslySetInnerHTML={
                          highlightedExample ? { __html: highlightedExample } : undefined
                        }
                      >
                        {highlightedExample ? undefined : FEED_EXAMPLE_JSON}
                      </code>
                    </pre>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="absolute right-1.5 top-1.5 text-tertiary hover:text-foreground"
                      aria-label={t('externalFeeds.copy')}
                      title={t('externalFeeds.copy')}
                      onClick={() => {
                        void handleCopyExample();
                      }}
                    >
                      {copied ? (
                        <Check className="size-3.5 text-status-green" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </Button>
                  </div>
                )}
              </div>
            )}
            <p className="text-label-sm text-tertiary">{t('externalFeeds.cors-note')}</p>
          </div>
          <div className="space-y-2.5">
            <Input
              aria-label={t('externalFeeds.name')}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                clearError();
              }}
              placeholder={t('externalFeeds.name')}
              maxLength={60}
            />
            <Input
              aria-label={t('externalFeeds.url')}
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                clearError();
              }}
              placeholder={
                effectiveKind === 'rss'
                  ? 'https://example.com/feed.xml'
                  : 'https://example.com/github-repos.json'
              }
              type="url"
            />
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                void handleAdd();
              }}
              disabled={isChecking || !name.trim() || !url.trim()}
            >
              {isChecking ? t('externalFeeds.checking') : t('externalFeeds.add')}
            </Button>
            {error && (
              <p role="alert" className="text-label-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          {feeds.length > 0 && (
            <ul className="border-t border-subtle pt-3 divide-y divide-subtle">
              {feeds.map((feed) => {
                const kindLabel = (feed.sourceKind ?? 'json') === 'rss' ? 'RSS' : 'JSON'; // i18n-allow-literal
                return (
                  <li
                    key={feed.id}
                    className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 text-label">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate font-medium text-foreground">{feed.name}</p>
                        <span className="shrink-0 rounded-xs bg-fill-hover px-1.5 py-0.5 text-caption font-medium text-tertiary">
                          {kindLabel}
                        </span>
                      </div>
                      <p className="truncate text-label-sm text-tertiary font-mono">
                        {feed.sourceUrl}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-tertiary hover:bg-destructive-tint hover:text-destructive"
                      aria-label={t('externalFeeds.remove', { name: feed.name })}
                      onClick={() => handleRemove(feed)}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </Modal>
  );
}
