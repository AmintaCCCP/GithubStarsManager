import { describe, expect, it } from 'vitest';
import type { ForkRepo, WorkflowDefinition } from '../../../types';
import {
  MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
  classifyCloudSyncError,
  computeLineDiff,
  detectCronPreset,
  findManagedCloudSyncWorkflow,
  generateCloudSyncWorkflowYaml,
  parseCloudSyncWorkflowYaml,
  partitionForksForCloudSync,
  resolveCronExpression,
  validateCronExpression,
  type CloudSyncConflictStrategy,
} from './forkCloudSyncWorkflow';

function makeFork(overrides: Partial<ForkRepo> = {}): ForkRepo {
  return {
    id: 1,
    name: 'vite',
    full_name: 'AmintaCCCP/vite',
    description: null,
    html_url: 'https://github.com/AmintaCCCP/vite',
    stargazers_count: 10,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    owner: { login: 'AmintaCCCP', avatar_url: '' },
    fork: true,
    default_branch: 'main',
    archived: false,
    source: {
      id: 100,
      name: 'vite',
      full_name: 'vitejs/vite',
      description: null,
      html_url: 'https://github.com/vitejs/vite',
      stargazers_count: 1000,
      forks_count: 100,
      updated_at: '2026-01-01T00:00:00Z',
      default_branch: 'main',
      archived: false,
      owner: { login: 'vitejs', avatar_url: '' },
    },
    parent: {
      id: 100,
      name: 'vite',
      full_name: 'vitejs/vite',
      html_url: 'https://github.com/vitejs/vite',
      default_branch: 'main',
      archived: false,
    },
    ...overrides,
  };
}

