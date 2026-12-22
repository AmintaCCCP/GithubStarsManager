import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { useKeepAliveViewActive } from '../../hooks/useKeepAliveViewActive';
import { cn } from '../../lib/utils';
import { buttonVariants } from './button-variants';

const AlertDialog = ({
  open,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) => {
  const isViewActive = useKeepAliveViewActive();
  const effectiveOpen = open === undefined ? undefined : open && isViewActive;

  return <AlertDialogPrimitive.Root open={effectiveOpen} {...props} />;
};
AlertDialog.displayName = AlertDialogPrimitive.Root.displayName;

const AlertDialogTrigger = AlertDialogPrimitive.Trigger;
const AlertDialogPortal = AlertDialogPrimitive.Portal;

const AlertDialogCancel = ({ className, ref, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Cancel>) => (
  <AlertDialogPrimitive.Cancel
    ref={ref}
    className={cn(buttonVariants({ variant: 'outline' }), 'mt-2 text-foreground sm:mt-0', className)}
    {...props}
  />
);
AlertDialogCancel.displayName = AlertDialogPrimitive.Cancel.displayName;

const AlertDialogOverlay = ({ className, ref, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) => (
  <AlertDialogPrimitive.Overlay
    ref={ref}
    className={cn('motion-scrim fixed inset-0 z-modal bg-scrim', className)}
    {...props}
  />
);
AlertDialogOverlay.displayName = AlertDialogPrimitive.Overlay.displayName;

const AlertDialogContent = ({
  className,
  onCloseAutoFocus,
  ref,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content>) => {
  const isViewActive = useKeepAliveViewActive();
  const isViewActiveRef = React.useRef(isViewActive);
  React.useLayoutEffect(() => {
    isViewActiveRef.current = isViewActive;
  }, [isViewActive]);

  const handleCloseAutoFocus: React.ComponentProps<typeof AlertDialogPrimitive.Content>['onCloseAutoFocus'] = (event) => {
    if (!isViewActiveRef.current) {
      event.preventDefault();
      return;
    }
    onCloseAutoFocus?.(event);
  };

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        ref={ref}
        className={cn(
          'motion-dialog fixed left-1/2 top-1/2 z-modal grid max-h-[85vh] w-[calc(100%_-_2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl bg-floating p-5 text-foreground shadow-elev-3 outline-none',
          className,
        )}
        onCloseAutoFocus={handleCloseAutoFocus}
        {...props}
      />
    </AlertDialogPortal>
  );
};
AlertDialogContent.displayName = AlertDialogPrimitive.Content.displayName;

const AlertDialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col space-y-2 text-left', className)} {...props} />
);
AlertDialogHeader.displayName = 'AlertDialogHeader';

const AlertDialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />
);
AlertDialogFooter.displayName = 'AlertDialogFooter';

const AlertDialogTitle = ({ className, ref, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Title>) => (
  <AlertDialogPrimitive.Title ref={ref} className={cn('text-label-lg font-semibold', className)} {...props} />
);
AlertDialogTitle.displayName = AlertDialogPrimitive.Title.displayName;

const AlertDialogDescription = ({ className, ref, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Description>) => (
  <AlertDialogPrimitive.Description ref={ref} className={cn('text-label text-secondary', className)} {...props} />
);
AlertDialogDescription.displayName = AlertDialogPrimitive.Description.displayName;

const AlertDialogAction = ({ className, ref, ...props }: React.ComponentProps<typeof AlertDialogPrimitive.Action>) => (
  <AlertDialogPrimitive.Action ref={ref} className={cn(buttonVariants(), className)} {...props} />
);
AlertDialogAction.displayName = AlertDialogPrimitive.Action.displayName;

export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
};
