import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THEME_PRESET_ID,
  LEGACY_THEME_PRESET_ALIASES,
  THEME_PRESETS,
  getThemePreset,
  isThemePresetId,
  resolveKnownThemePresetId,
  resolveThemePresetId,
} from './themePresets';
import { GENERATED_THEME_PRESETS } from './themePresets.generated';
import { buildThemePresetCss } from '../lib/themePresets';

const TRIPLET_RE = /^\d+(\.\d+)? \d+(\.\d+)?% \d+(\.\d+)?%$/;
const PALETTE_KEYS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'primary-emphasis',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'destructive-text-hsl',
  'border',
  'border-strong',
  'input',
  'ring',
  'selection',
  'selection-foreground',
  'search-highlight',
] as const;

/** HSL triplet ("H S% L%") to sRGB channels in [0, 255]. */
function tripletToRgb(triplet: string): [number, number, number] {
  const [h, s, l] = triplet
    .split(/\s+/)
    .map((part) => Number.parseFloat(part) / (part.includes('%') ? 100 : 360));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hue = h * 360;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  const rgb: [number, number, number] =
    hue < 60
      ? [c, x, 0]
      : hue < 120
        ? [x, c, 0]
        : hue < 180
          ? [0, c, x]
          : hue < 240
            ? [0, x, c]
            : hue < 300
              ? [x, 0, c]
              : [c, 0, x];
  return rgb.map((channel) => (channel + m) * 255) as [number, number, number];
}

