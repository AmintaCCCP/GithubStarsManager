import { describe, expect, it } from 'vitest';
import { createPreferenceSlice } from './preferenceSlice';
import { cloneDefaultThemeTokens } from '../../utils/themeTokens';

const createStore = () => {
  let state = { themeTokens: cloneDefaultThemeTokens() };
  const set = (partial: unknown) => {
    const next =
      typeof partial === 'function'
        ? (partial as (s: typeof state) => Partial<typeof state>)(state)
        : (partial as Partial<typeof state>);
    state = { ...state, ...next };
  };
  const slice = createPreferenceSlice(set as never, (() => state) as never);
  return { slice, get: () => state };
};

describe('preferenceSlice theme token actions', () => {
  it('updateThemeTokens deep-merges colors per mode and keeps the other mode intact', () => {
    const { slice, get } = createStore();
    slice.updateThemeTokens({
      colors: {
        light: { ...get().themeTokens.colors.light, accentColor: '#2563eb' },
        dark: { ...get().themeTokens.colors.dark },
      },
    } as never);

    // A sparse patch touching only one dark-mode key must not drop light mode.
    (slice.updateThemeTokens as (patch: unknown) => void)({
      colors: { dark: { accentColor: '#16a34a' } },
    });

    expect(get().themeTokens.colors.dark.accentColor).toBe('#16a34a');
    expect(get().themeTokens.colors.light.accentColor).toBe('#2563eb');
  });

  it('setThemeModeColor updates only the targeted mode and key', () => {
    const { slice, get } = createStore();
    slice.setThemeModeColor('dark', 'surfaceColor', '#112233');
    slice.setThemeModeColor('light', 'accentColor', '#445566');
    slice.setThemeModeColor('dark', 'borderColor', '#bad');

    expect(get().themeTokens.colors.dark).toEqual({
      accentColor: null,
      backgroundColor: null,
      surfaceColor: '#112233',
      textColor: null,
      borderColor: null,
    });
    expect(get().themeTokens.colors.light.accentColor).toBe('#445566');
    expect(get().themeTokens.colors.light.surfaceColor).toBeNull();
    expect(get().themeTokens.fontScale).toBe(1);
  });
});
