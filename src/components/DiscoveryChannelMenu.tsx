import { Settings2 } from 'lucide-react';
import { useState } from 'react';
import type { AppLanguage } from '../i18n/languages';
import { useT } from '../i18n/useT';
import type { DiscoveryChannel, DiscoveryChannelId } from '../types';
import { Button } from './ui/button';
import { ExternalDiscoveryFeedsModal } from './ExternalDiscoveryFeedsModal';

interface DiscoveryChannelMenuProps {
  channels: DiscoveryChannel[];
  language: AppLanguage;
  onToggleChannel: (channelId: DiscoveryChannelId) => void;
  triggerClassName?: string;
}

export function DiscoveryChannelMenu({
  channels,
  language,
  onToggleChannel,
  triggerClassName,
}: DiscoveryChannelMenuProps) {
  const t = useT('discovery');
  const label = t('externalFeeds.manage-sources');
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={triggerClassName}
        aria-label={label}
        title={label}
        onClick={() => setIsOpen(true)}
      >
        <Settings2 className="h-4 w-4" />
      </Button>
      <ExternalDiscoveryFeedsModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        channels={channels}
        language={language}
        onToggleChannel={onToggleChannel}
      />
    </>
  );
}