/** WCAG 2.1 relative luminance of an sRGB color. */
function relativeLuminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const v = channel / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRgb(a: [number, number, number], b: [number, number, number]): number {
  const [l1, l2] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

function mixRgb(
  fg: [number, number, number],
  bg: [number, number, number],
  fgWeight: number,
): [number, number, number] {
  return [
    fg[0] * fgWeight + bg[0] * (1 - fgWeight),
    fg[1] * fgWeight + bg[1] * (1 - fgWeight),
    fg[2] * fgWeight + bg[2] * (1 - fgWeight),
  ];
}

function contrast(a: string, b: string): number {
  return contrastRgb(tripletToRgb(a), tripletToRgb(b));
}

describe('themePresets registry', () => {
  it('starts with the default preset and contains the generated presets', () => {
    expect(THEME_PRESETS[0].id).toBe(DEFAULT_THEME_PRESET_ID);
    const ids = THEME_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const generated of GENERATED_THEME_PRESETS) {
      expect(ids).toContain(generated.id);
    }
  });

  it('provides complete HSL-triplet palettes for every preset and mode', () => {
    for (const preset of THEME_PRESETS) {
      for (const palette of [preset.lightColors, preset.darkColors]) {
        for (const key of PALETTE_KEYS) {
          expect(palette[key], `${preset.id}.${key}`).toMatch(TRIPLET_RE);
        }
      }
    }
  });

  it('keeps light/dark palettes distinct', () => {
    for (const preset of THEME_PRESETS) {
      expect(preset.darkColors.background, preset.id).not.toBe(preset.lightColors.background);
    }
  });

  it('validates ids through isThemePresetId', () => {
    expect(isThemePresetId('tokyo-night')).toBe(true);
    expect(isThemePresetId(DEFAULT_THEME_PRESET_ID)).toBe(true);
    expect(isThemePresetId('does-not-exist')).toBe(false);
    expect(isThemePresetId(42)).toBe(false);
  });

  it('migrates all 11 legacy removed preset IDs to valid curated presets', () => {
    const legacyIds = [
      'enterprise-mod-2',
      'light-green',
      'claude',
      'vercel',
      't3-chat',
      'deep-purple',
      'openprofile',
      'autoblog',
      'zen-inspired',
      'logistic-one',
      'whatsapp',
    ];
    expect(Object.keys(LEGACY_THEME_PRESET_ALIASES).sort()).toEqual([...legacyIds].sort());
    for (const legacyId of legacyIds) {
      const resolved = resolveThemePresetId(legacyId);
      expect(isThemePresetId(resolved), `${legacyId} -> ${resolved}`).toBe(true);
    }
    expect(resolveThemePresetId('tokyo-night')).toBe('tokyo-night');
    expect(resolveThemePresetId('unknown-id')).toBe(DEFAULT_THEME_PRESET_ID);
    expect(resolveThemePresetId(undefined, 'nord')).toBe('nord');
  });

  it('resolves legacy aliases without inventing a value for unknown input', () => {
    // Backup import must keep "absent" distinct from the default preset.
    expect(resolveKnownThemePresetId('enterprise-mod-2')).toBe('github');
    expect(resolveKnownThemePresetId('dracula')).toBe('dracula');
    expect(resolveKnownThemePresetId('unknown-id')).toBeNull();
    expect(resolveKnownThemePresetId(undefined)).toBeNull();
  });

  it('keeps every solid fill/foreground pair at >= 4.5:1 after rounding', () => {
    // Guards the generator regression: contrast was checked on pre-round values,
    // and rounding solarized dark primary to one decimal landed at 4.494:1.
    const pairs = [
      ['primary', 'primary-foreground'],
      ['destructive', 'destructive-foreground'],
      ['secondary', 'secondary-foreground'],
      ['accent', 'accent-foreground'],
    ] as const;
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        for (const [fill, foreground] of pairs) {
          expect(
            contrast(palette[fill], palette[foreground]),
            `${preset.id}/${mode}: ${foreground} on ${fill}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('enforces >= 4.55:1 contrast for muted-foreground on background, card, popover, and muted', () => {
    const surfaces = ['background', 'card', 'popover', 'muted'] as const;
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        for (const surface of surfaces) {
          expect(
            contrast(palette['muted-foreground'], palette[surface]),
            `${preset.id}/${mode}: muted-foreground vs ${surface}`,
          ).toBeGreaterThanOrEqual(4.55);
        }
      }
    }
  });

  it('enforces >= 4.5:1 contrast for destructive-text-hsl and primary-emphasis on base and tinted surfaces across all 32 palettes', () => {
    const surfaces = ['background', 'card', 'popover', 'muted'] as const;
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        const destructiveTintAlpha = mode === 'light' ? 0.1 : 0.14;
        const accentTintAlpha = mode === 'light' ? 0.12 : 0.16;
        const destructiveTextRgb = tripletToRgb(palette['destructive-text-hsl']);
        const destructiveFillRgb = tripletToRgb(palette.destructive);
        const primaryEmphasisRgb = tripletToRgb(palette['primary-emphasis']);
        const ringRgb = tripletToRgb(palette.ring);

        for (const surface of surfaces) {
          const surfaceRgb = tripletToRgb(palette[surface]);
          expect(
            contrastRgb(destructiveTextRgb, surfaceRgb),
            `${preset.id}/${mode}: destructive-text-hsl vs ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);

          const destructiveTintRgb = mixRgb(destructiveFillRgb, surfaceRgb, destructiveTintAlpha);
          expect(
            contrastRgb(destructiveTextRgb, destructiveTintRgb),
            `${preset.id}/${mode}: destructive-text-hsl vs destructive-tint on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);

          expect(
            contrastRgb(primaryEmphasisRgb, surfaceRgb),
            `${preset.id}/${mode}: primary-emphasis vs ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);

          const accentTintRgb = mixRgb(ringRgb, surfaceRgb, accentTintAlpha);
          expect(
            contrastRgb(primaryEmphasisRgb, accentTintRgb),
            `${preset.id}/${mode}: primary-emphasis vs accent-tint on ${surface}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('enforces >= 3:1 non-text contrast for --focus-ring-opaque, --border-control, and --border-control-hover across all 32 palettes', () => {
    const controlSurfaces = ['background', 'card', 'popover', 'secondary', 'muted'] as const;
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        const ringRgb = tripletToRgb(palette.ring);
        const fgRgb = tripletToRgb(palette.foreground);
        const bgRgb = tripletToRgb(palette.background);

        // Mirrors --border-control (68%) and --border-control-hover (82%)
        const borderControlRgb = mixRgb(fgRgb, bgRgb, 0.68);
        const borderControlHoverRgb = mixRgb(fgRgb, bgRgb, 0.82);

        for (const surface of controlSurfaces) {
          const surfaceRgb = tripletToRgb(palette[surface]);
          expect(
            contrastRgb(ringRgb, surfaceRgb),
            `${preset.id}/${mode}: --focus-ring-opaque vs ${surface}`,
          ).toBeGreaterThanOrEqual(3);

          const restContrast = contrastRgb(borderControlRgb, surfaceRgb);
          const hoverContrast = contrastRgb(borderControlHoverRgb, surfaceRgb);
          expect(
            restContrast,
            `${preset.id}/${mode}: --border-control vs ${surface}`,
          ).toBeGreaterThanOrEqual(3);
          expect(
            hoverContrast,
            `${preset.id}/${mode}: --border-control-hover vs ${surface}`,
          ).toBeGreaterThanOrEqual(3);
          expect(
            hoverContrast,
            `${preset.id}/${mode}: --border-control-hover > --border-control on ${surface}`,
          ).toBeGreaterThan(restContrast);
        }
      }
    }
  });

  it('enforces >= 4.5:1 contrast for text-tertiary on surface-sunken and lightbox auxiliary text on overlay/80 across all 32 palettes', () => {
    const overlayRgb = tripletToRgb('0 0% 0%');
    const overlayFgRgb = tripletToRgb('0 0% 100%');
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        const fgRgb = tripletToRgb(palette.foreground);
        const bgRgb = tripletToRgb(palette.background);
        const cardRgb = tripletToRgb(palette.card);
        const mutedFgRgb = tripletToRgb(palette['muted-foreground']);

        // Mirrors --surface-sunken in src/index.css:
        // light: 3% foreground on card; dark: 2.5% foreground on background
        const sunkenRgb =
          mode === 'light' ? mixRgb(fgRgb, cardRgb, 0.03) : mixRgb(fgRgb, bgRgb, 0.025);
        expect(
          contrastRgb(mutedFgRgb, sunkenRgb),
          `${preset.id}/${mode}: text-tertiary vs surface-sunken`,
        ).toBeGreaterThanOrEqual(4.5);

        // Mirrors lightbox toolbar/footer: text-overlay-foreground/85 over bg-overlay/80 composited on background
        const overlayBgRgb = mixRgb(overlayRgb, bgRgb, 0.8);
        const lightboxAuxTextRgb = mixRgb(overlayFgRgb, overlayBgRgb, 0.85);
        expect(
          contrastRgb(lightboxAuxTextRgb, overlayBgRgb),
          `${preset.id}/${mode}: lightbox auxiliary text vs overlay/80`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('derives selection fills visible on every text surface with readable text on top', () => {
    // Guards issue #348: derived selection fills must stay visible on every
    // text surface across every preset and mode.
    const surfaces = ['background', 'card', 'popover', 'secondary', 'muted'] as const;
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        for (const surface of surfaces) {
          expect(
            contrast(palette.selection, palette[surface]),
            `${preset.id}/${mode}: selection vs ${surface}`,
          ).toBeGreaterThanOrEqual(1.5);
        }
        expect(
          contrast(palette['selection-foreground'], palette.selection),
          `${preset.id}/${mode}: text on selection`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('derives search highlights visible on card and canvas with readable text', () => {
    for (const preset of THEME_PRESETS) {
      for (const [mode, palette] of [
        ['light', preset.lightColors],
        ['dark', preset.darkColors],
      ] as const) {
        for (const surface of ['card', 'background'] as const) {
          expect(
            contrast(palette['search-highlight'], palette[surface]),
            `${preset.id}/${mode}: highlight vs ${surface}`,
          ).toBeGreaterThanOrEqual(1.25);
        }
        expect(
          contrast(palette.foreground, palette['search-highlight']),
          `${preset.id}/${mode}: text on highlight`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('falls back to the default preset in getThemePreset', () => {
    expect(getThemePreset('default').id).toBe('default');
    // Unknown id: runtime guard prevents this, but the helper must stay safe.
    expect(getThemePreset('nope' as never).id).toBe('default');
  });

  it('generates strictly increasing shadow elevation tiers for all presets', () => {
    const css = buildThemePresetCss();
    for (const preset of THEME_PRESETS) {
      if (preset.id === DEFAULT_THEME_PRESET_ID) continue;
      const subtleMatch = css.match(
        new RegExp(`\\[data-theme='${preset.id}'\\][\\s\\S]*?--shadow-opacity: ([0-9.]+);`),
      );
      const elevatedMatch = css.match(
        new RegExp(
          `\\[data-theme='${preset.id}'\\][\\s\\S]*?--app-shadow-elevated: 0 12px 32px hsl\\(var\\(--shadow-color\\) / ([0-9.]+)\\)`,
        ),
      );
      const dialogMatch = css.match(
        new RegExp(
          `\\[data-theme='${preset.id}'\\][\\s\\S]*?--app-shadow-dialog: 0 20px 48px hsl\\(var\\(--shadow-color\\) / ([0-9.]+)\\)`,
        ),
      );
      expect(subtleMatch, `subtle opacity for ${preset.id}`).not.toBeNull();
      expect(elevatedMatch, `elevated opacity for ${preset.id}`).not.toBeNull();
      expect(dialogMatch, `dialog opacity for ${preset.id}`).not.toBeNull();
      const subtle = parseFloat(subtleMatch![1]);
      const elevated = parseFloat(elevatedMatch![1]);
      const dialog = parseFloat(dialogMatch![1]);
      expect(subtle, `subtle < elevated for ${preset.id}`).toBeLessThan(elevated);
      expect(elevated, `elevated < dialog for ${preset.id}`).toBeLessThan(dialog);
    }
  });
});
