import { describe, expect, it, vi } from 'vitest';
import type { Category, Repository } from '../types';
import {
  getAICategory,
  getDefaultCategory,
  getEffectiveTags,
  matchesCategory,
  filterRepositoriesByCategory,
  countRepositoriesByCategory,
  resolveCategoryAssignment,
  buildCategoryHints,
  containsCategoryKeyword,
} from './categoryUtils';
import * as categoryI18n from '../constants/categoryI18n';
import { categoryExtraKeywords } from '../constants/categoryI18n';

const aiCategory: Category = {
  id: 'ai',
  name: 'AI/机器学习',
  icon: 'bot',
  keywords: ['AI', '机器学习'],
};

const webCategory: Category = {
  id: 'web',
  name: 'Web应用',
  icon: 'globe',
  keywords: ['Web'],
};

const baseRepository: Repository = {
  id: 1,
  name: 'demo',
  full_name: 'owner/demo',
  description: null,
  html_url: 'https://github.com/owner/demo',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: [],
  ai_tags: ['AI/机器学习'],
};

describe('getEffectiveTags', () => {
  it('prioritizes non-empty custom tags', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['我的项目'],
      ai_tags: ['AI/机器学习'],
      topics: ['web'],
    };
    expect(getEffectiveTags(repository)).toEqual(['我的项目']);
  });

  it('falls back to AI tags when custom tags are empty', () => {
    const repository = {
      ...baseRepository,
      custom_tags: [],
      ai_tags: ['AI/机器学习'],
      topics: ['web'],
    };
    expect(getEffectiveTags(repository)).toEqual(['AI/机器学习']);
  });

  it('falls back to topics when custom and AI tags are empty', () => {
    const repository = {
      ...baseRepository,
      custom_tags: [],
      ai_tags: [],
      topics: ['machine-learning'],
    };
    expect(getEffectiveTags(repository)).toEqual(['machine-learning']);
  });

  it('ignores whitespace-only custom tags and falls back to AI tags', () => {
    const repository = {
      ...baseRepository,
      custom_tags: [' ', '  '],
      ai_tags: ['AI/机器学习'],
      topics: ['web'],
    };
    expect(getEffectiveTags(repository)).toEqual(['AI/机器学习']);
  });

  it('ignores whitespace-only AI tags and falls back to topics', () => {
    const repository = {
      ...baseRepository,
      custom_tags: [''],
      ai_tags: [' ', ''],
      topics: ['machine-learning'],
    };
    expect(getEffectiveTags(repository)).toEqual(['machine-learning']);
  });

  it('returns empty array when all sources contain only whitespace tags', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['   '],
      ai_tags: [' '],
      topics: [' ', ''],
    };
    expect(getEffectiveTags(repository)).toEqual([]);
  });
});

describe('matchesCategory', () => {
  it('uses AI tags when custom_category is undefined', () => {
    expect(matchesCategory(baseRepository, aiCategory)).toBe(true);
  });

  it('uses AI tags when legacy backend data has custom_category null', () => {
    const legacyRepository = {
      ...baseRepository,
      custom_category: null,
    } as unknown as Repository;

    expect(matchesCategory(legacyRepository, aiCategory)).toBe(true);
  });

  it('does not match any category when custom_category is explicitly empty', () => {
    const repository = {
      ...baseRepository,
      custom_category: '',
    };

    expect(matchesCategory(repository, aiCategory)).toBe(false);
  });

  it('re-matches by tags when custom_category is set but not locked (AI-derived value)', () => {
    const repository = {
      ...baseRepository,
      custom_category: 'Web应用',
    };

    expect(matchesCategory(repository, aiCategory)).toBe(true);
    expect(matchesCategory(repository, webCategory)).toBe(false);
  });

  it.each(['legacy', 'effective'] as const)(
    'keeps legacy behavior for AI tags in %s mode when no custom tags',
    (mode) => {
      expect(matchesCategory(baseRepository, aiCategory, mode)).toBe(true);
    },
  );

  it('does not treat whitespace-only AI tags as a match in legacy mode', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
      custom_tags: undefined,
      ai_tags: [' ', '  '],
      topics: [],
    };
    expect(matchesCategory(repository, aiCategory, 'legacy')).toBe(false);
  });

  it('does not match when ai_tags contain only blanks in effective mode', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
      custom_tags: [],
      ai_tags: ['   '],
      topics: [],
    };
    expect(matchesCategory(repository, aiCategory, 'effective')).toBe(false);
  });

  it('does not match in legacy mode when execute effective custom tags do not overlap', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['我的项目'],
      ai_tags: ['AI/机器学习'],
    };
    expect(matchesCategory(repository, aiCategory, 'legacy')).toBe(true);
  });

  it('matches via custom tags in effective mode', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['前端'],
      ai_tags: ['AI/机器学习'],
    };
    const frontendCategory: Category = {
      id: 'frontend',
      name: '前端',
      icon: 'code',
      keywords: ['前端'],
    };
    expect(matchesCategory(repository, frontendCategory, 'effective')).toBe(true);
    expect(matchesCategory(repository, aiCategory, 'effective')).toBe(false);
  });

  it('uses custom tags even without AI tags in effective mode', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['前端'],
      ai_tags: undefined,
    };
    const frontendCategory: Category = {
      id: 'frontend',
      name: '前端',
      icon: 'code',
      keywords: ['前端'],
    };
    expect(matchesCategory(repository, frontendCategory, 'effective')).toBe(true);
  });

  it('matches a custom category with empty keywords by name in effective mode', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['我的项目'],
      ai_tags: ['AI/机器学习'],
    };
    const myProjects: Category = {
      id: 'custom-1',
      name: '我的项目',
      icon: '📁',
      keywords: [],
      isCustom: true,
    };
    expect(matchesCategory(repository, myProjects, 'effective')).toBe(true);
  });

  it('does not match default categories by name in effective mode', () => {
    const repository = {
      ...baseRepository,
      custom_tags: ['AI'],
      ai_tags: ['AI/机器学习'],
    };
    // 自定义标签只按关键词匹配默认分类，默认分类名不参与匹配
    expect(matchesCategory(repository, aiCategory, 'effective')).toBe(true);
    expect(matchesCategory(repository, webCategory, 'effective')).toBe(false);
  });
});

