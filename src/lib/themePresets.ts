import { DEFAULT_THEME_PRESET_ID, THEME_PRESETS } from '../constants/themePresets';
import type { ThemePreset, ThemePresetId } from '../constants/themePresets';

export const THEME_STYLE_TAG_ID = 'gsm-theme-presets';

type Palette = ThemePreset['lightColors'];

/**
 * Format a token key as a CSS custom property variable name.
 *
 * @param token The token key name (e.g. "background").
 * @returns The CSS variable name (e.g. "--background").
 */
function cssVarName(token: string): string {
  return `--${token}`;
}

/**
 * Format a preset palette into a block of indented CSS variable declarations.
 *
 * @param palette Record of color token names to HSL triplet values.
 * @returns Formatted CSS declarations string.
 */
function paletteVars(palette: Palette): string {
  return Object.entries(palette)
    .map(([token, value]) => `  ${cssVarName(token)}: ${value};`)
    .join('\n');
}

/**
 * Round a numeric value to at most three decimal places for CSS opacity values.
 *
 * @param value The floating-point number to round.
 * @returns Rounded number.
 */
function roundToThreeDecimals(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Builds the CSS text for every non-default preset. Rules are scoped to
 * `[data-theme]` / `html.dark[data-theme]` so they override the base
 * `:root` / `html.dark` blocks in index.css purely by specificity and stay
 * inactive until the attribute is set on <html>.
 */
export function buildThemePresetCss(): string {
  const blocks: string[] = [];
  for (const preset of THEME_PRESETS) {
    if (preset.id === DEFAULT_THEME_PRESET_ID) continue;
    const identityVars = [
      preset.radius ? `  --radius: ${preset.radius};` : '',
      preset.fontSans ? `  --font-sans: ${preset.fontSans};` : '',
      preset.fontMono ? `  --font-mono: ${preset.fontMono};` : '',
      preset.fontSerif ? `  --font-serif: ${preset.fontSerif};` : '',
      ...(preset.shadowColor
        ? [
            `  --shadow-color: ${preset.shadowColor};`,
            ...(preset.shadowOpacity !== undefined
              ? [`  --shadow-opacity: ${preset.shadowOpacity};`]
              : []),
          ]
        : []),
    ].filter(Boolean);
    // Elevation tiers derived from the preset's shadow color/opacity so the
    // dialog shadow actually lifts above cards instead of all three tokens
    // sharing one flat recipe.
    const base = preset.shadowOpacity ?? 0.1;
    const subtleOpacity = base;
    const elevatedOpacity = roundToThreeDecimals(
      Math.min(0.35, Math.max(subtleOpacity + 0.04, base + 0.06)),
    );
    const dialogOpacity = roundToThreeDecimals(
      Math.min(0.5, Math.max(elevatedOpacity + 0.04, base + 0.14)),
    );
    const elevation = [
      `  --app-shadow-subtle: 0 1px 3px hsl(var(--shadow-color) / var(--shadow-opacity));`,
      `  --app-shadow-elevated: 0 12px 32px hsl(var(--shadow-color) / ${elevatedOpacity}), 0 2px 6px hsl(var(--shadow-color) / var(--shadow-opacity));`,
      `  --app-shadow-dialog: 0 20px 48px hsl(var(--shadow-color) / ${dialogOpacity}), 0 2px 8px hsl(var(--shadow-color) / var(--shadow-opacity));`,
    ];
    blocks.push(
      `[data-theme='${preset.id}'] {\n${[...identityVars, elevation[0], elevation[1], elevation[2], paletteVars(preset.lightColors)].filter(Boolean).join('\n')}\n}`,
    );
    blocks.push(`html.dark[data-theme='${preset.id}'] {\n${paletteVars(preset.darkColors)}\n}`);
  }
  return `${blocks.join('\n\n')}\n`;
}

/** Idempotently injects the preset stylesheet once at startup. */
export function ensureThemeStyleTag(doc: Document = document): void {
  let tag = doc.getElementById(THEME_STYLE_TAG_ID) as HTMLStyleElement | null;
  if (!tag) {
    tag = doc.createElement('style');
    tag.id = THEME_STYLE_TAG_ID;
    doc.head.appendChild(tag);
  }
  if (!tag.textContent) {
    tag.textContent = buildThemePresetCss();
  }
}

type FontBundleKey = 'paper' | 'inter';

const loadedFontBundles = new Set<FontBundleKey>();
const pendingFontBundles = new Map<FontBundleKey, Promise<void>>();
const observedFontRoots = new WeakSet<HTMLElement>();

const FONT_BUNDLE_LOADERS: Record<FontBundleKey, () => Promise<unknown>> = {
  paper: () =>
    Promise.all([import('@fontsource-variable/plus-jakarta-sans'), import('@fontsource/lora')]),
  inter: () => import('@fontsource-variable/inter'),
};

function loadFontBundle(key: FontBundleKey): Promise<void> {
  if (loadedFontBundles.has(key)) {
    return Promise.resolve();
  }
  const existing = pendingFontBundles.get(key);
  if (existing) {
    return existing;
  }
  const pending = Promise.resolve()
    .then(() => FONT_BUNDLE_LOADERS[key]())
    .then(() => {
      loadedFontBundles.add(key);
    })
    .catch(() => {
      // Fall back gracefully to system fonts if a dynamic font chunk fails to load.
    })
    .finally(() => {
      pendingFontBundles.delete(key);
    });
  pendingFontBundles.set(key, pending);
  return pending;
}

/** Dynamically loads the Inter webfont used by html[data-font="inter"]. */
export function ensureInterFontLoaded(): Promise<void> {
  return loadFontBundle('inter');
}

/** Dynamically loads preset-specific webfonts (currently paper's Plus Jakarta Sans + Lora). */
export function ensureThemePresetFontsLoaded(id: ThemePresetId): Promise<void> {
  if (id === 'paper') {
    return loadFontBundle('paper');
  }
  return Promise.resolve();
}

/**
 * Watches `data-font="inter"` on the root element and loads `@fontsource-variable/inter`
 * on demand without blocking initial paint.
 */
export function observeInterFontAttribute(root: HTMLElement = document.documentElement): void {
  if (root.dataset.font === 'inter') {
    void ensureInterFontLoaded();
  }
  if (typeof MutationObserver === 'undefined' || observedFontRoots.has(root)) {
    return;
  }
  observedFontRoots.add(root);
  const observer = new MutationObserver(() => {
    if (root.dataset.font === 'inter') {
      void ensureInterFontLoaded();
    }
  });
  observer.observe(root, { attributes: true, attributeFilter: ['data-font'] });
}

/**
 * Activates a preset via the data-theme attribute. The default preset clears
 * the attribute so the base stylesheet applies unchanged.
 */
export function applyThemePreset(
  id: ThemePresetId,
  root: HTMLElement = document.documentElement,
): void {
  if (root.dataset.font === 'inter') {
    void ensureInterFontLoaded();
  }
  const known = THEME_PRESETS.some((p) => p.id === id);
  if (!known || id === DEFAULT_THEME_PRESET_ID) {
    delete root.dataset.theme;
    return;
  }
  root.dataset.theme = id;
  void ensureThemePresetFontsLoaded(id);
}

export interface ThemeSwatchColors {
  background: string;
  card: string;
  primary: string;
  accent: string;
  foreground: string;
}

/** Preview colors for the settings picker, resolved for the active mode. */
export function getThemeSwatch(preset: ThemePreset, isDark: boolean): ThemeSwatchColors {
  const colors = isDark ? preset.darkColors : preset.lightColors;
  return {
    background: `hsl(${colors.background})`,
    card: `hsl(${colors.card})`,
    primary: `hsl(${colors.primary})`,
    accent: `hsl(${colors.accent})`,
    foreground: `hsl(${colors.foreground})`,
  };
}
