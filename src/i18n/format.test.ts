import { beforeAll, describe, expect, it } from 'vitest';
import { formatDistanceToNow } from 'date-fns';
import {
  __resetDateFnsLocaleCacheForTests,
  ensureDateFnsLocaleLoaded,
  formatList,
  getDateFnsLocale,
  hasDateFnsLocaleLoaded,
  parseValidDate,
} from './format';
import { APP_LANGUAGES, changeAppLanguage, ensureLanguageLoaded } from './index';

describe('i18n date-fns lazy locale loader', () => {
  beforeAll(() => {
    __resetDateFnsLocaleCacheForTests();
  });

  it('starts with enUS synchronously cached and falls back to enUS for unloaded locales', () => {
    expect(hasDateFnsLocaleLoaded('en')).toBe(true);
    expect(getDateFnsLocale('en').code).toBe('en-US');

    // Before loading Korean, getDateFnsLocale stays synchronous with enUS fallback.
    expect(hasDateFnsLocaleLoaded('ko')).toBe(false);
    expect(getDateFnsLocale('ko').code).toBe('en-US');
  });

  it('loads and caches a locale on demand via ensureDateFnsLocaleLoaded', async () => {
    const koLocale = await ensureDateFnsLocaleLoaded('ko');
    expect(koLocale.code).toBe('ko');
    expect(hasDateFnsLocaleLoaded('ko')).toBe(true);
    expect(getDateFnsLocale('ko')).toBe(koLocale);
  });

  it('populates date-fns locales via ensureLanguageLoaded and changeAppLanguage for all 11 languages', async () => {
    const sampleDate = new Date(Date.now() - 5 * 60 * 1000);

    await ensureLanguageLoaded('ja');
    expect(hasDateFnsLocaleLoaded('ja')).toBe(true);
    expect(getDateFnsLocale('ja').code).toBe('ja');

    for (const { code } of APP_LANGUAGES) {
      await changeAppLanguage(code);
      expect(hasDateFnsLocaleLoaded(code)).toBe(true);
      const locale = getDateFnsLocale(code);
      expect(locale).toBeDefined();
      const formatted = formatDistanceToNow(sampleDate, { addSuffix: true, locale });
      expect(formatted.length).toBeGreaterThan(0);
    }

    // Verify specific non-English locales map to their distinct date-fns locale codes.
    expect(getDateFnsLocale('zh').code).toBe('zh-CN');
    expect(getDateFnsLocale('zh-TW').code).toBe('zh-TW');
    expect(getDateFnsLocale('pt-BR').code).toBe('pt-BR');
    expect(getDateFnsLocale('ar').code).toBe('ar');
  });
});

describe('parseValidDate', () => {
  it('returns a valid Date for valid Date, timestamp, and string inputs', () => {
    const existing = new Date('2026-01-15T08:30:00Z');
    expect(parseValidDate(existing)).toBe(existing);
    expect(parseValidDate(0)?.getTime()).toBe(0);
    expect(parseValidDate('2026-01-15T08:30:00Z')?.toISOString()).toBe('2026-01-15T08:30:00.000Z');
  });

  it('returns null for missing, empty, or invalid inputs', () => {
    expect(parseValidDate(undefined)).toBeNull();
    expect(parseValidDate(null)).toBeNull();
    expect(parseValidDate('')).toBeNull();
    expect(parseValidDate('not-a-date')).toBeNull();
    expect(parseValidDate(Number.NaN)).toBeNull();
    expect(parseValidDate(Number.POSITIVE_INFINITY)).toBeNull();
    expect(parseValidDate(new Date('invalid'))).toBeNull();
  });
});

describe('formatList', () => {
  it('joins items with locale-aware conjunctions and handles empty lists', () => {
    expect(formatList([], 'en')).toBe('');
    expect(formatList(['local notes', 'AI summary'], 'en')).toBe('local notes and AI summary');
    expect(formatList(['本地笔记', 'AI 摘要'], 'zh')).toBe('本地笔记和AI 摘要');
  });
});
