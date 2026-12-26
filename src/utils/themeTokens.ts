/**
 * Theme Token（开发守则 §14）。
 *
 * 用户偏好以 CSS 变量与 `data-*` 属性落到 `<html>` 上，组件不依赖任何 DOM selector。
 * 主题预设是通过 `[data-theme='id']` 的样式表生效的，所以这里用**内联**变量覆盖它，
 * 优先级确定；用户把某项恢复默认时把内联属性删掉，预设的值自动重新生效。
 */
import type {
  ThemeAnimation,
  ThemeBorderContrast,
  ThemeColorMode,
  ThemeColorTokenKey,
  ThemeDensity,
  ThemeFontFamily,
  ThemeModeColorTokens,
  ThemeRadius,
  ThemeShadowStrength,
  ThemeTokens,
} from '../types/themeTokens';

export type {
  ThemeAnimation,
  ThemeBorderContrast,
  ThemeColorMode,
  ThemeColorTokenKey,
  ThemeDensity,
  ThemeFontFamily,
  ThemeModeColorTokens,
  ThemeRadius,
  ThemeShadowStrength,
  ThemeTokens,
} from '../types/themeTokens';

export const THEME_COLOR_TOKEN_KEYS: readonly ThemeColorTokenKey[] = [
  'accentColor',
  'backgroundColor',
  'surfaceColor',
  'textColor',
  'borderColor',
] as const;

export const DEFAULT_THEME_MODE_COLORS: ThemeModeColorTokens = {
  accentColor: null,
  backgroundColor: null,
  surfaceColor: null,
  textColor: null,
  borderColor: null,
};

export const createEmptyThemeModeColors = (): ThemeModeColorTokens => ({
  ...DEFAULT_THEME_MODE_COLORS,
});

export const DEFAULT_THEME_TOKENS: ThemeTokens = {
  colors: {
    light: createEmptyThemeModeColors(),
    dark: createEmptyThemeModeColors(),
  },
  fontFamily: 'default',
  fontScale: 1,
  radius: 'default',
  density: 'default',
  borderContrast: 'default',
  shadowStrength: 'default',
  animation: 'normal',
};

export const cloneDefaultThemeTokens = (): ThemeTokens => ({
  ...DEFAULT_THEME_TOKENS,
  colors: {
    light: createEmptyThemeModeColors(),
    dark: createEmptyThemeModeColors(),
  },
});

export interface ThemeColorPreset {
  hex: string;
  labelKey: string;
}

/** 可选的强调色（与主题预设的色相拉开，深浅两种模式都能看清）。 */
export const ACCENT_PRESETS = [
  '#2563eb',
  '#7c3aed',
  '#db2777',
  '#dc2626',
  '#ea580c',
  '#ca8a04',
  '#16a34a',
  '#0891b2',
] as const;

export const ACCENT_PRESET_NAME_KEYS: Record<(typeof ACCENT_PRESETS)[number], string> = {
  '#2563eb': 'themeSettingsCard.color-blue',
  '#7c3aed': 'themeSettingsCard.color-violet',
  '#db2777': 'themeSettingsCard.color-pink',
  '#dc2626': 'themeSettingsCard.color-red',
  '#ea580c': 'themeSettingsCard.color-orange',
  '#ca8a04': 'themeSettingsCard.color-yellow',
  '#16a34a': 'themeSettingsCard.color-green',
  '#0891b2': 'themeSettingsCard.color-cyan',
};

export const BACKGROUND_PRESETS: readonly ThemeColorPreset[] = [
  { hex: '#f8fafc', labelKey: 'themeSettingsCard.preset-color-slate-50' },
  { hex: '#f4f1ea', labelKey: 'themeSettingsCard.preset-color-warm-paper' },
  { hex: '#eef2f6', labelKey: 'themeSettingsCard.preset-color-cool-mist' },
  { hex: '#ffffff', labelKey: 'themeSettingsCard.preset-color-pure-white' },
  { hex: '#0f172a', labelKey: 'themeSettingsCard.preset-color-slate-900' },
  { hex: '#111827', labelKey: 'themeSettingsCard.preset-color-gray-900' },
  { hex: '#18181b', labelKey: 'themeSettingsCard.preset-color-zinc-900' },
  { hex: '#09090b', labelKey: 'themeSettingsCard.preset-color-obsidian' },
] as const;

