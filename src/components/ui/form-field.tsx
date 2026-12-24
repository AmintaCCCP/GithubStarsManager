import React, { useId } from 'react';
import { cn } from '../../lib/utils';

export interface FieldErrorProps {
  id?: string;
  message?: React.ReactNode;
  className?: string;
}

export const FieldError: React.FC<FieldErrorProps> = ({ id, message, className }) => {
  if (!message) return null;
  return (
    <p id={id} role="alert" className={cn('text-label-sm text-destructive', className)}>
      {message}
    </p>
  );
};

export interface FormFieldControlProps {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
}

export interface FormFieldProps {
  id?: string;
  label?: React.ReactNode;
  labelId?: string;
  labelClassName?: string;
  required?: boolean;
  hint?: React.ReactNode;
  hintClassName?: string;
  error?: string | null;
  errorClassName?: string;
  className?: string;
  children: React.ReactNode | ((controlProps: FormFieldControlProps) => React.ReactNode);
}

export const FormField: React.FC<FormFieldProps> = ({
  id,
  label,
  labelId,
  labelClassName,
  required = false,
  hint,
  hintClassName,
  error,
  errorClassName,
  className,
  children,
}) => {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;
  const hasError = Boolean(error);

  const describedBy =
    [hasError ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined;

  const controlProps: FormFieldControlProps = {
    id: fieldId,
    'aria-invalid': hasError ? true : undefined,
    'aria-describedby': describedBy,
  };

  return (
    <div className={cn('space-y-1.5', className)}>
      {label &&
        (labelId ? (
          <label
            id={labelId}
            className={cn('block text-label font-medium text-foreground', labelClassName)}
          >
            {label}
            {required && (
              <span className="ml-0.5 text-destructive" aria-hidden="true">
                *
              </span>
            )}
          </label>
        ) : (
          <label
            htmlFor={fieldId}
            className={cn('block text-label font-medium text-foreground', labelClassName)}
          >
            {label}
            {required && (
              <span className="ml-0.5 text-destructive" aria-hidden="true">
                *
              </span>
            )}
          </label>
        ))}

      {typeof children === 'function' ? children(controlProps) : children}

      <FieldError id={errorId} message={error} className={errorClassName} />

      {hint && (
        <p id={hintId} className={cn('text-label-sm text-secondary', hintClassName)}>
          {hint}
        </p>
      )}
    </div>
  );
};