describe('resolveCategoryAssignment', () => {
  const customCategory: Category = {
    id: 'custom-1',
    name: '我的项目',
    icon: '📁',
    keywords: [],
    isCustom: true,
  };

  const categories: Category[] = [aiCategory, webCategory, customCategory];

  it('recomputes an unlocked custom_category from tags (AI-derived value)', () => {
    const repository = {
      ...baseRepository,
      custom_category: '我的项目',
      custom_tags: ['我的项目'],
    };
    // 未锁定的 custom_category 视为 AI 分析写入的值，重新计算而非直接保留
    expect(resolveCategoryAssignment(repository, ['AI/机器学习'], categories)).toBe(undefined);
  });

  it('preserves a locked valid custom_category', () => {
    const repository = {
      ...baseRepository,
      custom_category: '我的项目',
      custom_tags: ['我的项目'],
      category_locked: true,
    };
    expect(resolveCategoryAssignment(repository, ['AI/机器学习'], categories)).toBe('我的项目');
  });

  it('preserves an explicitly empty custom_category', () => {
    const repository = {
      ...baseRepository,
      custom_category: '',
    };
    expect(resolveCategoryAssignment(repository, ['AI/机器学习'], categories)).toBe('');
  });

  it('does not clear custom_category when locked even without tags', () => {
    const repository = {
      ...baseRepository,
      custom_category: '我的项目',
      category_locked: true,
    };
    expect(resolveCategoryAssignment(repository, [], categories)).toBe('我的项目');
  });

  it('assigns a custom category when AI tag contains the category name', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, ['我的项目'], categories)).toBe('我的项目');
  });

  it('assigns a custom category when the category name contains the AI tag', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, ['项目'], categories)).toBe('我的项目');
  });

  it('returns undefined when AI tags match a default category and no custom assignment exists', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, ['Web应用'], categories)).toBe(undefined);
  });

  it('does not match by name substring for default categories', () => {
    const repository = {
      ...baseRepository,
      custom_category: undefined,
    };
    // "应用" 是默认分类 "Web应用" 的子串，但默认分类仅精确匹配名称
    expect(resolveCategoryAssignment(repository, ['应用'], categories)).toBe(undefined);
  });
});

