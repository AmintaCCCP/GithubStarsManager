import * as React from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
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
  hasUnsavedChanges = false,
  unsavedChangesConfirm,
}) => {
  const { isScrolling, handleScroll } = useScrollbarFlash(isOpen);
  const dialog = useSafeOptionalDialog();
  const t = useT('app');
  const confirmingCloseRef = React.useRef(false);

  const requestClose = React.useCallback(() => {
    if (!hasUnsavedChanges || !dialog) {
      onClose();
      return;
    }

    if (confirmingCloseRef.current) return;
    confirmingCloseRef.current = true;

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
      })
      .then((confirmed) => {
        if (confirmed) {
          onClose();
        }
      })
      .finally(() => {
        confirmingCloseRef.current = false;
      });
  }, [dialog, hasUnsavedChanges, onClose, t, unsavedChangesConfirm]);

  const renderContext = React.useMemo<ModalRenderContext>(
    () => ({ requestClose }),
    [requestClose],
  );

  const resolvedChildren = typeof children === 'function' ? children(renderContext) : children;
  const resolvedFooter = typeof footer === 'function' ? footer(renderContext) : footer;

  const content = scrollable ? (
    <>
      <DialogHeader className="shrink-0 border-b border-subtle px-5 py-4 pr-12">
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div
        data-testid="modal-scroll-area"
        className={cn('min-h-0 flex-1 overflow-y-auto px-5 py-4 scrollbar-on-scroll', isScrolling && 'scrolling', contentClassName)}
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
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        fullscreen={fullscreen}
        className={cn(
          scrollable && 'flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0',
          !fullscreen && maxWidth,
          dialogClassName,
        )}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        onPointerDownOutside={
          onPointerDownOutside
            ? (event) => onPointerDownOutside(event, requestClose)
            : undefined
        }
        onOverlayPointerDown={onOverlayPointerDown}
        onCloseAutoFocus={onCloseAutoFocus}
        closeLabel={closeLabel}
      >
        {content}
      </DialogContent>
    </Dialog>
  );
};
