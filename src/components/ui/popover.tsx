import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { cn } from '../../lib/utils';
import { useKeepAliveCloseAutoFocus, useKeepAliveDismissibleOverlay } from './useKeepAliveOverlay';

const Popover = ({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) => {
  const overlay = useKeepAliveDismissibleOverlay({ open, defaultOpen, onOpenChange });

  return (
    <PopoverPrimitive.Root open={overlay.open} onOpenChange={overlay.onOpenChange} {...props} />
  );
};
Popover.displayName = PopoverPrimitive.Root.displayName;

const PopoverTrigger = PopoverPrimitive.Trigger;
const PopoverAnchor = PopoverPrimitive.Anchor;
const PopoverClose = PopoverPrimitive.Close;

const PopoverContent = ({
  className,
  align = 'center',
  sideOffset = 4,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) => {
  const handleCloseAutoFocus = useKeepAliveCloseAutoFocus(onCloseAutoFocus);

  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        ref={ref}
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'popover-styled motion-popover z-dropdown w-72 rounded-lg bg-floating p-4 text-foreground shadow-elev-2 outline-none',
          className,
        )}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      />
    </PopoverPrimitive.Portal>
  );
};
PopoverContent.displayName = PopoverPrimitive.Content.displayName;

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor, PopoverClose };
