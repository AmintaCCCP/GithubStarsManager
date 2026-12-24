import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Key } from 'lucide-react';
import { PasswordInput } from './password-input';
import { FormField } from './form-field';

describe('PasswordInput', () => {
  it('toggles visibility with accessible aria-pressed and aria-label without submitting forms', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <PasswordInput id="secret-field" defaultValue="top-secret" aria-label="Secret" />
      </form>,
    );

    const input = screen.getByLabelText('Secret');
    const toggle = screen.getByRole('button', { name: '显示' });

    expect(input).toHaveAttribute('type', 'password');
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(toggle);

    expect(input).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAccessibleName('隐藏');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(toggle);

    expect(input).toHaveAttribute('type', 'password');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAccessibleName('显示');
  });

  it('forwards ref, FormField aria attributes, disabled state, and leadingIcon slot', () => {
    const ref = React.createRef<HTMLInputElement>();
    const { rerender } = render(
      <FormField id="api-key" label="API Key" error="Invalid key" hint="Required">
        {(fieldProps) => (
          <PasswordInput
            {...fieldProps}
            ref={ref}
            leadingIcon={<Key data-testid="leading-key" className="size-4" />}
            showLabel="Reveal key"
            hideLabel="Mask key"
          />
        )}
      </FormField>,
    );

    const input = screen.getByLabelText('API Key');
    expect(ref.current).toBe(input);
    expect(input).toHaveAttribute('id', 'api-key');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'api-key-error api-key-hint');
    expect(screen.getByTestId('leading-key')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reveal key' })).toBeEnabled();

    rerender(
      <PasswordInput
        id="api-key"
        aria-label="API Key"
        disabled
        showLabel="Reveal key"
        hideLabel="Mask key"
      />,
    );

    expect(screen.getByLabelText('API Key')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reveal key' })).toBeDisabled();
  });

  it('keeps the toggle interactive when readOnly and supports controlled visibility', () => {
    const onVisibleChange = vi.fn();
    render(
      <PasswordInput
        aria-label="MCP Token"
        readOnly
        value="mcp-123"
        visible={false}
        onVisibleChange={onVisibleChange}
      />,
    );

    const toggle = screen.getByRole('button', { name: '显示' });
    expect(toggle).toBeEnabled();
    fireEvent.click(toggle);
    expect(onVisibleChange).toHaveBeenCalledWith(true);
  });
});
