import * as React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import * as dialogHook from '../hooks/useDialog';
import { useScrollbarFlash } from '../hooks/useScrollbarFlash';
import { useT } from '../i18n/useT';
import { cn } from '../lib/utils';

const useNullDialog = () => null;

function useSafeOptionalDialog() {
  const useDialogContext = Object.hasOwn(dialogHook, 'useOptionalDialog')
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
  title: React.ReactNode;
  description?: React.ReactNode;
  children: ModalRenderable;
  maxWidth?: string;
  fullscreen?: boolean;
  footer?: ModalRenderable;
  scrollable?: boolean;
  contentClassName?: string;
  headerClassName?: string;
  footerClassName?: string;
  /** 追加到 DialogContent 的类名（如弹窗内页面自己滚动的 overflow-hidden）。 */
  dialogClassName?: string;
  dialogTestId?: string;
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
  description,
  children,
  maxWidth = 'max-w-md',
  fullscreen = false,
  footer,
  scrollable = false,
  contentClassName,
  headerClassName,
  footerClassName,
  dialogClassName,
  dialogTestId,
  onPointerDownOutside,
  onOverlayPointerDown,
  onCloseAutoFocus,
  closeLabel,
  closeDisabled = false,
  hasUnsavedChanges = false,
  unsavedChangesConfirm,
}) => {
  const { isScrolling, handleScroll } = useScrollbarFlash(isOpen);
  const scrollAreaRef = React.useRef<HTMLDivElement | null>(null);
  const [hasBottomOverflow, setHasBottomOverflow] = React.useState(false);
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

  const updateBottomOverflow = React.useCallback(() => {
    const el = scrollAreaRef.current;
    if (!el) {
      setHasBottomOverflow(false);
      return;
    }
    setHasBottomOverflow(el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  }, []);

  const handleScrollAreaScroll = React.useCallback(() => {
    handleScroll();
    updateBottomOverflow();
  }, [handleScroll, updateBottomOverflow]);

  React.useEffect(() => {
    if (!isOpen || !scrollable) {
      setHasBottomOverflow(false);
      return;
    }

    let rafId = 0;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;

    const attachObservers = () => {
      const el = scrollAreaRef.current;
      if (!el) return;
      updateBottomOverflow();

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          updateBottomOverflow();
        });
        resizeObserver.observe(el);
        Array.from(el.children).forEach((child) => resizeObserver?.observe(child));
      }

      if (typeof MutationObserver !== 'undefined') {
        mutationObserver = new MutationObserver(() => {
          updateBottomOverflow();
        });
        mutationObserver.observe(el, { childList: true, subtree: true });
      }
    };

    attachObservers();
    rafId = window.requestAnimationFrame(() => {
      if (!resizeObserver && !mutationObserver) {
        attachObservers();
      } else {
        updateBottomOverflow();
      }
    });
    window.addEventListener('resize', updateBottomOverflow);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateBottomOverflow);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, [isOpen, scrollable, updateBottomOverflow]);

  const content = scrollable ? (
    <>
      <DialogHeader
        className={cn('shrink-0 border-b border-subtle px-5 py-4 pr-12', headerClassName)}
      >
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollAreaRef}
          data-testid="modal-scroll-area"
          className={cn(
            'min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-on-scroll',
            isScrolling && 'scrolling',
            contentClassName,
          )}
          onScroll={handleScrollAreaScroll}
        >
          {resolvedChildren}
        </div>
        {hasBottomOverflow && (
          <div
            aria-hidden="true"
            data-testid="modal-scroll-overflow-indicator"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-linear-to-t from-floating via-floating/85 to-transparent shadow-[inset_0_-10px_10px_-10px_rgba(15,23,42,0.18)] dark:shadow-[inset_0_-10px_12px_-10px_rgba(0,0,0,0.45)]"
          />
        )}
      </div>
      {resolvedFooter && (
        <div
          data-testid="modal-footer"
          className={cn('shrink-0 border-t border-subtle px-5 py-3.5', footerClassName)}
        >
          {resolvedFooter}
        </div>
      )}
    </>
  ) : (
    <>
      <DialogHeader className={headerClassName}>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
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
        {...(description ? {} : { 'aria-describedby': undefined })}
        data-testid={dialogTestId}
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
