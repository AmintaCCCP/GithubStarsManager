import * as React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import * as dialogHook from '../hooks/useDialog';
import { useScrollbarFlash } from '../hooks/useScrollbarFlash';
import { useT } from '../i18n/useT';
import { cn } from '../lib/utils';

const useNullDialog = () => null;

function useSafeOptionalDialog() {
  const useDialogContext = Object.prototype.hasOwnProperty.call(dialogHook, 'useOptionalDialog')
    ? dialogHook.useOptionalDialog
    : useNullDialog;
  return useDialogContext();
}

type DialogContentPointerDownOutsideEvent = Parameters<
  NonNullable<React.ComponentProps<typeof DialogContent>['onPointerDownOutside']>
>[0];

export interface ModalRenderContext {
  requestClose: () => void;
}

type ModalRenderable = React.ReactNode | ((context: ModalRenderContext) => React.ReactNode);

export interface ModalUnsavedChangesConfirmOptions {
  title?: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  type?: 'danger' | 'warning' | 'info';
}

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: ModalRenderable;
  maxWidth?: string;
  fullscreen?: boolean;
  footer?: ModalRenderable;
  scrollable?: boolean;
  contentClassName?: string;
  /** 追加到 DialogContent 的类名（如弹窗内页面自己滚动的 overflow-hidden）。 */
  dialogClassName?: string;
  onPointerDownOutside?: (
    event: DialogContentPointerDownOutsideEvent,
    requestClose: () => void,
  ) => void;
  onOverlayPointerDown?: React.PointerEventHandler<HTMLDivElement>;
  onCloseAutoFocus?: React.ComponentProps<typeof DialogContent>['onCloseAutoFocus'];
  closeLabel?: string;
  closeDisabled?: boolean;
  hasUnsavedChanges?: boolean;
  unsavedChangesConfirm?: ModalUnsavedChangesConfirmOptions;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  children,
  maxWidth = 'max-w-md',
  fullscreen = false,
  footer,
  scrollable = false,
  contentClassName,
  dialogClassName,
  onPointerDownOutside,
  onOverlayPointerDown,
  onCloseAutoFocus,
  closeLabel,
  closeDisabled = false,
  hasUnsavedChanges = false,
  unsavedChangesConfirm,
}) => {
  const { isScrolling, handleScroll } = useScrollbarFlash(isOpen);
  const dialog = useSafeOptionalDialog();
  const t = useT('app');
  const confirmingCloseRef = React.useRef(false);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  const isOpenRef = React.useRef(isOpen);
  const mountedRef = React.useRef(true);
  const sessionRef = React.useRef(0);

  const cancelPendingConfirm = React.useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    confirmingCloseRef.current = false;
  }, []);

  React.useEffect(() => {
    isOpenRef.current = isOpen;
    if (!isOpen) {
      sessionRef.current += 1;
      cancelPendingConfirm();
    }
  }, [cancelPendingConfirm, isOpen]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current += 1;
      cancelPendingConfirm();
    };
  }, [cancelPendingConfirm]);

  const requestClose = React.useCallback(() => {
    if (closeDisabled) {
      return;
    }

    if (!hasUnsavedChanges || !dialog) {
      onClose();
      return;
    }

    if (confirmingCloseRef.current) return;
    confirmingCloseRef.current = true;
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const requestSession = sessionRef.current;

    const confirmTitle = unsavedChangesConfirm?.title ?? t('modal.unsaved-changes-title');
    const confirmMessage = unsavedChangesConfirm?.message ?? t('modal.unsaved-changes-message');
    const confirmText = unsavedChangesConfirm?.confirmText ?? t('modal.discard-changes');
    const cancelText = unsavedChangesConfirm?.cancelText ?? t('modal.keep-editing');
    const type = unsavedChangesConfirm?.type ?? 'danger';

    void dialog
      .confirm(confirmTitle, confirmMessage, {
        confirmText,
        cancelText,
        type,
        signal: abortController.signal,
      })
      .then((confirmed) => {
        if (
          confirmed &&
          mountedRef.current &&
          isOpenRef.current &&
          sessionRef.current === requestSession
        ) {
          onClose();
        }
      })
      .finally(() => {
        if (abortControllerRef.current === abortController) {
          abortControllerRef.current = null;
        }
        if (sessionRef.current === requestSession) {
          confirmingCloseRef.current = false;
        }
      });
  }, [closeDisabled, dialog, hasUnsavedChanges, onClose, t, unsavedChangesConfirm]);

  const renderContext = React.useMemo<ModalRenderContext>(() => ({ requestClose }), [requestClose]);

  const resolvedChildren = typeof children === 'function' ? children(renderContext) : children;
  const resolvedFooter = typeof footer === 'function' ? footer(renderContext) : footer;

  const content = scrollable ? (
    <>
      <DialogHeader className="shrink-0 border-b border-subtle px-5 py-4 pr-12">
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div
        data-testid="modal-scroll-area"
        className={cn(
          'min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-on-scroll',
          isScrolling && 'scrolling',
          contentClassName,
        )}
        onScroll={handleScroll}
      >
        {resolvedChildren}
      </div>
      {resolvedFooter && (
        <div data-testid="modal-footer" className="shrink-0 border-t border-subtle px-5 py-3.5">
          {resolvedFooter}
        </div>
      )}
    </>
  ) : (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div className={cn('min-w-0', contentClassName)}>{resolvedChildren}</div>
    </>
  );

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        fullscreen={fullscreen}
        className={cn(
          scrollable && 'flex flex-col gap-0 overflow-hidden p-0',
          scrollable && !fullscreen && 'max-h-[85vh]',
          !fullscreen && maxWidth,
          dialogClassName,
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onPointerDownOutside={
          onPointerDownOutside ? (event) => onPointerDownOutside(event, requestClose) : undefined
        }
        onOverlayPointerDown={onOverlayPointerDown}
        onCloseAutoFocus={onCloseAutoFocus}
        showClose={!closeDisabled}
        closeLabel={closeLabel}
      >
        {content}
      </DialogContent>
    </Dialog>
  );
};