export const SURFACE_PRESETS: readonly ThemeColorPreset[] = [
  { hex: '#ffffff', labelKey: 'themeSettingsCard.preset-color-pure-white' },
  { hex: '#fcfaf5', labelKey: 'themeSettingsCard.preset-color-ivory-card' },
  { hex: '#f1f5f9', labelKey: 'themeSettingsCard.preset-color-slate-100' },
  { hex: '#e2e8f0', labelKey: 'themeSettingsCard.preset-color-slate-200' },
  { hex: '#182132', labelKey: 'themeSettingsCard.preset-color-slate-850' },
  { hex: '#1f2937', labelKey: 'themeSettingsCard.preset-color-gray-800' },
  { hex: '#27272a', labelKey: 'themeSettingsCard.preset-color-zinc-800' },
  { hex: '#141417', labelKey: 'themeSettingsCard.preset-color-charcoal' },
] as const;

export const TEXT_PRESETS: readonly ThemeColorPreset[] = [
  { hex: '#0f172a', labelKey: 'themeSettingsCard.preset-color-slate-900' },
  { hex: '#1e293b', labelKey: 'themeSettingsCard.preset-color-slate-800' },
  { hex: '#1c1917', labelKey: 'themeSettingsCard.preset-color-stone-900' },
  { hex: '#334155', labelKey: 'themeSettingsCard.preset-color-slate-700' },
  { hex: '#f8fafc', labelKey: 'themeSettingsCard.preset-color-slate-50' },
  { hex: '#e2e8f0', labelKey: 'themeSettingsCard.preset-color-slate-200' },
  { hex: '#f4f4f5', labelKey: 'themeSettingsCard.preset-color-zinc-100' },
  { hex: '#e7e5e4', labelKey: 'themeSettingsCard.preset-color-stone-200' },
] as const;

export const BORDER_PRESETS: readonly ThemeColorPreset[] = [
  { hex: '#e2e8f0', labelKey: 'themeSettingsCard.preset-color-slate-200' },
  { hex: '#cbd5e1', labelKey: 'themeSettingsCard.preset-color-slate-300' },
  { hex: '#d6d3d1', labelKey: 'themeSettingsCard.preset-color-stone-300' },
  { hex: '#94a3b8', labelKey: 'themeSettingsCard.preset-color-slate-400' },
  { hex: '#475569', labelKey: 'themeSettingsCard.preset-color-slate-600' },
  { hex: '#334155', labelKey: 'themeSettingsCard.preset-color-slate-700' },
  { hex: '#27272a', labelKey: 'themeSettingsCard.preset-color-zinc-800' },
  { hex: '#3f3f46', labelKey: 'themeSettingsCard.preset-color-zinc-700' },
] as const;

export const FONT_SCALE_OPTIONS = [0.9, 1, 1.1, 1.25] as const;

export const FONT_FAMILY_OPTIONS: readonly ThemeFontFamily[] = [
  'default',
  'system',
  'serif',
  'mono',
] as const;

export const RADIUS_OPTIONS: readonly ThemeRadius[] = [
  'default',
  'none',
  'small',
  'medium',
  'large',
] as const;

export const DENSITY_OPTIONS: readonly ThemeDensity[] = [
  'default',
  'compact',
  'comfortable',
] as const;

export const BORDER_CONTRAST_OPTIONS: readonly ThemeBorderContrast[] = [
  'default',
  'subtle',
  'strong',
] as const;

export const SHADOW_STRENGTH_OPTIONS: readonly ThemeShadowStrength[] = [
  'default',
  'none',
  'subtle',
  'strong',
] as const;

/** 与 Tailwind 的 `--radius` 派生链一致：只覆盖根变量，--ui-radius-* 会跟着变。 */
const RADIUS_VALUES: Record<Exclude<ThemeRadius, 'default'>, string> = {
  none: '0rem',
  small: '0.25rem',
  medium: '0.5rem',
  large: '0.75rem',
};

const FONT_FAMILY_VALUES: Record<Exclude<ThemeFontFamily, 'default'>, string> = {
  system:
    'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'ui-serif, "New York", "Source Serif 4", "Iowan Old Style", Charter, Georgia, serif',
  mono: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
};

const DENSITY_TOKENS = [
  '--gutter',
  '--h-control-sm',
  '--h-control',
  '--h-control-lg',
  '--row-sidebar',
  '--row-menu',
  '--row-list',
  '--app-content-padding-block',
  '--app-route-stack-gap',
] as const;

type DensityToken = (typeof DENSITY_TOKENS)[number];

const DENSITY_VALUES: Record<Exclude<ThemeDensity, 'default'>, Record<DensityToken, string>> = {
  compact: {
    '--gutter': '12px',
    '--h-control-sm': '22px',
    '--h-control': '26px',
    '--h-control-lg': '30px',
    '--row-sidebar': '24px',
    '--row-menu': '26px',
    '--row-list': '32px',
    '--app-content-padding-block': '0.875rem',
    '--app-route-stack-gap': '0.75rem',
  },
  comfortable: {
    '--gutter': '20px',
    '--h-control-sm': '28px',
    '--h-control': '32px',
    '--h-control-lg': '36px',
    '--row-sidebar': '32px',
    '--row-menu': '34px',
    '--row-list': '42px',
    '--app-content-padding-block': '1.75rem',
    '--app-route-stack-gap': '1.25rem',
  },
};

