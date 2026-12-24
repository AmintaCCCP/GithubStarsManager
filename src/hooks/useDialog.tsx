import { useT } from '../i18n/useT';
import React, {
  useState,
  useCallback,
  createContext,
  useContext,
  ReactNode,
  useMemo,
  useRef,
  useEffect,
} from 'react';
import { Toast, type ToastOptions, type ToastType } from '../components/ui/Toast';
import { enqueueToast, TOAST_DURATIONS, type ToastItem } from '../components/ui/toast-queue';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { useToastBottomOffset } from './useToastViewportOffset';

export type { ToastItem };

interface ConfirmState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  extraActionText?: string;
  type?: 'danger' | 'warning' | 'info';
}

export interface ToastUndoOptions {
  duration?: number;
  undoLabel?: string;
  type?: ToastType;
  onDismiss?: () => void | Promise<void>;
}

const DEFAULT_UNDO_TOAST_DURATION_MS = 6000;

interface DialogContextValue {
  toast: (message: string, type?: ToastType, options?: ToastOptions) => void;
  toastUndo: (
    message: string,
    onUndo: () => void | Promise<void>,
    options?: number | ToastUndoOptions,
  ) => void;
  confirm: (
    title: string,
    message: string,
    options?: {
      confirmText?: string;
      cancelText?: string;
      extraActionText?: string;
      onExtraAction?: () => void;
      type?: 'danger' | 'warning' | 'info';
      signal?: AbortSignal;
    },
  ) => Promise<boolean>;
}

const DialogContext = createContext<DialogContextValue | null>(null);

export const useDialog = (): DialogContextValue => {
  const context = useContext(DialogContext);
  if (!context) {
    throw new Error('useDialog must be used within a DialogProvider');
  }
  return context;
};

export const useOptionalDialog = (): DialogContextValue | null => {
  return useContext(DialogContext);
};

interface DialogProviderProps {
  children: ReactNode;
}

