import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, GripVertical } from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import {
  buildBookmarkletScript,
  type BookmarkletActionId,
} from '../../features/settings/application/bookmarkletUtils';
import { Button } from '../ui/button';
import { SettingsCard, SettingsSubheading } from './SettingsPrimitives';

interface DraggableBookmarkletLinkProps {
  action: BookmarkletActionId;
  label: string;
  primary?: boolean;
  selected: boolean;
  onSelect: (action: BookmarkletActionId) => void;
}

/**
 * Renders a real draggable `<a draggable href="javascript:...">` element whose
 * `href` is attached imperatively via ref so browsers allow dragging directly
 * onto the bookmark bar without triggering React's `javascript:` URL warning.
 */
const DraggableBookmarkletLink: React.FC<DraggableBookmarkletLinkProps> = ({
  action,
  label,
  primary = false,
  selected,
  onSelect,
}) => {
  const linkRef = useRef<HTMLAnchorElement | null>(null);
  const script = buildBookmarkletScript(action);

  useEffect(() => {
    const el = linkRef.current;
    if (el) {
      el.setAttribute('href', script);
    }
  }, [script]);

  return (
    <a
      ref={linkRef}
      draggable
      data-testid={`bookmarklet-link-${action}`}
      aria-current={selected ? 'true' : undefined}
      onDragStart={(event) => {
        event.dataTransfer.setData('text/uri-list', script);
        event.dataTransfer.setData('text/plain', script);
      }}
      onClick={(event) => {
        event.preventDefault();
        onSelect(action);
      }}
      className={
        primary
          ? `inline-flex cursor-grab items-center gap-1.5 rounded-md px-3.5 py-1.5 text-label-sm font-medium transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              selected
                ? 'bg-primary text-primary-foreground ring-2 ring-ring/40'
                : 'bg-primary text-primary-foreground hover:opacity-90'
            }`
          : `inline-flex cursor-grab items-center gap-1.5 rounded-md border px-3 py-1.5 text-label-sm font-medium transition-colors active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              selected
                ? 'border-primary bg-accent-tint text-foreground'
                : 'border-default bg-raised text-foreground hover:bg-fill-hover'
            }`
      }
    >
      {primary && <GripVertical className="size-3.5 shrink-0 opacity-80" aria-hidden="true" />}
      <span>{label}</span>
    </a>
  );
};

interface BookmarkletWizardCardProps {
  t: TranslateFn;
}

export const BookmarkletWizardCard: React.FC<BookmarkletWizardCardProps> = ({ t }) => {
  const [selectedAction, setSelectedAction] = useState<BookmarkletActionId>('auto');
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopyScript = async () => {
    const script = buildBookmarkletScript(selectedAction);
    try {
      await navigator.clipboard.writeText(script);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <SettingsCard className="mt-3 p-4">
      <div className="flex flex-col gap-3" data-testid="bookmarklet-wizard-card">
        <div className="flex flex-col gap-1">
          <SettingsSubheading>{t('generalPanel.bookmarklet-title')}</SettingsSubheading>
          <p className="text-label-sm leading-[18px] text-secondary">
            {t('generalPanel.bookmarklet-description')}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-default bg-sunken px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <DraggableBookmarkletLink
              action="auto"
              label={t('generalPanel.bookmarklet-auto')}
              primary
              selected={selectedAction === 'auto'}
              onSelect={setSelectedAction}
            />
            <DraggableBookmarkletLink
              action="watch-release"
              label={t('generalPanel.bookmarklet-watch-release')}
              selected={selectedAction === 'watch-release'}
              onSelect={setSelectedAction}
            />
            <DraggableBookmarkletLink
              action="save-snippet"
              label={t('generalPanel.bookmarklet-save-snippet')}
              selected={selectedAction === 'save-snippet'}
              onSelect={setSelectedAction}
            />
            <DraggableBookmarkletLink
              action="open-repo"
              label={t('generalPanel.bookmarklet-open-repo')}
              selected={selectedAction === 'open-repo'}
              onSelect={setSelectedAction}
            />
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="bookmarklet-copy-script"
            onClick={() => {
              void handleCopyScript();
            }}
            className="shrink-0"
          >
            {copied ? (
              <Check className="size-3.5 text-success" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
            <span>
              {copied
                ? t('generalPanel.bookmarklet-copied')
                : t('generalPanel.bookmarklet-copy-script')}
            </span>
          </Button>
        </div>

        <p className="text-label-sm text-secondary">{t('generalPanel.bookmarklet-steps')}</p>
      </div>
    </SettingsCard>
  );
};
