import type { AdoptionStatus, Repository } from './index';

export type LocalRuleCombinator = 'ALL' | 'ANY';

export type LocalRuleConditionField =
  | 'language'
  | 'topics'
  | 'name'
  | 'full_name'
  | 'stargazers_count'
  | 'archived'
  | 'license'
  | 'description'
  | 'adoption_status';

export type LocalRuleOperator =
  | 'equals'
  | 'not_equals'
  | 'in_list'
  | 'contains'
  | 'not_contains'
  | 'contains_any'
  | 'starts_with'
  | 'regex'
  | 'gte'
  | 'lte'
  | 'between'
  | 'is_true'
  | 'is_false';

export interface LocalRuleCondition {
  id: string;
  field: LocalRuleConditionField;
  operator: LocalRuleOperator;
  /** Primary comparison value (string, comma-separated list, regex pattern, or min number string). */
  value: string;
  /** Secondary comparison value (used for `between` max bound). */
  secondaryValue?: string;
}

export interface LocalRuleActionSet {
  assignCategory?: string | null;
  addTags?: string[];
  lockCategory?: boolean;
  subscribeRelease?: boolean;
  setAdoptionStatus?: AdoptionStatus | null;
}

export interface LocalAutoRule {
  id: string;
  name: string;
  enabled: boolean;
  combinator: LocalRuleCombinator;
  conditions: LocalRuleCondition[];
  actions: LocalRuleActionSet;
  /** When true (default), stop evaluating lower-priority rules after this rule matches. */
  stopOnMatch: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LocalRuleSettings {
  autoRunAfterSync: boolean;
  runBeforeAiAnalysis: boolean;
}

export const DEFAULT_LOCAL_RULE_SETTINGS: LocalRuleSettings = {
  autoRunAfterSync: false,
  runBeforeAiAnalysis: false,
};

export interface LocalRuleDryRunDiffItem {
  repoId: number;
  repoFullName: string;
  matchedRuleIds: string[];
  matchedRuleNames: string[];
  oldCategory: string | null;
  newCategory: string | null;
  categoryChanged: boolean;
  categorySkippedBecauseLocked: boolean;
  addedTags: string[];
  willLockCategory: boolean;
  willSubscribeRelease: boolean;
  oldAdoptionStatus?: AdoptionStatus;
  newAdoptionStatus?: AdoptionStatus;
  adoptionStatusChanged?: boolean;
  hasAnyChange: boolean;
}

export interface LocalRuleDryRunSummary {
  evaluatedCount: number;
  matchedCount: number;
  changedCount: number;
  lockedSkippedCount: number;
  subscribeCount: number;
  diffs: LocalRuleDryRunDiffItem[];
}

export interface LocalRuleRepoUndoEntry {
  repoId: number;
  before: Pick<
    Repository,
    | 'custom_category'
    | 'custom_tags'
    | 'category_locked'
    | 'last_edited'
    | 'adoption_status'
    | 'adoption_updated_at'
  >;
}

export interface LocalRuleUndoSnapshot {
  id: string;
  appliedAt: string;
  entries: LocalRuleRepoUndoEntry[];
  addedReleaseSubscriptionIds: number[];
}

/**
 * Pluggable extension point interfaces for custom rule conditions and actions.
 */
export interface LocalRuleConditionEvaluator {
  id: string;
  evaluate: (repo: Repository, condition: LocalRuleCondition) => boolean;
}

export interface LocalRuleActionExecutor {
  id: string;
  apply: (
    repo: Repository,
    actions: LocalRuleActionSet,
    patch: Partial<Repository>,
  ) => Partial<Repository>;
}

export interface LocalRuleExtensionRegistry {
  conditionEvaluators?: Record<string, LocalRuleConditionEvaluator>;
  actionExecutors?: Record<string, LocalRuleActionExecutor>;
}
