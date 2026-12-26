import { describe, expect, it, vi } from 'vitest';
import {
  ACCENT_PRESETS,
  BACKGROUND_PRESETS,
  BORDER_CONTRAST_OPTIONS,
  BORDER_PRESETS,
  DEFAULT_THEME_MODE_COLORS,
  DEFAULT_THEME_TOKENS,
  DENSITY_OPTIONS,
  FONT_FAMILY_OPTIONS,
  RADIUS_OPTIONS,
  SHADOW_STRENGTH_OPTIONS,
  SURFACE_PRESETS,
  TEXT_PRESETS,
  applyThemeTokens,
  countThemeModeColorOverrides,
  hexToHslTriplet,
  hslTripletToHex,
  normalizeThemeTokens,
  pickAccentEmphasisForSurfaces,
  pickPrimaryForeground,
  themeTokenStyle,
} from './themeTokens';
import type { ThemeModeColorTokens, ThemeTokens } from '../types/themeTokens';

const withModeColors = (
  mode: 'light' | 'dark',
  patch: Partial<ThemeModeColorTokens>,
  extra: Partial<Omit<ThemeTokens, 'colors'>> = {},
): ThemeTokens => ({
  ...DEFAULT_THEME_TOKENS,
  ...extra,
  colors: {
    light: { ...DEFAULT_THEME_MODE_COLORS, ...(mode === 'light' ? patch : {}) },
    dark: { ...DEFAULT_THEME_MODE_COLORS, ...(mode === 'dark' ? patch : {}) },
  },
});

