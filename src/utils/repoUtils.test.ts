import { describe, expect, it, vi } from 'vitest';
import type { Category, Repository } from '../types';
import * as categoryUtils from './categoryUtils';
import { isRepoCustomized } from './repoUtils';

const allCategories: Category[] = [
  { id: 'all', name: '全部分类', icon: 'folder', keywords: [] },
  { id: 'ai', name: 'AI/机器学习', icon: 'bot', keywords: ['AI', '机器学习'] },
  { id: 'web', name: 'Web应用', icon: 'globe', keywords: ['Web', 'react'] },
];

const baseRepo: Repository = {
  id: 1,
  name: 'demo-web',
  full_name: 'owner/demo-web',
  description: 'A React web application',
  html_url: 'https://github.com/owner/demo-web',
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: ['react', 'frontend'],
  ai_tags: ['AI', 'LLM'],
  ai_summary: 'Generated frontend summary',
};

describe('isRepoCustomized', () => {
  it('returns false when no custom fields are set', () => {
    expect(isRepoCustomized(baseRepo, allCategories)).toBe(false);
  });

  it('returns false when only category_locked is true without custom edits', () => {
    expect(isRepoCustomized({ ...baseRepo, category_locked: true }, allCategories)).toBe(false);
  });

  describe('custom_description branch', () => {
    it('returns true when custom_description is explicitly empty', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_description: '' }, allCategories)).toBe(true);
      expect(isRepoCustomized({ ...baseRepo, custom_description: '   ' }, allCategories)).toBe(
        true,
      );
    });

    it('returns false when custom_description matches description or ai_summary after trimming', () => {
      expect(
        isRepoCustomized(
          { ...baseRepo, custom_description: '  A React web application  ' },
          allCategories,
        ),
      ).toBe(false);
      expect(
        isRepoCustomized(
          { ...baseRepo, custom_description: ' Generated frontend summary ' },
          allCategories,
        ),
      ).toBe(false);
    });

    it('returns true when custom_description differs from both description and ai_summary', () => {
      expect(
        isRepoCustomized(
          { ...baseRepo, custom_description: 'User edited description' },
          allCategories,
        ),
      ).toBe(true);
    });
  });

  describe('custom_tags branch', () => {
    it('returns true when custom_tags is explicitly empty array', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_tags: [] }, allCategories)).toBe(true);
    });

    it('returns false when custom_tags matches ai_tags regardless of order', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_tags: ['AI', 'LLM'] }, allCategories)).toBe(
        false,
      );
      expect(isRepoCustomized({ ...baseRepo, custom_tags: ['LLM', 'AI'] }, allCategories)).toBe(
        false,
      );
    });

    it('returns false when custom_tags matches topics regardless of order', () => {
      expect(
        isRepoCustomized({ ...baseRepo, custom_tags: ['frontend', 'react'] }, allCategories),
      ).toBe(false);
    });

    it('returns true when custom_tags differs from both ai_tags and topics', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_tags: ['custom-tag'] }, allCategories)).toBe(
        true,
      );
      expect(isRepoCustomized({ ...baseRepo, custom_tags: ['AI', 'other'] }, allCategories)).toBe(
        true,
      );
    });

    it('handles single-element and duplicate multiset tag arrays accurately', () => {
      const singleAiRepo: Repository = { ...baseRepo, ai_tags: ['AI'], topics: ['react'] };
      expect(isRepoCustomized({ ...singleAiRepo, custom_tags: ['AI'] }, allCategories)).toBe(false);
      expect(isRepoCustomized({ ...singleAiRepo, custom_tags: ['Web'] }, allCategories)).toBe(true);

      const multisetRepo: Repository = { ...baseRepo, ai_tags: ['AI', 'AI', 'LLM'], topics: [] };
      expect(
        isRepoCustomized({ ...multisetRepo, custom_tags: ['LLM', 'AI', 'AI'] }, allCategories),
      ).toBe(false);
      expect(
        isRepoCustomized({ ...multisetRepo, custom_tags: ['AI', 'LLM', 'LLM'] }, allCategories),
      ).toBe(true);
    });
  });

  describe('custom_category branch', () => {
    it('returns true when custom_category is explicitly empty string', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_category: '' }, allCategories)).toBe(true);
    });

    it('returns false when custom_category matches AI inferred category', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_category: 'AI/机器学习' }, allCategories)).toBe(
        false,
      );
    });

    it('returns false when custom_category matches default inferred category', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_category: 'Web应用' }, allCategories)).toBe(
        false,
      );
    });

    it('falls back to default category when ai_tags is empty', () => {
      const noAiTagsRepo: Repository = { ...baseRepo, ai_tags: [] };
      expect(isRepoCustomized({ ...noAiTagsRepo, custom_category: 'Web应用' }, allCategories)).toBe(
        false,
      );
      expect(
        isRepoCustomized({ ...noAiTagsRepo, custom_category: 'AI/机器学习' }, allCategories),
      ).toBe(true);
    });

    it('returns true when custom_category matches neither AI nor default category', () => {
      expect(isRepoCustomized({ ...baseRepo, custom_category: '开发工具' }, allCategories)).toBe(
        true,
      );
    });

    it('returns false when category_locked is true and custom_category matches AI or default category', () => {
      expect(
        isRepoCustomized(
          { ...baseRepo, custom_category: 'AI/机器学习', category_locked: true },
          allCategories,
        ),
      ).toBe(false);
      expect(
        isRepoCustomized(
          { ...baseRepo, custom_category: 'Web应用', category_locked: true },
          allCategories,
        ),
      ).toBe(false);
    });
  });

  describe('short-circuit behavior', () => {
    it('skips category inference when custom_description, custom_tags, or custom_category short-circuits', () => {
      const aiSpy = vi.spyOn(categoryUtils, 'getAICategory');
      const defaultSpy = vi.spyOn(categoryUtils, 'getDefaultCategory');
      try {
        expect(isRepoCustomized({ ...baseRepo, custom_description: 'Edited' }, allCategories)).toBe(
          true,
        );
        expect(isRepoCustomized({ ...baseRepo, custom_tags: ['other'] }, allCategories)).toBe(true);
        expect(isRepoCustomized(baseRepo, allCategories)).toBe(false);
        expect(isRepoCustomized({ ...baseRepo, custom_category: '' }, allCategories)).toBe(true);
        expect(aiSpy).not.toHaveBeenCalled();
        expect(defaultSpy).not.toHaveBeenCalled();

        expect(
          isRepoCustomized({ ...baseRepo, custom_category: 'AI/机器学习' }, allCategories),
        ).toBe(false);
        expect(aiSpy).toHaveBeenCalledTimes(1);
        expect(defaultSpy).not.toHaveBeenCalled();

        expect(isRepoCustomized({ ...baseRepo, custom_category: 'Web应用' }, allCategories)).toBe(
          false,
        );
        expect(aiSpy).toHaveBeenCalledTimes(2);
        expect(defaultSpy).toHaveBeenCalledTimes(1);
      } finally {
        aiSpy.mockRestore();
        defaultSpy.mockRestore();
      }
    });
  });
});