const BORDER_CONTRAST_PERCENTAGES: Record<
  Exclude<ThemeBorderContrast, 'default'>,
  { subtle: number; default: number; strong: number }
> = {
  subtle: { subtle: 4, default: 6, strong: 11 },
  strong: { subtle: 12, default: 18, strong: 28 },
};

const SHADOW_VALUES_LIGHT: Record<
  Exclude<ThemeShadowStrength, 'default'>,
  { elev1: string; elev2: string; elev3: string }
> = {
  none: {
    elev1: '0 0 0 1px var(--border-default)',
    elev2: '0 0 0 1px var(--border-default)',
    elev3: '0 0 0 1px var(--border-default)',
  },
  subtle: {
    elev1: '0 0 0 1px var(--border-default), 0 1px 2px rgb(0 0 0 / 0.025)',
    elev2:
      '0 0 0 1px var(--border-default), 0 2px 6px -2px rgb(0 0 0 / 0.045), 0 10px 22px -8px rgb(0 0 0 / 0.07)',
    elev3:
      '0 0 0 1px var(--border-default), 0 4px 12px -4px rgb(0 0 0 / 0.06), 0 20px 40px -10px rgb(0 0 0 / 0.11)',
  },
  strong: {
    elev1:
      '0 0 0 1px var(--border-default), 0 2px 4px rgb(0 0 0 / 0.08), 0 4px 12px -2px rgb(0 0 0 / 0.12)',
    elev2:
      '0 0 0 1px var(--border-default), 0 2px 4px rgb(0 0 0 / 0.06), 0 8px 16px -4px rgb(0 0 0 / 0.14), 0 22px 44px -8px rgb(0 0 0 / 0.24)',
    elev3:
      '0 0 0 1px var(--border-default), 0 4px 8px rgb(0 0 0 / 0.08), 0 16px 32px -6px rgb(0 0 0 / 0.2), 0 40px 80px -12px rgb(0 0 0 / 0.34)',
  },
};

const SHADOW_VALUES_DARK: Record<
  Exclude<ThemeShadowStrength, 'default'>,
  { elev1: string; elev2: string; elev3: string }
> = {
  none: SHADOW_VALUES_LIGHT.none,
  subtle: {
    elev1: '0 0 0 1px var(--border-default), 0 1px 2px rgb(0 0 0 / 0.14)',
    elev2:
      '0 0 0 1px var(--border-alpha-strong), 0 2px 6px rgb(0 0 0 / 0.16), 0 8px 20px -6px rgb(0 0 0 / 0.24)',
    elev3:
      '0 0 0 1px var(--border-alpha-strong), 0 4px 12px rgb(0 0 0 / 0.2), 0 20px 44px -10px rgb(0 0 0 / 0.34)',
  },
  strong: {
    elev1: '0 0 0 1px var(--border-default), 0 2px 6px rgb(0 0 0 / 0.45)',
    elev2:
      '0 0 0 1px var(--border-alpha-strong), inset 0 1px 0 color-mix(in srgb, hsl(var(--foreground)) 7%, transparent), 0 4px 12px rgb(0 0 0 / 0.45), 0 18px 42px -6px rgb(0 0 0 / 0.72)',
    elev3:
      '0 0 0 1px var(--border-alpha-strong), inset 0 1px 0 color-mix(in srgb, hsl(var(--foreground)) 8%, transparent), 0 8px 20px rgb(0 0 0 / 0.52), 0 36px 84px -12px rgb(0 0 0 / 0.85)',
  },
};

const HEX_RE = /^#([0-9a-f]{6})$/i;
const HSL_TRIPLET_RE = /^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

const normalizeHexColor = (value: unknown): string | null =>
  typeof value === 'string' && HEX_RE.test(value.trim()) ? value.trim().toLowerCase() : null;

const normalizeEnum = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

export interface NormalizeThemeTokensOptions {
  legacyTargetMode?: ThemeColorMode;
}

const normalizeModeColorTokens = (value: unknown): ThemeModeColorTokens => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return createEmptyThemeModeColors();
  }
  const record = value as Record<string, unknown>;
  return {
    accentColor: normalizeHexColor(record.accentColor),
    backgroundColor: normalizeHexColor(record.backgroundColor),
    surfaceColor: normalizeHexColor(record.surfaceColor),
    textColor: normalizeHexColor(record.textColor),
    borderColor: normalizeHexColor(record.borderColor),
  };
};

