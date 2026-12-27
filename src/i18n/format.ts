import { enUS } from 'date-fns/locale/en-US';
import type { Locale } from 'date-fns';
import { languageDefinition, type AppLanguage } from './languages';

const DATE_FNS_LOCALE_LOADERS: Record<Exclude<AppLanguage, 'en'>, () => Promise<Locale>> = {
  zh: () => import('date-fns/locale/zh-CN').then((m) => m.zhCN),
  'zh-TW': () => import('date-fns/locale/zh-TW').then((m) => m.zhTW),
  ja: () => import('date-fns/locale/ja').then((m) => m.ja),
  es: () => import('date-fns/locale/es').then((m) => m.es),
  'pt-BR': () => import('date-fns/locale/pt-BR').then((m) => m.ptBR),
  ru: () => import('date-fns/locale/ru').then((m) => m.ru),
  fr: () => import('date-fns/locale/fr').then((m) => m.fr),
  de: () => import('date-fns/locale/de').then((m) => m.de),
  ko: () => import('date-fns/locale/ko').then((m) => m.ko),
  ar: () => import('date-fns/locale/ar').then((m) => m.ar),
};

const loadedDateFnsLocales = new Map<AppLanguage, Locale>([['en', enUS]]);
const pendingDateFnsLocales = new Map<AppLanguage, Promise<Locale>>();

/** 按需装载并缓存指定语言的 date-fns locale，失败时回退 enUS。 */
export async function ensureDateFnsLocaleLoaded(language: AppLanguage): Promise<Locale> {
  const cached = loadedDateFnsLocales.get(language);
  if (cached) return cached;

  const pending = pendingDateFnsLocales.get(language);
  if (pending) return pending;

  if (language === 'en') {
    loadedDateFnsLocales.set('en', enUS);
    return enUS;
  }

  const loader = DATE_FNS_LOCALE_LOADERS[language];
  if (!loader) {
    return enUS;
  }

  const promise = loader()
    .then((locale) => {
      loadedDateFnsLocales.set(language, locale);
      return locale;
    })
    .catch(() => enUS)
    .finally(() => {
      pendingDateFnsLocales.delete(language);
    });

  pendingDateFnsLocales.set(language, promise);
  return promise;
}

/** 仅供测试/诊断判断某语言的 date-fns locale 是否已进入同步缓存。 */
export function hasDateFnsLocaleLoaded(language: AppLanguage): boolean {
  return loadedDateFnsLocales.has(language);
}

/** 仅供测试重置 date-fns locale 缓存，恢复到仅预置 enUS 的冷启动状态。 */
export function __resetDateFnsLocaleCacheForTests(): void {
  loadedDateFnsLocales.clear();
  loadedDateFnsLocales.set('en', enUS);
  pendingDateFnsLocales.clear();
}

/** date-fns locale 映射：保持同步读取，未装载时回退 enUS。 */
export function getDateFnsLocale(language: AppLanguage): Locale {
  return loadedDateFnsLocales.get(language) ?? enUS;
}

/** Intl 用的 BCP 47 tag。 */
export const getIntlLocale = (language: AppLanguage): string =>
  languageDefinition(language).intlLocale;

/** 按当前语言格式化数字（替代无 locale 的裸 toLocaleString）。 */
export const formatNumber = (value: number, language: AppLanguage): string =>
  value.toLocaleString(getIntlLocale(language));

/** 按当前语言格式化字符串列表（如确认框中的本地资产清单）。 */
export const formatList = (items: readonly string[], language: AppLanguage): string => {
  if (items.length === 0) return '';
  if (typeof Intl.ListFormat === 'function') {
    return new Intl.ListFormat(getIntlLocale(language), {
      style: 'long',
      type: 'conjunction',
    }).format(items);
  }
  return items.join(', ');
};

/** 将日期输入解析为有效 Date，缺失、空串或非法值时返回 null，避免 Intl.DateTimeFormat 抛出 RangeError。 */
export const parseValidDate = (value: Date | number | string | null | undefined): Date | null => {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** 按当前语言格式化日期（替代无 locale 的裸 toLocaleDateString）。 */
export const formatDate = (
  date: Date | number,
  language: AppLanguage,
  options?: Intl.DateTimeFormatOptions,
): string =>
  new Intl.DateTimeFormat(getIntlLocale(language), options ?? { dateStyle: 'medium' }).format(date);
