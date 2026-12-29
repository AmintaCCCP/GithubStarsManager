import React, { useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { ADOPTION_STATUSES, type AdoptionStatus } from '../types';
import { useT } from '../i18n/useT';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';

export interface AdoptionStatusPillProps {
  status?: AdoptionStatus;
  onChange: (nextStatus: AdoptionStatus) => void;
  disabled?: boolean;
  compact?: boolean;
  size?: 'sm' | 'md';
  align?: 'start' | 'end';
  className?: string;
}

export const AdoptionStatusPill: React.FC<AdoptionStatusPillProps> = ({
  status,
  onChange,
  disabled = false,
  compact = false,
  size = 'md',
  align = 'end',
  className = '',
}) => {
  const t = useT('repositories');
  const [open, setOpen] = useState(false);
  const currentStatus: AdoptionStatus = status ?? 'inbox';
  const meta = ADOPTION_STATUS_META[currentStatus];
  const label = t(`adoption.status-${currentStatus}`);
  const isCompact = compact || size === 'sm';

  if (disabled) {
    return (
      <span
        data-testid="adoption-status-pill"
        data-adoption-status={currentStatus}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full border ${
          isCompact ? 'h-5 px-1.5 text-[11px]' : 'px-2 py-0.5 text-caption'
        } font-medium ${meta.pillClass}${className ? ` ${className}` : ''}`}
      >
        <span>{label}</span>
      </span>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="adoption-status-pill"
          data-adoption-status={currentStatus}
          onClick={(e) => e.stopPropagation()}
          aria-label={t('adoption.switch-aria', { status: label })}
          className={`inline-flex shrink-0 items-center gap-1 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 ${
            isCompact ? 'h-5 px-1.5 text-[11px]' : 'h-5.5 px-2 text-caption'
          } font-medium ${meta.pillClass}${open ? ' ring-2 ring-ring/30' : ''}${className ? ` ${className}` : ''}`}
        >
          <span>{label}</span>
          {open ? (
            <ChevronUp className="size-3 opacity-80" aria-hidden="true" />
          ) : (
            <ChevronDown className="size-3 opacity-80" aria-hidden="true" />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side="bottom"
        sideOffset={6}
        onClick={(e) => e.stopPropagation()}
        className="w-44 p-1"
      >
        <div role="menu" aria-label={t('adoption.menu-label')}>
          {ADOPTION_STATUSES.map((itemStatus) => {
            const itemMeta = ADOPTION_STATUS_META[itemStatus];
            const ItemIcon = itemMeta.Icon;
            const isSelected = itemStatus === currentStatus;
            return (
              <React.Fragment key={itemStatus}>
                {itemStatus === 'deprecated' && (
                  <div className="my-1 border-t border-subtle" role="separator" />
                )}
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  data-testid={`adoption-status-option-${itemStatus}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setOpen(false);
                    if (itemStatus !== currentStatus) {
                      onChange(itemStatus);
                    }
                  }}
                  className={`flex w-full items-center justify-between rounded-sm px-2.5 py-1.5 text-left text-label-sm transition-colors ${
                    isSelected
                      ? 'bg-accent-tint font-medium text-accent-text'
                      : itemMeta.menuItemClass
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <ItemIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t(`adoption.status-${itemStatus}`)}</span>
                  </span>
                  {isSelected && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                </button>
              </React.Fragment>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default AdoptionStatusPill;