const hslTripletToRelativeLuminance = (triplet: string): number => {
  const match = /^(-?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/.exec(triplet.trim());
  if (!match) throw new Error(`Invalid HSL triplet: ${triplet}`);
  const hue = Number(match[1]);
  const saturation = Math.min(1, Math.max(0, Number(match[2]) / 100));
  const lightness = Math.min(1, Math.max(0, Number(match[3]) / 100));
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
  const channels = [r1 + offset, g1 + offset, b1 + offset];
  const toLinear = (ch: number) => (ch <= 0.03928 ? ch / 12.92 : ((ch + 0.055) / 1.055) ** 2.4);
  return (
    0.2126 * toLinear(channels[0]) + 0.7152 * toLinear(channels[1]) + 0.0722 * toLinear(channels[2])
  );
};

const tripletContrast = (left: string, right: string): number => {
  const a = hslTripletToRelativeLuminance(left);
  const b = hslTripletToRelativeLuminance(right);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

describe('normalizeThemeTokens', () => {
  it('falls back to defaults for junk input', () => {
    expect(normalizeThemeTokens(undefined)).toEqual(DEFAULT_THEME_TOKENS);
    expect(normalizeThemeTokens(null)).toEqual(DEFAULT_THEME_TOKENS);
    expect(normalizeThemeTokens('nope')).toEqual(DEFAULT_THEME_TOKENS);
    expect(normalizeThemeTokens([])).toEqual(DEFAULT_THEME_TOKENS);
    expect(
      normalizeThemeTokens({
        accentColor: 'red',
        backgroundColor: '#fff',
        surfaceColor: 'rgb(0,0,0)',
        textColor: 'invalid',
        borderColor: '123456',
        fontFamily: 'comic-sans',
        radius: 'huge',
        density: 'packed',
        borderContrast: 'ultra',
        shadowStrength: 'heavy',
        animation: 'fast',
        fontScale: 'big',
      }),
    ).toEqual(DEFAULT_THEME_TOKENS);
  });

  it('remains backward-compatible with old persisted snapshots and migrates flat colors to the target mode', () => {
    expect(
      normalizeThemeTokens(
        {
          accentColor: '  #2563EB  ',
          fontScale: 1.1,
          radius: 'large',
          animation: 'reduced',
        },
        { legacyTargetMode: 'dark' },
      ),
    ).toEqual(
      withModeColors(
        'dark',
        { accentColor: '#2563eb' },
        { fontScale: 1.1, radius: 'large', animation: 'reduced' },
      ),
    );
  });

  it('infers light vs dark mode when migrating legacy flat background/surface colors', () => {
    // Dark background migrates to dark mode only, leaving light untouched
    const migratedDark = normalizeThemeTokens({
      accentColor: ' #7C3AED ',
      backgroundColor: ' #0F172A ',
      surfaceColor: ' #1E293B ',
      textColor: ' #F8FAFC ',
      borderColor: ' #334155 ',
      fontFamily: 'mono',
      fontScale: 1.25,
      radius: 'small',
      density: 'compact',
      borderContrast: 'strong',
      shadowStrength: 'none',
      animation: 'reduced',
    });
    expect(migratedDark).toEqual(
      withModeColors(
        'dark',
        {
          accentColor: '#7c3aed',
          backgroundColor: '#0f172a',
          surfaceColor: '#1e293b',
          textColor: '#f8fafc',
          borderColor: '#334155',
        },
        {
          fontFamily: 'mono',
          fontScale: 1.25,
          radius: 'small',
          density: 'compact',
          borderContrast: 'strong',
          shadowStrength: 'none',
          animation: 'reduced',
        },
      ),
    );
    expect(migratedDark.colors.light).toEqual(DEFAULT_THEME_MODE_COLORS);

    // Light background migrates to light mode only, leaving dark untouched
    const migratedLight = normalizeThemeTokens({
      backgroundColor: '#F8FAFC',
      textColor: '#0F172A',
    });
    expect(migratedLight.colors.light).toEqual({
      ...DEFAULT_THEME_MODE_COLORS,
      backgroundColor: '#f8fafc',
      textColor: '#0f172a',
    });
    expect(migratedLight.colors.dark).toEqual(DEFAULT_THEME_MODE_COLORS);
  });

  it('accepts and normalizes per-mode colors independently', () => {
    const normalized = normalizeThemeTokens({
      colors: {
        light: { accentColor: ' #2563EB ', backgroundColor: ' #F8FAFC ' },
        dark: { accentColor: ' #7C3AED ', backgroundColor: ' #0F172A ' },
      },
      fontFamily: 'mono',
      fontScale: 1.25,
    });
    expect(normalized.colors.light).toEqual({
      ...DEFAULT_THEME_MODE_COLORS,
      accentColor: '#2563eb',
      backgroundColor: '#f8fafc',
    });
    expect(normalized.colors.dark).toEqual({
      ...DEFAULT_THEME_MODE_COLORS,
      accentColor: '#7c3aed',
      backgroundColor: '#0f172a',
    });
    expect(countThemeModeColorOverrides(normalized, 'light')).toBe(2);
    expect(countThemeModeColorOverrides(normalized, 'dark')).toBe(2);
  });

  it('clamps the font scale instead of accepting extremes', () => {
    expect(normalizeThemeTokens({ fontScale: 0.1 }).fontScale).toBe(0.75);
    expect(normalizeThemeTokens({ fontScale: 4 }).fontScale).toBe(1.5);
    expect(normalizeThemeTokens({ fontScale: Number.NaN }).fontScale).toBe(1);
  });
});

describe('preset and option catalogs', () => {
  it('exports valid hex color presets and option arrays', () => {
    for (const presetList of [BACKGROUND_PRESETS, SURFACE_PRESETS, TEXT_PRESETS, BORDER_PRESETS]) {
      expect(presetList.length).toBeGreaterThan(0);
      for (const preset of presetList) {
        expect(hexToHslTriplet(preset.hex)).not.toBeNull();
        expect(preset.labelKey).toMatch(/^themeSettingsCard\.preset-color-/);
      }
    }
    expect(FONT_FAMILY_OPTIONS).toEqual(['default', 'system', 'serif', 'mono']);
    expect(RADIUS_OPTIONS).toEqual(['default', 'none', 'small', 'medium', 'large']);
    expect(DENSITY_OPTIONS).toEqual(['default', 'compact', 'comfortable']);
    expect(BORDER_CONTRAST_OPTIONS).toEqual(['default', 'subtle', 'strong']);
    expect(SHADOW_STRENGTH_OPTIONS).toEqual(['default', 'none', 'subtle', 'strong']);
  });
});

describe('hexToHslTriplet', () => {
  it('converts the preset palette to HSL triplets', () => {
    for (const hex of ACCENT_PRESETS) {
      const triplet = hexToHslTriplet(hex);
      expect(triplet, hex).toMatch(/^\d+(\.\d+)? \d+(\.\d+)?% \d+(\.\d+)?%$/);
    }
  });

  it('matches known conversions', () => {
    expect(hexToHslTriplet('#ffffff')).toBe('0 0% 100%');
    expect(hexToHslTriplet('#000000')).toBe('0 0% 0%');
    expect(hexToHslTriplet('#ff0000')).toBe('0 100% 50%');
    expect(hexToHslTriplet('#2563eb')).toBe('221.2 83.2% 53.3%');
  });

  it('rejects anything that is not a six digit hex color', () => {
    expect(hexToHslTriplet('#fff')).toBeNull();
    expect(hexToHslTriplet('2563eb')).toBeNull();
    expect(hexToHslTriplet('hsl(217 91% 60%)')).toBeNull();
    expect(hexToHslTriplet('')).toBeNull();
  });
});

describe('hslTripletToHex', () => {
  it('converts preset HSL colors for the native color input', () => {
    expect(hslTripletToHex('210 40% 98%')).toBe('#f8fafc');
    expect(hslTripletToHex('0 100% 50%')).toBe('#ff0000');
    expect(hslTripletToHex('invalid')).toBeNull();
  });
});

describe('pickPrimaryForeground', () => {
  it('uses dark text on light accents and light text on dark accents', () => {
    expect(pickPrimaryForeground('#fde047')).toBe('0 0% 0%');
    expect(pickPrimaryForeground('#16a34a')).toBe('0 0% 0%');
    expect(pickPrimaryForeground('#1e3a8a')).toBe('0 0% 100%');
    expect(pickPrimaryForeground('#777777')).toBe('0 0% 0%');
  });
});

describe('themeTokenStyle', () => {
  it('asks for removal of every variable when everything is default', () => {
    const style = themeTokenStyle(DEFAULT_THEME_TOKENS);
    expect(style.fontScale).toBeNull();
    expect(style.animation).toBe('normal');
    expect(Object.keys(style.variables).length).toBeGreaterThan(15);
    for (const value of Object.values(style.variables)) {
      expect(value).toBeNull();
    }
    expect(style.variables).toMatchObject({
      '--primary': null,
      '--primary-emphasis': null,
      '--ring': null,
      '--primary-foreground': null,
      '--destructive-text-hsl': null,
      '--background': null,
      '--card': null,
      '--popover': null,
      '--foreground': null,
      '--card-foreground': null,
      '--popover-foreground': null,
      '--secondary-foreground': null,
      '--accent-foreground': null,
      '--muted-foreground': null,
      '--border': null,
      '--input': null,
      '--border-subtle': null,
      '--border-default': null,
      '--border-alpha-strong': null,
      '--elev-1': null,
      '--elev-2': null,
      '--elev-3': null,
      '--font-sans': null,
      '--radius': null,
      '--gutter': null,
      '--h-control-sm': null,
      '--h-control': null,
      '--h-control-lg': null,
      '--row-sidebar': null,
      '--row-menu': null,
      '--row-list': null,
      '--app-content-padding-block': null,
      '--app-route-stack-gap': null,
    });
  });

  it('maps the accent to primary, ring and a readable foreground', () => {
    const style = themeTokenStyle(
      withModeColors('light', { accentColor: '#2563eb' }),
      '0 0% 100%',
      undefined,
      undefined,
      'light',
    );
    expect(style.variables['--primary']).toBe('221.2 83.2% 53.3%');
    expect(style.variables['--primary-emphasis']).toBe('221.2 83.2% 53.3%');
    expect(style.variables['--ring']).toBe('221.2 83.2% 53.3%');
    expect(style.variables['--primary-foreground']).toBe('0 0% 100%');
  });

  it('uses separate contrast thresholds for accent text and focus rings', () => {
    const style = themeTokenStyle(
      withModeColors('light', { accentColor: '#16a34a' }),
      '0 0% 100%',
      undefined,
      undefined,
      'light',
    );
    expect(style.variables['--primary-emphasis']).toMatch(/^142\.1 76\.2% (?!0%)\d+(?:\.\d+)?%$/);
    expect(style.variables['--ring']).toBe('142.1 76.2% 36.3%');
  });

  it('maps backgroundColor and surfaceColor and keeps accent emphasis readable on custom surfaces', () => {
    const bgOnly = themeTokenStyle(
      withModeColors('light', {
        accentColor: '#1e3a8a',
        backgroundColor: '#000000',
      }),
      '0 0% 100%',
      undefined,
      undefined,
      'light',
    );
    expect(bgOnly.variables['--background']).toBe('0 0% 0%');
    expect(bgOnly.variables['--card']).toBeNull();
    expect(bgOnly.variables['--popover']).toBeNull();
    // Dark blue accent on black background must be lightened for readability
    expect(bgOnly.variables['--primary-emphasis']).not.toBe(bgOnly.variables['--primary']);

    const both = themeTokenStyle(
      withModeColors('dark', {
        accentColor: '#1e3a8a',
        backgroundColor: '#000000',
        surfaceColor: '#ffffff',
      }),
      '220 10.7% 5.5%',
      undefined,
      undefined,
      'dark',
    );
    expect(both.variables['--background']).toBe('0 0% 0%');
    expect(both.variables['--card']).toBe('0 0% 100%');
    expect(both.variables['--popover']).toBe('0 0% 100%');
    // Emphasis balances both the white card and black background for readability
    expect(
      tripletContrast(both.variables['--primary-emphasis']!, '0 0% 100%'),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      tripletContrast(both.variables['--primary-emphasis']!, '0 0% 0%'),
    ).toBeGreaterThanOrEqual(4.5);

    // When backgroundColor is black, surfaceColor is null, and the card surface is light,
    // --primary-emphasis locates the narrow feasible dual-surface lightness interval so both surfaces stay readable.
    const lightCardTriplet = '210 33.3% 99.2%';
    const darkBgLightCard = themeTokenStyle(
      withModeColors('light', {
        accentColor: '#ffff00',
        backgroundColor: '#000000',
        surfaceColor: null,
      }),
      '0 0% 100%',
      lightCardTriplet,
      undefined,
      'light',
    );
    expect(darkBgLightCard.variables['--background']).toBe('0 0% 0%');
    expect(darkBgLightCard.variables['--card']).toBeNull();
    expect(
      tripletContrast(darkBgLightCard.variables['--primary-emphasis']!, lightCardTriplet),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      tripletContrast(darkBgLightCard.variables['--primary-emphasis']!, '0 0% 0%'),
    ).toBeGreaterThanOrEqual(4.5);

    // Direct helper check when single lightness can satisfy both (including narrow and sub-0.1% intervals) vs falling back to primary surface
    expect(pickAccentEmphasisForSurfaces('#2563eb', '0 0% 100%', '210 10% 95.3%', 4.5)).toBe(
      '221.2 83.2% 53.3%',
    );
    const narrowDual = pickAccentEmphasisForSurfaces('#ffff00', '0 0% 98.7%', '0 0% 0.4%', 4.5);
    expect(narrowDual).not.toBeNull();
    expect(tripletContrast(narrowDual!, '0 0% 98.7%')).toBeGreaterThanOrEqual(4.5);
    expect(tripletContrast(narrowDual!, '0 0% 0.4%')).toBeGreaterThanOrEqual(4.5);

    const fallbackOnly = pickAccentEmphasisForSurfaces('#ffff00', '0 0% 50%', '0 0% 45%', 4.5);
    expect(fallbackOnly).not.toBeNull();
    expect(tripletContrast(fallbackOnly!, '0 0% 50%')).toBeGreaterThanOrEqual(4.5);
  });

  it('recomputes --destructive-text-hsl at >= 4.5:1 when backgroundColor or surfaceColor is customized', () => {
    const darkCustom = themeTokenStyle(
      withModeColors('dark', {
        backgroundColor: '#0f172a',
        surfaceColor: '#1e293b',
      }),
      '210 10% 95.3%',
      '210 33.3% 99.2%',
      '0 63% 44%',
      'dark',
    );
    const destructiveText = darkCustom.variables['--destructive-text-hsl'];
    expect(destructiveText).not.toBeNull();
    expect(tripletContrast(destructiveText!, hexToHslTriplet('#0f172a')!)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(tripletContrast(destructiveText!, hexToHslTriplet('#1e293b')!)).toBeGreaterThanOrEqual(
      4.5,
    );

    const lightCustom = themeTokenStyle(
      withModeColors('light', {
        surfaceColor: '#ffffff',
      }),
      '210 10% 95.3%',
      '210 33.3% 99.2%',
      '0 72% 51%',
      'light',
    );
    const lightDestructiveText = lightCustom.variables['--destructive-text-hsl'];
    expect(lightDestructiveText).not.toBeNull();
    expect(tripletContrast(lightDestructiveText!, '0 0% 100%')).toBeGreaterThanOrEqual(4.5);
    expect(tripletContrast(lightDestructiveText!, '210 10% 95.3%')).toBeGreaterThanOrEqual(4.5);
  });

  it('computes exact feasible dual-surface --primary-emphasis for #ffff00 on 210 33.3% 99.2% and 0 0% 0%', () => {
    const primarySurface = '210 33.3% 99.2%';
    const secondarySurface = '0 0% 0%';
    const style = themeTokenStyle(
      withModeColors('light', {
        accentColor: '#ffff00',
        backgroundColor: '#000000',
        surfaceColor: null,
      }),
      secondarySurface,
      primarySurface,
      undefined,
      'light',
    );

    const emphasis = style.variables['--primary-emphasis'];
    expect(emphasis).not.toBeNull();
    expect(tripletContrast(emphasis!, primarySurface)).toBeGreaterThanOrEqual(4.5);
    expect(tripletContrast(emphasis!, secondarySurface)).toBeGreaterThanOrEqual(4.5);
  });

  it('uses one-sided luminance bisect for --ring on mid-gray card and white background (#808000)', () => {
    const cardSurface = '0 0% 50.2%';
    const backgroundSurface = '0 0% 100%';
    const style = themeTokenStyle(
      withModeColors('light', {
        accentColor: '#808000',
      }),
      backgroundSurface,
      cardSurface,
      undefined,
      'light',
    );

    const ring = style.variables['--ring'];
    expect(ring).not.toBeNull();
    expect(ring).not.toBe('60 100% 0%');

    const match = /^60 100% (\d+(?:\.\d+)?)%$/.exec(ring!);
    expect(match).not.toBeNull();
    const lightness = Number(match![1]);
    expect(lightness).toBeGreaterThan(5);
    expect(lightness).toBeLessThan(15);

    expect(tripletContrast(ring!, cardSurface)).toBeGreaterThanOrEqual(3);
    expect(tripletContrast(ring!, backgroundSurface)).toBeGreaterThanOrEqual(3);
  });

  it('maps textColor to all foreground variables and derives readable --muted-foreground', () => {
    const lightStyle = themeTokenStyle(
      withModeColors('light', { textColor: '#1e293b' }),
      '0 0% 100%',
      undefined,
      undefined,
      'light',
    );
    const expected = hexToHslTriplet('#1e293b');
    expect(lightStyle.variables['--foreground']).toBe(expected);
    expect(lightStyle.variables['--card-foreground']).toBe(expected);
    expect(lightStyle.variables['--popover-foreground']).toBe(expected);
    expect(lightStyle.variables['--secondary-foreground']).toBe(expected);
    expect(lightStyle.variables['--accent-foreground']).toBe(expected);
    expect(lightStyle.variables['--muted-foreground']).toMatch(
      /^\d+(\.\d+)? \d+(\.\d+)?% \d+(\.\d+)?%$/,
    );
    expect(lightStyle.variables['--muted-foreground']).not.toBe(expected);

    const darkStyle = themeTokenStyle(
      withModeColors('dark', {
        surfaceColor: '#182132',
        textColor: '#f8fafc',
      }),
      '220 10.7% 5.5%',
      undefined,
      undefined,
      'dark',
    );
    expect(darkStyle.variables['--muted-foreground']).toMatch(
      /^\d+(\.\d+)? \d+(\.\d+)?% \d+(\.\d+)?%$/,
    );
    expect(darkStyle.variables['--muted-foreground']).not.toBe(hexToHslTriplet('#f8fafc'));
    expect(darkStyle.variables['--muted-foreground']).not.toBe(
      lightStyle.variables['--muted-foreground'],
    );
  });

  it('maps borderColor and borderContrast independently and together', () => {
    const customBorder = themeTokenStyle(
      withModeColors('light', { borderColor: '#3b82f6' }),
      '0 0% 100%',
      undefined,
      undefined,
      'light',
    );
    const expectedBorder = hexToHslTriplet('#3b82f6');
    expect(customBorder.variables['--border']).toBe(expectedBorder);
    expect(customBorder.variables['--input']).toBe(expectedBorder);
    expect(customBorder.variables['--border-default']).toContain('var(--border)');
    expect(customBorder.variables['--border-subtle']).toContain('var(--border)');
    expect(customBorder.variables['--border-alpha-strong']).toContain('var(--border)');

    const subtle = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, borderContrast: 'subtle' });
    expect(subtle.variables['--border']).toBeNull();
    expect(subtle.variables['--input']).toBeNull();
    expect(subtle.variables['--border-subtle']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 4%, transparent)',
    );
    expect(subtle.variables['--border-default']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 6%, transparent)',
    );
    expect(subtle.variables['--border-alpha-strong']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 11%, transparent)',
    );

    const strong = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, borderContrast: 'strong' });
    expect(strong.variables['--border-subtle']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 12%, transparent)',
    );
    expect(strong.variables['--border-default']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 18%, transparent)',
    );
    expect(strong.variables['--border-alpha-strong']).toBe(
      'color-mix(in srgb, hsl(var(--foreground)) 28%, transparent)',
    );
  });

  it('maps shadowStrength none, subtle, and strong', () => {
    const none = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, shadowStrength: 'none' });
    expect(none.variables['--elev-1']).toBe('0 0 0 1px var(--border-default)');
    expect(none.variables['--elev-2']).toBe('0 0 0 1px var(--border-default)');
    expect(none.variables['--elev-3']).toBe('0 0 0 1px var(--border-default)');

    const subtle = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, shadowStrength: 'subtle' });
    expect(subtle.variables['--elev-1']).toContain('0.025');
    expect(subtle.variables['--elev-2']).toContain('0.045');
    expect(subtle.variables['--elev-3']).toContain('0.06');

    const strong = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, shadowStrength: 'strong' });
    expect(strong.variables['--elev-1']).toContain('0.12');
    expect(strong.variables['--elev-2']).toContain('0.24');
    expect(strong.variables['--elev-3']).toContain('0.34');
  });

  it('maps density compact and comfortable to layout & control height tokens', () => {
    const compact = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, density: 'compact' });
    expect(compact.variables['--gutter']).toBe('12px');
    expect(compact.variables['--h-control-sm']).toBe('22px');
    expect(compact.variables['--h-control']).toBe('26px');
    expect(compact.variables['--h-control-lg']).toBe('30px');
    expect(compact.variables['--row-sidebar']).toBe('24px');
    expect(compact.variables['--row-menu']).toBe('26px');
    expect(compact.variables['--row-list']).toBe('32px');
    expect(compact.variables['--app-content-padding-block']).toBe('0.875rem');
    expect(compact.variables['--app-route-stack-gap']).toBe('0.75rem');

    const comfortable = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, density: 'comfortable' });
    expect(comfortable.variables['--gutter']).toBe('20px');
    expect(comfortable.variables['--h-control-sm']).toBe('28px');
    expect(comfortable.variables['--h-control']).toBe('32px');
    expect(comfortable.variables['--h-control-lg']).toBe('36px');
    expect(comfortable.variables['--row-sidebar']).toBe('32px');
    expect(comfortable.variables['--row-menu']).toBe('34px');
    expect(comfortable.variables['--row-list']).toBe('42px');
    expect(comfortable.variables['--app-content-padding-block']).toBe('1.75rem');
    expect(comfortable.variables['--app-route-stack-gap']).toBe('1.25rem');
  });

  it('maps fontFamily system, serif, and mono to --font-sans', () => {
    expect(
      themeTokenStyle({ ...DEFAULT_THEME_TOKENS, fontFamily: 'system' }).variables['--font-sans'],
    ).toContain('system-ui');
    expect(
      themeTokenStyle({ ...DEFAULT_THEME_TOKENS, fontFamily: 'serif' }).variables['--font-sans'],
    ).toContain('ui-serif');
    expect(
      themeTokenStyle({ ...DEFAULT_THEME_TOKENS, fontFamily: 'mono' }).variables['--font-sans'],
    ).toContain('JetBrains Mono');
  });

  it('maps radius and font scale', () => {
    const style = themeTokenStyle({ ...DEFAULT_THEME_TOKENS, radius: 'none', fontScale: 1.25 });
    expect(style.variables['--radius']).toBe('0rem');
    expect(style.fontScale).toBe(1.25);
  });
});

