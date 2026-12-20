export const cleanTranslatedText = (text: string): string => {
  if (!text) return text;

  let cleaned = text;

  cleaned = cleaned.replace(/\u200B/g, '');
  cleaned = cleaned.replace(/\u200C/g, '');
  cleaned = cleaned.replace(/\u200D/g, '');
  cleaned = cleaned.replace(/\uFEFF/g, '');
  cleaned = cleaned.replace(/\u00A0/g, ' ');

  cleaned = cleaned.replace(/[\uFF08\uFF09]/g, (match) =>
    match === '\uFF08' ? '(' : ')'
  );
  cleaned = cleaned.replace(/[\uFF3B\uFF3D]/g, (match) =>
    match === '\uFF3B' ? '[' : ']'
  );
  cleaned = cleaned.replace(/\uFF1A/g, ':');
  cleaned = cleaned.replace(/\uFF0C/g, ',');
  cleaned = cleaned.replace(/\uFF1B/g, ';');
  cleaned = cleaned.replace(/\uFF01/g, '!');
  cleaned = cleaned.replace(/\uFF1F/g, '?');
  cleaned = cleaned.replace(/\u3001/g, ',');

  return cleaned;
};

export type DetectedLanguage =
  | 'zh'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'ru'
  | 'pt'
  | 'unknown';

const LANGUAGE_PATTERNS: { lang: DetectedLanguage; regex: RegExp }[] = [
  { lang: 'zh', regex: /[\u4e00-\u9fa5]/g },
  { lang: 'ja', regex: /[\u3040-\u309F\u30A0-\u30FF]/g },
  { lang: 'ko', regex: /[\uAC00-\uD7AF\u1100-\u11FF]/g },
  { lang: 'ru', regex: /[\u0400-\u04FF]/g },
  { lang: 'en', regex: /[a-zA-Z]/g },
];

export const detectLanguage = (content: string): DetectedLanguage => {
  const scores: { lang: DetectedLanguage; count: number }[] = [];

  for (const { lang, regex } of LANGUAGE_PATTERNS) {
    const matches = content.match(regex);
    scores.push({ lang, count: matches ? matches.length : 0 });
  }

  scores.sort((a, b) => b.count - a.count);

  const top = scores[0];
  if (!top || top.count === 0) {
    return 'unknown';
  }

  return top.lang;
};

export const getTranslateDirection = (
  detected: DetectedLanguage,
  target: AppLanguage
): { from?: string; to: string } => {
  if (detected === 'unknown') {
    return { to: target };
  }
  return {
    from: detected,
    to: target,
  };
};import type { AppLanguage } from '../i18n/languages';