describe('resolveCategoryAssignment metadata fallback for custom categories', () => {
  const customSkills: Category = {
    id: 'custom-skills',
    name: 'skills',
    icon: '💡',
    keywords: ['Skills', '技能', 'skill'],
    isCustom: true,
  };

  it('assigns skills category via metadata when AI tags miss the custom name', () => {
    const repository = {
      ...baseRepository,
      full_name: 'Leonxlnx/taste-skill',
      name: 'taste-skill',
      description: 'Taste-Skill - gives your AI good taste',
      language: 'JavaScript',
      topics: ['agent', 'ai', 'skill', 'skills', 'vibecoding'],
      custom_category: undefined,
    };
    // AI 返回通用标签，仅通过 topics 中的 skill/skills 命中自定义分类
    expect(
      resolveCategoryAssignment(
        repository,
        ['AI/机器学习', '开发工具', '效率工具'],
        [customSkills, aiCategory],
      ),
    ).toBe('skills');
  });

  it('assigns skills category for pm-skills repo (topics match keywords)', () => {
    const repository = {
      ...baseRepository,
      full_name: 'phuryn/pm-skills',
      name: 'pm-skills',
      description: 'PM Skills Marketplace: 100+ agentic skills',
      language: '',
      topics: ['agent-skills', 'agentic-skills', 'claude-code-plugins', 'product-management'],
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, ['开发工具'], [customSkills, aiCategory])).toBe(
      'skills',
    );
  });

  it('assigns custom category via description even without topics', () => {
    const repository = {
      ...baseRepository,
      full_name: 'acme/skill-pack',
      name: 'skill-pack',
      description: '提供 30+ 技能插件库',
      language: 'TypeScript',
      topics: [],
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, [], [customSkills, aiCategory])).toBe('skills');
  });

  it('preserves a locked custom_category despite metadata fallback', () => {
    const repository = {
      ...baseRepository,
      full_name: 'phuryn/pm-skills',
      name: 'pm-skills',
      description: 'PM Skills Marketplace',
      language: '',
      topics: ['agent-skills'],
      custom_category: 'Web应用',
      category_locked: true,
    };
    expect(
      resolveCategoryAssignment(
        repository,
        ['AI/机器学习'],
        [customSkills, aiCategory, webCategory],
      ),
    ).toBe('Web应用');
  });

  it('recomputes an unlocked custom_category via metadata fallback', () => {
    const repository = {
      ...baseRepository,
      full_name: 'phuryn/pm-skills',
      name: 'pm-skills',
      description: 'PM Skills Marketplace',
      language: '',
      topics: ['agent-skills'],
      custom_category: 'Web应用',
      category_locked: false,
    };
    // 未锁定的旧值视为 AI 写入，重新按元数据兜底计算
    expect(
      resolveCategoryAssignment(
        repository,
        ['AI/机器学习'],
        [customSkills, aiCategory, webCategory],
      ),
    ).toBe('skills');
  });

  it('preserves explicitly cleared custom_category despite metadata fallback', () => {
    const repository = {
      ...baseRepository,
      full_name: 'phuryn/pm-skills',
      name: 'pm-skills',
      description: 'PM Skills Marketplace',
      language: '',
      topics: ['agent-skills'],
      custom_category: '',
    };
    expect(resolveCategoryAssignment(repository, [], [customSkills, aiCategory])).toBe('');
  });

  it('keeps default category behavior when no custom metadata matches', () => {
    const repository = {
      ...baseRepository,
      full_name: 'foo/demo-app',
      name: 'demo-app',
      description: 'A web demo',
      language: 'JavaScript',
      topics: ['web'],
      custom_category: undefined,
    };
    expect(
      resolveCategoryAssignment(repository, ['Web应用'], [customSkills, aiCategory, webCategory]),
    ).toBe(undefined);
  });
});

describe('resolveCategoryAssignment with real repositories and other custom categories', () => {
  // 真实仓库元数据（来自 GitHub API 抓取，离线固化防 flaky）
  const customDataAnalysis: Category = {
    id: 'custom-data',
    name: '数据分析',
    icon: '📊',
    keywords: ['data-analysis', '数据分析', 'pandas'],
    isCustom: true,
  };
  const customCli: Category = {
    id: 'custom-cli',
    name: '命令行工具',
    icon: '🖥',
    keywords: ['cli', '命令行', 'terminal'],
    isCustom: true,
  };

  it('classifies pandas-dev/pandas to custom 数据分析 via topics', () => {
    const pandas = {
      ...baseRepository,
      id: 2,
      full_name: 'pandas-dev/pandas',
      name: 'pandas',
      description: 'Flexible and powerful data analysis / manipulation library for Python',
      language: 'Python',
      topics: ['alignment', 'data-analysis', 'data-science', 'flexible', 'pandas', 'python'],
      custom_category: undefined,
    };
    expect(
      resolveCategoryAssignment(
        pandas,
        ['AI/机器学习'],
        [customDataAnalysis, customCli, aiCategory],
      ),
    ).toBe('数据分析');
  });

  it('classifies cli/cli to custom 命令行工具 via topics', () => {
    const repository = {
      ...baseRepository,
      id: 3,
      full_name: 'cli/cli',
      name: 'cli',
      description: 'GitHub official command line tool',
      language: 'Go',
      topics: ['cli', 'git', 'github-api-v4', 'golang'],
      custom_category: undefined,
    };
    expect(
      resolveCategoryAssignment(
        repository,
        ['开发工具'],
        [customCli, customDataAnalysis, aiCategory],
      ),
    ).toBe('命令行工具');
  });
});