const hasAnyColorOverride = (colors: ThemeModeColorTokens): boolean =>
  THEME_COLOR_TOKEN_KEYS.some((key) => colors[key] !== null);

const inferLegacyColorMode = (
  legacyColors: ThemeModeColorTokens,
  fallbackMode: ThemeColorMode,
): ThemeColorMode => {
  const surfaceHex = legacyColors.backgroundColor ?? legacyColors.surfaceColor;
  if (surfaceHex) {
    const rgb = parseHex(surfaceHex);
    if (rgb) return relativeLuminance(rgb) < 0.25 ? 'dark' : 'light';
  }
  if (legacyColors.textColor) {
    const rgb = parseHex(legacyColors.textColor);
    if (rgb) return relativeLuminance(rgb) > 0.5 ? 'dark' : 'light';
  }
  return fallbackMode;
};

export const getThemeModeColors = (
  tokens: ThemeTokens | null | undefined,
  mode: ThemeColorMode,
): ThemeModeColorTokens => {
  const modeColors = tokens?.colors?.[mode];
  return modeColors ? normalizeModeColorTokens(modeColors) : createEmptyThemeModeColors();
};

export const countThemeModeColorOverrides = (
  tokens: ThemeTokens | null | undefined,
  mode: ThemeColorMode,
): number => {
  const modeColors = getThemeModeColors(tokens, mode);
  return THEME_COLOR_TOKEN_KEYS.reduce((count, key) => count + (modeColors[key] ? 1 : 0), 0);
};

/** 把偏好收敛到合法范围；任何脏值（旧快照、手改的 localStorage）都回落到默认。 */
export const normalizeThemeTokens = (
  value: unknown,
  options?: NormalizeThemeTokensOptions,
): ThemeTokens => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return cloneDefaultThemeTokens();
  }
  const record = value as Record<string, unknown>;

  const rawScale =
    typeof record.fontScale === 'number' && Number.isFinite(record.fontScale)
      ? record.fontScale
      : DEFAULT_THEME_TOKENS.fontScale;

  let lightColors = createEmptyThemeModeColors();
  let darkColors = createEmptyThemeModeColors();

  if (record.colors && typeof record.colors === 'object' && !Array.isArray(record.colors)) {
    const colorsRecord = record.colors as Record<string, unknown>;
    lightColors = normalizeModeColorTokens(colorsRecord.light);
    darkColors = normalizeModeColorTokens(colorsRecord.dark);
  } else {
    const legacyColors = normalizeModeColorTokens(record);
    if (hasAnyColorOverride(legacyColors)) {
      const targetMode = inferLegacyColorMode(legacyColors, options?.legacyTargetMode ?? 'light');
      if (targetMode === 'dark') {
        darkColors = legacyColors;
      } else {
        lightColors = legacyColors;
      }
    }
  }

  return {
    colors: {
      light: lightColors,
      dark: darkColors,
    },
    fontFamily: normalizeEnum(
      record.fontFamily,
      FONT_FAMILY_OPTIONS,
      DEFAULT_THEME_TOKENS.fontFamily,
    ),
    // 允许一点余量，但挡住 0.5/3 这种会被误设的极端值
    fontScale: clamp(rawScale, 0.75, 1.5),
    radius: normalizeEnum(record.radius, RADIUS_OPTIONS, DEFAULT_THEME_TOKENS.radius),
    density: normalizeEnum(record.density, DENSITY_OPTIONS, DEFAULT_THEME_TOKENS.density),
    borderContrast: normalizeEnum(
      record.borderContrast,
      BORDER_CONTRAST_OPTIONS,
      DEFAULT_THEME_TOKENS.borderContrast,
    ),
    shadowStrength: normalizeEnum(
      record.shadowStrength,
      SHADOW_STRENGTH_OPTIONS,
      DEFAULT_THEME_TOKENS.shadowStrength,
    ),
    animation: record.animation === 'reduced' ? 'reduced' : 'normal',
  };
};

const rgbToHslTriplet = ([r, g, b]: [number, number, number]): string => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;

  let hue = 0;
  let saturation = 0;
  if (delta !== 0) {
    saturation = delta / (1 - Math.abs(2 * lightness - 1));
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;

  const round = (value: number) => Math.round(value * 10) / 10;
  return `${round(hue)} ${round(saturation * 100)}% ${round(lightness * 100)}%`;
};

/** `#rrggbb` → `H S% L%`，与 index.css 里 HSL 三元组的写法一致。 */
export const hexToHslTriplet = (hex: string): string | null => {
  const rgb = parseHex(hex);
  return rgb ? rgbToHslTriplet(rgb) : null;
};

