import * as React from 'react';
import { TriangleAlert } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from './alert-dialog';

export interface ConfirmDialogSecondaryAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}

export interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: React.ReactNode;
  confirmText?: string;
  confirmContent?: React.ReactNode;
  cancelText?: string;
  extraActionText?: string;
  onConfirm: () => void;
  onCancel: () => void;
  onExtraAction?: () => void;
  type?: 'danger' | 'warning' | 'info';
  secondaryAction?: ConfirmDialogSecondaryAction;
  children?: React.ReactNode;
  confirmDisabled?: boolean;
  cancelDisabled?: boolean;
  preventAutoCloseOnConfirm?: boolean;
  contentClassName?: string;
}

const DIALOG_SEVERITY_STYLES: Record<
  'danger' | 'warning' | 'info',
  { badgeClassName: string; iconClassName: string; actionClassName?: string }
> = {
  danger: {
    badgeClassName: 'bg-destructive-tint',
    iconClassName: 'text-destructive',
    actionClassName: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
  },
  warning: {
    badgeClassName: 'bg-warning-tint',
    iconClassName: 'text-warning',
  },
  info: {
    badgeClassName: 'bg-accent-tint',
    iconClassName: 'text-primary',
  },
};

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  title,
  message,
  confirmText = 'Confirm',
  confirmContent,
  cancelText = 'Cancel',
  extraActionText,
  onConfirm,
  onCancel,
  onExtraAction,
  type = 'warning',
  secondaryAction,
  children,
  confirmDisabled = false,
  cancelDisabled = false,
  preventAutoCloseOnConfirm = false,
  contentClassName,
}) => {
  const severity = DIALOG_SEVERITY_STYLES[type];
  const isDanger = type === 'danger';
  const confirmingRef = React.useRef(false);

  const handleOpenChange = (open: boolean) => {
    if (open) return;
    if (confirmingRef.current) {
      confirmingRef.current = false;
      return;
    }
    if (cancelDisabled) return;
    onCancel();
  };

  const handleConfirm = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (preventAutoCloseOnConfirm) {
      event.preventDefault();
      onConfirm();
      return;
    }
    confirmingRef.current = true;
    onConfirm();
  };

  const handleExtraAction = () => {
    confirmingRef.current = true;
    onExtraAction?.();
  };

  const handleSecondaryAction = () => {
    if (!secondaryAction) return;
    confirmingRef.current = true;
    secondaryAction.onClick();
  };

  return (
    <AlertDialog open={isOpen} onOpenChange={handleOpenChange}>
      <AlertDialogContent className={contentClassName} data-confirm-type={type}>
        <AlertDialogHeader>
          <div className="flex items-start gap-3.5">
            <div
              className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${severity.badgeClassName}`}
            >
              <TriangleAlert className={`size-4 ${severity.iconClassName}`} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription className="max-h-[50vh] overflow-auto whitespace-pre-wrap wrap-break-word">
                {message}
              </AlertDialogDescription>
            </div>
          </div>
        </AlertDialogHeader>
        {children}
        <AlertDialogFooter className={extraActionText ? 'sm:justify-between' : undefined}>
          <AlertDialogCancel disabled={cancelDisabled}>{cancelText}</AlertDialogCancel>
          {extraActionText ? (
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <AlertDialogAction
                onClick={handleConfirm}
                disabled={confirmDisabled}
                className={
                  isDanger
                    ? 'border border-destructive/40 bg-transparent text-destructive hover:bg-destructive-tint hover:text-destructive'
                    : undefined
                }
              >
                {confirmText}
              </AlertDialogAction>
              <AlertDialogAction onClick={handleExtraAction}>{extraActionText}</AlertDialogAction>
            </div>
          ) : (
            <>
              {secondaryAction && (
                <AlertDialogAction
                  onClick={handleSecondaryAction}
                  disabled={secondaryAction.disabled}
                  className={
                    secondaryAction.className ??
                    'bg-raised text-foreground shadow-elev-1 hover:bg-fill-hover'
                  }
                >
                  {secondaryAction.label}
                </AlertDialogAction>
              )}
              <AlertDialogAction
                onClick={handleConfirm}
                disabled={confirmDisabled}
                className={severity.actionClassName}
              >
                {confirmContent ?? confirmText}
              </AlertDialogAction>
            </>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
