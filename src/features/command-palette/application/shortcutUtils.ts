/**
 * Pure keyboard shortcut helpers for Electron globalShortcut accelerators.
 * No React/Store/Service imports (complies with ADR 0001 application layer).
 */

export const DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT = 'CommandOrControl+Shift+K';

const MODIFIER_ONLY_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
]);

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Enter: 'Return',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backquote: 'Backquote',
};

export interface ShortcutKeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

function resolveKeyToken(event: ShortcutKeyEventLike): string | null {
  if (MODIFIER_ONLY_KEYS.has(event.key)) return null;
  if (event.key === 'Escape' || event.key === 'Esc') return null;

  const code = event.code || '';
  if (/^Key([A-Z])$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }
  if (CODE_TO_KEY[code]) {
    return CODE_TO_KEY[code];
  }

  const key = event.key;
  if (/^[a-zA-Z0-9]$/.test(key)) {
    return key.toUpperCase();
  }
  if (/^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    return key.toUpperCase();
  }
  if (key === ' ') return 'Space';
  return null;
}

/**
 * Convert a keyboard event into a canonical Electron accelerator string
 * (e.g. `CommandOrControl+Shift+K`). Returns `null` if the key combo is
 * incomplete or unsafe (e.g. single key or Shift+Letter).
 */
export function keyboardEventToAccelerator(event: ShortcutKeyEventLike): string | null {
  const keyToken = resolveKeyToken(event);
  if (!keyToken) return null;

  const modifiers: string[] = [];
  const hasPrimary = event.ctrlKey || event.metaKey;
  if (hasPrimary) {
    modifiers.push('CommandOrControl');
  }
  if (event.altKey) {
    modifiers.push('Alt');
  }
  if (event.shiftKey) {
    modifiers.push('Shift');
  }

  if (modifiers.length === 0) return null;

  const isFunctionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(keyToken);
  const hasPrimaryOrAlt = hasPrimary || event.altKey;
  // Disallow Shift+Letter/Digit so normal typing is never intercepted.
  if (!hasPrimaryOrAlt && !(event.shiftKey && (isFunctionKey || keyToken === 'Space'))) {
    return null;
  }

  return [...modifiers, keyToken].join('+');
}

/**
 * Format an Electron accelerator for platform-appropriate UI display.
 */
export function formatAcceleratorForDisplay(accelerator: string, isMac = false): string {
  if (!accelerator) return '';
  return accelerator
    .split('+')
    .map((part) => {
      const token = part.trim();
      switch (token) {
        case 'CommandOrControl':
        case 'CmdOrCtrl':
          return isMac ? '⌘' : 'Ctrl';
        case 'Command':
        case 'Cmd':
          return isMac ? '⌘' : 'Super';
        case 'Control':
        case 'Ctrl':
          return isMac ? '⌃' : 'Ctrl';
        case 'Alt':
        case 'Option':
          return isMac ? '⌥' : 'Alt';
        case 'Shift':
          return isMac ? '⇧' : 'Shift';
        case 'Space':
          return 'Space';
        default:
          return token;
      }
    })
    .join(' + ');
}
