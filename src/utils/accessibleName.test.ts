import { describe, expect, it } from 'vitest';
import { composeAccessibleName } from './accessibleName';

describe('composeAccessibleName', () => {
  it('combines visible label and context label with visible label first', () => {
    expect(composeAccessibleName('Default', 'Accent color')).toBe('Default, Accent color');
    expect(composeAccessibleName('Keywords', 'Search mode')).toBe('Keywords, Search mode');
  });

  it('normalizes extra whitespace in both visible and context labels', () => {
    expect(composeAccessibleName('  AI   Analysis \n ', '\t AI   analysis   actions  ')).toBe(
      'AI Analysis, AI analysis actions',
    );
  });

  it('returns visible label alone when context is omitted, empty, or whitespace-only', () => {
    expect(composeAccessibleName('Updated')).toBe('Updated');
    expect(composeAccessibleName('Updated', '')).toBe('Updated');
    expect(composeAccessibleName('Updated', '   \t\n  ')).toBe('Updated');
    expect(composeAccessibleName('Updated', null)).toBe('Updated');
  });

  it('returns context label when visible label is empty or nullish', () => {
    expect(composeAccessibleName('', 'Sort order')).toBe('Sort order');
    expect(composeAccessibleName(undefined, 'Sort order')).toBe('Sort order');
    expect(composeAccessibleName(null, '  Sort   order ')).toBe('Sort order');
    expect(composeAccessibleName('', '')).toBe('');
  });

  it('deduplicates redundant context labels case-insensitively', () => {
    expect(composeAccessibleName('Accent color', 'accent color')).toBe('Accent color');
    expect(composeAccessibleName('AI Analysis Actions', 'analysis')).toBe('AI Analysis Actions');
  });

  it('handles CJK and RTL strings without corrupting characters', () => {
    expect(composeAccessibleName('按更新时间', 'Gist 排序方式')).toBe('按更新时间, Gist 排序方式');
    expect(composeAccessibleName('按更新时间', '按更新时间')).toBe('按更新时间');
    expect(composeAccessibleName('الافتراضي', 'لون التمييز')).toBe('الافتراضي, لون التمييز');
  });
});
