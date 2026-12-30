/**
 * Desktop prefs (auto-launch + tray behavior) — pure, testable helpers.
 *
 * Main process (`main.js`) owns persistence under `app.getPath('userData')`.
 * This module exposes defaults, normalization, and the Linux autostart
 * entry builder so they can be unit-tested without Electron.
 */

const { DEFAULT_LANGUAGE, normalizeLanguage } = require('./trayMenuI18n');

const APP_SLUG = 'github-stars-manager';
const PREFS_FILENAME = 'desktop-prefs.json';
const LINUX_DESKTOP_FILENAME = `${APP_SLUG}.desktop`;

const DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT = 'CommandOrControl+Shift+K';

const VALID_MODIFIERS = new Set([
  'CommandOrControl',
  'CmdOrCtrl',
  'Command',
  'Cmd',
  'Control',
  'Ctrl',
  'Alt',
  'Option',
  'AltGr',
  'Shift',
  'Super',
  'Meta',
]);

const PRIMARY_MODIFIERS = new Set([
  'CommandOrControl',
  'CmdOrCtrl',
  'Command',
  'Cmd',
  'Control',
  'Ctrl',
  'Alt',
  'Option',
  'AltGr',
  'Super',
  'Meta',
]);

const VALID_NON_MODIFIER_KEYS = new Set([
  'Space',
  'Tab',
  'Capslock',
  'Numlock',
  'Scrolllock',
  'Backspace',
  'Delete',
  'Insert',
  'Return',
  'Enter',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Escape',
  'Esc',
  'Plus',
  'Minus',
  'Equal',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Slash',
  'Backquote',
]);

/**
 * Validate an Electron globalShortcut accelerator string.
 * Requires at least one primary modifier (Ctrl/Cmd/Alt/Super) OR Shift + Function key/Space,
 * so normal typing (single keys or Shift+Letter) is never hijacked.
 * @param {unknown} accelerator
 * @returns {boolean}
 */
function isValidGlobalShortcutAccelerator(accelerator) {
  if (typeof accelerator !== 'string') return false;
  const trimmed = accelerator.trim();
  if (!trimmed || trimmed.length > 80) return false;
  const parts = trimmed.split('+').map((part) => part.trim());
  if (parts.length < 2 || parts.some((part) => !part)) return false;

  const key = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1);

  const seenModifiers = new Set();
  let hasPrimaryModifier = false;
  let hasShift = false;

  for (const mod of modifiers) {
    if (!VALID_MODIFIERS.has(mod) || seenModifiers.has(mod)) return false;
    seenModifiers.add(mod);
    if (PRIMARY_MODIFIERS.has(mod)) hasPrimaryModifier = true;
    if (mod === 'Shift') hasShift = true;
  }

  if (VALID_MODIFIERS.has(key)) return false;

  const isSingleAlphaNum = /^[A-Z0-9]$/.test(key);
  const isFunctionKey = /^F(?:[1-9]|1[0-9]|2[0-4])$/.test(key);
  const isKnownKey = VALID_NON_MODIFIER_KEYS.has(key);

  if (!isSingleAlphaNum && !isFunctionKey && !isKnownKey) return false;
  if (!hasPrimaryModifier && !(hasShift && (isFunctionKey || key === 'Space'))) {
    return false;
  }
  return true;
}

const DEFAULT_DESKTOP_PREFS = Object.freeze({
  // #345 decisions: auto-launch OFF by default, close-to-tray ON by default.
  autoLaunch: false,
  closeToTray: true,
  minimizeToTray: true,
  language: DEFAULT_LANGUAGE,
  globalQuickSearchEnabled: true,
  globalQuickSearchShortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  clipboardFocusDetectEnabled: false,
});

/**
 * Normalize unknown persisted input into a valid prefs object.
 * Unknown/missing keys fall back to defaults; never throws.
 * @param {unknown} raw
 * @param {string} [fallbackLanguage]
 * @returns {{ autoLaunch: boolean, closeToTray: boolean, minimizeToTray: boolean, language: string, globalQuickSearchEnabled: boolean, globalQuickSearchShortcut: string, clipboardFocusDetectEnabled: boolean }}
 */
