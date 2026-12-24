import * as React from 'react';
import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useT } from '../../i18n/useT';
import { cn } from '../../lib/utils';
import { Dialog, DialogContent, DialogTitle } from './dialog';
import { Sheet, SheetContent, SheetTitle } from './sheet';
import { DocumentSkeleton, Skeleton } from './skeleton';

type DialogPointerDownOutsideHandler = NonNullable<
  React.ComponentProps<typeof DialogContent>['onPointerDownOutside']
>;

export interface LazyOverlayFallbackProps {
  variant: 'dialog' | 'sheet' | 'toolbar';
  title: string;
  statusText?: string;
  closeLabel?: string;
  onClose?: () => void;
  onCloseAutoFocus?: () => void;
  onPointerDownOutside?: DialogPointerDownOutsideHandler;
  fullscreen?: boolean;
  side?: 'top' | 'right' | 'bottom' | 'left';
  contentVariant?: 'form' | 'document' | 'list';
  className?: string;
}

const OverlaySkeletonBody: React.FC<{
  contentVariant: 'form' | 'document' | 'list';
  statusText: string;
  showStatusText?: boolean;
}> = ({ contentVariant, statusText, showStatusText = false }) => {
  if (contentVariant === 'document') {
    return (
      <div className="flex flex-1 flex-col gap-4 overflow-hidden">
        <div className="flex items-center gap-2.5 border-b border-subtle pb-3">
          <Skeleton className="size-7 shrink-0 rounded-sm" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-28" />
          </div>
        </div>
        <DocumentSkeleton label={statusText} />
      </div>
    );
  }

  if (contentVariant === 'list') {
    return (
      <div className="flex flex-col gap-3">
        {showStatusText ? <p className="text-label-sm text-secondary">{statusText}</p> : null}
        {[0, 1, 2, 3].map((index) => (
          <div
            key={index}
            className="flex items-center gap-2.5 rounded-md border border-subtle bg-paper p-2.5"
          >
            <Skeleton className="size-7 shrink-0 rounded-sm" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {showStatusText ? <p className="text-label-sm text-secondary">{statusText}</p> : null}
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-9 w-full rounded-md" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-1/4" />
        <Skeleton className="h-20 w-full rounded-md" />
      </div>
      <div className="flex justify-end gap-2 pt-2">
        <Skeleton className="h-8 w-20 rounded-md" />
        <Skeleton className="h-8 w-24 rounded-md" />
      </div>
    </div>
  );
};

export const LazyOverlayFallback: React.FC<LazyOverlayFallbackProps> = ({
  variant,
  title,
  statusText,
  closeLabel,
  onClose,
  onCloseAutoFocus,
  onPointerDownOutside,
  fullscreen = false,
  side = 'right',
  contentVariant = 'form',
  className,
}) => {
  const t = useT('common');
  const resolvedCloseLabel = closeLabel ?? t('overlayLoading.close');
  const resolvedStatusText = statusText ?? title;
  const hasDistinctStatusText = Boolean(statusText && statusText !== title);

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (document.querySelector('[role="menu"]')) {
      event.preventDefault();
    }
  };

  useEffect(() => {
    if (variant !== 'toolbar' || !onClose) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector(
          '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]',
        )
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [variant, onClose]);

  if (variant === 'toolbar') {
    return (
      <div
        role="toolbar"
        aria-label={title}
        data-bulk-action-toolbar="true"
        className={cn(
          'bulk-action-toolbar-dock fixed bottom-0 z-toolbar border-t border-subtle bg-floating shadow-elev-3 lg:border-s lg:border-subtle',
          className,
        )}
      >
        <div
          className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:mx-0 lg:max-w-none lg:ps-5 lg:pe-7"
          role="status"
          aria-live="polite"
        >
          <span className="sr-only">{resolvedStatusText}</span>
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-16 rounded-sm" />
            <Skeleton className="h-6 w-16 rounded-sm" />
          </div>
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-20 rounded-md" />
            <Skeleton className="h-7 w-20 rounded-md" />
            {onClose ? (
              <button
                type="button"
                onClick={onClose}
                aria-label={resolvedCloseLabel}
                className="motion-press inline-grid size-control place-items-center rounded-md text-secondary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'sheet') {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) onClose?.();
        }}
      >
        <SheetContent
          side={side}
          showClose={Boolean(onClose)}
          closeLabel={resolvedCloseLabel}
          aria-describedby={undefined}
          className={cn('flex flex-col gap-4 p-5', className)}
          onEscapeKeyDown={handleEscapeKeyDown}
          onPointerDownOutside={onPointerDownOutside}
          onCloseAutoFocus={
            onCloseAutoFocus
              ? (event) => {
                  event.preventDefault();
                  onCloseAutoFocus();
                }
              : undefined
          }
        >
          <div
            className="flex flex-1 flex-col gap-4"
            role={contentVariant === 'document' ? undefined : 'status'}
            aria-live={contentVariant === 'document' ? undefined : 'polite'}
          >
            <SheetTitle className="pr-8 text-label-sm font-medium text-secondary">
              {title}
            </SheetTitle>
            <OverlaySkeletonBody
              contentVariant={contentVariant}
              statusText={resolvedStatusText}
              showStatusText={hasDistinctStatusText}
            />
          </div>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose?.();
      }}
    >
      <DialogContent
        fullscreen={fullscreen}
        showClose={Boolean(onClose)}
        closeLabel={resolvedCloseLabel}
        aria-describedby={undefined}
        className={cn(
          fullscreen ? 'flex flex-col overflow-hidden p-6' : 'w-[calc(100%_-_2rem)] max-w-lg p-6',
          className,
        )}
        onEscapeKeyDown={handleEscapeKeyDown}
        onPointerDownOutside={onPointerDownOutside}
        onOverlayPointerDown={
          onPointerDownOutside
            ? (onPointerDownOutside as unknown as React.PointerEventHandler<HTMLDivElement>)
            : undefined
        }
        onCloseAutoFocus={
          onCloseAutoFocus
            ? (event) => {
                event.preventDefault();
                onCloseAutoFocus();
              }
            : undefined
        }
      >
        <div
          className="flex flex-1 flex-col gap-4"
          role={contentVariant === 'document' ? undefined : 'status'}
          aria-live={contentVariant === 'document' ? undefined : 'polite'}
        >
          <DialogTitle className="pr-8 text-label-sm font-medium text-secondary">
            {title}
          </DialogTitle>
          <OverlaySkeletonBody
            contentVariant={contentVariant}
            statusText={resolvedStatusText}
            showStatusText={hasDistinctStatusText}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
};