const hslToRgb = (hue: number, saturation: number, lightness: number): [number, number, number] => {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const segment = (((hue % 360) + 360) % 360) / 60;
  const x = chroma * (1 - Math.abs((segment % 2) - 1));
  const [r1, g1, b1] =
    segment < 1
      ? [chroma, x, 0]
      : segment < 2
        ? [x, chroma, 0]
        : segment < 3
          ? [0, chroma, x]
          : segment < 4
            ? [0, x, chroma]
            : segment < 5
              ? [x, 0, chroma]
              : [chroma, 0, x];
  const offset = lightness - chroma / 2;
  return [r1 + offset, g1 + offset, b1 + offset];
};

const parseHslTriplet = (triplet: string): [number, number, number] | null => {
  const match = HSL_TRIPLET_RE.exec(triplet.trim());
  if (!match) return null;
  return hslToRgb(
    Number(match[1]),
    clamp(Number(match[2]) / 100, 0, 1),
    clamp(Number(match[3]) / 100, 0, 1),
  );
};

/** Convert a preset HSL triplet to the six-digit value required by `<input type="color">`. */
export const hslTripletToHex = (triplet: string): string | null => {
  const rgb = parseHslTriplet(triplet);
  if (!rgb) return null;
  return `#${rgb
    .map((channel) =>
      Math.round(clamp(channel, 0, 1) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
};

const parseHex = (hex: string): [number, number, number] | null => {
  const match = HEX_RE.exec(hex.trim());
  if (!match) return null;
  const int = Number.parseInt(match[1], 16);
  return [((int >> 16) & 0xff) / 255, ((int >> 8) & 0xff) / 255, (int & 0xff) / 255];
};

const relativeLuminance = ([r, g, b]: [number, number, number]): number => {
  const toLinear = (channel: number) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
};

const contrastRatio = (left: [number, number, number], right: [number, number, number]): number => {
  const a = relativeLuminance(left);
  const b = relativeLuminance(right);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

/** 亮底配深字、暗底配浅字：按相对亮度挑一个能读的前景色。 */
export const pickPrimaryForeground = (hex: string): string => {
  const accent = parseHex(hex);
  if (!accent) return '0 0% 100%';
  const black: [number, number, number] = [0, 0, 0];
  const white: [number, number, number] = [1, 1, 1];
  return contrastRatio(accent, black) >= contrastRatio(accent, white) ? '0 0% 0%' : '0 0% 100%';
};

const feasibleLightnessIntervals = (
  hue: number,
  saturation: number,
  surfaceRgb: [number, number, number],
  targetContrast: number,
): Array<[number, number]> => {
  const surfaceLum = relativeLuminance(surfaceRgb);
  const sat = saturation / 100;
  const intervals: Array<[number, number]> = [];

  const maxLum = (surfaceLum + 0.05) / targetContrast - 0.05;
  if (maxLum >= 0 && relativeLuminance(hslToRgb(hue, sat, 0)) <= maxLum) {
    let lo = 0;
    let hi = 100;
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2;
      if (relativeLuminance(hslToRgb(hue, sat, mid / 100)) <= maxLum) lo = mid;
      else hi = mid;
    }
    intervals.push([0, lo]);
  }

  const minLum = targetContrast * (surfaceLum + 0.05) - 0.05;
  if (minLum <= 1 && relativeLuminance(hslToRgb(hue, sat, 1)) >= minLum) {
    let lo = 0;
    let hi = 100;
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2;
      if (relativeLuminance(hslToRgb(hue, sat, mid / 100)) >= minLum) hi = mid;
      else lo = mid;
    }
    intervals.push([hi, 100]);
  }

  return intervals;
};

const intersectIntervals = (
  left: ReadonlyArray<[number, number]>,
  right: ReadonlyArray<[number, number]>,
): Array<[number, number]> => {
  const result: Array<[number, number]> = [];
  for (const [lo1, hi1] of left) {
    for (const [lo2, hi2] of right) {
      const lo = Math.max(lo1, lo2);
      const hi = Math.min(hi1, hi2);
      if (lo <= hi) result.push([lo, hi]);
    }
  }
  return result;
};

const pickClosestVerifiedLightness = (
  hue: number,
  saturation: number,
  targetLightness: number,
  surfaces: ReadonlyArray<[number, number, number]>,
  targetContrast: number,
): number | null => {
  let feasible: Array<[number, number]> = [[0, 100]];
  for (const surface of surfaces) {
    feasible = intersectIntervals(
      feasible,
      feasibleLightnessIntervals(hue, saturation, surface, targetContrast),
    );
    if (feasible.length === 0) return null;
  }

  const meetsAllSurfaces = (candidate: number): boolean => {
    const rgb = hslToRgb(hue, saturation / 100, candidate / 100);
    return surfaces.every((surface) => contrastRatio(rgb, surface) >= targetContrast);
  };

  let best: number | null = null;
  for (const [lo, hi] of feasible) {
    const raw = clamp(targetLightness, lo, hi);
    const tiers: number[][] = [
      [Math.round(raw * 10) / 10, Math.ceil(lo * 10) / 10, Math.floor(hi * 10) / 10],
      [Math.round(raw * 100) / 100, Math.ceil(lo * 100) / 100, Math.floor(hi * 100) / 100],
      [Math.round(raw * 1000) / 1000],
      [raw],
    ];

    let intervalBest: number | null = null;
    for (const tier of tiers) {
      for (const candidate of tier) {
        if (candidate < 0 || candidate > 100 || !meetsAllSurfaces(candidate)) continue;
        if (
          intervalBest === null ||
          Math.abs(candidate - targetLightness) < Math.abs(intervalBest - targetLightness)
        ) {
          intervalBest = candidate;
        }
      }
      if (intervalBest !== null) break;
    }

    if (
      intervalBest !== null &&
      (best === null || Math.abs(intervalBest - targetLightness) < Math.abs(best - targetLightness))
    ) {
      best = intervalBest;
    }
  }
  return best;
};

const resolveAccentEmphasis = (
  hex: string,
  surfaces: ReadonlyArray<[number, number, number]>,
  minimumContrast: number,
): string | null => {
  const accent = parseHex(hex);
  const selectedTriplet = hexToHslTriplet(hex);
  if (!accent || !selectedTriplet || surfaces.length === 0) return null;

  const targetContrast = Math.max(1, minimumContrast);
  if (surfaces.every((surface) => contrastRatio(accent, surface) >= targetContrast)) {
    return selectedTriplet;
  }

  const match = HSL_TRIPLET_RE.exec(selectedTriplet);
  if (!match) return null;
  const hue = Number(match[1]);
  const saturation = Number(match[2]);
  const lightness = Number(match[3]);

  const candidate = pickClosestVerifiedLightness(
    hue,
    saturation,
    lightness,
    surfaces,
    targetContrast,
  );
  if (candidate !== null) return `${hue} ${saturation}% ${candidate}%`;

  if (surfaces.length > 1) {
    return resolveAccentEmphasis(hex, [surfaces[0]], minimumContrast);
  }
  return selectedTriplet;
};

/**
 * Adjust accent lightness to achieve minimum contrast on both primary (card) and
 * secondary (background) surfaces when possible, falling back to the primary
 * surface if no single lightness satisfies both.
 */
export const pickAccentEmphasisForSurfaces = (
  hex: string,
  primarySurface: string,
  secondarySurface: string,
  minimumContrast = 4.5,
): string | null => {
  const primary = parseHslTriplet(primarySurface);
  if (!primary) return null;
  if (primarySurface === secondarySurface) {
    return resolveAccentEmphasis(hex, [primary], minimumContrast);
  }
  const secondary = parseHslTriplet(secondarySurface);
  if (!secondary) return resolveAccentEmphasis(hex, [primary], minimumContrast);
  return resolveAccentEmphasis(hex, [primary, secondary], minimumContrast);
};

const mixRgb = (
  left: [number, number, number],
  right: [number, number, number],
  leftWeight: number,
): [number, number, number] => [
  left[0] * leftWeight + right[0] * (1 - leftWeight),
  left[1] * leftWeight + right[1] * (1 - leftWeight),
  left[2] * leftWeight + right[2] * (1 - leftWeight),
];

const deriveMutedForeground = (textHex: string, surfaceTriplet: string): string | null => {
  const textRgb = parseHex(textHex);
  const surfaceRgb = parseHslTriplet(surfaceTriplet);
  if (!textRgb) return null;
  if (!surfaceRgb) return rgbToHslTriplet(textRgb);

  const targetContrast = Math.min(4.5, contrastRatio(textRgb, surfaceRgb));
  for (let weight = 0.62; weight < 1; weight += 0.02) {
    const candidate = mixRgb(textRgb, surfaceRgb, weight);
    if (contrastRatio(candidate, surfaceRgb) >= targetContrast) {
      return rgbToHslTriplet(candidate);
    }
  }
  return rgbToHslTriplet(textRgb);
};

interface TokenStyle {
  /** 需要写入或删除的内联 CSS 变量；null 表示恢复默认（删掉内联值）。 */
  variables: Record<string, string | null>;
  fontScale: number | null;
  animation: ThemeAnimation;
}

const resolveBorderTokens = (
  borderTriplet: string | null,
  borderContrast: ThemeBorderContrast,
): Record<'--border-subtle' | '--border-default' | '--border-alpha-strong', string | null> => {
  if (borderTriplet) {
    if (borderContrast === 'subtle') {
      return {
        '--border-subtle': 'color-mix(in srgb, hsl(var(--border)) 45%, transparent)',
        '--border-default': 'color-mix(in srgb, hsl(var(--border)) 70%, transparent)',
        '--border-alpha-strong': 'hsl(var(--border))',
      };
    }
    if (borderContrast === 'strong') {
      return {
        '--border-subtle': 'color-mix(in srgb, hsl(var(--border)) 85%, transparent)',
        '--border-default': 'color-mix(in srgb, hsl(var(--border)) 85%, hsl(var(--foreground)))',
        '--border-alpha-strong':
          'color-mix(in srgb, hsl(var(--border)) 70%, hsl(var(--foreground)))',
      };
    }
    return {
      '--border-subtle': 'color-mix(in srgb, hsl(var(--border)) 65%, transparent)',
      '--border-default': 'hsl(var(--border))',
      '--border-alpha-strong': 'color-mix(in srgb, hsl(var(--border)) 82%, hsl(var(--foreground)))',
    };
  }

  if (borderContrast === 'default') {
    return {
      '--border-subtle': null,
      '--border-default': null,
      '--border-alpha-strong': null,
    };
  }

  const pct = BORDER_CONTRAST_PERCENTAGES[borderContrast];
  return {
    '--border-subtle': `color-mix(in srgb, hsl(var(--foreground)) ${pct.subtle}%, transparent)`,
    '--border-default': `color-mix(in srgb, hsl(var(--foreground)) ${pct.default}%, transparent)`,
    '--border-alpha-strong': `color-mix(in srgb, hsl(var(--foreground)) ${pct.strong}%, transparent)`,
  };
};

/**
 * 把偏好翻译成"要写到根节点上的东西"。默认值一律用 null，交给调用方删除内联属性，
 * 这样主题预设的值能重新生效。
 */
export const themeTokenStyle = (
  tokens: ThemeTokens,
  surfaceTriplet = '0 0% 100%',
  cardSurfaceTriplet?: string,
  destructiveTriplet?: string,
  mode?: ThemeColorMode,
): TokenStyle => {
  const inferredMode: ThemeColorMode = (() => {
    if (mode) return mode;
    const rgb = parseHslTriplet(surfaceTriplet);
    return rgb && relativeLuminance(rgb) < 0.2 ? 'dark' : 'light';
  })();
  const normalized = normalizeThemeTokens(tokens, { legacyTargetMode: inferredMode });
  const modeColors = normalized.colors[inferredMode];
  const variables: Record<string, string | null> = {};

  const backgroundTriplet = modeColors.backgroundColor
    ? hexToHslTriplet(modeColors.backgroundColor)
    : null;
  const surfaceTripletCustom = modeColors.surfaceColor
    ? hexToHslTriplet(modeColors.surfaceColor)
    : null;
  const effectiveBackgroundSurface = backgroundTriplet ?? surfaceTriplet;
  const effectiveCardSurface = surfaceTripletCustom ?? cardSurfaceTriplet ?? surfaceTriplet;

  variables['--background'] = backgroundTriplet;
  variables['--card'] = surfaceTripletCustom;
  variables['--popover'] = surfaceTripletCustom;

  const hasCustomSurface = Boolean(backgroundTriplet || surfaceTripletCustom);
  const effectiveSurfaceRgbForDestructive = parseHslTriplet(effectiveCardSurface);
  const isDarkSurfaceForDestructive = effectiveSurfaceRgbForDestructive
    ? relativeLuminance(effectiveSurfaceRgbForDestructive) < 0.2
    : false;
  const baseDestructiveTriplet =
    destructiveTriplet || (isDarkSurfaceForDestructive ? '0 63% 44%' : '0 72% 51%');
  const destructiveHex = hasCustomSurface ? hslTripletToHex(baseDestructiveTriplet) : null;
  variables['--destructive-text-hsl'] = destructiveHex
    ? pickAccentEmphasisForSurfaces(
        destructiveHex,
        effectiveCardSurface,
        effectiveBackgroundSurface,
        4.5,
      )
    : null;

  const triplet = modeColors.accentColor ? hexToHslTriplet(modeColors.accentColor) : null;
  const emphasis = modeColors.accentColor
    ? pickAccentEmphasisForSurfaces(
        modeColors.accentColor,
        effectiveCardSurface,
        effectiveBackgroundSurface,
        4.5,
      )
    : null;
  const ring = modeColors.accentColor
    ? pickAccentEmphasisForSurfaces(
        modeColors.accentColor,
        effectiveCardSurface,
        effectiveBackgroundSurface,
        3,
      )
    : null;
  variables['--primary'] = triplet;
  variables['--primary-emphasis'] = emphasis;
  variables['--ring'] = ring;
  variables['--primary-foreground'] =
    modeColors.accentColor && triplet ? pickPrimaryForeground(modeColors.accentColor) : null;

  const textTriplet = modeColors.textColor ? hexToHslTriplet(modeColors.textColor) : null;
  variables['--foreground'] = textTriplet;
  variables['--card-foreground'] = textTriplet;
  variables['--popover-foreground'] = textTriplet;
  variables['--secondary-foreground'] = textTriplet;
  variables['--accent-foreground'] = textTriplet;
  variables['--muted-foreground'] = modeColors.textColor
    ? deriveMutedForeground(modeColors.textColor, effectiveCardSurface)
    : null;

  const borderTriplet = modeColors.borderColor ? hexToHslTriplet(modeColors.borderColor) : null;
  variables['--border'] = borderTriplet;
  variables['--input'] = borderTriplet;
  Object.assign(variables, resolveBorderTokens(borderTriplet, normalized.borderContrast));

  const effectiveSurfaceRgb = parseHslTriplet(effectiveCardSurface);
  const isDarkSurface = effectiveSurfaceRgb ? relativeLuminance(effectiveSurfaceRgb) < 0.2 : false;
  if (normalized.shadowStrength === 'default') {
    variables['--elev-1'] = null;
    variables['--elev-2'] = null;
    variables['--elev-3'] = null;
    variables['--app-shadow-subtle'] = null;
    variables['--app-shadow-elevated'] = null;
    variables['--app-shadow-dialog'] = null;
  } else {
    const shadowSet = (isDarkSurface ? SHADOW_VALUES_DARK : SHADOW_VALUES_LIGHT)[
      normalized.shadowStrength
    ];
    variables['--elev-1'] = shadowSet.elev1;
    variables['--elev-2'] = shadowSet.elev2;
    variables['--elev-3'] = shadowSet.elev3;
    variables['--app-shadow-subtle'] = 'var(--elev-1)';
    variables['--app-shadow-elevated'] = 'var(--elev-2)';
    variables['--app-shadow-dialog'] = 'var(--elev-3)';
  }

  variables['--font-sans'] =
    normalized.fontFamily === 'default' ? null : FONT_FAMILY_VALUES[normalized.fontFamily];
  variables['--radius'] = normalized.radius === 'default' ? null : RADIUS_VALUES[normalized.radius];

  for (const token of DENSITY_TOKENS) {
    variables[token] =
      normalized.density === 'default' ? null : DENSITY_VALUES[normalized.density][token];
  }

  return {
    variables,
    fontScale: normalized.fontScale === 1 ? null : normalized.fontScale,
    animation: normalized.animation,
  };
};

/** 把 token 应用到根节点；恢复默认 = 删除内联属性，让预设与基础样式表接管。 */
export const applyThemeTokens = (
  tokens: ThemeTokens,
  root?: HTMLElement,
  mode?: ThemeColorMode,
): void => {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : undefined);
  if (!target) return;

  const isDark = mode ? mode === 'dark' : target.classList.contains('dark');
  const effectiveMode: ThemeColorMode = isDark ? 'dark' : 'light';
  const normalized = normalizeThemeTokens(tokens, { legacyTargetMode: effectiveMode });
  const modeColors = normalized.colors[effectiveMode];
  if (!modeColors.backgroundColor) target.style.removeProperty('--background');
  if (!modeColors.surfaceColor) {
    target.style.removeProperty('--card');
    target.style.removeProperty('--popover');
  }
  const computedStyles = typeof getComputedStyle === 'function' ? getComputedStyle(target) : null;
  const computedBackground = computedStyles
    ? computedStyles.getPropertyValue('--background').trim()
    : '';
  const computedCard = computedStyles ? computedStyles.getPropertyValue('--card').trim() : '';
  const computedDestructive = computedStyles
    ? computedStyles.getPropertyValue('--destructive').trim()
    : '';
  const bgFallback = isDark ? '220 10.7% 5.5%' : '210 10% 95.3%';
  const cardFallback = isDark ? '220 10.7% 8%' : '210 33.3% 99.2%';
  const destructiveFallback = isDark ? '0 63% 44%' : '0 72% 51%';
  const style = themeTokenStyle(
    normalized,
    computedBackground || bgFallback,
    computedCard || cardFallback,
    computedDestructive || destructiveFallback,
    effectiveMode,
  );

  for (const [name, value] of Object.entries(style.variables)) {
    if (value === null) target.style.removeProperty(name);
    else target.style.setProperty(name, value);
  }

  if (style.fontScale === null) target.style.removeProperty('font-size');
  else target.style.fontSize = `${Math.round(style.fontScale * 10_000) / 100}%`;

  if (style.animation === 'reduced') target.dataset.animation = 'reduced';
  else delete target.dataset.animation;
};