describe('buildCategoryHints', () => {
  it('builds hint text with keywords', () => {
    const categories: Category[] = [
      { id: 'c1', name: 'skills', icon: '💡', keywords: ['Skill', '技能'], isCustom: true },
      { id: 'c2', name: '数据分析', icon: '📊', keywords: ['pandas'], isCustom: true },
    ];
    expect(buildCategoryHints(categories)).toContain('skills');
    expect(buildCategoryHints(categories)).toContain('技能');
    expect(buildCategoryHints(categories)).toContain('数据分析');
  });

  it('returns empty string when no custom categories', () => {
    expect(buildCategoryHints([aiCategory])).toBe('');
  });

  it('handles categories without keywords', () => {
    const categories: Category[] = [
      { id: 'c1', name: '我的项目', icon: '📁', keywords: [], isCustom: true },
    ];
    expect(buildCategoryHints(categories)).toContain('我的项目');
  });

  it('normalizes whitespace-only keywords out of hint text', () => {
    const categories: Category[] = [
      { id: 'c1', name: 'skills', icon: '💡', keywords: [' ', '  ', 'Skill'], isCustom: true },
    ];
    // 仅保留有效关键词，生成精确的提示文本
    expect(buildCategoryHints(categories)).toBe('skills（Skill）');
  });
});

describe('resolveCategoryAssignment whitespace-keyword regression', () => {
  const whitespaceCategory: Category = {
    id: 'custom-whitespace',
    name: '空关键词',
    icon: '⚠️',
    keywords: [' ', '  ', ''],
    isCustom: true,
  };

  it('does not match every repository when keywords are whitespace-only', () => {
    const repository = {
      ...baseRepository,
      full_name: 'foo/demo-app',
      name: 'demo-app',
      description: 'A web demo',
      language: 'JavaScript',
      topics: ['web'],
      custom_category: undefined,
    };
    // 关键词全部为空白时应回退到分类名匹配，仓库名不含该分类名 → 不命中
    expect(
      resolveCategoryAssignment(
        repository,
        ['Web应用'],
        [whitespaceCategory, aiCategory, webCategory],
      ),
    ).toBe(undefined);
  });

  it('matches by name via fallback when keywords are whitespace-only and name is present in repo text', () => {
    const repository = {
      ...baseRepository,
      full_name: 'acme/empty-category',
      name: 'empty-category',
      description: '空关键词 demo app',
      language: 'JavaScript',
      topics: [],
      custom_category: undefined,
    };
    expect(
      resolveCategoryAssignment(
        repository,
        ['Web应用'],
        [whitespaceCategory, aiCategory, webCategory],
      ),
    ).toBe('空关键词');
  });

  it('matches via a genuine non-whitespace keyword among whitespace keywords', () => {
    const category: Category = {
      id: 'custom-mixed',
      name: '数据分析',
      icon: '📊',
      keywords: ['  ', ' pandas ', ''],
      isCustom: true,
    };
    const repository = {
      ...baseRepository,
      full_name: 'acme/pandas-playground',
      name: 'pandas-playground',
      description: 'Data science repo',
      language: 'Python',
      topics: [],
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, [], [category, aiCategory])).toBe('数据分析');
  });
});

describe('resolveCategoryAssignment summary-only metadata match', () => {
  const customSkills: Category = {
    id: 'custom-skills',
    name: 'skills',
    icon: '💡',
    keywords: ['Skills', '技能'],
    isCustom: true,
  };

  it('assigns a custom category matched only by the freshly generated ai_summary', () => {
    const repository = {
      ...baseRepository,
      full_name: 'leon/repo',
      name: 'repo',
      description: 'Generic CLI tool',
      language: 'Go',
      topics: [],
      ai_summary: 'A curated collection of reusable agent skills and prompt libraries',
      custom_category: undefined,
    };
    // name/description/topics 均不含 skills，仅 ai_summary 命中
    expect(resolveCategoryAssignment(repository, ['开发工具'], [customSkills, aiCategory])).toBe(
      'skills',
    );
  });

  it('does not assign via ai_summary when the summary contains no matching keyword', () => {
    const repository = {
      ...baseRepository,
      full_name: 'leon/repo',
      name: 'repo',
      description: 'Generic CLI tool',
      language: 'Go',
      topics: [],
      ai_summary: 'A minimal HTTP server written in Go',
      custom_category: undefined,
    };
    expect(resolveCategoryAssignment(repository, ['开发工具'], [customSkills, aiCategory])).toBe(
      undefined,
    );
  });
});

