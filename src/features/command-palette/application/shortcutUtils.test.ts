import { describe, expect, it } from 'vitest';
import { formatAcceleratorForDisplay, keyboardEventToAccelerator } from './shortcutUtils';

describe('shortcutUtils', () => {
  it('converts modifier + letter key events into Electron accelerators', () => {
    const accel = keyboardEventToAccelerator({
      key: 'k',
      code: 'KeyK',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: true,
    });
    expect(accel).toBe('CommandOrControl+Shift+K');
  });

  it('rejects bare keys without modifiers and modifier-only presses', () => {
    expect(
      keyboardEventToAccelerator({
        key: 'k',
        code: 'KeyK',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();

    expect(
      keyboardEventToAccelerator({
        key: 'Control',
        code: 'ControlLeft',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();
  });

  it('supports Space, F-keys, and Alt combinations', () => {
    expect(
      keyboardEventToAccelerator({
        key: ' ',
        code: 'Space',
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe('Alt+Space');

    expect(
      keyboardEventToAccelerator({
        key: 'F8',
        code: 'F8',
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe('CommandOrControl+F8');
  });

  it('formats accelerators cleanly for macOS and Windows/Linux', () => {
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+K', true)).toBe('⌘ + ⇧ + K');
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+K', false)).toBe('Ctrl + Shift + K');
    expect(formatAcceleratorForDisplay('Alt+Space', true)).toBe('⌥ + Space');
  });
});
