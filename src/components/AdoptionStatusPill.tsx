import React, { useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { ADOPTION_STATUSES, type AdoptionStatus } from '../types';
import { useT } from '../i18n/useT';
import { composeAccessibleName } from '../utils/accessibleName';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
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
  const pointerDownHandledRef = useRef(false);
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
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-testid="adoption-status-pill"
          data-adoption-status={currentStatus}
          onPointerDown={(e) => {
            pointerDownHandledRef.current = true;
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (pointerDownHandledRef.current) {
              pointerDownHandledRef.current = false;
              return;
            }
            setOpen((prev) => !prev);
          }}
          aria-label={composeAccessibleName(label, t('adoption.menu-label'))}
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
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        side="bottom"
        sideOffset={6}
        aria-label={t('adoption.menu-label')}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        className="w-44 p-1"
      >
        <DropdownMenuRadioGroup
          value={currentStatus}
          onValueChange={(nextValue) => {
            const nextStatus = nextValue as AdoptionStatus;
            if (nextStatus !== currentStatus) {
              onChange(nextStatus);
            }
          }}
        >
          {ADOPTION_STATUSES.map((itemStatus) => {
            const itemMeta = ADOPTION_STATUS_META[itemStatus];
            const ItemIcon = itemMeta.Icon;
            const isSelected = itemStatus === currentStatus;
            return (
              <React.Fragment key={itemStatus}>
                {itemStatus === 'deprecated' && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem
                  value={itemStatus}
                  data-testid={`adoption-status-option-${itemStatus}`}
                  onClick={(e) => e.stopPropagation()}
                  className={`flex w-full cursor-pointer items-center justify-between rounded-sm px-2.5 py-1.5 text-left text-label-sm [&>span:first-child]:hidden ${
                    isSelected
                      ? 'bg-accent-tint font-medium text-accent-text focus:bg-accent-tint focus:text-accent-text'
                      : itemMeta.menuItemClass
                  }`}
                >
                  <span className="flex items-center gap-2">
                    <ItemIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{t(`adoption.status-${itemStatus}`)}</span>
                  </span>
                  {isSelected && <Check className="size-3.5 shrink-0" aria-hidden="true" />}
                </DropdownMenuRadioItem>
              </React.Fragment>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default AdoptionStatusPill;
