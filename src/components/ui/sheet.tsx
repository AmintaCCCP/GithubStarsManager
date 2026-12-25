import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useT } from '../../i18n/useT';
import { useKeepAliveCloseAutoFocus, useKeepAliveOverlayOpen } from './useKeepAliveOverlay';

const Sheet = ({ open, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  const effectiveOpen = useKeepAliveOverlayOpen(open);

  return <DialogPrimitive.Root open={effectiveOpen} {...props} />;
};
Sheet.displayName = 'Sheet';

const SheetPortal = DialogPrimitive.Portal;

const SheetOverlay = ({
  className,
  onClick,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="sheet-overlay"
    className={cn('motion-scrim fixed inset-0 z-modal bg-scrim', className)}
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
  closeLabel,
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
  const t = useT('common');
  const resolvedCloseLabel = closeLabel ?? t('overlayLoading.close');
  const handleCloseAutoFocus = useKeepAliveCloseAutoFocus(onCloseAutoFocus);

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
          <DialogPrimitive.Close
            className={cn(
              'motion-press absolute right-3 top-3 inline-grid size-control place-items-center rounded-md text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none',
              closeClassName,
            )}
          >
            <X className="size-4" aria-hidden="true" />
            <span className="sr-only">{resolvedCloseLabel}</span>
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

const SheetTitle = ({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-label-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
);
SheetTitle.displayName = DialogPrimitive.Title.displayName;

const SheetDescription = ({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) => (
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
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
};
