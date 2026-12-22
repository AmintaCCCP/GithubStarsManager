import { useEffect, useRef, useState } from 'react';
import { highlightCode, highlightCodeSync } from '../lib/highlightCore';
import { Check, Copy, Trash2 } from 'lucide-react';
import type { DiscoveryChannel, ExternalFeedKind } from '../types';
import { useT } from '../i18n/useT';
import { useAppStore } from '../store/useAppStore';
import { useExternalDiscoveryFeeds } from '../features/discovery/hooks/useExternalDiscoveryFeeds';
import { useOptionalDialog } from '../hooks/useDialog';
import { safeWriteText } from '../utils/clipboardUtils';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Modal } from './Modal';

const FEED_EXAMPLE_JSON = '{\n  "repositories": [\n    "https://github.com/owner/repo"\n  ]\n}';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  channels: DiscoveryChannel[];
  mode: ExternalFeedKind;
}

export function ExternalDiscoveryFeedsModal({ isOpen, onClose, channels, mode }: Props) {
  const t = useT('discovery');
  const dialog = useOptionalDialog();
  const storeDiscoveryChannels = useAppStore((state) => state.discoveryChannels);
  const { add, remove, restore, isChecking, error, clearError } = useExternalDiscoveryFeeds();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feeds = channels.filter(channel => channel.sourceUrl && (channel.sourceKind ?? 'json') === mode);
  const [highlightedExample, setHighlightedExample] = useState<string | null>(
    () => (mode === 'json' ? highlightCodeSync(FEED_EXAMPLE_JSON, 'json')?.html ?? null : null),
  );

  useEffect(() => {
    if (!isOpen) {
      setName('');
      setUrl('');
      clearError();
    }
  }, [clearError, isOpen]);

  const hasUnsavedChanges = name.trim().length > 0 || url.trim().length > 0;

  useEffect(() => {
    if (!isOpen || mode !== 'json') return;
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
  }, [isOpen, mode]);

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  const handleAdd = async () => {
    if (await add(name, url, mode)) {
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
    const unfilteredChannels = Array.isArray(storeDiscoveryChannels) ? storeDiscoveryChannels : channels;
    const originalIndex = unfilteredChannels.findIndex((channel) => channel.id === feed.id);
    remove(feed.id);
    dialog?.toastUndo(
      t('externalFeeds.removed', { name: feed.name }),
      () => {
        restore(feed, originalIndex >= 0 ? originalIndex : undefined);
      },
    );
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={mode === 'rss' ? t('externalFeeds.manageRss') : t('externalFeeds.manage')}
      maxWidth="max-w-lg"
      hasUnsavedChanges={hasUnsavedChanges}
      closeDisabled={isChecking}
      scrollable
      footer={({ requestClose }) => (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="primary"
            onClick={requestClose}
            disabled={isChecking}
          >
            {t('externalFeeds.close')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-label text-secondary">{mode === 'rss' ? t('externalFeeds.rssFormat') : t('externalFeeds.format')}</p>
          {mode === 'json' && (
            <div className="relative rounded-md border border-subtle bg-sunken">
              <pre className="overflow-x-auto p-3 pr-11 font-mono text-mono-ui leading-relaxed text-foreground"><code dangerouslySetInnerHTML={highlightedExample ? { __html: highlightedExample } : undefined}>{highlightedExample ? undefined : FEED_EXAMPLE_JSON}</code></pre>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute right-1.5 top-1.5 text-tertiary hover:text-foreground"
                aria-label={t('externalFeeds.copy')}
                title={t('externalFeeds.copy')}
                onClick={() => { void handleCopyExample(); }}
              >
                {copied ? <Check className="size-3.5 text-status-green" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
          )}
          <p className="text-label-sm text-tertiary">{t('externalFeeds.cors-note')}</p>
        </div>
        <div className="space-y-2.5">
          <Input aria-label={t('externalFeeds.name')} value={name} onChange={event => { setName(event.target.value); clearError(); }} placeholder={t('externalFeeds.name')} maxLength={60} />
          <Input aria-label={t('externalFeeds.url')} value={url} onChange={event => { setUrl(event.target.value); clearError(); }} placeholder={mode === 'rss' ? 'https://example.com/feed.xml' : 'https://example.com/github-repos.json'} type="url" />
          <Button type="button" variant="primary" onClick={() => { void handleAdd(); }} disabled={isChecking || !name.trim() || !url.trim()}>
            {isChecking ? t('externalFeeds.checking') : t('externalFeeds.add')}
          </Button>
          {error && <p role="alert" className="text-label-sm text-destructive">{error}</p>}
        </div>
        {feeds.length > 0 && <ul className="border-t border-subtle pt-3 divide-y divide-subtle">
          {feeds.map(feed => <li key={feed.id} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
            <div className="min-w-0 text-label"><p className="truncate font-medium text-foreground">{feed.name}</p><p className="truncate text-label-sm text-tertiary font-mono">{feed.sourceUrl}</p></div>
            <Button type="button" variant="ghost" size="icon-sm" className="text-tertiary hover:bg-destructive-tint hover:text-destructive" aria-label={t('externalFeeds.remove', { name: feed.name })} onClick={() => handleRemove(feed)}><Trash2 className="size-4" /></Button>
          </li>)}
        </ul>}
      </div>
    </Modal>
  );
}
