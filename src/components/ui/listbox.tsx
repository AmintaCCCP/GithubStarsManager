import * as React from 'react';
import { cn } from '../../lib/utils';

export type ListboxMode = 'roving' | 'activedescendant';

type AccessibleNameProps =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-label'?: string; 'aria-labelledby': string };

interface ListboxContextValue {
  mode: ListboxMode;
  activeIndex: number;
  activeOptionId?: string;
  setActiveIndex: (index: number) => void;
  focusOptionAtIndex: (index: number) => void;
  optionCount: number;
  loop: boolean;
}

const ListboxContext = React.createContext<ListboxContextValue | null>(null);

export type ListboxProps = Omit<React.ComponentProps<'div'>, 'role'> &
  AccessibleNameProps & {
    mode?: ListboxMode;
    multiselectable?: boolean;
    /** Active option DOM id when using `mode="activedescendant"` (combobox mode). */
    activeOptionId?: string;
    /** Whether to wrap ArrowUp/ArrowDown navigation around the ends of the list. */
    loop?: boolean;
    /**
     * When true, renders `emptyState` outside `role="listbox"` so assistive
     * technologies never encounter non-option content inside a listbox.
     */
    isEmpty?: boolean;
    emptyState?: React.ReactNode;
    /** Optional explicit option count override when options are nested inside wrappers. */
    optionCount?: number;
  };

export const Listbox = ({
  mode = 'roving',
  multiselectable = false,
  activeOptionId,
  loop = false,
  isEmpty = false,
  emptyState,
  optionCount: optionCountProp,
  className,
  children,
  ref,
  ...props
}: ListboxProps) => {
  const internalRef = React.useRef<HTMLDivElement | null>(null);
  const [rawActiveIndex, setRawActiveIndex] = React.useState(0);

  const optionCount = optionCountProp ?? React.Children.count(children);
  const activeIndex = optionCount > 0 ? Math.min(Math.max(rawActiveIndex, 0), optionCount - 1) : -1;

  const setMergedRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      internalRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const focusOptionAtIndex = React.useCallback((index: number) => {
    const container = internalRef.current;
    if (!container) return;
    const options = Array.from(
      container.querySelectorAll<HTMLElement>('[role="option"]:not([aria-disabled="true"])'),
    );
    const target = options[index];
    if (target) {
      setRawActiveIndex(index);
      target.focus();
      if (typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'nearest' });
      }
    }
  }, []);

  const contextValue = React.useMemo<ListboxContextValue>(
    () => ({
      mode,
      activeIndex,
      activeOptionId,
      setActiveIndex: setRawActiveIndex,
      focusOptionAtIndex,
      optionCount,
      loop,
    }),
    [mode, activeIndex, activeOptionId, focusOptionAtIndex, optionCount, loop],
  );

  if (isEmpty) {
    // Strip ARIA listbox-specific naming props when not rendering role="listbox"
    const {
      'aria-label': _ariaLabel,
      'aria-labelledby': _ariaLabelledBy,
      ...containerProps
    } = props;
    void _ariaLabel;
    void _ariaLabelledBy;
    return (
      <div ref={setMergedRef} className={className} {...containerProps}>
        {emptyState}
      </div>
    );
  }

  return (
    <ListboxContext value={contextValue}>
      <div
        ref={setMergedRef}
        role="listbox"
        aria-multiselectable={multiselectable ? 'true' : undefined}
        className={className}
        {...props}
      >
        {children}
      </div>
    </ListboxContext>
  );
};
Listbox.displayName = 'Listbox';

export interface ListboxOptionProps extends Omit<
  React.ComponentProps<'button'>,
  'role' | 'onSelect' | 'type'
> {
  /** Zero-based index of this option (required for roving-tabindex focus management). */
  index?: number;
  selected: boolean;
  onSelect?: () => void;
}

