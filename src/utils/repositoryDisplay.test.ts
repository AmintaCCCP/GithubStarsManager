import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANGUAGE_COLOR,
  LANGUAGE_COLORS,
  formatNumber,
  getLanguageColor,
} from './repositoryDisplay';

describe('repositoryDisplay', () => {
  describe('formatNumber', () => {
    it('formats numbers below 1000 as plain integers', () => {
      expect(formatNumber(0)).toBe('0');
      expect(formatNumber(42)).toBe('42');
      expect(formatNumber(999)).toBe('999');
    });

    it('formats numbers >= 1000 with one decimal K suffix', () => {
      expect(formatNumber(1000)).toBe('1.0K');
      expect(formatNumber(1234)).toBe('1.2K');
      expect(formatNumber(12500)).toBe('12.5K');
    });
  });

  describe('getLanguageColor', () => {
    it('returns known colors including Vue and React', () => {
      expect(getLanguageColor('TypeScript')).toBe(LANGUAGE_COLORS.TypeScript);
      expect(getLanguageColor('Vue')).toBe('#4FC08D');
      expect(getLanguageColor('React')).toBe('#61DAFB');
    });

    it('returns the default color for null, undefined, or unknown languages', () => {
      expect(getLanguageColor(null)).toBe(DEFAULT_LANGUAGE_COLOR);
      expect(getLanguageColor(undefined)).toBe(DEFAULT_LANGUAGE_COLOR);
      expect(getLanguageColor('Brainfuck')).toBe(DEFAULT_LANGUAGE_COLOR);
    });
  });
});
