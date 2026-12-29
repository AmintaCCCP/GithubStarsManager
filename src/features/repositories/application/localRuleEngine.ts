import type { AdoptionStatus, Repository } from '../../../types';
import { ADOPTION_STATUSES } from '../../../types';
import type {
  LocalAutoRule,
  LocalRuleActionSet,
  LocalRuleCondition,
  LocalRuleDryRunDiffItem,
  LocalRuleDryRunSummary,
  LocalRuleExtensionRegistry,
  LocalRuleRepoUndoEntry,
  LocalRuleUndoSnapshot,
} from '../../../types/localRule';

export const MAX_LOCAL_RULE_REGEX_LENGTH = 200;

export interface RegexValidationResult {
  valid: boolean;
  errorCode?: 'empty' | 'too_long' | 'unsafe_redos' | 'invalid_syntax';
  regex?: RegExp;
}

/**
 * ReDoS-safe regex validator (max 200 chars, rejects nested quantifiers, backreferences,
 * and catastrophic backtracking patterns).
 */
export function validateSafeLocalRuleRegex(pattern: string): RegexValidationResult {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { valid: false, errorCode: 'empty' };
  }
  if (trimmed.length > MAX_LOCAL_RULE_REGEX_LENGTH) {
    return { valid: false, errorCode: 'too_long' };
  }
  // Reject backreferences (\1..\9)
  if (/\\[1-9]/.test(trimmed)) {
    return { valid: false, errorCode: 'unsafe_redos' };
  }
  // Reject nested quantifiers such as (a+)+, (a*)*, (a+){2,}, ([a-z]+)+, (?:a|b+)+
  if (
    /\([^()]*[+*][^()]*\)[+*{]/.test(trimmed) ||
    /\([^()]*\{\d+,?\d*\}[^()]*\)[+*{]/.test(trimmed) ||
    /\(\?:[^()]*[+*][^()]*\)[+*{]/.test(trimmed) ||
    /[+*?]\s*[+*]/.test(trimmed) ||
    /(\.\*){2,}/.test(trimmed) ||
    /(\.\+){2,}/.test(trimmed)
  ) {
    return { valid: false, errorCode: 'unsafe_redos' };
  }
  // Reject quantified groups with alternation where branches can overlap (e.g. (a|aa)+)
  if (/\([^()]*\|[^()]*\)[+*{]/.test(trimmed)) {
    return { valid: false, errorCode: 'unsafe_redos' };
  }
  try {
    const regex = new RegExp(trimmed, 'i');
    return { valid: true, regex };
  } catch {
    return { valid: false, errorCode: 'invalid_syntax' };
  }
}

function parseList(raw: string): string[] {
  return raw
    .split(/[,，;；\n]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function getRepoLicense(repo: Repository): string {
  if (!repo.license) return '';
  if (typeof repo.license === 'string') return repo.license;
  const obj = repo.license as { spdx_id?: string; key?: string; name?: string };
  return obj.spdx_id || obj.key || obj.name || '';
}

function evaluateTextCondition(text: string, condition: LocalRuleCondition): boolean {
  const normalizedText = text.toLowerCase();
  const normalizedValue = condition.value.trim().toLowerCase();
  if (
    !normalizedValue &&
    condition.operator !== 'not_equals' &&
    condition.operator !== 'not_contains'
  ) {
    return false;
  }
  switch (condition.operator) {
    case 'equals':
      return normalizedText === normalizedValue;
    case 'not_equals':
      return normalizedText !== normalizedValue;
    case 'in_list': {
      const list = parseList(condition.value);
      return list.length > 0 && list.includes(normalizedText);
    }
    case 'contains':
      return normalizedValue.length > 0 && normalizedText.includes(normalizedValue);
    case 'not_contains':
      return normalizedValue.length === 0 || !normalizedText.includes(normalizedValue);
    case 'contains_any': {
      const list = parseList(condition.value);
      return list.some((token) => normalizedText.includes(token));
    }
    case 'starts_with':
      return normalizedValue.length > 0 && normalizedText.startsWith(normalizedValue);
    case 'regex': {
      const validated = validateSafeLocalRuleRegex(condition.value);
      if (!validated.valid || !validated.regex) return false;
      return validated.regex.test(text);
    }
    default:
      return false;
  }
}

export function evaluateLocalRuleCondition(
  repo: Repository,
  condition: LocalRuleCondition,
  extensions?: LocalRuleExtensionRegistry,
): boolean {
  const customEvaluator = extensions?.conditionEvaluators?.[condition.field];
  if (customEvaluator) {
    return customEvaluator.evaluate(repo, condition);
  }

  switch (condition.field) {
    case 'language':
      return evaluateTextCondition(repo.language ?? '', condition);
    case 'license':
      return evaluateTextCondition(getRepoLicense(repo), condition);
    case 'name':
      return evaluateTextCondition(repo.name ?? '', condition);
    case 'full_name':
      return evaluateTextCondition(repo.full_name ?? '', condition);
    case 'description':
      return evaluateTextCondition(repo.description ?? '', condition);
    case 'topics': {
      const repoTopics = (repo.topics ?? []).map((topic) => topic.toLowerCase());
      const value = condition.value.trim().toLowerCase();
      if (condition.operator === 'contains') {
        return value.length > 0 && repoTopics.includes(value);
      }
      if (condition.operator === 'not_contains') {
        return value.length === 0 || !repoTopics.includes(value);
      }
      if (condition.operator === 'contains_any' || condition.operator === 'in_list') {
        const list = parseList(condition.value);
        return list.some((token) => repoTopics.includes(token));
      }
      return false;
    }
    case 'stargazers_count': {
      const stars = Number.isFinite(repo.stargazers_count) ? repo.stargazers_count : 0;
      const primaryRaw = condition.value.trim();
      if (!primaryRaw) return false;
      const primary = Number(primaryRaw);
      if (!Number.isFinite(primary) || primary < 0) return false;
      if (condition.operator === 'gte') return stars >= primary;
      if (condition.operator === 'lte') return stars <= primary;
      if (condition.operator === 'between') {
        const secondaryRaw = (condition.secondaryValue ?? '').trim();
        if (!secondaryRaw) return false;
        const secondary = Number(secondaryRaw);
        if (!Number.isFinite(secondary) || secondary < 0) return false;
        const low = Math.min(primary, secondary);
        const high = Math.max(primary, secondary);
        return stars >= low && stars <= high;
      }
      return false;
    }
    case 'archived': {
      const isArchived = repo.archived === true;
      if (condition.operator === 'is_true') return isArchived;
      if (condition.operator === 'is_false') return !isArchived;
      return false;
    }
    case 'adoption_status': {
      const effectiveStatus = repo.adoption_status ?? 'inbox';
      return evaluateTextCondition(effectiveStatus, condition);
    }
    default:
      return false;
  }
}

export function matchesLocalRule(
  repo: Repository,
  rule: LocalAutoRule,
  extensions?: LocalRuleExtensionRegistry,
): boolean {
  if (!rule.enabled || rule.conditions.length === 0) return false;
  if (rule.combinator === 'ANY') {
    return rule.conditions.some((cond) => evaluateLocalRuleCondition(repo, cond, extensions));
  }
  return rule.conditions.every((cond) => evaluateLocalRuleCondition(repo, cond, extensions));
}

export interface EvaluateLocalRulesOptions {
  existingReleaseSubscriptions?: ReadonlySet<number>;
  extensions?: LocalRuleExtensionRegistry;
  skipTombstones?: boolean;
}

export function evaluateLocalRulesDryRun(
  repositories: readonly Repository[],
  rules: readonly LocalAutoRule[],
  options: EvaluateLocalRulesOptions = {},
): LocalRuleDryRunSummary {
  const { existingReleaseSubscriptions, extensions, skipTombstones = true } = options;
  const enabledRules = rules.filter((rule) => rule.enabled && rule.conditions.length > 0);
  const diffs: LocalRuleDryRunDiffItem[] = [];
  let evaluatedCount = 0;
  let matchedCount = 0;
  let changedCount = 0;
  let lockedSkippedCount = 0;
  let subscribeCount = 0;

  for (const repo of repositories) {
    if (
      skipTombstones &&
      (repo.star_status === 'missing_remote' || repo.star_status === 'local_archived_unstarred')
    ) {
      continue;
    }
    evaluatedCount += 1;

    const matchedRuleIds: string[] = [];
    const matchedRuleNames: string[] = [];
    let targetCategory: string | null | undefined = undefined;
    const tagsToAdd = new Set<string>();
    let shouldLock = false;
    let shouldSubscribe = false;
    let targetAdoptionStatus: AdoptionStatus | undefined = undefined;

    for (const rule of enabledRules) {
      if (!matchesLocalRule(repo, rule, extensions)) continue;
      matchedRuleIds.push(rule.id);
      matchedRuleNames.push(rule.name);

      if (
        targetCategory === undefined &&
        typeof rule.actions.assignCategory === 'string' &&
        rule.actions.assignCategory.trim().length > 0
      ) {
        targetCategory = rule.actions.assignCategory.trim();
      }
      if (Array.isArray(rule.actions.addTags)) {
        for (const tag of rule.actions.addTags) {
          const clean = tag.trim();
          if (clean) tagsToAdd.add(clean);
        }
      }
      if (rule.actions.lockCategory) {
        shouldLock = true;
      }
      if (rule.actions.subscribeRelease) {
        shouldSubscribe = true;
      }
      if (
        targetAdoptionStatus === undefined &&
        rule.actions.setAdoptionStatus &&
        ADOPTION_STATUSES.includes(rule.actions.setAdoptionStatus)
      ) {
        targetAdoptionStatus = rule.actions.setAdoptionStatus;
      }

      if (rule.stopOnMatch !== false) {
        break;
      }
    }

    if (matchedRuleIds.length === 0) continue;
    matchedCount += 1;

    const oldCategory = repo.custom_category?.trim() || null;
    const isLocked = repo.category_locked === true;
    const wantsCategoryChange =
      typeof targetCategory === 'string' &&
      targetCategory.length > 0 &&
      targetCategory !== oldCategory;
    const categorySkippedBecauseLocked = isLocked && wantsCategoryChange;
    const newCategory =
      !isLocked && typeof targetCategory === 'string' && targetCategory.length > 0
        ? targetCategory
        : oldCategory;
    const categoryChanged = !isLocked && newCategory !== oldCategory;

    const existingTagSet = new Set((repo.custom_tags ?? []).map((t) => t.toLowerCase()));
    const addedTags = Array.from(tagsToAdd).filter((tag) => !existingTagSet.has(tag.toLowerCase()));
    const willLockCategory = shouldLock && !isLocked;
    const alreadySubscribed = existingReleaseSubscriptions?.has(repo.id) === true;
    const willSubscribeRelease = shouldSubscribe && !alreadySubscribed;
    const oldAdoptionStatus: AdoptionStatus = repo.adoption_status ?? 'inbox';
    const newAdoptionStatus: AdoptionStatus = targetAdoptionStatus ?? oldAdoptionStatus;
    const adoptionStatusChanged =
      targetAdoptionStatus !== undefined && targetAdoptionStatus !== oldAdoptionStatus;

    const hasAnyChange =
      categoryChanged ||
      addedTags.length > 0 ||
      willLockCategory ||
      willSubscribeRelease ||
      adoptionStatusChanged;

    if (categorySkippedBecauseLocked) lockedSkippedCount += 1;
    if (willSubscribeRelease) subscribeCount += 1;
    if (hasAnyChange) changedCount += 1;

    diffs.push({
      repoId: repo.id,
      repoFullName: repo.full_name,
      matchedRuleIds,
      matchedRuleNames,
      oldCategory,
      newCategory,
      categoryChanged,
      categorySkippedBecauseLocked,
      addedTags,
      willLockCategory,
      willSubscribeRelease,
      oldAdoptionStatus,
      newAdoptionStatus,
      adoptionStatusChanged,
      hasAnyChange,
    });
  }

  return {
    evaluatedCount,
    matchedCount,
    changedCount,
    lockedSkippedCount,
    subscribeCount,
    diffs,
  };
}

export interface LocalRuleCommitPlan {
  patches: { id: number; patch: Partial<Repository> }[];
  subscribeRepoIds: number[];
  snapshot: LocalRuleUndoSnapshot;
}

export function buildLocalRuleCommitPlan(
  diffs: readonly LocalRuleDryRunDiffItem[],
  repositories: readonly Repository[],
  rules?: readonly LocalAutoRule[],
  extensions?: LocalRuleExtensionRegistry,
): LocalRuleCommitPlan {
  const repoMap = new Map(repositories.map((repo) => [repo.id, repo]));
  const ruleMap = new Map((rules ?? []).map((rule) => [rule.id, rule]));
  const now = new Date().toISOString();
  const patches: { id: number; patch: Partial<Repository> }[] = [];
  const entries: LocalRuleRepoUndoEntry[] = [];
  const subscribeRepoIds: number[] = [];

  for (const diff of diffs) {
    if (!diff.hasAnyChange) continue;
    const repo = repoMap.get(diff.repoId);
    if (!repo) continue;

    let patch: Partial<Repository> = {};
    let hasRepoFieldPatch = false;

    if (diff.categoryChanged && diff.newCategory) {
      patch.custom_category = diff.newCategory;
      hasRepoFieldPatch = true;
    }
    if (diff.addedTags.length > 0) {
      patch.custom_tags = [...(repo.custom_tags ?? []), ...diff.addedTags];
      hasRepoFieldPatch = true;
    }
    if (diff.willLockCategory) {
      patch.category_locked = true;
      hasRepoFieldPatch = true;
    }
    if (diff.adoptionStatusChanged && diff.newAdoptionStatus) {
      patch.adoption_status = diff.newAdoptionStatus;
      patch.adoption_updated_at = now;
      hasRepoFieldPatch = true;
    }

    if (extensions?.actionExecutors) {
      const mergedActions: LocalRuleActionSet = {};
      for (const ruleId of diff.matchedRuleIds) {
        const rule = ruleMap.get(ruleId);
        if (rule) Object.assign(mergedActions, rule.actions);
      }
      for (const executor of Object.values(extensions.actionExecutors)) {
        const nextPatch = executor.apply(repo, mergedActions, patch);
        if (nextPatch && Object.keys(nextPatch).length > Object.keys(patch).length) {
          patch = nextPatch;
          hasRepoFieldPatch = true;
        }
      }
    }

    if (hasRepoFieldPatch) {
      patch.last_edited = now;
      patches.push({ id: repo.id, patch });
      entries.push({
        repoId: repo.id,
        before: {
          custom_category: repo.custom_category,
          custom_tags: repo.custom_tags ? [...repo.custom_tags] : undefined,
          category_locked: repo.category_locked,
          last_edited: repo.last_edited,
          adoption_status: repo.adoption_status,
          adoption_updated_at: repo.adoption_updated_at,
        },
      });
    }

    if (diff.willSubscribeRelease) {
      subscribeRepoIds.push(repo.id);
    }
  }

  return {
    patches,
    subscribeRepoIds,
    snapshot: {
      id: `local-rule-batch-${Date.now()}`,
      appliedAt: now,
      entries,
      addedReleaseSubscriptionIds: [...subscribeRepoIds],
    },
  };
}
