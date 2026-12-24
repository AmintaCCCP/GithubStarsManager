import * as React from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';
import { cn } from '../../lib/utils';

const Popover = ({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) => {
  const isViewActive = useKeepAliveViewActive();
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen ?? false);
  const isControlled = open !== undefined;
  const currentOpen = isControlled ? open : uncontrolledOpen;
  const effectiveOpen = currentOpen && isViewActive;

  React.useEffect(() => {
    if (!isViewActive && !isControlled && uncontrolledOpen) {
      setUncontrolledOpen(false);
    }
  }, [isViewActive, isControlled, uncontrolledOpen]);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (!isViewActive && nextOpen) return;
      if (!isControlled) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [isViewActive, isControlled, onOpenChange],
  );

  return <PopoverPrimitive.Root open={effectiveOpen} onOpenChange={handleOpenChange} {...props} />;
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
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = React.useRef(isViewActive);
  React.useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  const handleCloseAutoFocus: React.ComponentProps<
    typeof PopoverPrimitive.Content
  >['onCloseAutoFocus'] = (event) => {
    if (!isViewActiveRef.current) {
      event.preventDefault();
      return;
    }
    onCloseAutoFocus?.(event);
  };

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
