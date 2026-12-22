export type ToastType = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick: () => void;
  altText?: string;
}

export interface ToastOptions {
  action?: ToastAction;
  duration?: number;
  onDismiss?: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  action?: ToastAction;
  duration: number;
  onDismiss?: () => void;
}

export const MAX_VISIBLE_TOASTS = 3;

export const TOAST_DURATIONS: Record<ToastType, number> = {
  info: 4000,
  success: 4000,
  warning: 6000,
  error: 8000,
};

export function enqueueToast(
  queue: ToastItem[],
  nextToast: ToastItem,
  maxVisible = MAX_VISIBLE_TOASTS,
): ToastItem[] {
  if (queue.length < maxVisible) {
    return [...queue, nextToast];
  }
  const evictIndex = queue.findIndex((item) => item.type !== 'error');
  const indexToRemove = evictIndex !== -1 ? evictIndex : 0;
  return [
    ...queue.slice(0, indexToRemove),
    ...queue.slice(indexToRemove + 1),
    nextToast,
  ];
}
