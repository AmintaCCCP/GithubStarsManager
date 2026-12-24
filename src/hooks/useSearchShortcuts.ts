import { useEffect, useRef, type RefObject } from 'react';
import { useKeepAliveViewActive } from './useKeepAliveViewActive';

export interface UseSearchShortcutsProps {
  onFocusSearch: () => void;
  onClearSearch: () => void;
  onToggleFilters?: () => void;
  inputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  enabled?: boolean;
}

const OPEN_DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"]';

const hasBlockingDialog = (
  inputRef?: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
): boolean => {
  if (typeof document === 'undefined') return false;
  const dialogs = Array.from(document.querySelectorAll(OPEN_DIALOG_SELECTOR));
  if (dialogs.length === 0) return false;
  const targetInput = inputRef?.current;
  if (!targetInput) return true;
  return dialogs.some((dialog) => !dialog.contains(targetInput));
};

const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable ||
    target.contentEditable === 'true' ||
    Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'))
  );
};

/**
 * 搜索快捷键Hook
 * 提供键盘快捷键支持，提升搜索体验
 */
export const useSearchShortcuts = ({
  onFocusSearch,
  onClearSearch,
  onToggleFilters,
  inputRef,
  enabled = true,
}: UseSearchShortcutsProps) => {
  const isViewActive = useKeepAliveViewActive();
  const isListening = useRef(true);

  useEffect(() => {
    if (!enabled || !isViewActive) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isListening.current || event.defaultPrevented || event.isComposing) return;

      const normalizedKey = event.key.toLowerCase();
      const dialogOpen = hasBlockingDialog(inputRef);

      // Escape: 仅在目标搜索输入框中时触发清除或失焦
      if (event.key === 'Escape') {
        if (inputRef) {
          const targetInput = inputRef.current;
          if (!targetInput) return;

          const isTargetInput =
            event.target === targetInput ||
            (event.target === document && document.activeElement === targetInput) ||
            (event.target instanceof Node && targetInput.contains(event.target));

          if (dialogOpen || !isTargetInput) return;

          if (targetInput.value.length === 0) {
            targetInput.blur();
            return;
          }

          event.preventDefault();
          onClearSearch();
          return;
        }

        if (dialogOpen) return;
        if (isEditableTarget(event.target)) {
          const inputEl = event.target as HTMLInputElement | HTMLTextAreaElement;
          if ('value' in inputEl && inputEl.value.length === 0) {
            inputEl.blur();
            return;
          }
          event.preventDefault();
          onClearSearch();
        }
        return;
      }

      if (dialogOpen) return;

      // Ctrl/Cmd + K: 聚焦搜索框
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        normalizedKey === 'k'
      ) {
        event.preventDefault();
        onFocusSearch();
        return;
      }

      // Ctrl/Cmd + Shift + F: 切换过滤器
      if (
        onToggleFilters &&
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        normalizedKey === 'f'
      ) {
        event.preventDefault();
        onToggleFilters();
        return;
      }

      // / 键: 快速聚焦搜索框（仅在非输入状态下）
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isEditableTarget(event.target)
      ) {
        event.preventDefault();
        onFocusSearch();
        return;
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onFocusSearch, onClearSearch, onToggleFilters, inputRef, enabled, isViewActive]);

  // 提供暂停/恢复监听的方法
  const pauseListening = () => {
    isListening.current = false;
  };

  const resumeListening = () => {
    isListening.current = true;
  };

  return {
    pauseListening,
    resumeListening,
  };
};