export const ListboxOption = ({
  index,
  selected,
  disabled = false,
  id,
  onSelect,
  onClick,
  onFocus,
  onKeyDown,
  className,
  children,
  ref,
  ...props
}: ListboxOptionProps) => {
  const context = React.useContext(ListboxContext);
  const mode = context?.mode ?? 'roving';

  const isRovingActive = mode === 'roving' && index !== undefined && context?.activeIndex === index;
  const isActivedescendantActive =
    mode === 'activedescendant' && id !== undefined && context?.activeOptionId === id;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;

    if (mode === 'roving' && context && index !== undefined) {
      const count = context.optionCount;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (count > 0) {
          const next = index + 1 < count ? index + 1 : context.loop ? 0 : count - 1;
          context.focusOptionAtIndex(next);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (count > 0) {
          const prev = index - 1 >= 0 ? index - 1 : context.loop ? count - 1 : 0;
          context.focusOptionAtIndex(prev);
        }
        return;
      }
      if (event.key === 'Home') {
        event.preventDefault();
        if (count > 0) {
          context.focusOptionAtIndex(0);
        }
        return;
      }
      if (event.key === 'End') {
        event.preventDefault();
        if (count > 0) {
          context.focusOptionAtIndex(count - 1);
        }
        return;
      }
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        onSelect?.();
      }
    }
  };

  return (
    <button
      ref={ref}
      type="button"
      role="option"
      id={id}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-selected={selected}
      data-active={isActivedescendantActive ? 'true' : undefined}
      tabIndex={mode === 'roving' ? (isRovingActive ? 0 : -1) : -1}
      onFocus={(event) => {
        if (mode === 'roving' && index !== undefined) {
          context?.setActiveIndex(index);
        }
        onFocus?.(event);
      }}
      onClick={(event) => {
        if (mode === 'roving' && index !== undefined) {
          context?.setActiveIndex(index);
        }
        onSelect?.();
        onClick?.(event);
      }}
      onKeyDown={handleKeyDown}
      className={cn(
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/50',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
};
ListboxOption.displayName = 'ListboxOption';

export interface UseComboboxListboxOptions<T> {
  /** Whether the combobox query is active (e.g. non-empty query). */
  isOpen: boolean;
  /** Filtered option items currently shown in the popup. */
  items: readonly T[];
  /** Stable DOM id for each option item (used by `aria-activedescendant`). */
  getItemId: (item: T, index: number) => string;
  /** Called when the user presses Enter on the active option or clicks an option. */
  onSelect: (item: T) => void;
  /** Called when the user presses Escape while the combobox query is active. */
  onEscape?: () => void;
  /** Optional explicit listbox DOM id (auto-generated via `useId` if omitted). */
  listboxId?: string;
  /** Reset key (e.g. search query) to return active highlight to the first option. */
  resetKey?: string;
  /** Whether ArrowDown/ArrowUp wrap around the option list (default `true`). */
  loop?: boolean;
}

export interface ComboboxInputAriaProps {
  role: 'combobox';
  'aria-autocomplete': 'list';
  'aria-expanded': boolean;
  'aria-controls'?: string;
  'aria-activedescendant'?: string;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}

export interface ComboboxListboxRenderProps<T> {
  listboxId: string;
  activeIndex: number;
  activeOptionId?: string;
  setActiveIndex: (index: number) => void;
  getInputProps: () => ComboboxInputAriaProps;
  getListboxProps: () => {
    id: string;
    mode: 'activedescendant';
    activeOptionId: string | undefined;
    isEmpty: boolean;
  };
  getOptionProps: (
    item: T,
    index: number,
  ) => {
    id: string;
    index: number;
    selected: boolean;
    onMouseEnter: () => void;
    onSelect: () => void;
  };
}

export interface ComboboxListboxProps<T> extends UseComboboxListboxOptions<T> {
  children: (props: ComboboxListboxRenderProps<T>) => React.ReactNode;
}

export function ComboboxListbox<T>({
  isOpen,
  items,
  getItemId,
  onSelect,
  onEscape,
  listboxId: listboxIdProp,
  resetKey,
  loop = true,
  children,
}: ComboboxListboxProps<T>) {
  const generatedId = React.useId();
  const listboxId = listboxIdProp ?? generatedId;

  const [state, setState] = React.useState<{ resetKey: string | undefined; index: number }>({
    resetKey,
    index: 0,
  });

  const rawIndex = state.resetKey === resetKey ? state.index : 0;
  const hasItems = isOpen && items.length > 0;
  const activeIndex = hasItems ? Math.min(Math.max(rawIndex, 0), items.length - 1) : -1;
  const activeOptionId =
    activeIndex >= 0 && items[activeIndex] !== undefined
      ? getItemId(items[activeIndex], activeIndex)
      : undefined;

  const setActiveIndex = React.useCallback(
    (nextIndex: number) => {
      setState({ resetKey, index: nextIndex });
    },
    [resetKey],
  );

  React.useEffect(() => {
    if (!activeOptionId || typeof document === 'undefined') return;
    const activeEl = document.getElementById(activeOptionId);
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeOptionId]);

  const handleInputKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing) return;

      if (event.key === 'ArrowDown') {
        if (!hasItems) return;
        event.preventDefault();
        const next = activeIndex + 1 < items.length ? activeIndex + 1 : loop ? 0 : items.length - 1;
        setActiveIndex(next);
        return;
      }

      if (event.key === 'ArrowUp') {
        if (!hasItems) return;
        event.preventDefault();
        const prev = activeIndex - 1 >= 0 ? activeIndex - 1 : loop ? items.length - 1 : 0;
        setActiveIndex(prev);
        return;
      }

      if (event.key === 'Enter') {
        if (!hasItems || activeIndex < 0) return;
        event.preventDefault();
        const selectedItem = items[activeIndex];
        if (selectedItem !== undefined) {
          onSelect(selectedItem);
        }
        return;
      }

      if (event.key === 'Escape' && isOpen) {
        event.preventDefault();
        onEscape?.();
      }
    },
    [hasItems, activeIndex, items, loop, setActiveIndex, onSelect, isOpen, onEscape],
  );

  const getInputProps = (): ComboboxInputAriaProps => ({
    role: 'combobox',
    'aria-autocomplete': 'list',
    'aria-expanded': hasItems,
    'aria-controls': hasItems ? listboxId : undefined,
    'aria-activedescendant': activeOptionId,
    onKeyDown: handleInputKeyDown,
  });

  const getListboxProps = () => ({
    id: listboxId,
    mode: 'activedescendant' as const,
    activeOptionId,
    isEmpty: items.length === 0,
  });

  const getOptionProps = (item: T, index: number) => {
    const id = getItemId(item, index);
    const isActive = index === activeIndex;
    return {
      id,
      index,
      selected: isActive,
      onMouseEnter: () => setActiveIndex(index),
      onSelect: () => onSelect(item),
    };
  };

  return (
    <>
      {children({
        listboxId,
        activeIndex,
        activeOptionId,
        setActiveIndex,
        getInputProps,
        getListboxProps,
        getOptionProps,
      })}
    </>
  );
}
ComboboxListbox.displayName = 'ComboboxListbox';
