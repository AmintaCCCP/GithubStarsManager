import * as React from 'react';
import { Button, type ButtonProps } from './button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';
import { cn } from '../../lib/utils';

export interface IconTooltipButtonProps extends Omit<ButtonProps, 'aria-label'> {
  /** Accessible label used for both `aria-label` and tooltip content. */
  label: string;
  /** Optional custom tooltip text when different from `aria-label`. */
  tooltip?: React.ReactNode;
  side?: React.ComponentProps<typeof TooltipContent>['side'];
  sideOffset?: number;
  delayDuration?: number;
  tooltipClassName?: string;
}

/**
 * Shared desktop icon-only button primitive with consistent Radix Tooltip and
 * `focus-visible:ring-2` keyboard focus ring. Forwards `ref` and props cleanly
 * so it can also compose inside `DropdownMenuTrigger asChild`.
 */
export const IconTooltipButton = ({
  label,
  tooltip,
  side = 'top',
  sideOffset = 4,
  delayDuration = 300,
  tooltipClassName,
  variant = 'ghost',
  size = 'icon',
  type = 'button',
  className,
  children,
  ref,
  ...buttonProps
}: IconTooltipButtonProps) => (
  <TooltipProvider delayDuration={delayDuration}>
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          ref={ref}
          type={type}
          variant={variant}
          size={size}
          aria-label={label}
          className={cn(
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
            className,
          )}
          {...buttonProps}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={sideOffset} className={tooltipClassName}>
        {tooltip ?? label}
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
);
IconTooltipButton.displayName = 'IconTooltipButton';