export const DialogProvider: React.FC<DialogProviderProps> = ({ children }) => {
  const t = useT('app');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextToastIdRef = useRef(1);
  const toastDismissCallbacksRef = useRef<Map<number, () => void>>(new Map());
  const bottomOffset = useToastBottomOffset();
  const [confirmState, setConfirmState] = useState<ConfirmState>({
    isOpen: false,
    title: '',
    message: '',
    confirmText: undefined,
    cancelText: undefined,
    extraActionText: undefined,
    type: 'warning',
  });

  const pendingResolveRef = useRef<((value: boolean) => void) | null>(null);
  const pendingCleanupRef = useRef<(() => void) | null>(null);
  const pendingExtraActionRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const activeIds = new Set(toasts.map((item) => item.id));
    for (const [id, onDismiss] of Array.from(toastDismissCallbacksRef.current.entries())) {
      if (!activeIds.has(id)) {
        toastDismissCallbacksRef.current.delete(id);
        onDismiss();
      }
    }
  }, [toasts]);

  useEffect(
    () => () => {
      toastDismissCallbacksRef.current.clear();
      pendingCleanupRef.current?.();
      pendingCleanupRef.current = null;
      pendingExtraActionRef.current = null;
      pendingResolveRef.current?.(false);
      pendingResolveRef.current = null;
    },
    [],
  );

  const toast = useCallback((message: string, type: ToastType = 'info', options?: ToastOptions) => {
    const id = nextToastIdRef.current++;
    if (options?.onDismiss) {
      toastDismissCallbacksRef.current.set(id, options.onDismiss);
    }
    const nextToast: ToastItem = {
      id,
      message,
      type,
      action: options?.action,
      duration: options?.duration ?? TOAST_DURATIONS[type],
      onDismiss: options?.onDismiss,
    };
    setToasts((prev) => enqueueToast(prev, nextToast));
  }, []);

  const toastUndo = useCallback(
    (message: string, onUndo: () => void | Promise<void>, options?: number | ToastUndoOptions) => {
      const resolvedOptions: ToastUndoOptions =
        typeof options === 'number' ? { duration: options } : (options ?? {});
      let undone = false;
      let dismissed = false;
      toast(message, resolvedOptions.type ?? 'success', {
        duration: resolvedOptions.duration ?? DEFAULT_UNDO_TOAST_DURATION_MS,
        action: {
          label: resolvedOptions.undoLabel ?? t('useDialog.undo'),
          onClick: () => {
            if (undone) return;
            undone = true;
            try {
              void Promise.resolve(onUndo()).catch((error) => {
                console.warn('[useDialog] toastUndo rollback failed', error);
              });
            } catch (error) {
              console.warn('[useDialog] toastUndo rollback failed', error);
            }
          },
        },
        onDismiss: () => {
          if (undone || dismissed) return;
          dismissed = true;
          if (!resolvedOptions.onDismiss) return;
          try {
            void Promise.resolve(resolvedOptions.onDismiss()).catch((error) => {
              console.warn('[useDialog] toastUndo onDismiss failed', error);
            });
          } catch (error) {
            console.warn('[useDialog] toastUndo onDismiss failed', error);
          }
        },
      });
    },
    [t, toast],
  );

  const closeToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const confirm = useCallback(
    (
      title: string,
      message: string,
      options?: {
        confirmText?: string;
        cancelText?: string;
        extraActionText?: string;
        onExtraAction?: () => void;
        type?: 'danger' | 'warning' | 'info';
        signal?: AbortSignal;
      },
    ): Promise<boolean> => {
      if (options?.signal?.aborted) {
        return Promise.resolve(false);
      }

      // Cancel any pending confirm so its awaiter does not hang.
      pendingCleanupRef.current?.();
      pendingCleanupRef.current = null;
      pendingExtraActionRef.current = null;
      pendingResolveRef.current?.(false);
      pendingResolveRef.current = null;

      return new Promise((resolve) => {
        pendingResolveRef.current = resolve;
        pendingExtraActionRef.current = options?.onExtraAction ?? null;
        const signal = options?.signal;
        if (signal) {
          const handleAbort = () => {
            if (pendingResolveRef.current !== resolve) return;
            pendingCleanupRef.current = null;
            pendingExtraActionRef.current = null;
            pendingResolveRef.current = null;
            resolve(false);
            setConfirmState((prev) => ({ ...prev, isOpen: false }));
          };
          signal.addEventListener('abort', handleAbort, { once: true });
          pendingCleanupRef.current = () => {
            signal.removeEventListener('abort', handleAbort);
          };
        }
        setConfirmState({
          isOpen: true,
          title,
          message,
          confirmText: options?.confirmText,
          cancelText: options?.cancelText,
          extraActionText: options?.extraActionText,
          type: options?.type || 'warning',
        });
      });
    },
    [],
  );

  const handleConfirm = useCallback(() => {
    pendingCleanupRef.current?.();
    pendingCleanupRef.current = null;
    pendingExtraActionRef.current = null;
    pendingResolveRef.current?.(true);
    pendingResolveRef.current = null;
    setConfirmState((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const handleCancel = useCallback(() => {
    pendingCleanupRef.current?.();
    pendingCleanupRef.current = null;
    pendingExtraActionRef.current = null;
    pendingResolveRef.current?.(false);
    pendingResolveRef.current = null;
    setConfirmState((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const handleExtraAction = useCallback(() => {
    pendingCleanupRef.current?.();
    pendingCleanupRef.current = null;
    const extraAction = pendingExtraActionRef.current;
    pendingExtraActionRef.current = null;
    extraAction?.();
    pendingResolveRef.current?.(false);
    pendingResolveRef.current = null;
    setConfirmState((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const value = useMemo<DialogContextValue>(
    () => ({
      toast,
      toastUndo,
      confirm,
    }),
    [toast, toastUndo, confirm],
  );

  const orderedToasts = useMemo(() => [...toasts].reverse(), [toasts]);

  return (
    <ToastPrimitive.Provider swipeDirection="right">
      <DialogContext value={value}>
        {children}
        {orderedToasts.map((item) => (
          <Toast
            key={item.id}
            message={item.message}
            type={item.type}
            duration={item.duration}
            action={item.action}
            order={-item.id}
            closeLabel={t('useDialog.close')}
            onClose={() => closeToast(item.id)}
          />
        ))}
        <ConfirmDialog
          isOpen={confirmState.isOpen}
          title={confirmState.title}
          message={confirmState.message}
          confirmText={confirmState.confirmText ?? t('useDialog.confirm')}
          cancelText={confirmState.cancelText ?? t('useDialog.cancel')}
          extraActionText={confirmState.extraActionText}
          type={confirmState.type}
          onConfirm={handleConfirm}
          onCancel={handleCancel}
          onExtraAction={handleExtraAction}
        />
      </DialogContext>
      <ToastPrimitive.Viewport
        style={bottomOffset > 0 ? { bottom: `${bottomOffset}px` } : undefined}
        className="pointer-events-none fixed right-4 bottom-4 z-toast flex max-h-[calc(100dvh_-_var(--app-header-offset)_-_1.5rem)] max-w-[calc(100vw_-_2rem)] flex-col-reverse items-end gap-2.5 outline-none transition-[bottom] duration-base ease-out-snappy sm:right-(--app-overlay-right-inset) sm:bottom-5"
      />
    </ToastPrimitive.Provider>
  );
};