describe('forkCloudSyncWorkflow', () => {
  describe('validateCronExpression', () => {
    it('accepts valid standard 5-field cron expressions', () => {
      expect(validateCronExpression('0 0 * * *')).toEqual({ valid: true });
      expect(validateCronExpression('0 */6 * * *')).toEqual({ valid: true });
      expect(validateCronExpression('15 2-6/2 1,15 * 1-5')).toEqual({ valid: true });
      expect(validateCronExpression('30 23 * * 7')).toEqual({ valid: true });
    });

    it('rejects empty, wrong field count, and out-of-range cron expressions', () => {
      expect(validateCronExpression('   ')).toEqual({ valid: false, reason: 'empty' });
      expect(validateCronExpression('0 0 * *')).toEqual({ valid: false, reason: 'field_count' });
      expect(validateCronExpression('0 0 * * * *')).toEqual({
        valid: false,
        reason: 'field_count',
      });
      expect(validateCronExpression('60 0 * * *')).toEqual({
        valid: false,
        reason: 'invalid_syntax',
      });
      expect(validateCronExpression('0 24 * * *')).toEqual({
        valid: false,
        reason: 'invalid_syntax',
      });
      expect(validateCronExpression('0 */0 * * *')).toEqual({
        valid: false,
        reason: 'invalid_syntax',
      });
      expect(validateCronExpression('0 5-2 * * *')).toEqual({
        valid: false,
        reason: 'invalid_syntax',
      });
    });
  });

  describe('resolveCronExpression & detectCronPreset', () => {
    it('maps presets to cron strings and back', () => {
      expect(resolveCronExpression('every_6h', '')).toBe('0 */6 * * *');
      expect(resolveCronExpression('every_12h', '')).toBe('0 */12 * * *');
      expect(resolveCronExpression('daily', '')).toBe('0 0 * * *');
      expect(resolveCronExpression('weekly', '')).toBe('0 0 * * 1');
      expect(resolveCronExpression('custom', '  30 4 * * *  ')).toBe('30 4 * * *');

      expect(detectCronPreset('0 0 * * *')).toBe('daily');
      expect(detectCronPreset('0 */6 * * *')).toBe('every_6h');
      expect(detectCronPreset('30 4 * * *')).toBe('custom');
    });
  });

  describe('generateCloudSyncWorkflowYaml & parseCloudSyncWorkflowYaml', () => {
    it('generates self-contained gh api YAML with pull-requests permission for create_pr strategy', () => {
      const yaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite',
        targetBranch: 'main',
        cron: '0 0 * * *',
        conflictStrategy: 'create_pr',
      });

      expect(yaml).toContain('name: GSM Sync Upstream');
      expect(yaml).toContain("- cron: '0 0 * * *'");
      expect(yaml).toContain('workflow_dispatch:');
      expect(yaml).toContain('contents: write');
      expect(yaml).toContain('pull-requests: write');
      expect(yaml).not.toContain('aormsby/Fork-Sync-With-Upstream-action');
      expect(yaml).toContain('GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
      expect(yaml).toContain('UPSTREAM_REPO: vitejs/vite');
      expect(yaml).toContain('TARGET_BRANCH: main');
      expect(yaml).toContain('CONFLICT_STRATEGY: create_pr');
      expect(yaml).toContain(
        'gh api -X POST "repos/$GITHUB_REPOSITORY/merge-upstream" -f branch="$TARGET_BRANCH"',
      );
      expect(yaml).toContain('gh api -X POST "repos/$GITHUB_REPOSITORY/pulls"');
      expect(yaml).toContain('HTTP 409');
      expect(yaml).toContain('HTTP 422');

      const parsed = parseCloudSyncWorkflowYaml(yaml);
      expect(parsed).toEqual({
        upstreamRepository: 'vitejs/vite',
        targetBranch: 'main',
        cron: '0 0 * * *',
        conflictStrategy: 'create_pr',
      });
    });

    it('omits pull-requests permission for skip_on_conflict strategy and round-trips cleanly', () => {
      const yaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'tailwindlabs/tailwindcss',
        targetBranch: 'release/v4',
        cron: '0 */12 * * *',
        conflictStrategy: 'skip_on_conflict',
      });

      expect(yaml).toContain('contents: write');
      expect(yaml).not.toContain('pull-requests: write');
      expect(yaml).toContain('UPSTREAM_REPO: tailwindlabs/tailwindcss');
      expect(yaml).toContain('TARGET_BRANCH: release/v4');
      expect(yaml).toContain('CONFLICT_STRATEGY: skip_on_conflict');

      expect(parseCloudSyncWorkflowYaml(yaml)).toEqual({
        upstreamRepository: 'tailwindlabs/tailwindcss',
        targetBranch: 'release/v4',
        cron: '0 */12 * * *',
        conflictStrategy: 'skip_on_conflict',
      });
    });

    it('strips CR/LF characters from scalar values to prevent multiline YAML injection', () => {
      const yaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite\nFAKE_KEY: evil',
        targetBranch: 'main\r\n  - run: echo pwned',
        cron: '0 0 * * *',
        conflictStrategy: 'create_pr',
      });

      expect(yaml).not.toMatch(/^\s*FAKE_KEY:/m);
      expect(yaml).not.toMatch(/^\s*-\s*run:\s*echo pwned/m);
      const parsed = parseCloudSyncWorkflowYaml(yaml);
      expect(parsed.upstreamRepository).toBe('vitejs/vite FAKE_KEY: evil');
      expect(parsed.targetBranch).toBe('main   - run: echo pwned');
    });

    it('quotes shell-hostile branch names and never interpolates them into the run block', () => {
      const hostileBranch = "feat/it's;$(touch pwned)`id`";
      const yaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite',
        targetBranch: hostileBranch,
        cron: '0 0 * * *',
        conflictStrategy: 'create_pr',
      });

      expect(yaml).toContain(`TARGET_BRANCH: 'feat/it''s;$(touch pwned)\`id\`'`);
      const runBlock = yaml.slice(yaml.indexOf('run: |'));
      expect(runBlock).not.toContain('feat/it');
      expect(runBlock).not.toContain('${{');
      expect(parseCloudSyncWorkflowYaml(yaml).targetBranch).toBe(hostileBranch);
    });

    it('quotes branch names that YAML would resolve to non-string scalars', () => {
      for (const branch of ['true', 'null', '123', 'on', '-dash', '0x10', '2024-release']) {
        const yaml = generateCloudSyncWorkflowYaml({
          upstreamRepository: 'vitejs/vite',
          targetBranch: branch,
          cron: '0 0 * * *',
          conflictStrategy: 'create_pr',
        });
        expect(yaml).toContain(`TARGET_BRANCH: '${branch}'`);
        expect(parseCloudSyncWorkflowYaml(yaml).targetBranch).toBe(branch);
      }
    });

    it('single-quotes cron values and rejects structural injection from an invalid cron or strategy', () => {
      const yaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite',
        targetBranch: 'main',
        cron: "0 0 * * *'\nEVIL: true",
        conflictStrategy:
          'create_pr\n  permissions: write-all' as unknown as CloudSyncConflictStrategy,
      });

      expect(yaml).not.toMatch(/^EVIL:/m);
      expect(yaml).not.toContain('write-all');
      expect(yaml).toContain('CONFLICT_STRATEGY: skip_on_conflict');
      expect(yaml).not.toContain('pull-requests: write');
      expect(yaml).toContain("- cron: '0 0 * * *'' EVIL: true'");
    });
  });

  describe('computeLineDiff', () => {
    it('marks all lines as added when previousText is null', () => {
      const diff = computeLineDiff(null, 'line1\nline2\n');
      expect(diff.addedCount).toBe(2);
      expect(diff.removedCount).toBe(0);
      expect(diff.hasChanges).toBe(true);
      expect(diff.lines.map((line) => line.type)).toEqual(['added', 'added']);
      expect(diff.lines[0].newLineNumber).toBe(1);
      expect(diff.lines[1].newLineNumber).toBe(2);
    });

    it('computes minimal additions and removals when updating existing YAML', () => {
      const oldYaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite',
        targetBranch: 'main',
        cron: '0 */6 * * *',
        conflictStrategy: 'skip_on_conflict',
      });
      const newYaml = generateCloudSyncWorkflowYaml({
        upstreamRepository: 'vitejs/vite',
        targetBranch: 'main',
        cron: '0 0 * * 1',
        conflictStrategy: 'create_pr',
      });

      const diff = computeLineDiff(oldYaml, newYaml);
      expect(diff.hasChanges).toBe(true);
      expect(diff.addedCount).toBeGreaterThan(0);
      expect(diff.removedCount).toBeGreaterThan(0);
      expect(
        diff.lines.some((l) => l.type === 'removed' && l.content.includes('0 */6 * * *')),
      ).toBe(true);
      expect(diff.lines.some((l) => l.type === 'added' && l.content.includes('0 0 * * 1'))).toBe(
        true,
      );
      expect(
        diff.lines.some((l) => l.type === 'added' && l.content.includes('pull-requests: write')),
      ).toBe(true);
    });

    it('reports no changes for identical content', () => {
      const yaml = 'a\nb\n';
      const diff = computeLineDiff(yaml, yaml);
      expect(diff.hasChanges).toBe(false);
      expect(diff.addedCount).toBe(0);
      expect(diff.removedCount).toBe(0);
    });
  });

  describe('findManagedCloudSyncWorkflow', () => {
    it('detects installed managed workflow and normalizes its state', () => {
      const workflows: WorkflowDefinition[] = [
        {
          id: 101,
          name: 'CI',
          path: '.github/workflows/ci.yml',
          state: 'active',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          url: 'https://api.github.com/repos/AmintaCCCP/vite/actions/workflows/101',
          html_url: 'https://github.com/AmintaCCCP/vite/actions/workflows/ci.yml',
          badge_url: 'https://github.com/AmintaCCCP/vite/workflows/CI/badge.svg',
        },
        {
          id: 102,
          name: 'GSM Sync Upstream',
          path: MANAGED_CLOUD_SYNC_WORKFLOW_PATH,
          state: 'disabled_fork',
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-01-01T00:00:00Z',
          url: 'https://api.github.com/repos/AmintaCCCP/vite/actions/workflows/102',
          html_url: 'https://github.com/AmintaCCCP/vite/actions/workflows/gsm-sync-upstream.yml',
          badge_url: 'https://github.com/AmintaCCCP/vite/workflows/GSM/badge.svg',
        },
      ];

      const status = findManagedCloudSyncWorkflow(workflows);
      expect(status.installed).toBe(true);
      expect(status.workflow?.id).toBe(102);
      expect(status.normalizedState?.isActive).toBe(false);
      expect(status.normalizedState?.reason).toBe('disabled_fork');
    });

    it('returns installed=false when managed workflow is absent', () => {
      expect(findManagedCloudSyncWorkflow([])).toEqual({ installed: false });
    });
  });

  describe('partitionForksForCloudSync', () => {
    it('partitions eligible forks and skips archived or detached forks', () => {
      const okFork = makeFork({ id: 1, full_name: 'u/ok' });
      const archivedFork = makeFork({ id: 2, full_name: 'u/arch', archived: true });
      const parentArchivedFork = makeFork({
        id: 3,
        full_name: 'u/parch',
        parent: {
          id: 300,
          name: 'parch',
          full_name: 'org/parch',
          html_url: 'https://github.com/org/parch',
          archived: true,
        },
      });
      const detachedFork = makeFork({
        id: 4,
        full_name: 'u/detached',
        parent: undefined,
        source: undefined as unknown as ForkRepo['source'],
      });

      const partitioned = partitionForksForCloudSync([
        okFork,
        archivedFork,
        parentArchivedFork,
        detachedFork,
      ]);

      expect(partitioned.eligible.map((f) => f.id)).toEqual([1]);
      expect(partitioned.skipped.map((s) => ({ id: s.fork.id, reason: s.reason }))).toEqual([
        { id: 2, reason: 'fork_archived' },
        { id: 3, reason: 'parent_archived' },
        { id: 4, reason: 'no_upstream' },
      ]);
    });
  });

  describe('classifyCloudSyncError', () => {
    it('classifies permission, archived, conflict, not_found, and rate_limit errors', () => {
      expect(
        classifyCloudSyncError({ status: 403, message: 'refusing to allow workflow' }).kind,
      ).toBe('permission_missing');
      expect(
        classifyCloudSyncError({
          name: 'GitHubArchivedRepositoryError',
          message: 'Repository was archived',
        }).kind,
      ).toBe('archived');
      expect(classifyCloudSyncError({ status: 409, message: 'sha does not match' }).kind).toBe(
        'conflict',
      );
      expect(classifyCloudSyncError({ status: 404, message: 'Not Found' }).kind).toBe('not_found');
      expect(classifyCloudSyncError({ status: 429, message: 'API rate limit exceeded' }).kind).toBe(
        'rate_limit',
      );
      expect(classifyCloudSyncError({ message: 'shared resource unavailable' }).kind).toBe('other');
      expect(classifyCloudSyncError({ message: 'shadow copy failed' }).kind).toBe('other');
      expect(classifyCloudSyncError({ message: 'Invalid SHA provided' }).kind).toBe('conflict');
    });
  });
});
