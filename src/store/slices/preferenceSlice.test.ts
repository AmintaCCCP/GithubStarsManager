import { describe, expect, it } from 'vitest';
import { createPreferenceSlice } from './preferenceSlice';
import { cloneDefaultThemeTokens } from '../../utils/themeTokens';

const createStore = () => {
  let state: {
    themeTokens: ReturnType<typeof cloneDefaultThemeTokens>;
    updateNotification: {
      version: string;
      releaseDate: string;
      changelog: string[];
      downloadUrl: string;
      dismissed: boolean;
    } | null;
    updatePromptDismissedVersion: string | null;
  } = {
    themeTokens: cloneDefaultThemeTokens(),
    updateNotification: null,
    updatePromptDismissedVersion: null,
  };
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

describe('preferenceSlice update notification actions', () => {
  const sampleNotification = {
    version: '1.5.0',
    releaseDate: '2026-06-01',
    changelog: ['Added unified update modal'],
    downloadUrl: 'https://example.com/v1.5.0',
    dismissed: false,
  };

  it('dismissUpdateNotification hides banner while preserving available version metadata', () => {
    const { slice, get } = createStore();
    slice.setUpdateNotification(sampleNotification);
    slice.dismissUpdateNotification();

    expect(get().updateNotification).toEqual({
      ...sampleNotification,
      dismissed: true,
    });
    expect(get().updatePromptDismissedVersion).toBeNull();
  });

  it('setUpdatePromptDismissedVersion persists ignored version and hides matching banner', () => {
    const { slice, get } = createStore();
    slice.setUpdateNotification(sampleNotification);
    slice.setUpdatePromptDismissedVersion('1.5.0');

    expect(get().updatePromptDismissedVersion).toBe('1.5.0');
    expect(get().updateNotification?.dismissed).toBe(true);
  });
});
