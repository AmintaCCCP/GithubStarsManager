import { Repository, Category } from '../types';
import { getAICategory, getDefaultCategory } from './categoryUtils';

function areTagArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  if (a.length === 0) return true;
  if (a.length === 1) return a[0] === b[0];

  let sameOrder = true;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      sameOrder = false;
      break;
    }
  }
  if (sameOrder) return true;

  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  for (let i = 0; i < sortedA.length; i += 1) {
    if (sortedA[i] !== sortedB[i]) return false;
  }
  return true;
}

/**
 * 判断仓库是否被用户自定义编辑过
 * 逻辑与编辑页面一致：描述、标签、分类任一被修改即视为已编辑
 * 注意：分类锁定不算编辑
 */
export function isRepoCustomized(repo: Repository, allCategories: Category[]): boolean {
  // 自定义别名或个人笔记：任一非空即视为已编辑
  if (typeof repo.custom_alias === 'string' && repo.custom_alias.trim() !== '') {
    return true;
  }
  if (typeof repo.custom_notes === 'string' && repo.custom_notes.trim() !== '') {
    return true;
  }

  // 描述：有自定义描述标记（包括明确清空），且内容与AI/原始不同
  if (repo.custom_description !== undefined) {
    const customDesc = (repo.custom_description || '').trim();
    if (
      customDesc === '' ||
      (customDesc !== (repo.description || '').trim() &&
        customDesc !== (repo.ai_summary || '').trim())
    ) {
      return true;
    }
  }

  // 标签：有自定义标签标记（包括明确清空），且内容与AI/Topics不同
  if (repo.custom_tags !== undefined) {
    const customTags = repo.custom_tags || [];
    if (customTags.length === 0) {
      return true;
    }
    const aiTags = repo.ai_tags || [];
    const topics = repo.topics || [];
    if (!areTagArraysEqual(customTags, aiTags) && !areTagArraysEqual(customTags, topics)) {
      return true;
    }
  }

  // 分类：有自定义分类标记（包括明确清空），且与AI/默认不一致
  const customCat = repo.custom_category;
  if (customCat === undefined) {
    return false;
  }
  if (customCat === '') {
    return true;
  }

  const aiCat = getAICategory(repo, allCategories);
  if (customCat === aiCat) {
    return false;
  }

  const defaultCat = getDefaultCategory(repo, allCategories);
  return customCat !== defaultCat;
}