describe('applyThemeTokens', () => {
  const root = () => document.createElement('div');

  it('writes inline variables, the root font size and the animation attribute for the active mode only', () => {
    const element = root();
    const tokens = withModeColors(
      'dark',
      {
        accentColor: '#2563eb',
        backgroundColor: '#0f172a',
        surfaceColor: '#1e293b',
        textColor: '#f8fafc',
        borderColor: '#334155',
      },
      {
        fontFamily: 'mono',
        fontScale: 1.25,
        radius: 'large',
        density: 'compact',
        borderContrast: 'strong',
        shadowStrength: 'none',
        animation: 'reduced',
      },
    );

    applyThemeTokens(tokens, element, 'dark');

    expect(element.style.getPropertyValue('--primary')).toBe('221.2 83.2% 53.3%');
    expect(element.style.getPropertyValue('--background')).toBe(hexToHslTriplet('#0f172a'));
    expect(element.style.getPropertyValue('--card')).toBe(hexToHslTriplet('#1e293b'));
    expect(element.style.getPropertyValue('--popover')).toBe(hexToHslTriplet('#1e293b'));
    expect(element.style.getPropertyValue('--foreground')).toBe(hexToHslTriplet('#f8fafc'));
    expect(element.style.getPropertyValue('--border')).toBe(hexToHslTriplet('#334155'));
    expect(element.style.getPropertyValue('--font-sans')).toContain('JetBrains Mono');
    expect(element.style.getPropertyValue('--radius')).toBe('0.75rem');
    expect(element.style.getPropertyValue('--gutter')).toBe('12px');
    expect(element.style.getPropertyValue('--elev-1')).toBe('0 0 0 1px var(--border-default)');
    expect(element.style.fontSize).toBe('125%');
    expect(element.dataset.animation).toBe('reduced');

    // Switching to light mode must clear dark-only color overrides while keeping shared tokens
    applyThemeTokens(tokens, element, 'light');
    expect(element.style.getPropertyValue('--primary')).toBe('');
    expect(element.style.getPropertyValue('--background')).toBe('');
    expect(element.style.getPropertyValue('--card')).toBe('');
    expect(element.style.getPropertyValue('--foreground')).toBe('');
    expect(element.style.getPropertyValue('--border')).toBe('');
    expect(element.style.getPropertyValue('--font-sans')).toContain('JetBrains Mono');
    expect(element.style.fontSize).toBe('125%');
  });

  it('removes the inline overrides so the theme preset takes over again', () => {
    const element = root();
    applyThemeTokens(
      withModeColors(
        'dark',
        {
          accentColor: '#2563eb',
          backgroundColor: '#0f172a',
          surfaceColor: '#1e293b',
          textColor: '#f8fafc',
          borderColor: '#334155',
        },
        {
          fontFamily: 'serif',
          fontScale: 1.25,
          radius: 'large',
          density: 'comfortable',
          borderContrast: 'strong',
          shadowStrength: 'strong',
          animation: 'reduced',
        },
      ),
      element,
      'dark',
    );
    applyThemeTokens(DEFAULT_THEME_TOKENS, element, 'dark');

    for (const variable of [
      '--primary',
      '--ring',
      '--primary-emphasis',
      '--primary-foreground',
      '--destructive-text-hsl',
      '--background',
      '--card',
      '--popover',
      '--foreground',
      '--card-foreground',
      '--popover-foreground',
      '--secondary-foreground',
      '--accent-foreground',
      '--muted-foreground',
      '--border',
      '--input',
      '--border-subtle',
      '--border-default',
      '--border-alpha-strong',
      '--elev-1',
      '--elev-2',
      '--elev-3',
      '--font-sans',
      '--radius',
      '--gutter',
      '--h-control',
      '--row-list',
    ]) {
      expect(element.style.getPropertyValue(variable), variable).toBe('');
    }
    expect(element.style.fontSize).toBe('');
    expect(element.dataset.animation).toBeUndefined();
  });

  it('returns early without throwing when document is undefined and root is omitted', () => {
    vi.stubGlobal('document', undefined);
    try {
      expect(() => applyThemeTokens(DEFAULT_THEME_TOKENS)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uses both background and card surfaces when surfaceColor is null and backgroundColor is set', () => {
    const element = root();
    applyThemeTokens(
      withModeColors('light', {
        accentColor: '#ffff00',
        backgroundColor: '#000000',
        surfaceColor: null,
      }),
      element,
      'light',
    );

    const emphasis = element.style.getPropertyValue('--primary-emphasis');
    expect(emphasis).not.toBe('');
    expect(tripletContrast(emphasis, '210 33.3% 99.2%')).toBeGreaterThanOrEqual(4.5);
    expect(tripletContrast(emphasis, '0 0% 0%')).toBeGreaterThanOrEqual(4.5);
  });
});
