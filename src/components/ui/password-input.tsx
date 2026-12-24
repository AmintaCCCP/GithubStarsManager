import * as React from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useT } from '../../i18n/useT';
import { cn } from '../../lib/utils';
import { Input } from './input';

export interface PasswordInputProps extends Omit<React.ComponentProps<'input'>, 'type'> {
  visible?: boolean;
  defaultVisible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
  leadingIcon?: React.ReactNode;
  showLabel?: string;
  hideLabel?: string;
  containerClassName?: string;
}

const PasswordInput = ({
  className,
  containerClassName,
  leadingIcon,
  visible,
  defaultVisible = false,
  onVisibleChange,
  showLabel,
  hideLabel,
  disabled,
  ref,
  ...props
}: PasswordInputProps) => {
  const t = useT('app');
  const [uncontrolledVisible, setUncontrolledVisible] = React.useState(defaultVisible);
  const isControlled = visible !== undefined;
  const isVisible = isControlled ? visible : uncontrolledVisible;

  const toggleVisibility = () => {
    const next = !isVisible;
    if (!isControlled) {
      setUncontrolledVisible(next);
    }
    onVisibleChange?.(next);
  };

  const resolvedShowLabel = showLabel ?? t('passwordInput.show');
  const resolvedHideLabel = hideLabel ?? t('passwordInput.hide');

  return (
    <div className={cn('relative', containerClassName)}>
      {leadingIcon && (
        <span
          className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 items-center justify-center text-tertiary"
          aria-hidden="true"
        >
          {leadingIcon}
        </span>
      )}
      <Input
        ref={ref}
        type={isVisible ? 'text' : 'password'}
        disabled={disabled}
        className={cn(leadingIcon && 'pl-8', 'pr-9', className)}
        {...props}
      />
      <button
        type="button"
        onClick={toggleVisibility}
        disabled={disabled}
        aria-pressed={isVisible}
        aria-label={isVisible ? resolvedHideLabel : resolvedShowLabel}
        className="absolute right-1.5 top-1/2 inline-flex size-control-sm -translate-y-1/2 items-center justify-center rounded-sm text-tertiary transition-colors hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
      >
        {isVisible ? (
          <EyeOff className="size-4" aria-hidden="true" />
        ) : (
          <Eye className="size-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
};
PasswordInput.displayName = 'PasswordInput';

export { PasswordInput };
