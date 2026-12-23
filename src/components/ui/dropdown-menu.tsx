import * as React from 'react';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { Check, ChevronRight, Circle } from 'lucide-react';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';
import { cn } from '../../lib/utils';

const DropdownMenu = ({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) => {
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

  const handleOpenChange = React.useCallback((nextOpen: boolean) => {
    if (!isViewActive && nextOpen) return;
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  }, [isViewActive, isControlled, onOpenChange]);

  return (
    <DropdownMenuPrimitive.Root
      open={effectiveOpen}
      onOpenChange={handleOpenChange}
      {...props}
    />
  );
};
DropdownMenu.displayName = DropdownMenuPrimitive.Root.displayName;

const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
const DropdownMenuGroup = DropdownMenuPrimitive.Group;
const DropdownMenuPortal = DropdownMenuPrimitive.Portal;
const DropdownMenuSub = DropdownMenuPrimitive.Sub;
const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;

const DropdownMenuSubTrigger = ({
  className,
  inset,
  children,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & { inset?: boolean }) => (
  <DropdownMenuPrimitive.SubTrigger
    ref={ref}
    className={cn(
      'flex min-h-row-menu cursor-default select-none items-center gap-2 rounded-md px-2 py-1 text-label font-normal outline-none transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant focus:bg-fill-hover data-[state=open]:bg-fill-hover [&_svg:not([class*="size-"])]:size-4 [&>svg:not([class*="text-"])]:text-secondary',
      inset && 'pl-8',
      className,
    )}
    {...props}
  >
    {children}
    <ChevronRight className="ml-auto size-3.5 text-tertiary" />
  </DropdownMenuPrimitive.SubTrigger>
);
DropdownMenuSubTrigger.displayName = DropdownMenuPrimitive.SubTrigger.displayName;

const DropdownMenuSubContent = ({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) => {
  const isViewActive = useKeepAliveViewActive();
  if (!isViewActive) return null;

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        ref={ref}
        className={cn('popover-styled motion-popover z-dropdown min-w-[8rem] overflow-hidden rounded-lg bg-floating p-1 text-foreground shadow-elev-2', className)}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
};
DropdownMenuSubContent.displayName = DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuContent = ({
  className,
  sideOffset = 4,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) => {
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = React.useRef(isViewActive);
  React.useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  const handleCloseAutoFocus: React.ComponentProps<typeof DropdownMenuPrimitive.Content>['onCloseAutoFocus'] = (event) => {
    if (!isViewActiveRef.current) {
      event.preventDefault();
      return;
    }
    onCloseAutoFocus?.(event);
  };

  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        className={cn('popover-styled motion-popover z-dropdown min-w-[8rem] overflow-hidden rounded-lg bg-floating p-1 text-foreground shadow-elev-2', className)}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  );
};
DropdownMenuContent.displayName = DropdownMenuPrimitive.Content.displayName;

const DropdownMenuItem = ({
  className,
  inset,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & { inset?: boolean }) => (
  <DropdownMenuPrimitive.Item
    ref={ref}
    className={cn(
      'relative flex min-h-row-menu cursor-default select-none items-center gap-2 rounded-md px-2 py-1 text-label font-normal outline-none transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant focus:bg-fill-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45 [&_svg:not([class*="size-"])]:size-4 [&>svg:not([class*="text-"])]:text-secondary',
      inset && 'pl-8',
      className,
    )}
    {...props}
  />
);
DropdownMenuItem.displayName = DropdownMenuPrimitive.Item.displayName;

const DropdownMenuCheckboxItem = ({
  className,
  children,
  checked,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) => (
  <DropdownMenuPrimitive.CheckboxItem
    ref={ref}
    className={cn(
      'relative flex min-h-row-menu cursor-default select-none items-center rounded-md py-1 pl-8 pr-2 text-label outline-none transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant focus:bg-fill-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
      className,
    )}
    checked={checked}
    {...props}
  >
    <span className="absolute left-2 flex size-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Check className="size-3.5" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.CheckboxItem>
);
DropdownMenuCheckboxItem.displayName = DropdownMenuPrimitive.CheckboxItem.displayName;

const DropdownMenuRadioItem = ({
  className,
  children,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) => (
  <DropdownMenuPrimitive.RadioItem
    ref={ref}
    className={cn(
      'relative flex min-h-row-menu cursor-default select-none items-center rounded-md py-1 pl-8 pr-2 text-label outline-none transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant focus:bg-fill-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
      className,
    )}
    {...props}
  >
    <span className="absolute left-2 flex size-3.5 items-center justify-center">
      <DropdownMenuPrimitive.ItemIndicator>
        <Circle className="size-2 fill-current" />
      </DropdownMenuPrimitive.ItemIndicator>
    </span>
    {children}
  </DropdownMenuPrimitive.RadioItem>
);
DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

const DropdownMenuLabel = ({
  className,
  inset,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & { inset?: boolean }) => (
  <DropdownMenuPrimitive.Label
    ref={ref}
    className={cn('px-2 pt-1.5 pb-1 text-label-sm font-medium text-tertiary', inset && 'pl-8', className)}
    {...props}
  />
);
DropdownMenuLabel.displayName = DropdownMenuPrimitive.Label.displayName;

const DropdownMenuSeparator = ({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) => (
  <DropdownMenuPrimitive.Separator ref={ref} className={cn('-mx-1 my-1 h-px bg-separator', className)} {...props} />
);
DropdownMenuSeparator.displayName = DropdownMenuPrimitive.Separator.displayName;

const DropdownMenuShortcut = ({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) => (
  <span className={cn('ml-auto text-caption tracking-wider text-tertiary', className)} {...props} />
);
DropdownMenuShortcut.displayName = 'DropdownMenuShortcut';

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
};
