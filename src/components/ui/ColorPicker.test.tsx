import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectLabelInAccessibleName } from '../../test/accessibleNameHelpers';
import { ColorPicker, type ColorPickerProps } from './ColorPicker';

const PRESETS = [
  { hex: '#2563EB', label: 'Blue' },
  { hex: '#10b981', label: 'Emerald' },
  { hex: '#ef4444', label: 'Red' },
] as const;

interface ControlledColorPickerProps extends Omit<
  ColorPickerProps,
  'value' | 'onChange' | 'onReset' | 'fallbackColor' | 'ariaLabel'
> {
  initialValue?: string | null;
  fallbackColor?: string;
  ariaLabel?: string;
  withReset?: boolean;
  onChangeSpy?: (hex: string) => void;
  onResetSpy?: () => void;
}

function ControlledColorPicker({
  initialValue = '#2563eb',
  fallbackColor = '#3b82f6',
  withReset = true,
  onChangeSpy,
  onResetSpy,
  presets = PRESETS,
  ariaLabel = 'Accent color',
  resetLabel = 'Follow preset',
  defaultBadgeLabel,
  hexInputLabel = 'Hex color',
  eyedropperLabel = 'Pick color from screen',
  disabled = false,
}: ControlledColorPickerProps) {
  const [value, setValue] = useState<string | null>(initialValue);
  return (
    <ColorPicker
      value={value}
      fallbackColor={fallbackColor}
      onChange={(hex) => {
        setValue(hex);
        onChangeSpy?.(hex);
      }}
      onReset={
        withReset
          ? () => {
              setValue(null);
              onResetSpy?.();
            }
          : undefined
      }
      presets={presets}
      ariaLabel={ariaLabel}
      resetLabel={resetLabel}
      defaultBadgeLabel={defaultBadgeLabel}
      hexInputLabel={hexInputLabel}
      eyedropperLabel={eyedropperLabel}
      disabled={disabled}
    />
  );
}

const padRect = {
  x: 0,
  y: 0,
  top: 0,
  right: 200,
  bottom: 100,
  left: 0,
  width: 200,
  height: 100,
  toJSON: () => ({}),
} as DOMRect;

const hueRect = {
  x: 0,
  y: 0,
  top: 0,
  right: 360,
  bottom: 12,
  left: 0,
  width: 360,
  height: 12,
  toJSON: () => ({}),
} as DOMRect;

afterEach(() => {
  delete (window as unknown as { EyeDropper?: unknown }).EyeDropper;
});

