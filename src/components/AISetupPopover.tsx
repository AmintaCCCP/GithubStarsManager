import React, { useState } from 'react';
import { ArrowRight, Settings, Sparkles } from 'lucide-react';
import { useT } from '../i18n/useT';
import type { AIConfigStatusReason } from '../utils/configGuards';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { cn } from '../lib/utils';

export interface AISetupPopoverProps {
  children: React.ReactElement;
  reason?: AIConfigStatusReason;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'right' | 'bottom' | 'left';
  stopPropagation?: boolean;
}

/**
 * Small amber dot badge attached to unconfigured AI action triggers to signal
 * proactively that AI setup is optional and not yet configured.
 */
export const AISetupIndicatorDot: React.FC<{ className?: string }> = ({ className }) => (
  <span
    aria-hidden="true"
    data-testid="ai-setup-indicator"
    className={cn(
      'inline-block size-1.5 shrink-0 rounded-full bg-warning ring-1 ring-paper',
      className,
    )}
  />
);

/**
 * Compact inline setup prompt shown when a user clicks an AI action before
 * configuring an AI provider, replacing error toasts and unexpected navigation.
 */
export const AISetupPopover: React.FC<AISetupPopoverProps> = ({
  children,
  reason = 'missing',
  open: controlledOpen,
  onOpenChange,
  align = 'end',
  side = 'bottom',
  stopPropagation = false,
}) => {
  const t = useT('common');
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const description = reason === 'key_invalid'
    ? t('aiSetupPopover.description-key-invalid')
    : reason === 'incomplete'
      ? t('aiSetupPopover.description-incomplete')
      : t('aiSetupPopover.description-missing');

  const handleOpenSettings = (event: React.MouseEvent) => {
    if (stopPropagation) {
      event.stopPropagation();
    }
    setOpen(false);
    navigateToSettingsTab('ai');
  };

  const handleDismiss = (event: React.MouseEvent) => {
    if (stopPropagation) {
      event.stopPropagation();
    }
    setOpen(false);
  };

  return (
    <Popover open={isOpen} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {children}
      </PopoverTrigger>
      <PopoverContent
        align={align}
        side={side}
        className="w-72 p-3.5 text-left"
        onClick={stopPropagation ? (event) => event.stopPropagation() : undefined}
        onPointerDown={stopPropagation ? (event) => event.stopPropagation() : undefined}
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-warning-tint text-warning">
            <Sparkles className="size-3.5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="text-label font-semibold text-foreground">
                {t('aiSetupPopover.title')}
              </p>
              <span className="rounded-xs bg-fill-hover px-1.5 py-px text-caption font-medium text-secondary">
                {t('aiSetupPopover.optional-badge')}
              </span>
            </div>
            <p className="mt-1 text-label-sm leading-relaxed text-secondary">
              {description}
            </p>
          </div>
        </div>
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleDismiss}
          >
            {t('aiSetupPopover.not-now')}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={handleOpenSettings}
            className="gap-1.5"
          >
            <Settings className="size-3.5" aria-hidden="true" />
            <span>{t('configGuards.open-ai-settings')}</span>
            <ArrowRight className="size-3" aria-hidden="true" />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
};
