import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FieldError, FormField } from './form-field';
import { Input } from './input';

describe('FormField and FieldError', () => {
  it('renders label, control, and hint without error attributes when valid', () => {
    render(
      <FormField id="api-key" label="API Key" hint="Keep it secret">
        {(fieldProps) => <Input {...fieldProps} />}
      </FormField>,
    );

    const input = screen.getByLabelText('API Key');
    expect(input).toHaveAttribute('id', 'api-key');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAttribute('aria-describedby', 'api-key-hint');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('wires aria-invalid, aria-describedby, and role="alert" when error is present', () => {
    render(
      <FormField
        id="api-key"
        label="API Key"
        required
        hint="Keep it secret"
        error="API key is required"
      >
        {(fieldProps) => <Input {...fieldProps} />}
      </FormField>,
    );

    const input = screen.getByLabelText(/API Key/);
    const alert = screen.getByRole('alert');

    expect(alert).toHaveTextContent('API key is required');
    expect(alert).toHaveAttribute('id', 'api-key-error');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'api-key-error api-key-hint');
  });

  it('renders nothing from FieldError when message is empty or undefined', () => {
    const { container } = render(<FieldError id="empty-error" message={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });
});