function normalizeDesktopPrefs(raw, fallbackLanguage = DEFAULT_DESKTOP_PREFS.language) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawShortcut =
    typeof source.globalQuickSearchShortcut === 'string'
      ? source.globalQuickSearchShortcut.trim()
      : '';
  return {
    autoLaunch:
      typeof source.autoLaunch === 'boolean' ? source.autoLaunch : DEFAULT_DESKTOP_PREFS.autoLaunch,
    closeToTray:
      typeof source.closeToTray === 'boolean'
        ? source.closeToTray
        : DEFAULT_DESKTOP_PREFS.closeToTray,
    minimizeToTray:
      typeof source.minimizeToTray === 'boolean'
        ? source.minimizeToTray
        : DEFAULT_DESKTOP_PREFS.minimizeToTray,
    language:
      typeof source.language === 'string'
        ? normalizeLanguage(source.language)
        : normalizeLanguage(fallbackLanguage),
    globalQuickSearchEnabled:
      typeof source.globalQuickSearchEnabled === 'boolean'
        ? source.globalQuickSearchEnabled
        : DEFAULT_DESKTOP_PREFS.globalQuickSearchEnabled,
    globalQuickSearchShortcut: isValidGlobalShortcutAccelerator(rawShortcut)
      ? rawShortcut
      : DEFAULT_DESKTOP_PREFS.globalQuickSearchShortcut,
    clipboardFocusDetectEnabled:
      typeof source.clipboardFocusDetectEnabled === 'boolean'
        ? source.clipboardFocusDetectEnabled
        : DEFAULT_DESKTOP_PREFS.clipboardFocusDetectEnabled,
  };
}

/**
 * @param {string} userDataPath value of `app.getPath('userData')`
 * @param {{ join: (...parts: string[]) => string }} pathModule injectable `path`
 */
function getPrefsPath(userDataPath, pathModule) {
  return pathModule.join(userDataPath, PREFS_FILENAME);
}

/**
 * Load prefs from disk. Missing/corrupt files yield defaults (never throws).
 * @param {{ fs: any, pathModule: any, userDataPath: string, fallbackLanguage?: string }} options
 */
function loadDesktopPrefs({ fs, pathModule, userDataPath, fallbackLanguage }) {
  try {
    const prefsPath = getPrefsPath(userDataPath, pathModule);
    if (!fs.existsSync(prefsPath)) return normalizeDesktopPrefs({}, fallbackLanguage);
    const raw = JSON.parse(fs.readFileSync(prefsPath, 'utf-8'));
    return normalizeDesktopPrefs(raw, fallbackLanguage);
  } catch {
    return normalizeDesktopPrefs({}, fallbackLanguage);
  }
}

/**
 * Persist prefs to disk. Throws on I/O failure so callers can surface errors.
 */
function saveDesktopPrefs({ fs, pathModule, userDataPath }, prefs) {
  const normalized = normalizeDesktopPrefs(prefs);
  const prefsPath = getPrefsPath(userDataPath, pathModule);
  fs.writeFileSync(prefsPath, JSON.stringify(normalized, null, 2));
  return normalized;
}

/**
 * Linux autostart entry path: `~/.config/autostart/github-stars-manager.desktop`.
 */
function getLinuxAutostartPath({ homeDir, pathModule }) {
  return pathModule.join(homeDir, '.config', 'autostart', LINUX_DESKTOP_FILENAME);
}

/**
 * Build the freedesktop `.desktop` entry used for Linux auto-launch.
 * @param {{ execPath: string, iconPath?: string, hidden?: boolean }} options
 */
function buildLinuxDesktopEntry({ execPath, iconPath, hidden = true }) {
  const quotedExec = execPath.includes(' ') ? `"${execPath}"` : execPath;
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    `Name=GitHub Stars Manager`,
    `Exec=${quotedExec}${hidden ? ' --hidden' : ''}`,
    iconPath ? `Icon=${iconPath}` : null,
    'Terminal=false',
    'Categories=Office;',
    'X-GNOME-Autostart-enabled=true',
  ].filter(Boolean);
  return `${lines.join('\n')}\n`;
}

module.exports = {
  APP_SLUG,
  PREFS_FILENAME,
  LINUX_DESKTOP_FILENAME,
  DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  DEFAULT_DESKTOP_PREFS,
  isValidGlobalShortcutAccelerator,
  normalizeDesktopPrefs,
  getPrefsPath,
  loadDesktopPrefs,
  saveDesktopPrefs,
  getLinuxAutostartPath,
  buildLinuxDesktopEntry,
};
