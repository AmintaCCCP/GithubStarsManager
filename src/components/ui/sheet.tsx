import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';
import { cn } from '../../lib/utils';

const Sheet = ({
  open,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  const isViewActive = useKeepAliveViewActive();
  const effectiveOpen = open === undefined ? undefined : open && isViewActive;

  return <DialogPrimitive.Root open={effectiveOpen} {...props} />;
};
Sheet.displayName = 'Sheet';

const SheetTrigger = DialogPrimitive.Trigger;
const SheetClose = DialogPrimitive.Close;
const SheetPortal = DialogPrimitive.Portal;

const SheetOverlay = ({ className, onClick, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="sheet-overlay"
    className={cn(
      'motion-scrim fixed inset-0 z-modal bg-scrim',
      className,
    )}
    onClick={(event) => {
      event.stopPropagation();
      onClick?.(event);
    }}
    {...props}
  />
);
SheetOverlay.displayName = DialogPrimitive.Overlay.displayName;

type SheetSide = 'top' | 'right' | 'bottom' | 'left';

const sideClasses: Record<SheetSide, string> = {
  top: 'motion-sheet-top inset-x-0 top-0 border-b border-subtle',
  right: 'motion-sheet-right inset-y-0 right-0 h-full w-full border-l border-subtle sm:max-w-xl',
  bottom: 'motion-sheet-bottom inset-x-0 bottom-0 border-t border-subtle',
  left: 'motion-sheet-left inset-y-0 left-0 h-full w-full border-r border-subtle sm:max-w-xl',
};

const SheetContent = ({
  side = 'right',
  showClose = true,
  closeLabel = 'Close',
  closeClassName,
  className,
  children,
  onPointerDown,
  onClick,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  side?: SheetSide;
  showClose?: boolean;
  closeLabel?: string;
  /** 追加到内置关闭按钮上的类，用于与自定义头部行垂直居中对齐（如 top-2）。 */
  closeClassName?: string;
}) => {
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = React.useRef(isViewActive);
  React.useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  const handleCloseAutoFocus: React.ComponentProps<typeof DialogPrimitive.Content>['onCloseAutoFocus'] = (event) => {
    if (!isViewActiveRef.current) {
      event.preventDefault();
      return;
    }
    onCloseAutoFocus?.(event);
  };

  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'fixed z-modal flex flex-col gap-4 bg-floating p-5 text-foreground shadow-elev-3 outline-none',
          sideClasses[side],
          className,
        )}
        onPointerDown={(event) => {
          event.stopPropagation();
          onPointerDown?.(event);
        }}
        onClick={(event) => {
          event.stopPropagation();
          onClick?.(event);
        }}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      >
        {children}
        {showClose && (
          <DialogPrimitive.Close className={cn(
            'motion-press absolute right-3 top-3 inline-grid size-control place-items-center rounded-md text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none',
            closeClassName,
          )}>
            <X className="size-4" aria-hidden="true" />
            <span className="sr-only">{closeLabel}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
};
SheetContent.displayName = DialogPrimitive.Content.displayName;

const SheetHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col gap-1.5 pr-8 text-left', className)} {...props} />
);
SheetHeader.displayName = 'SheetHeader';

const SheetFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('mt-auto flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />
);
SheetFooter.displayName = 'SheetFooter';

const SheetTitle = ({ className, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-label-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
);
SheetTitle.displayName = DialogPrimitive.Title.displayName;

const SheetDescription = ({ className, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn('text-label text-secondary', className)}
    {...props}
  />
);
SheetDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
