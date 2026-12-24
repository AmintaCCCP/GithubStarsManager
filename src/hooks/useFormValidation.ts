import { useCallback, useMemo, useRef, useState } from 'react';

export type FieldErrors<TField extends string> = Partial<Record<TField, string>>;

export interface SetFieldErrorOptions {
  focus?: boolean;
}

export interface SetFieldErrorsOptions<TField extends string> {
  focusFirst?: boolean;
  fieldOrder?: readonly TField[];
}

export interface FormValidationResult<TField extends string> {
  errors: FieldErrors<TField>;
  hasErrors: boolean;
  registerField: (field: TField) => (element: HTMLElement | null) => void;
  setFieldError: (field: TField, message: string, options?: SetFieldErrorOptions) => void;
  setFieldErrors: (
    nextErrors: FieldErrors<TField>,
    options?: SetFieldErrorsOptions<TField>,
  ) => void;
  clearError: (field: TField) => void;
  clearAllErrors: () => void;
  focusField: (field: TField) => void;
  focusFirstError: (targetErrors?: FieldErrors<TField>, fieldOrder?: readonly TField[]) => void;
}

export function useFormValidation<TField extends string = string>(): FormValidationResult<TField> {
  const [errors, setErrors] = useState<FieldErrors<TField>>({});
  const fieldRefs = useRef(new Map<TField, HTMLElement>());
  const refCallbacks = useRef(new Map<TField, (element: HTMLElement | null) => void>());

  const registerField = useCallback((field: TField) => {
    let callback = refCallbacks.current.get(field);
    if (!callback) {
      callback = (element: HTMLElement | null) => {
        if (element) {
          fieldRefs.current.set(field, element);
        } else {
          fieldRefs.current.delete(field);
        }
      };
      refCallbacks.current.set(field, callback);
    }
    return callback;
  }, []);

  const focusField = useCallback((field: TField) => {
    const element = fieldRefs.current.get(field);
    if (element && typeof element.focus === 'function') {
      element.focus();
    }
  }, []);

  const focusFirstError = useCallback(
    (targetErrors: FieldErrors<TField> = errors, fieldOrder?: readonly TField[]) => {
      const orderedKeys: TField[] = fieldOrder
        ? [
            ...fieldOrder,
            ...(Object.keys(targetErrors) as TField[]).filter((key) => !fieldOrder.includes(key)),
          ]
        : (Object.keys(targetErrors) as TField[]);

      for (const key of orderedKeys) {
        if (targetErrors[key]) {
          focusField(key);
          return;
        }
      }
    },
    [errors, focusField],
  );

  const setFieldError = useCallback(
    (field: TField, message: string, options: SetFieldErrorOptions = {}) => {
      setErrors((prev) => (prev[field] === message ? prev : { ...prev, [field]: message }));
      if (options.focus !== false) {
        focusField(field);
      }
    },
    [focusField],
  );

  const setFieldErrors = useCallback(
    (nextErrors: FieldErrors<TField>, options: SetFieldErrorsOptions<TField> = {}) => {
      const cleaned: FieldErrors<TField> = {};
      for (const key of Object.keys(nextErrors) as TField[]) {
        const value = nextErrors[key];
        if (value) {
          cleaned[key] = value;
        }
      }
      setErrors(cleaned);
      if (options.focusFirst !== false) {
        focusFirstError(cleaned, options.fieldOrder);
      }
    },
    [focusFirstError],
  );

  const clearError = useCallback((field: TField) => {
    setErrors((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const clearAllErrors = useCallback(() => {
    setErrors((prev) => (Object.keys(prev).length === 0 ? prev : {}));
  }, []);

  const hasErrors = useMemo(() => Object.keys(errors).length > 0, [errors]);

  return {
    errors,
    hasErrors,
    registerField,
    setFieldError,
    setFieldErrors,
    clearError,
    clearAllErrors,
    focusField,
    focusFirstError,
  };
}