describe('category keyword direction', () => {
  const gameCategory: Category = {
    id: 'game',
    name: '游戏',
    icon: '🎮',
    keywords: ['游戏', 'game', 'gaming', 'unity', 'unreal', 'godot'],
  };

  it.each(['legacy', 'effective'] as const)(
    'does not classify Go tags as Godot in %s mode',
    (mode) => {
      const repository = { ...baseRepository, ai_tags: ['Go'] };
      expect(matchesCategory(repository, gameCategory, mode)).toBe(false);
      expect(getAICategory(repository, [gameCategory])).toBe('');
    },
  );

  it('does not classify Go topics as Godot', () => {
    const repository = { ...baseRepository, ai_tags: [], topics: ['go', 'docker'] };
    expect(matchesCategory(repository, gameCategory, 'effective')).toBe(false);
  });

  it.each(['godot', 'godot-engine', 'gaming', '游戏开发'])(
    'keeps matching relevant tag %s',
    (tag) => {
      const repository = { ...baseRepository, ai_tags: [tag] };
      expect(matchesCategory(repository, gameCategory, 'effective')).toBe(true);
      expect(getAICategory(repository, [gameCategory])).toBe('游戏');
    },
  );

  it('does not assign a custom Godot category to Go tags', () => {
    const category = { ...gameCategory, isCustom: true };
    expect(resolveCategoryAssignment(baseRepository, ['Go'], [category])).toBeUndefined();
  });

  it('preserves a locked manual game category', () => {
    const repository = {
      ...baseRepository,
      ai_tags: ['Go'],
      custom_category: '游戏',
      category_locked: true,
    };
    expect(matchesCategory(repository, gameCategory, 'effective')).toBe(true);
  });
});

describe('Arabic keyword word-end guard', () => {
  const educationCategory: Category = {
    id: 'education',
    name: 'التعليم',
    icon: '📚',
    keywords: ['education', 'learning', ...categoryExtraKeywords('education', 'ar')],
  };

  it.each(['legacy', 'effective'] as const)(
    'does not classify installation instructions as Education in %s mode',
    (mode) => {
      const repository = { ...baseRepository, ai_tags: ['تعليمات التثبيت'] };
      expect(matchesCategory(repository, educationCategory, mode)).toBe(false);
      expect(getAICategory(repository, [educationCategory])).toBe('');
    },
  );

  it.each(['تعليم', 'التعليم', 'منصة تعليمية', 'محتوى تعليمي'])(
    'keeps matching the Arabic tag %s',
    (tag) => {
      const repository = { ...baseRepository, ai_tags: [tag] };
      expect(matchesCategory(repository, educationCategory, 'effective')).toBe(true);
      expect(getAICategory(repository, [educationCategory])).toBe('التعليم');
    },
  );

  it('containsCategoryKeyword unit cases', () => {
    expect(containsCategoryKeyword('e-learning-platform', 'learning')).toBe(true);
    expect(containsCategoryKeyword('تعليمات التثبيت', 'تعليم')).toBe(false);
    expect(containsCategoryKeyword('تعليمات التثبيت، تعليم', 'تعليم')).toBe(true);
    expect(containsCategoryKeyword('تعليمَات التثبيت', 'تعليم')).toBe(false);
    expect(containsCategoryKeyword('تعليمَ', 'تعليم')).toBe(true);
  });

  it('keeps plain substring matching for user-configured Arabic keywords', () => {
    const customCategory: Category = {
      id: 'custom-apps',
      name: 'My Apps',
      icon: '📦',
      isCustom: true,
      keywords: ['تطبيق'],
    };
    const repository = { ...baseRepository, ai_tags: ['تطبيقات'] };
    expect(getAICategory(repository, [customCategory])).toBe('My Apps');
    expect(containsCategoryKeyword('تطبيقات', 'تطبيق')).toBe(true);
  });

  it('keeps the Design plural and adjective forms matching', () => {
    const keywords = categoryExtraKeywords('design', 'ar');
    for (const tag of ['تصميمات واجهات المستخدم', 'أداة تصميمية', 'تصميم']) {
      expect(keywords.some((keyword) => containsCategoryKeyword(tag, keyword))).toBe(true);
    }
  });
});

