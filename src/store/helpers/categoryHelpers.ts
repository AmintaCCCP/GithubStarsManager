import { languageDefinition, type AppLanguage } from '../../i18n/languages';
import type { Category } from '../../types';
import {
  builtinCategoryNameVariants,
  categoryExtraKeywords,
  categoryName,
} from '../../constants/categoryI18n';
import { defaultCategories } from '../schema';

export const sortCategoriesByOrder = (
  categories: Category[],
  categoryOrder: string[],
): Category[] => {
  if (!categoryOrder || categoryOrder.length === 0) {
    return categories;
  }

  const orderMap = new Map(categoryOrder.map((id, index) => [id, index]));

  return [...categories].sort((a, b) => {
    const orderA = orderMap.get(a.id);
    const orderB = orderMap.get(b.id);

    // 如果两个都有顺序，按顺序排序
    if (orderA !== undefined && orderB !== undefined) {
      return orderA - orderB;
    }
    // 如果只有a有顺序，a排在前面
    if (orderA !== undefined) return -1;
    // 如果只有b有顺序，b排在前面
    if (orderB !== undefined) return 1;
    // 都没有顺序，保持原顺序
    return 0;
  });
};

/**
 * 按当前界面语言规则对分类名称排序（中文按拼音、英文按字母并开启数字自然排序），
 * 始终将 `id === 'all'` 固定在首位。
 */
export const sortCategoriesByName = (
  categories: Category[],
  language: AppLanguage = 'zh',
): Category[] => {
  const intlLocale = languageDefinition(language).intlLocale;
  const collator = new Intl.Collator(intlLocale, {
    numeric: true,
    sensitivity: 'base',
  });

  return [...categories].sort((a, b) => {
    if (a.id === 'all' && b.id !== 'all') return -1;
    if (b.id === 'all' && a.id !== 'all') return 1;
    const byName = collator.compare(a.name, b.name);
    if (byName !== 0) return byName;
    return collator.compare(a.id, b.id);
  });
};

// Helper function to get all categories (default + custom)
export const getAllCategories = (
  customCategories: Category[],
  language: AppLanguage = 'zh',
  hiddenDefaultCategoryIds: string[] = [],
  defaultCategoryOverrides: Record<string, Partial<Category>> = {},
): Category[] => {
  const translatedDefaults = defaultCategories
    .filter((cat) => !hiddenDefaultCategoryIds.includes(cat.id))
    .map((cat) => {
      const override = defaultCategoryOverrides[cat.id];
      const baseName = language === 'zh' ? cat.name : categoryName(cat.id, language);
      const baseKeywords = [...(cat.keywords ?? []), ...categoryExtraKeywords(cat.id, language)];
      return {
        ...cat,
        name: baseName,
        keywords: baseKeywords,
        ...(override
          ? {
              name: override.name ?? baseName,
              icon: override.icon ?? cat.icon,
              keywords: override.keywords ?? baseKeywords,
            }
          : {}),
      };
    });

  return [...translatedDefaults, ...customCategories];
};

/**
 * 统一获取遵循工作区自定义排序（categoryOrder）的完整分类列表。
 */
export const getOrderedCategories = (
  customCategories: Category[],
  categoryOrder: string[] = [],
  language: AppLanguage = 'zh',
  hiddenDefaultCategoryIds: string[] = [],
  defaultCategoryOverrides: Record<string, Partial<Category>> = {},
): Category[] => {
  const categories = getAllCategories(
    customCategories,
    language,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
  );
  return sortCategoriesByOrder(categories, categoryOrder);
};

// Helper function to get all possible name variants for a category (original + translated)
export const getCategoryNameVariants = (originalName: string, overrideName?: string): string[] => {
  const variants = new Set<string>([originalName]);

  // 内置分类：加入全部语言的显示名（GitHub List 名称随语言切换自动改名）
  const builtinVariants = builtinCategoryNameVariants(originalName, overrideName);
  for (const variant of builtinVariants) {
    variants.add(variant);
  }

  // Add override name if provided and different
  if (overrideName && overrideName !== originalName) {
    variants.add(overrideName);
  }

  return Array.from(variants);
};
