import { describe, expect, it } from 'vitest';
import type { Repository } from '../../../types';
import type { LocalAutoRule, LocalRuleExtensionRegistry } from '../../../types/localRule';
import {
  buildLocalRuleCommitPlan,
  evaluateLocalRuleCondition,
  evaluateLocalRulesDryRun,
  matchesLocalRule,
  validateSafeLocalRuleRegex,
} from './localRuleEngine';

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    owner: { login: 'owner', avatar_url: '' },
    description: 'A TypeScript AI agent framework',
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: 500,
    forks_count: 20,
    forks: 20,
    language: 'TypeScript',
    topics: ['ai', 'agent', 'llm'],
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-06-01T00:00:00Z',
    pushed_at: '2024-06-01T00:00:00Z',
    archived: false,
    ...overrides,
  };
}

function makeRule(id: string, overrides: Partial<LocalAutoRule> = {}): LocalAutoRule {
  return {
    id,
    name: `Rule ${id}`,
    enabled: true,
    combinator: 'ALL',
    stopOnMatch: true,
    conditions: [{ id: 'c1', field: 'language', operator: 'equals', value: 'TypeScript' }],
    actions: { assignCategory: 'cat-ai', addTags: ['auto-ts'] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('localRuleEngine', () => {
  describe('validateSafeLocalRuleRegex', () => {
    it('accepts valid safe regex patterns', () => {
      expect(validateSafeLocalRuleRegex('^react-(router|query)$').valid).toBe(true);
      expect(validateSafeLocalRuleRegex('llm|agent').valid).toBe(true);
    });

    it('rejects empty, overly long, invalid syntax, and ReDoS patterns', () => {
      expect(validateSafeLocalRuleRegex('   ')).toMatchObject({ valid: false, errorCode: 'empty' });
      expect(validateSafeLocalRuleRegex('a'.repeat(201))).toMatchObject({
        valid: false,
        errorCode: 'too_long',
      });
      const nestedQuantifierPattern = ['(', 'a', '+', ')', '+', '$'].join('');
      expect(validateSafeLocalRuleRegex(nestedQuantifierPattern)).toMatchObject({
        valid: false,
        errorCode: 'unsafe_redos',
      });
      const overlappingAlternationPattern = ['(', 'a', '|', 'aa', ')', '+'].join('');
      expect(validateSafeLocalRuleRegex(overlappingAlternationPattern)).toMatchObject({
        valid: false,
        errorCode: 'unsafe_redos',
      });
      expect(validateSafeLocalRuleRegex('([a-z])\\1+')).toMatchObject({
        valid: false,
        errorCode: 'unsafe_redos',
      });
      expect(validateSafeLocalRuleRegex('[unclosed')).toMatchObject({
        valid: false,
        errorCode: 'invalid_syntax',
      });
    });
  });

  describe('evaluateLocalRuleCondition & matchesLocalRule', () => {
    it('evaluates text, topics, stars, archived, and regex conditions', () => {
      const repo = makeRepo(1, {
        name: 'my-agent-kit',
        stargazers_count: 1200,
        archived: true,
        license: 'MIT',
      });

      expect(
        evaluateLocalRuleCondition(repo, {
          id: '1',
          field: 'language',
          operator: 'in_list',
          value: 'Rust, TypeScript',
        }),
      ).toBe(true);
      expect(
        evaluateLocalRuleCondition(repo, {
          id: '2',
          field: 'topics',
          operator: 'contains_any',
          value: 'vue, llm',
        }),
      ).toBe(true);
      expect(
        evaluateLocalRuleCondition(repo, {
          id: '3',
          field: 'stargazers_count',
          operator: 'between',
          value: '1000',
          secondaryValue: '2000',
        }),
      ).toBe(true);
      expect(
        evaluateLocalRuleCondition(repo, {
          id: '4',
          field: 'archived',
          operator: 'is_true',
          value: '',
        }),
      ).toBe(true);
      expect(
        evaluateLocalRuleCondition(repo, {
          id: '5',
          field: 'name',
          operator: 'regex',
          value: '^my-agent-',
        }),
      ).toBe(true);
      expect(
        evaluateLocalRuleCondition(repo, {
          id: '6',
          field: 'license',
          operator: 'equals',
          value: 'mit',
        }),
      ).toBe(true);
    });

    it('supports ALL and ANY combinators', () => {
      const repo = makeRepo(1, { language: 'Python', stargazers_count: 50 });
      const allRule = makeRule('all', {
        combinator: 'ALL',
        conditions: [
          { id: 'c1', field: 'language', operator: 'equals', value: 'Python' },
          { id: 'c2', field: 'stargazers_count', operator: 'gte', value: '100' },
        ],
      });
      const anyRule = makeRule('any', {
        combinator: 'ANY',
        conditions: allRule.conditions,
      });

      expect(matchesLocalRule(repo, allRule)).toBe(false);
      expect(matchesLocalRule(repo, anyRule)).toBe(true);
    });
  });

  describe('evaluateLocalRulesDryRun & buildLocalRuleCommitPlan', () => {
    it('respects category_locked, skips tombstones, and builds reversible undo snapshot', () => {
      const normalRepo = makeRepo(1, { custom_category: undefined, custom_tags: ['existing'] });
      const lockedRepo = makeRepo(2, {
        custom_category: 'cat-manual',
        category_locked: true,
        custom_tags: [],
      });
      const tombstoneRepo = makeRepo(3, { star_status: 'missing_remote' });

      const rule = makeRule('r1', {
        actions: {
          assignCategory: 'cat-ai',
          addTags: ['ai-auto', 'existing'],
          lockCategory: true,
          subscribeRelease: true,
        },
      });

      const summary = evaluateLocalRulesDryRun([normalRepo, lockedRepo, tombstoneRepo], [rule], {
        existingReleaseSubscriptions: new Set([2]),
      });

      expect(summary.evaluatedCount).toBe(2);
      expect(summary.matchedCount).toBe(2);
      expect(summary.lockedSkippedCount).toBe(1);
      expect(summary.subscribeCount).toBe(1);

      const lockedDiff = summary.diffs.find((d) => d.repoId === 2);
      expect(lockedDiff?.categorySkippedBecauseLocked).toBe(true);
      expect(lockedDiff?.categoryChanged).toBe(false);
      expect(lockedDiff?.newCategory).toBe('cat-manual');
      expect(lockedDiff?.addedTags).toEqual(['ai-auto', 'existing']);

      const plan = buildLocalRuleCommitPlan(
        summary.diffs,
        [normalRepo, lockedRepo, tombstoneRepo],
        [rule],
      );
      expect(plan.patches).toHaveLength(2);
      expect(plan.subscribeRepoIds).toEqual([1]);
      expect(plan.snapshot.entries).toHaveLength(2);
      expect(plan.snapshot.addedReleaseSubscriptionIds).toEqual([1]);
      const normalPatch = plan.patches.find((p) => p.id === 1)?.patch;
      expect(normalPatch?.custom_category).toBe('cat-ai');
      expect(normalPatch?.custom_tags).toEqual(['existing', 'ai-auto']);
      expect(normalPatch?.category_locked).toBe(true);
    });

    it('invokes pluggable extension condition evaluators and action executors', () => {
      const repo = makeRepo(10, { description: 'custom-signal' });
      const extensions: LocalRuleExtensionRegistry = {
        conditionEvaluators: {
          description: {
            id: 'description',
            evaluate: (r) => Boolean(r.description?.includes('custom-signal')),
          },
        },
        actionExecutors: {
          addNote: {
            id: 'addNote',
            apply: (_r, _actions, patch) => ({ ...patch, custom_notes: 'Tagged by plugin' }),
          },
        },
      };
      const rule = makeRule('ext-rule', {
        conditions: [{ id: 'c1', field: 'description', operator: 'contains', value: 'ignored' }],
        actions: { addTags: ['ext'] },
      });

      const summary = evaluateLocalRulesDryRun([repo], [rule], { extensions });
      expect(summary.changedCount).toBe(1);

      const plan = buildLocalRuleCommitPlan(summary.diffs, [repo], [rule], extensions);
      expect(plan.patches[0].patch.custom_notes).toBe('Tagged by plugin');
    });

    it('parses Chinese comma/semicolon separated lists and rejects empty or negative stargazers_count values', () => {
      const repo = makeRepo(20, { language: 'Rust', stargazers_count: 0 });
      const zhListRule = makeRule('zh-list', {
        conditions: [
          { id: 'c1', field: 'language', operator: 'in_list', value: 'Go，Rust；Python' },
        ],
      });
      expect(matchesLocalRule(repo, zhListRule)).toBe(true);

      const emptyStarRule = makeRule('empty-stars', {
        conditions: [{ id: 'c1', field: 'stargazers_count', operator: 'gte', value: '' }],
      });
      expect(matchesLocalRule(repo, emptyStarRule)).toBe(false);

      const negativeStarRule = makeRule('neg-stars', {
        conditions: [{ id: 'c1', field: 'stargazers_count', operator: 'gte', value: '-5' }],
      });
      expect(matchesLocalRule(repo, negativeStarRule)).toBe(false);

      const badBetweenRule = makeRule('bad-between', {
        conditions: [
          {
            id: 'c1',
            field: 'stargazers_count',
            operator: 'between',
            value: '0',
            secondaryValue: '',
          },
        ],
      });
      expect(matchesLocalRule(repo, badBetweenRule)).toBe(false);
    });
  });
});