describe('countRepositoriesByCategory parity with matchesCategory', () => {
  const allCategory: Category = {
    id: 'all',
    name: '全部分类',
    icon: 'folder',
    keywords: [],
  };
  const educationCategory: Category = {
    id: 'education',
    name: 'التعليم',
    icon: 'book',
    keywords: [' education ', 'Learning', ...categoryExtraKeywords('education', 'ar')],
  };
  const customNamedCategory: Category = {
    id: 'custom-projects',
    name: 'My Projects',
    icon: 'star',
    keywords: ['   ', ''],
    isCustom: true,
  };
  const customKeywordCategory: Category = {
    id: 'custom-arabic',
    name: 'Apps',
    icon: 'box',
    keywords: [' تطبيق ', 'CLI'],
    isCustom: true,
  };
  const categories: Category[] = [
    allCategory,
    aiCategory,
    webCategory,
    educationCategory,
    customNamedCategory,
    customKeywordCategory,
  ];

  const repositories: Repository[] = [
    // Locked built-in category with current display name
    {
      ...baseRepository,
      id: 1,
      ai_tags: ['Web'],
      custom_category: 'AI/机器学习',
      category_locked: true,
    },
    // Locked built-in category with cross-language historical name (English name for zh category)
    {
      ...baseRepository,
      id: 2,
      ai_tags: ['unrelated'],
      custom_category: 'Web Apps',
      category_locked: true,
    },
    // Locked built-in category with Arabic/English cross-language variant
    {
      ...baseRepository,
      id: 3,
      ai_tags: ['unrelated'],
      custom_category: 'Education',
      category_locked: true,
    },
    // Locked custom category
    {
      ...baseRepository,
      id: 4,
      ai_tags: ['AI'],
      custom_category: 'My Projects',
      category_locked: true,
    },
    // Explicitly cleared custom_category ('') should match no category except 'all'
    {
      ...baseRepository,
      id: 5,
      ai_tags: ['AI', 'Web'],
      custom_category: '',
    },
    // Unlocked custom_category should re-match by tags
    {
      ...baseRepository,
      id: 6,
      ai_tags: ['AI/机器学习'],
      custom_category: 'Web应用',
      category_locked: false,
    },
    // Custom tags overriding AI tags in effective mode, ignored in legacy mode
    {
      ...baseRepository,
      id: 7,
      custom_tags: ['my projects'],
      ai_tags: ['AI/机器学习'],
    },
    // Fallback to repoText metadata when no tags exist
    {
      ...baseRepository,
      id: 8,
      name: 'awesome-web-kit',
      description: 'A modern CLI helper',
      language: 'TypeScript',
      topics: [],
      ai_tags: [],
      custom_tags: [],
    },
    // Arabic word-end guard: 'تعليمات' must NOT match 'تعليم'
    {
      ...baseRepository,
      id: 9,
      ai_tags: ['تعليمات التثبيت'],
    },
    // Arabic word-end guard with combining mark (harakat): 'تعليمَات' must NOT match
    {
      ...baseRepository,
      id: 10,
      ai_tags: ['تعليمَات التثبيت'],
    },
    // Arabic word-end guard valid matches: 'تعليم' and 'تعليمَ' MUST match
    {
      ...baseRepository,
      id: 11,
      ai_tags: ['تعليم'],
    },
    {
      ...baseRepository,
      id: 12,
      ai_tags: ['تعليمَ'],
    },
    // User-configured Arabic keyword keeps plain substring matching ('تطبيق' matches 'تطبيقات')
    {
      ...baseRepository,
      id: 13,
      ai_tags: ['تطبيقات'],
    },
    // Topics fallback in effective mode vs metadata fallback in legacy mode
    {
      ...baseRepository,
      id: 14,
      name: 'plain-repo',
      description: 'Nothing special',
      topics: ['learning'],
      ai_tags: ['  '],
    },
  ];

  const referenceCounts = (mode: 'legacy' | 'effective') => {
    const expected = new Map<string, number>();
    expected.set('all', repositories.length);
    for (const category of categories) {
      if (category.id === 'all') continue;
      expected.set(
        category.id,
        repositories.filter((repo) => matchesCategory(repo, category, mode)).length,
      );
    }
    return expected;
  };

  it.each(['legacy', 'effective'] as const)(
    'matches reference per-category matchesCategory counts in %s mode',
    (mode) => {
      const actual = countRepositoriesByCategory(repositories, categories, mode);
      const expected = referenceCounts(mode);

      expect(Array.from(actual.entries())).toEqual(Array.from(expected.entries()));
      expect(actual.get('all')).toBe(repositories.length);
    },
  );

  it('respects Arabic word-end guards in countRepositoriesByCategory', () => {
    const arabicRepos: Repository[] = [
      { ...baseRepository, id: 101, ai_tags: ['تعليمات التثبيت'] },
      { ...baseRepository, id: 102, ai_tags: ['تعليمَات التثبيت'] },
      { ...baseRepository, id: 103, ai_tags: ['تعليم'] },
      { ...baseRepository, id: 104, ai_tags: ['تعليمَ'] },
    ];
    const counts = countRepositoriesByCategory(
      arabicRepos,
      [allCategory, educationCategory],
      'effective',
    );
    expect(counts.get('education')).toBe(2);
  });

  it('matches default category via hoisted repoText and precompiled keywords', () => {
    const repo: Repository = {
      ...baseRepository,
      name: 'my-cli-tool',
      description: 'Built for Web apps',
      topics: [],
      ai_tags: [],
    };
    expect(getDefaultCategory(repo, [allCategory, aiCategory, webCategory])).toBe('Web应用');
    expect(getDefaultCategory(repo, [])).toBe('');
  });

  it.each(['legacy', 'effective'] as const)(
    'returns zero counts for empty repositories without errors in %s mode',
    (mode) => {
      const counts = countRepositoriesByCategory([], categories, mode);
      expect(counts.get('all')).toBe(0);
      for (const category of categories) {
        expect(counts.get(category.id)).toBe(0);
      }
    },
  );

  it('ignores blank keywords, trims padded keywords, and handles all-only categories in getAICategory/getDefaultCategory', () => {
    const paddedCategory: Category = {
      id: 'padded',
      name: 'Padded',
      icon: 'tag',
      keywords: ['', '   ', ' Web '],
    };
    const blankOnlyCategory: Category = {
      id: 'blank',
      name: 'Blank',
      icon: 'tag',
      keywords: ['', '   '],
    };

    const aiRepo: Repository = {
      ...baseRepository,
      ai_tags: ['web-framework'],
    };
    expect(getAICategory(aiRepo, [allCategory])).toBe('');
    expect(getAICategory(aiRepo, [allCategory, blankOnlyCategory, paddedCategory])).toBe('Padded');

    const fallbackRepo: Repository = {
      ...baseRepository,
      name: 'my-web-tool',
      description: 'anything',
      ai_tags: [],
    };
    expect(getDefaultCategory(fallbackRepo, [allCategory])).toBe('');
    expect(getDefaultCategory(fallbackRepo, [allCategory, blankOnlyCategory, paddedCategory])).toBe(
      'Padded',
    );
  });

  it('preserves Arabic word-end guard in getDefaultCategory and matchesCategory fallback text', () => {
    const longWordRepo: Repository = {
      ...baseRepository,
      name: 'install-guide',
      description: 'تعليمات التثبيت',
      ai_tags: [],
      topics: [],
    };
    const harakatLongWordRepo: Repository = {
      ...baseRepository,
      name: 'install-guide-harakat',
      description: 'تعليمَات التثبيت',
      ai_tags: [],
      topics: [],
    };
    const exactWordRepo: Repository = {
      ...baseRepository,
      name: 'edu-kit',
      description: 'منصة تعليم مفتوحة',
      ai_tags: [],
      topics: [],
    };

    expect(getDefaultCategory(longWordRepo, [allCategory, educationCategory])).toBe('');
    expect(getDefaultCategory(harakatLongWordRepo, [allCategory, educationCategory])).toBe('');
    expect(getDefaultCategory(exactWordRepo, [allCategory, educationCategory])).toBe('التعليم');

    expect(matchesCategory(longWordRepo, educationCategory, 'legacy')).toBe(false);
    expect(matchesCategory(harakatLongWordRepo, educationCategory, 'effective')).toBe(false);
    expect(matchesCategory(exactWordRepo, educationCategory, 'legacy')).toBe(true);
  });

  it('deduplicates repeated and case-variant keywords in countRepositoriesByCategory with matchesCategory parity', () => {
    const duplicateKeywordCategory: Category = {
      id: 'dup-web',
      name: 'Web Dup',
      icon: 'globe',
      keywords: ['Web', 'web', '  WEB  ', 'React', 'react'],
      isCustom: true,
    };
    const dupCategories = [allCategory, duplicateKeywordCategory];
    const actual = countRepositoriesByCategory(repositories, dupCategories, 'effective');
    expect(actual.get('dup-web')).toBe(
      repositories.filter((repo) => matchesCategory(repo, duplicateKeywordCategory, 'effective'))
        .length,
    );
  });

  it('does not invoke builtinCategoryNameVariants for unlocked matchesCategory, getAICategory, or getDefaultCategory', () => {
    const spy = vi.spyOn(categoryI18n, 'builtinCategoryNameVariants');
    try {
      const unlockedRepo: Repository = {
        ...baseRepository,
        name: 'web-starter',
        description: 'A React web starter',
        ai_tags: ['Web'],
        category_locked: false,
      };
      const noTagRepo: Repository = {
        ...baseRepository,
        name: 'web-starter',
        description: 'A React web starter',
        ai_tags: [],
        topics: [],
        category_locked: false,
      };

      expect(matchesCategory(unlockedRepo, webCategory, 'effective')).toBe(true);
      expect(matchesCategory(noTagRepo, webCategory, 'legacy')).toBe(true);
      expect(getAICategory(unlockedRepo, [allCategory, aiCategory, webCategory])).toBe('Web应用');
      expect(getDefaultCategory(noTagRepo, [allCategory, aiCategory, webCategory])).toBe('Web应用');
      expect(spy).not.toHaveBeenCalled();

      // Locked built-in category still checks variants when display name differs
      const lockedRepo: Repository = {
        ...baseRepository,
        custom_category: 'Web Apps',
        category_locked: true,
      };
      expect(matchesCategory(lockedRepo, webCategory, 'effective')).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('filterRepositoriesByCategory', () => {
  const allCategory: Category = {
    id: 'all',
    name: '全部',
    icon: 'layers',
    keywords: [],
  };

  const customCategory: Category = {
    id: 'custom-skills',
    name: 'Agent Skills',
    icon: 'sparkles',
    keywords: ['  Skill  ', 'skill', '', '   ', 'PROMPT'],
    isCustom: true,
  };

  const arabicEducationCategory: Category = {
    id: 'education',
    name: 'التعليم',
    icon: 'book-open',
    keywords: ['تعليم', 'education'],
  };

  const sampleRepositories: Repository[] = [
    {
      ...baseRepository,
      id: 101,
      name: 'ai-agent',
      ai_tags: ['AI/机器学习'],
    },
    {
      ...baseRepository,
      id: 102,
      name: 'locked-cross-locale-web',
      ai_tags: ['unrelated'],
      custom_category: 'Web Apps',
      category_locked: true,
    },
    {
      ...baseRepository,
      id: 103,
      name: 'locked-custom-skills',
      ai_tags: ['unrelated'],
      custom_category: 'Agent Skills',
      category_locked: true,
    },
    {
      ...baseRepository,
      id: 104,
      name: 'explicitly-cleared',
      ai_tags: ['AI/机器学习', 'Web', 'skill'],
      custom_category: '',
      category_locked: false,
    },
    {
      ...baseRepository,
      id: 105,
      name: 'custom-name-substring',
      custom_tags: ['Agent Skills Pack'],
      ai_tags: ['unrelated'],
    },
    {
      ...baseRepository,
      id: 106,
      name: 'fallback-web-repo',
      description: 'A modern Web dashboard',
      ai_tags: [],
      topics: [],
    },
    {
      ...baseRepository,
      id: 107,
      name: 'arabic-instructions',
      description: 'تعليمات التثبيت',
      ai_tags: [],
      topics: [],
    },
    {
      ...baseRepository,
      id: 108,
      name: 'arabic-harakat-instructions',
      description: 'تعليمَات التثبيت',
      ai_tags: [],
      topics: [],
    },
    {
      ...baseRepository,
      id: 109,
      name: 'arabic-education-exact',
      description: 'منصة تعليم مفتوحة',
      ai_tags: [],
      topics: [],
    },
    {
      ...baseRepository,
      id: 110,
      name: 'duplicate-keyword-match',
      ai_tags: ['prompt-engineering'],
    },
  ];

  it.each(['legacy', 'effective'] as const)(
    'matches repositories.filter(matchesCategory) across built-in, custom, locked, cleared, and Arabic edge cases in %s mode',
    (mode) => {
      const testCategories = [
        allCategory,
        aiCategory,
        webCategory,
        customCategory,
        arabicEducationCategory,
      ];

      for (const category of testCategories) {
        const expected = sampleRepositories.filter((repo) => matchesCategory(repo, category, mode));
        const actual = filterRepositoriesByCategory(sampleRepositories, category, mode);
        expect(actual).toEqual(expected);
      }
    },
  );

  it('returns the original array for "all" and empty array for empty input', () => {
    expect(filterRepositoriesByCategory(sampleRepositories, allCategory, 'effective')).toBe(
      sampleRepositories,
    );
    expect(filterRepositoriesByCategory([], webCategory, 'effective')).toEqual([]);
  });

  it('precompiles builtinCategoryNameVariants at most once per call instead of per repository', () => {
    const spy = vi.spyOn(categoryI18n, 'builtinCategoryNameVariants');
    try {
      const lockedWebRepos: Repository[] = Array.from({ length: 10 }, (_, index) => ({
        ...baseRepository,
        id: 200 + index,
        custom_category: 'Web Apps',
        category_locked: true,
      }));

      const matched = filterRepositoriesByCategory(lockedWebRepos, webCategory, 'effective');
      expect(matched).toHaveLength(10);
      expect(spy).toHaveBeenCalledTimes(1);

      spy.mockClear();
      filterRepositoriesByCategory(lockedWebRepos, customCategory, 'effective');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
