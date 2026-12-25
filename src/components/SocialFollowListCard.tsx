import React, { useEffect, useState } from 'react';
import { PlugZap, Plus, Trash2, Users } from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FormField } from './ui/form-field';
import { useDialog } from '../hooks/useDialog';
import { useFormValidation } from '../hooks/useFormValidation';

export interface SocialProbeState {
  probe: (target: string) => Promise<void>;
  isProbing: boolean;
  message: string | null;
  probeOk: boolean | null;
}

export interface SocialFollowListLabels {
  title: string;
  description: string;
  invalidAdd: string;
  duplicate: string;
  added: string;
  unfollowed: (item: string) => string;
  invalidProbe: string;
  emptyProbe: string;
  probeTitle: string;
  probing: string;
  testConnection: string;
  inputAriaLabel: string;
  addButton: string;
  emptyState: string;
  unfollowTitle: string;
  unfollowAriaLabel: (item: string) => string;
}

export interface SocialFollowListCardProps {
  items: string[];
  normalizeInput: (raw: string) => string | null;
  onAdd: (item: string) => void;
  onRemove: (item: string) => void;
  profileUrlPrefix: string;
  placeholder: string;
  probeState: SocialProbeState;
  labels: SocialFollowListLabels;
  onDirtyChange?: (dirty: boolean) => void;
}

export const SocialFollowListCard: React.FC<SocialFollowListCardProps> = ({
  items,
  normalizeInput,
  onAdd,
  onRemove,
  profileUrlPrefix,
  placeholder,
  probeState,
  labels,
  onDirtyChange,
}) => {
  const { toast, toastUndo } = useDialog();
  const { probe, isProbing, message, probeOk } = probeState;
  const [input, setInput] = useState('');
  const validation = useFormValidation<'handle'>();

  useEffect(() => {
    onDirtyChange?.(input.trim().length > 0);
  }, [input, onDirtyChange]);

  useEffect(
    () => () => {
      onDirtyChange?.(false);
    },
    [onDirtyChange],
  );

  const handleKeys = new Set(items.map((item) => item.toLowerCase()));

  const handleAdd = () => {
    const normalized = normalizeInput(input);
    if (!normalized) {
      validation.setFieldError('handle', labels.invalidAdd);
      return;
    }
    validation.clearError('handle');
    if (handleKeys.has(normalized.toLowerCase())) {
      toast(labels.duplicate, 'info');
      return;
    }
    onAdd(normalized);
    setInput('');
    toast(labels.added, 'success');
  };

  const handleRemove = (item: string) => {
    onRemove(item);
    toastUndo(labels.unfollowed(item), () => {
      onAdd(item);
    });
  };

  const handleProbe = () => {
    const normalizedInput = normalizeInput(input);
    if (input.trim() && !normalizedInput) {
      validation.setFieldError('handle', labels.invalidProbe);
      return;
    }
    const target = normalizedInput || items[0];
    if (!target) {
      validation.setFieldError('handle', labels.emptyProbe);
      return;
    }
    validation.clearError('handle');
    void probe(target);
  };

  return (
    <div className="rounded-lg bg-raised p-4 shadow-elev-1">
      <div className="mb-3 flex items-start gap-2.5">
        <Users className="mt-0.5 size-4 shrink-0 text-tertiary" />
        <div className="flex-1">
          <h4 className="text-label font-semibold text-foreground">{labels.title}</h4>
          <p className="mt-0.5 text-label-sm text-secondary">{labels.description}</p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={handleProbe}
          disabled={isProbing || (!input.trim() && items.length === 0)}
          className="shrink-0 gap-1.5"
          title={labels.probeTitle}
        >
          <PlugZap className={`size-3.5 ${isProbing ? 'animate-pulse' : ''}`} />
          {isProbing ? labels.probing : labels.testConnection}
        </Button>
      </div>
      {message && (
        <p
          className={`mb-3 rounded-md px-3 py-2 text-label-sm break-all ${
            probeOk ? 'bg-success-tint text-status-green' : 'bg-destructive-tint text-destructive'
          }`}
          role="status"
        >
          {message}
        </p>
      )}

      <FormField error={validation.errors.handle}>
        {(fieldProps) => (
          <div className="flex items-center gap-2">
            <Input
              {...fieldProps}
              ref={validation.registerField('handle')}
              type="text"
              aria-label={labels.inputAriaLabel}
              value={input}
              onChange={(event) => {
                validation.clearError('handle');
                setInput(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) handleAdd();
              }}
              placeholder={placeholder}
              className="min-w-0 flex-1"
            />
            <Button
              type="button"
              variant="primary"
              size="lg"
              onClick={handleAdd}
              className="gap-1.5"
            >
              <Plus className="size-4" />
              {labels.addButton}
            </Button>
          </div>
        )}
      </FormField>

      <div className="mt-3">
        {items.length === 0 ? (
          <p className="rounded-md border border-subtle bg-sunken px-3 py-2.5 text-label-sm text-tertiary">
            {labels.emptyState}
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border border-subtle bg-sunken divide-y divide-subtle">
            {items.map((item) => {
              const profileUrl = `${profileUrlPrefix}${item}`;
              return (
                <div
                  key={item.toLowerCase()}
                  className="flex items-center justify-between gap-3 px-3 py-2 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:duration-instant"
                >
                  <div className="min-w-0">
                    <div className="truncate text-label font-medium text-foreground">@{item}</div>
                    <a
                      href={profileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => event.stopPropagation()}
                      className="truncate text-label-sm text-tertiary font-mono hover:text-foreground transition-colors"
                    >
                      {profileUrl}
                    </a>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => handleRemove(item)}
                    className="text-tertiary hover:bg-destructive-tint hover:text-destructive"
                    title={labels.unfollowTitle}
                    aria-label={labels.unfollowAriaLabel(item)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
