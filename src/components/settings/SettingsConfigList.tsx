import React, { useCallback, useEffect, useRef } from 'react';
import { PenLine, Plug, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { Button } from '../ui/button';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { cn } from '../../lib/utils';
import { SettingsCard, SettingsDivider, SettingsSection } from './SettingsPrimitives';

export interface SettingsConfigListLabels {
  add: string;
  cancel: string;
  test: string;
  edit: string;
  delete: string;
}

export interface SettingsConfigListEmptyState {
  icon: React.ReactNode;
  title: string;
  description: string;
}

export interface SettingsConfigListProps<T extends { id: string }> {
  title: string;
  titleId?: string;
  items: T[];
  activeId: string | null;
  onSelect: (id: string) => void;
  radioIdPrefix: string;
  getItemAriaLabel: (item: T) => string;
  renderItemContent: (item: T) => React.ReactNode;
  testingId: string | null;
  showCancel: boolean;
  labels: SettingsConfigListLabels;
  emptyState: SettingsConfigListEmptyState;
  onAdd: (opener: HTMLElement) => void;
  onCancel: () => void;
  onTest: (item: T) => void;
  onEdit: (item: T, opener: HTMLElement) => void;
  onDelete: (item: T) => void | Promise<void>;
}

/**
 * 弹窗没有 DialogTrigger，Radix 会把焦点丢到 body；关闭时还给打开它的按钮。
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useModalOpenerFocus(isOpen: boolean, onReset?: () => void) {
  const openerRef = useRef<HTMLElement | null>(null);
  const isOpenRef = useRef(isOpen);
  const resetOnCloseAutoFocusRef = useRef(false);
  const onResetRef = useRef(onReset);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  useEffect(() => {
    onResetRef.current = onReset;
  }, [onReset]);

  const recordOpener = useCallback((opener: HTMLElement | null) => {
    openerRef.current = opener;
    resetOnCloseAutoFocusRef.current = false;
    isOpenRef.current = true;
  }, []);

  const markClosing = useCallback((shouldResetOnAutoFocus: boolean) => {
    resetOnCloseAutoFocusRef.current = shouldResetOnAutoFocus;
    isOpenRef.current = false;
  }, []);

  const handleCloseAutoFocus = useCallback((event: Event) => {
    if (isOpenRef.current) {
      return;
    }

    // 打开按钮已不在文档中时保留 Radix 默认行为，再清空表单。
    const opener = openerRef.current;
    openerRef.current = null;
    const shouldReset = resetOnCloseAutoFocusRef.current;
    resetOnCloseAutoFocusRef.current = false;

    if (opener?.isConnected) {
      event.preventDefault();
      opener.focus();
    }
    if (shouldReset) {
      onResetRef.current?.();
    }
  }, []);

  return {
    recordOpener,
    markClosing,
    handleCloseAutoFocus,
  };
}

export function SettingsConfigList<T extends { id: string }>({
  title,
  titleId,
  items,
  activeId,
  onSelect,
  radioIdPrefix,
  getItemAriaLabel,
  renderItemContent,
  testingId,
  showCancel,
  labels,
  emptyState,
  onAdd,
  onCancel,
  onTest,
  onEdit,
  onDelete,
}: SettingsConfigListProps<T>) {
  return (
    <SettingsSection
      title={title}
      titleId={titleId}
      actions={
        <div className="flex items-center gap-2">
          {showCancel && (
            <Button type="button" variant="outline" size="sm" onClick={onCancel}>
              <X className="size-3.5" />
              <span>{labels.cancel}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={(event) => onAdd(event.currentTarget)}
          >
            <Plus className="size-3.5" />
            <span>{labels.add}</span>
          </Button>
        </div>
      }
    >
      {items.length === 0 ? (
        <SettingsCard className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
          {emptyState.icon}
          <p className="text-label font-medium text-foreground">{emptyState.title}</p>
          <p className="max-w-sm text-label-sm text-secondary">{emptyState.description}</p>
        </SettingsCard>
      ) : (
        <SettingsCard>
          <RadioGroup
            aria-labelledby={titleId}
            aria-label={titleId ? undefined : title}
            value={activeId || ''}
            onValueChange={onSelect}
            className="gap-0"
          >
            {items.map((item, index) => {
              const isSelected = item.id === activeId;
              return (
                <React.Fragment key={item.id}>
                  {index > 0 && <SettingsDivider />}
                  <div
                    className={cn(
                      'flex min-h-14 items-center justify-between gap-4 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant',
                      isSelected && 'bg-fill-selected/50',
                    )}
                  >
                    <label
                      htmlFor={`${radioIdPrefix}-${item.id}`}
                      className="flex min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 px-3.5 py-2.5"
                    >
                      <RadioGroupItem
                        value={item.id}
                        id={`${radioIdPrefix}-${item.id}`}
                        aria-label={getItemAriaLabel(item)}
                      />
                      <div className="min-w-0 flex-1">{renderItemContent(item)}</div>
                    </label>

                    <div className="flex shrink-0 items-center gap-1 py-2.5 pr-3.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => onTest(item)}
                        disabled={testingId === item.id}
                        aria-label={labels.test}
                        title={labels.test}
                      >
                        {testingId === item.id ? (
                          <RefreshCw className="size-4 animate-spin text-secondary" />
                        ) : (
                          <Plug className="size-4 text-secondary" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={(event) => onEdit(item, event.currentTarget)}
                        aria-label={labels.edit}
                        title={labels.edit}
                      >
                        <PenLine className="size-4 text-secondary" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => void onDelete(item)}
                        aria-label={labels.delete}
                        title={labels.delete}
                        className="text-destructive hover:bg-destructive-tint hover:text-destructive"
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
          </RadioGroup>
        </SettingsCard>
      )}
    </SettingsSection>
  );
}