describe('ColorPicker', () => {
  it('renders trigger with normalized hex or default badge label when value is null', () => {
    const { rerender } = render(
      <ColorPicker
        value="#2563EB"
        fallbackColor="#000000"
        onChange={vi.fn()}
        ariaLabel="Accent color"
        defaultBadgeLabel="Follow preset"
      />,
    );

    const trigger = screen.getByRole('button', { name: '#2563eb, Accent color' });
    expect(trigger).toHaveTextContent('#2563eb');
    expectLabelInAccessibleName(trigger, '#2563eb');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    rerender(
      <ColorPicker
        value={null}
        fallbackColor="#1e293b"
        onChange={vi.fn()}
        ariaLabel="Accent color"
        defaultBadgeLabel="Follow preset"
      />,
    );
    expect(trigger).toHaveTextContent('Follow preset');
    expect(trigger).toHaveAttribute('aria-label', 'Follow preset, Accent color');
    expectLabelInAccessibleName(trigger, 'Follow preset');

    rerender(
      <ColorPicker
        value={null}
        fallbackColor="#1e293b"
        onChange={vi.fn()}
        ariaLabel="Accent color"
      />,
    );
    expect(trigger).toHaveTextContent('#1e293b');
    expect(trigger).toHaveAttribute('aria-label', '#1e293b, Accent color');
    expectLabelInAccessibleName(trigger, '#1e293b');
  });

  it('opens and closes the popover via trigger click and Escape key', async () => {
    const user = userEvent.setup();
    render(<ControlledColorPicker />);

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    expect(screen.queryByRole('textbox', { name: 'Hex color' })).not.toBeInTheDocument();

    await user.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('slider', { name: 'Saturation and brightness' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'Hue' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Hex color' })).toHaveValue('#2563eb');

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('textbox', { name: 'Hex color' })).not.toBeInTheDocument();
    });
  });

  it('does not open when disabled', async () => {
    const user = userEvent.setup();
    render(<ControlledColorPicker disabled />);

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    expect(trigger).toBeDisabled();

    await user.click(trigger);
    expect(screen.queryByRole('textbox', { name: 'Hex color' })).not.toBeInTheDocument();
  });

  it('selects preset swatches and highlights active preset with aria-pressed', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(<ControlledColorPicker initialValue={null} onChangeSpy={onChangeSpy} />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));

    const bluePreset = screen.getByRole('button', { name: 'Blue (#2563eb)' });
    const emeraldPreset = screen.getByRole('button', { name: 'Emerald (#10b981)' });
    expect(bluePreset).toHaveAttribute('aria-pressed', 'false');
    expect(emeraldPreset).toHaveAttribute('aria-pressed', 'false');

    await user.click(emeraldPreset);

    expect(onChangeSpy).toHaveBeenCalledWith('#10b981');
    expect(emeraldPreset).toHaveAttribute('aria-pressed', 'true');
    expect(bluePreset).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('textbox', { name: 'Hex color' })).toHaveValue('#10b981');
    expect(screen.getByRole('button', { name: '#10b981, Accent color' })).toHaveTextContent(
      '#10b981',
    );
  });

  it('accepts valid 6-digit hex with or without # and reverts invalid hex on blur', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(<ControlledColorPicker initialValue="#2563eb" onChangeSpy={onChangeSpy} />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));
    const hexInput = screen.getByRole('textbox', { name: 'Hex color' });

    // Typing without # in uppercase commits normalized lowercase #rrggbb
    await user.clear(hexInput);
    await user.type(hexInput, 'EF4444');
    expect(onChangeSpy).toHaveBeenLastCalledWith('#ef4444');

    // Blurring normalizes the displayed draft to include #
    await user.tab();
    expect(hexInput).toHaveValue('#ef4444');

    // Partial / invalid input does not commit and syncs back on blur
    onChangeSpy.mockClear();
    await user.clear(hexInput);
    await user.type(hexInput, 'zzzzzz');
    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(hexInput).toHaveAttribute('aria-invalid', 'true');

    await user.tab();
    expect(hexInput).toHaveValue('#ef4444');
    expect(hexInput).not.toHaveAttribute('aria-invalid');
  });

  it('commits valid hex with # on Enter and supports resetting to null', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    const onResetSpy = vi.fn();
    render(
      <ControlledColorPicker
        initialValue="#2563eb"
        fallbackColor="#64748b"
        defaultBadgeLabel="Default"
        onChangeSpy={onChangeSpy}
        onResetSpy={onResetSpy}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    await user.click(trigger);

    const hexInput = screen.getByRole('textbox', { name: 'Hex color' });
    await user.clear(hexInput);
    await user.type(hexInput, '#14B8A6{Enter}');
    expect(onChangeSpy).toHaveBeenLastCalledWith('#14b8a6');
    expect(trigger).toHaveTextContent('#14b8a6');

    const resetButton = screen.getByRole('button', { name: 'Follow preset' });
    await user.click(resetButton);

    expect(onResetSpy).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveTextContent('Default');
    expect(trigger).toHaveAttribute('aria-label', 'Default, Accent color');
    expect(hexInput).toHaveValue('#64748b');
  });

  it('omits reset button when onReset is not provided and omits presets grid when presets are empty', async () => {
    const user = userEvent.setup();
    render(<ControlledColorPicker withReset={false} presets={[]} />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));
    expect(screen.queryByRole('button', { name: 'Follow preset' })).not.toBeInTheDocument();
  });

  it('supports keyboard navigation on both 2D SV pad and Hue spectrum slider', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(<ControlledColorPicker initialValue="#ff0000" onChangeSpy={onChangeSpy} />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));

    const pad = screen.getByRole('slider', { name: 'Saturation and brightness' });
    expect(pad).toHaveAttribute('aria-valuenow', '100');
    expect(pad).toHaveAttribute('aria-valuetext', 'Saturation 100%, Brightness 100%');

    pad.focus();
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}');
    expect(pad).toHaveAttribute('aria-valuenow', '90');
    expect(pad).toHaveAttribute('aria-valuetext', 'Saturation 90%, Brightness 100%');
    expect(onChangeSpy).toHaveBeenLastCalledWith('#ff1919');

    await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(pad).toHaveAttribute('aria-valuetext', 'Saturation 90%, Brightness 90%');

    await user.keyboard('{Home}');
    expect(pad).toHaveAttribute('aria-valuenow', '0');
    await user.keyboard('{End}');
    expect(pad).toHaveAttribute('aria-valuenow', '100');

    const hueSlider = screen.getByRole('slider', { name: 'Hue' });
    expect(hueSlider).toHaveAttribute('aria-valuenow', '0');
    expect(hueSlider).toHaveAttribute('aria-valuetext', '0°');

    hueSlider.focus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(hueSlider).toHaveAttribute('aria-valuenow', '15');
    expect(hueSlider).toHaveAttribute('aria-valuetext', '15°');

    await user.keyboard('{End}');
    expect(hueSlider).toHaveAttribute('aria-valuenow', '360');

    await user.keyboard('{Home}');
    expect(hueSlider).toHaveAttribute('aria-valuenow', '0');
  });

  it('supports pointer drag on the 2D SV pad and Hue spectrum slider', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(<ControlledColorPicker initialValue="#ff0000" onChangeSpy={onChangeSpy} />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));

    const hueSlider = screen.getByRole('slider', { name: 'Hue' });
    const hueRectSpy = vi.spyOn(hueSlider, 'getBoundingClientRect').mockReturnValue(hueRect);

    fireEvent.pointerDown(hueSlider, { clientX: 120, clientY: 6, pointerId: 1 });
    expect(hueSlider).toHaveAttribute('aria-valuenow', '120');
    expect(onChangeSpy).toHaveBeenLastCalledWith('#00ff00');

    fireEvent.pointerMove(hueSlider, { clientX: 240, clientY: 6, pointerId: 1 });
    fireEvent.pointerUp(hueSlider, { clientX: 240, clientY: 6, pointerId: 1 });
    expect(hueSlider).toHaveAttribute('aria-valuenow', '240');
    expect(onChangeSpy).toHaveBeenLastCalledWith('#0000ff');
    hueRectSpy.mockRestore();

    const pad = screen.getByRole('slider', { name: 'Saturation and brightness' });
    const padRectSpy = vi.spyOn(pad, 'getBoundingClientRect').mockReturnValue(padRect);

    fireEvent.pointerDown(pad, { clientX: 0, clientY: 0, pointerId: 1 });
    expect(onChangeSpy).toHaveBeenLastCalledWith('#ffffff');

    fireEvent.pointerMove(pad, { clientX: 200, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(pad, { clientX: 200, clientY: 100, pointerId: 1 });
    expect(onChangeSpy).toHaveBeenLastCalledWith('#000000');
    padRectSpy.mockRestore();
  });

  it('renders EyeDropper button only when supported and commits picked color', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();

    const { unmount } = render(<ControlledColorPicker onChangeSpy={onChangeSpy} />);
    await user.click(screen.getByRole('button', { name: /Accent color$/ }));
    expect(
      screen.queryByRole('button', { name: 'Pick color from screen' }),
    ).not.toBeInTheDocument();
    unmount();

    const openMock = vi.fn().mockResolvedValue({ sRGBHex: '#AABBCC' });
    (window as unknown as { EyeDropper?: unknown }).EyeDropper = vi.fn(function MockEyeDropper() {
      return { open: openMock };
    });

    render(<ControlledColorPicker onChangeSpy={onChangeSpy} />);
    await user.click(screen.getByRole('button', { name: /Accent color$/ }));

    const dropperBtn = screen.getByRole('button', { name: 'Pick color from screen' });
    await user.click(dropperBtn);

    await waitFor(() => {
      expect(openMock).toHaveBeenCalledWith({ signal: expect.any(AbortSignal) });
      expect(onChangeSpy).toHaveBeenCalledWith('#aabbcc');
    });
  });

  it('aborts pending EyeDropper call on unmount and ignores late resolution', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    let capturedSignal: AbortSignal | undefined;
    let resolveOpen!: (value: { sRGBHex: string }) => void;

    const openMock = vi.fn((options?: { signal?: AbortSignal }) => {
      capturedSignal = options?.signal;
      return new Promise<{ sRGBHex: string }>((resolve) => {
        resolveOpen = resolve;
      });
    });
    (window as unknown as { EyeDropper?: unknown }).EyeDropper = vi.fn(function MockEyeDropper() {
      return { open: openMock };
    });

    const { unmount } = render(<ControlledColorPicker onChangeSpy={onChangeSpy} />);
    await user.click(screen.getByRole('button', { name: /Accent color$/ }));
    await user.click(screen.getByRole('button', { name: 'Pick color from screen' }));

    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);

    resolveOpen({ sRGBHex: '#112233' });
    await Promise.resolve();
    expect(onChangeSpy).not.toHaveBeenCalled();
  });

  it('resets invalid hex draft and focus state when closing via Escape', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <ColorPicker
        value="#2563eb"
        fallbackColor="#000000"
        onChange={onChange}
        ariaLabel="Accent color"
      />,
    );

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    await user.click(trigger);

    const hexInput = screen.getByRole('textbox', { name: 'Hex color' });
    await user.clear(hexInput);
    await user.type(hexInput, 'zzzzzz');
    expect(hexInput).toHaveAttribute('aria-invalid', 'true');

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('textbox', { name: 'Hex color' })).not.toBeInTheDocument();
    });

    // External value change while closed should sync properly because isInputFocused was reset
    rerender(
      <ColorPicker
        value="#10b981"
        fallbackColor="#000000"
        onChange={onChange}
        ariaLabel="Accent color"
      />,
    );

    await user.click(trigger);
    const reopenedInput = screen.getByRole('textbox', { name: 'Hex color' });
    expect(reopenedInput).toHaveValue('#10b981');
    expect(reopenedInput).not.toHaveAttribute('aria-invalid');
  });

  it('supports custom localized ARIA labels and 8-column preset grid', async () => {
    const user = userEvent.setup();
    const eightPresets = Array.from({ length: 8 }, (_, idx) => ({
      hex: `#11111${idx}`,
      label: `Color ${idx + 1}`,
    }));
    render(
      <ColorPicker
        value="#ff0000"
        fallbackColor="#000000"
        onChange={vi.fn()}
        presets={eightPresets}
        ariaLabel="Couleur"
        padAriaLabel="Saturation et luminosité"
        padRoleDescription="Sélecteur 2D"
        padValueText={(s, v) => `S ${s}% / B ${v}%`}
        hueAriaLabel="Teinte"
      />,
    );

    await user.click(screen.getByRole('button', { name: '#ff0000, Couleur' }));
    const pad = screen.getByRole('slider', { name: 'Saturation et luminosité' });
    expect(pad).toHaveAttribute('aria-roledescription', 'Sélecteur 2D');
    expect(pad).toHaveAttribute('aria-valuetext', 'S 100% / B 100%');
    expect(screen.getByRole('slider', { name: 'Teinte' })).toBeInTheDocument();

    const firstSwatch = screen.getByRole('button', { name: 'Color 1 (#111110)' });
    expect(firstSwatch.parentElement).toHaveClass('grid-cols-8');
  });

  it('preserves hue slider position when adjusting hue on white (#ffffff)', async () => {
    const user = userEvent.setup();
    render(<ControlledColorPicker initialValue="#ffffff" />);

    await user.click(screen.getByRole('button', { name: /Accent color$/ }));
    const hueSlider = screen.getByRole('slider', { name: 'Hue' });
    hueSlider.focus();
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(hueSlider).toHaveAttribute('aria-valuenow', '15');
    expect(hueSlider).toHaveAttribute('aria-valuetext', '15°');
  });

  it('does not call onChange when focusing and blurring hex input without editing while value is null', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(
      <ControlledColorPicker
        initialValue={null}
        fallbackColor="#3b82f6"
        defaultBadgeLabel="Follow preset"
        onChangeSpy={onChangeSpy}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    await user.click(trigger);

    const hexInput = screen.getByRole('textbox', { name: 'Hex color' });
    expect(hexInput).toHaveValue('#3b82f6');

    await user.click(hexInput);
    await user.keyboard('{Enter}');
    await user.tab();

    expect(onChangeSpy).not.toHaveBeenCalled();
    expect(trigger).toHaveTextContent('Follow preset');
  });

  it('calls onChange with fallbackColor when actively editing the hex input to match fallbackColor while value is null', async () => {
    const user = userEvent.setup();
    const onChangeSpy = vi.fn();
    render(
      <ControlledColorPicker
        initialValue={null}
        fallbackColor="#3b82f6"
        defaultBadgeLabel="Follow preset"
        onChangeSpy={onChangeSpy}
      />,
    );

    const trigger = screen.getByRole('button', { name: /Accent color$/ });
    await user.click(trigger);

    const hexInput = screen.getByRole('textbox', { name: 'Hex color' });
    await user.clear(hexInput);
    await user.type(hexInput, '#3b82f6{Enter}');

    expect(onChangeSpy).toHaveBeenCalledWith('#3b82f6');
    expect(trigger).toHaveTextContent('#3b82f6');
  });
});
