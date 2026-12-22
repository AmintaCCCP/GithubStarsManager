import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';
import { cn } from '../../lib/utils';

const Dialog = ({
  open,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  const isViewActive = useKeepAliveViewActive();
  const effectiveOpen = open === undefined ? undefined : open && isViewActive;

  return <DialogPrimitive.Root open={effectiveOpen} {...props} />;
};
Dialog.displayName = DialogPrimitive.Root.displayName;

const DialogTrigger = DialogPrimitive.Trigger;
const DialogPortal = DialogPrimitive.Portal;
const DialogClose = DialogPrimitive.Close;

const DialogOverlay = ({ className, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn('app-dialog-overlay motion-scrim fixed inset-0 z-modal bg-scrim', className)}
    {...props}
  />
);
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = ({
  className,
  children,
  showClose = true,
  closeLabel = 'Close',
  fullscreen = false,
  onOverlayPointerDown,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showClose?: boolean;
  closeLabel?: string;
  fullscreen?: boolean;
  onOverlayPointerDown?: React.PointerEventHandler<HTMLDivElement>;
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
    <DialogPortal>
      <DialogOverlay onPointerDown={onOverlayPointerDown} />
      <DialogPrimitive.Content
        ref={ref}
        className={cn(
          'app-dialog-content fixed z-modal overflow-y-auto bg-floating text-foreground shadow-elev-3 outline-none',
          fullscreen
            ? 'app-dialog-fullscreen'
            : 'motion-dialog left-1/2 top-1/2 grid max-h-[85vh] w-[calc(100%_-_2rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl p-5',
          className,
        )}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      >
        {children}
        {showClose && (
          <DialogPrimitive.Close className="app-dialog-close motion-press inline-grid size-control place-items-center rounded-md text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
            <X className="size-4" />
            <span className="sr-only">{closeLabel}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
};
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('app-dialog-header text-left', className)} {...props} />
);
DialogHeader.displayName = 'DialogHeader';

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('app-dialog-footer', className)} {...props} />
);
DialogFooter.displayName = 'DialogFooter';

const DialogTitle = ({ className, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) => (
  <DialogPrimitive.Title ref={ref} className={cn('app-dialog-title text-label-lg font-semibold', className)} {...props} />
);
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = ({ className, ref, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) => (
  <DialogPrimitive.Description ref={ref} className={cn('app-dialog-description text-label text-secondary', className)} {...props} />
);
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
