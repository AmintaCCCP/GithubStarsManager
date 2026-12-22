import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFormValidation } from './useFormValidation';

describe('useFormValidation', () => {
  it('tracks errors, clears single or all errors, and focuses the first invalid field', () => {
    const { result } = renderHook(() => useFormValidation<'name' | 'apiKey' | 'model'>());

    const nameEl = document.createElement('input');
    const apiKeyEl = document.createElement('input');
    const modelEl = document.createElement('input');
    const nameFocus = vi.spyOn(nameEl, 'focus');
    const apiKeyFocus = vi.spyOn(apiKeyEl, 'focus');

    result.current.registerField('name')(nameEl);
    result.current.registerField('apiKey')(apiKeyEl);
    result.current.registerField('model')(modelEl);

    expect(result.current.hasErrors).toBe(false);

    act(() => {
      result.current.setFieldErrors(
        { apiKey: 'Missing key', model: 'Missing model' },
        { fieldOrder: ['name', 'apiKey', 'model'] },
      );
    });

    expect(result.current.hasErrors).toBe(true);
    expect(result.current.errors).toEqual({ apiKey: 'Missing key', model: 'Missing model' });
    expect(nameFocus).not.toHaveBeenCalled();
    expect(apiKeyFocus).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.clearError('apiKey');
    });

    expect(result.current.errors).toEqual({ model: 'Missing model' });
    expect(result.current.hasErrors).toBe(true);

    act(() => {
      result.current.clearAllErrors();
    });

    expect(result.current.errors).toEqual({});
    expect(result.current.hasErrors).toBe(false);
  });
});
