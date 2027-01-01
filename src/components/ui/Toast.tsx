import * as React from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { TriangleAlert, CircleCheck, Info, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  TOAST_DURATIONS,
  type ToastAction,
  type ToastOptions,
  type ToastType,
} from './toast-queue';

export type { ToastAction, ToastOptions, ToastType };

interface ToastProps {
  message: string;
  type: ToastType;
  onClose: () => void;
  duration?: number;
  closeLabel?: string;
  action?: ToastAction;
  order?: number;
}

const TOAST_META: Record<
  ToastType,
  { icon: React.ComponentType<{ className?: string }>; iconClassName: string }
> = {
  success: { icon: CircleCheck, iconClassName: 'text-status-green' },
  error: { icon: TriangleAlert, iconClassName: 'text-destructive' },
  warning: { icon: TriangleAlert, iconClassName: 'text-status-amber' },
  info: { icon: Info, iconClassName: 'text-secondary' },
};

const TOAST_EXIT_DURATION_MS = 150;

export const Toast: React.FC<ToastProps> = ({
  message,
  type,
  onClose,
  duration,
  closeLabel = 'Close',
  action,
  order,
}) => {
  const { icon: Icon, iconClassName } = TOAST_META[type];
  const resolvedDuration = duration ?? TOAST_DURATIONS[type];
  const [open, setOpen] = React.useState(true);
  const closeTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
    },
    [],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      if (closeTimeoutRef.current) {
        clearTimeout(closeTimeoutRef.current);
      }
      closeTimeoutRef.current = setTimeout(onClose, TOAST_EXIT_DURATION_MS);
    }
  };

  return (
    <ToastPrimitive.Root
      open={open}
      type={type === 'error' ? 'foreground' : 'background'}
      duration={resolvedDuration}
      onOpenChange={handleOpenChange}
      data-toast-type={type}
      style={order !== undefined ? { order } : undefined}
      className="pointer-events-auto flex min-h-[44px] w-[min(420px,calc(100vw_-_2rem))] max-w-full items-start gap-2.5 overflow-hidden rounded-lg bg-floating px-3.5 py-2.5 text-foreground shadow-elev-2 outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=closed]:animate-fade-out data-[state=open]:animate-fade-in"
    >
      <span className="flex h-control-sm shrink-0 items-center">
        <Icon className={cn('size-4 shrink-0', iconClassName)} aria-hidden="true" />
      </span>
      <div className="flex min-h-control-sm min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-2">
        <ToastPrimitive.Description className="min-w-0 flex-1 basis-[220px] whitespace-pre-line break-words [overflow-wrap:anywhere] text-label text-foreground">
          {message}
        </ToastPrimitive.Description>
        {action && (
          <ToastPrimitive.Action altText={action.altText ?? action.label} asChild>
            <button
              type="button"
              onClick={action.onClick}
              className="motion-press inline-flex min-h-control-sm max-w-full shrink-0 items-center justify-center rounded-sm border border-default bg-raised px-2.5 py-0.5 text-center text-label-sm font-medium text-foreground whitespace-normal break-words hover:bg-fill-hover active:bg-fill-pressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {action.label}
            </button>
          </ToastPrimitive.Action>
        )}
      </div>
      <ToastPrimitive.Close asChild>
        <button
          type="button"
          aria-label={closeLabel}
          className="motion-press inline-grid size-control-sm shrink-0 place-items-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  );
};
