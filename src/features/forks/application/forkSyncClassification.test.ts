import { describe, expect, it } from 'vitest';
import type { ForkRepo, WorkflowDefinition } from '../../../types';
import {
  classifyCompareResponse,
  computeForkRiskSignals,
  createDetachedForkResult,
  createFailedForkResult,
  createSyncedForkResult,
  enrichForkSyncResult,
  getForkEffectiveSidebarBucket,
  getForkSidebarBucket,
  hasLocalCommitsAhead,
  isParentArchivedFork,
  isSafeBatchSyncCandidate,
  isStaleUnmodifiedFork,
  partitionForksForHygieneCleanup,
  partitionForksForSafeBatchSync,
  shouldPreselectForBatchSync,
} from './forkSyncClassification';

const makeFork = (id: number, overrides: Partial<ForkRepo> = {}): ForkRepo => ({
  id,
  name: `repo-${id}`,
  fork: true,
  full_name: `alice/repo-${id}`,
  description: null,
  html_url: `https://github.com/alice/repo-${id}`,
  stargazers_count: 0,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  pushed_at: '2026-01-02T00:00:00Z',
  default_branch: 'main',
  owner: { login: 'alice', avatar_url: 'https://github.com/alice.png' },
  source: {
    id: id + 100,
    full_name: `upstream/repo-${id}`,
    name: `repo-${id}`,
    description: null,
    html_url: `https://github.com/upstream/repo-${id}`,
    stargazers_count: 5,
    forks_count: 1,
    updated_at: '2026-01-03T00:00:00Z',
    owner: { login: 'upstream', avatar_url: 'https://github.com/upstream.png' },
  },
  ...overrides,
});

const activeWorkflow: WorkflowDefinition = {
  id: 1,
  name: 'CI',
  path: '.github/workflows/ci.yml',
  state: 'active',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  url: 'https://api.github.com/repos/alice/repo-1/actions/workflows/1',
  html_url: 'https://github.com/alice/repo-1/blob/main/.github/workflows/ci.yml',
  badge_url: 'https://github.com/alice/repo-1/workflows/CI/badge.svg',
};

describe('forkSyncClassification', () => {
  it('classifies behind, diverged, ahead, and identical compare payloads accurately', () => {
    const behind = classifyCompareResponse(
      { status: 'behind', behind_by: 4, ahead_by: 0, html_url: 'https://github.com/a/b/compare/1' },
      { parentFullName: 'upstream/repo-1' },
    );
    expect(behind.status).toBe('behind');
    expect(behind.behindBy).toBe(4);
    expect(behind.aheadBy).toBe(0);
    expect(behind.compareUrl).toBe('https://github.com/a/b/compare/1');

    const diverged = classifyCompareResponse({ status: 'diverged', behind_by: 3, ahead_by: 2 });
    expect(diverged.status).toBe('diverged');
    expect(diverged.behindBy).toBe(3);
    expect(diverged.aheadBy).toBe(2);

    const ahead = classifyCompareResponse({ status: 'ahead', behind_by: 0, ahead_by: 5 });
    expect(ahead.status).toBe('ahead');
    expect(ahead.aheadBy).toBe(5);

    const identical = classifyCompareResponse({ status: 'identical', behind_by: 0, ahead_by: 0 });
    expect(identical.status).toBe('identical');
  });

  it('flags high deletion risk at >=30% ratio or >=10 removed files', () => {
    const ratioRisk = computeForkRiskSignals([
      { filename: 'a.ts', status: 'removed' },
      { filename: 'b.ts', status: 'removed' },
      { filename: 'c.ts', status: 'modified' },
      { filename: 'd.ts', status: 'modified' },
      { filename: 'e.ts', status: 'modified' },
      { filename: 'f.ts', status: 'modified' },
    ]);
    expect(ratioRisk.removedFilesCount).toBe(2);
    expect(ratioRisk.totalChangedFiles).toBe(6);
    expect(ratioRisk.highDeletionRisk).toBe(true);
    expect(ratioRisk.hasAnyRisk).toBe(true);

    const countRiskFiles = [
      ...Array.from({ length: 10 }, (_, i) => ({ filename: `rm-${i}.ts`, status: 'removed' })),
      ...Array.from({ length: 40 }, (_, i) => ({ filename: `mod-${i}.ts`, status: 'modified' })),
    ];
    const countRisk = computeForkRiskSignals(countRiskFiles);
    expect(countRisk.removedFilesCount).toBe(10);
    expect(countRisk.removedFilesRatio).toBeCloseTo(0.2);
    expect(countRisk.highDeletionRisk).toBe(true);

    const safeFiles = computeForkRiskSignals([
      { filename: 'a.ts', status: 'removed' },
      { filename: 'b.ts', status: 'modified' },
      { filename: 'c.ts', status: 'modified' },
      { filename: 'd.ts', status: 'added' },
    ]);
    expect(safeFiles.highDeletionRisk).toBe(false);
    expect(safeFiles.hasAnyRisk).toBe(false);
  });

  it('flags workflow file changes, active workflows, and archived status', () => {
    const signals = computeForkRiskSignals(
      [{ filename: '.github/workflows/deploy.yml', status: 'modified' }],
      { workflows: [activeWorkflow], forkArchived: true, parentArchived: false },
    );
    expect(signals.workflowFilesChanged).toBe(true);
    expect(signals.changedWorkflowPaths).toEqual(['.github/workflows/deploy.yml']);
    expect(signals.hasActiveWorkflows).toBe(true);
    expect(signals.forkArchived).toBe(true);
    expect(signals.hasAnyRisk).toBe(true);
  });

  it('preserves detached and check_failed buckets without collapsing into current or unchecked', () => {
    expect(getForkSidebarBucket(createDetachedForkResult())).toBe('detached');
    expect(getForkSidebarBucket(createFailedForkResult('HTTP 403'))).toBe('failed');
    expect(getForkSidebarBucket(undefined)).toBe('unchecked');
    expect(
      getForkSidebarBucket(
        classifyCompareResponse({ status: 'diverged', behind_by: 2, ahead_by: 1 }),
      ),
    ).toBe('diverged');
    expect(
      getForkSidebarBucket(
        classifyCompareResponse({ status: 'behind', behind_by: 2, ahead_by: 0 }),
      ),
    ).toBe('update');
    expect(
      getForkSidebarBucket(
        classifyCompareResponse({ status: 'identical', behind_by: 0, ahead_by: 0 }),
      ),
    ).toBe('current');
    expect(
      getForkSidebarBucket(classifyCompareResponse({ status: 'ahead', behind_by: 0, ahead_by: 2 })),
    ).toBe('current');
  });

  it('filters safe batch sync candidates strictly and preselects only clean forks', () => {
    const cleanFork = makeFork(1);
    const riskyDeletionFork = makeFork(2);
    const activeWfFork = makeFork(3);
    const divergedFork = makeFork(4);
    const archivedFork = makeFork(5, { archived: true });
    const detachedFork = makeFork(6);
    const failedFork = makeFork(7);

    const forkSyncMap = {
      1: classifyCompareResponse(
        { status: 'behind', behind_by: 3, ahead_by: 0 },
        { parentFullName: 'upstream/repo-1' },
      ),
      2: classifyCompareResponse(
        {
          status: 'behind',
          behind_by: 2,
          ahead_by: 0,
          files: [
            { filename: 'a.ts', status: 'removed' },
            { filename: 'b.ts', status: 'modified' },
          ],
        },
        { parentFullName: 'upstream/repo-2' },
      ),
      3: classifyCompareResponse(
        { status: 'behind', behind_by: 1, ahead_by: 0 },
        { parentFullName: 'upstream/repo-3' },
      ),
      4: classifyCompareResponse(
        { status: 'diverged', behind_by: 2, ahead_by: 1 },
        { parentFullName: 'upstream/repo-4' },
      ),
      5: classifyCompareResponse(
        { status: 'behind', behind_by: 2, ahead_by: 0 },
        { parentFullName: 'upstream/repo-5' },
      ),
      6: createDetachedForkResult(),
      7: createFailedForkResult('rate limited'),
    };

    const partition = partitionForksForSafeBatchSync(
      [
        cleanFork,
        riskyDeletionFork,
        activeWfFork,
        divergedFork,
        archivedFork,
        detachedFork,
        failedFork,
      ],
      forkSyncMap,
      { 3: [activeWorkflow] },
    );

    expect(partition.candidates.map((c) => c.fork.id)).toEqual([1, 2, 3]);
    expect(partition.excludedCount).toBe(4);
    expect(partition.candidates[0].preselected).toBe(true);
    expect(partition.candidates[1].preselected).toBe(false);
    expect(partition.candidates[2].preselected).toBe(false);
    expect(shouldPreselectForBatchSync(partition.candidates[0].syncResult)).toBe(true);
    expect(isSafeBatchSyncCandidate(archivedFork, forkSyncMap[5])).toBe(false);

    const enriched = enrichForkSyncResult(forkSyncMap[3], activeWfFork, [activeWorkflow]);
    expect(enriched?.riskSignals.hasActiveWorkflows).toBe(true);

    const synced = createSyncedForkResult(forkSyncMap[1]);
    expect(synced.status).toBe('identical');
    expect(synced.behindBy).toBe(0);
  });

  it('classifies upstream-archived and stale-unmodified hygiene candidates safely', () => {
    const nowMs = Date.parse('2026-07-01T00:00:00Z');
    const parentArchivedFork = makeFork(10, {
      pushed_at: '2026-06-15T00:00:00Z',
      parent: {
        id: 110,
        full_name: 'upstream/repo-10',
        name: 'repo-10',
        html_url: 'https://github.com/upstream/repo-10',
        archived: true,
      },
    });
    const staleUnmodifiedFork = makeFork(11, {
      pushed_at: '2025-01-01T00:00:00Z',
      updated_at: '2025-01-01T00:00:00Z',
    });
    const aheadFork = makeFork(12, {
      pushed_at: '2025-01-01T00:00:00Z',
    });

    const behindResult = classifyCompareResponse({ status: 'behind', behind_by: 1, ahead_by: 0 });
    const divergedResult = classifyCompareResponse({
      status: 'diverged',
      behind_by: 1,
      ahead_by: 2,
    });

    expect(isParentArchivedFork(parentArchivedFork, behindResult)).toBe(true);
    expect(isStaleUnmodifiedFork(staleUnmodifiedFork, behindResult, 180, nowMs)).toBe(true);
    expect(isStaleUnmodifiedFork(aheadFork, divergedResult, 180, nowMs)).toBe(false);
    expect(hasLocalCommitsAhead(divergedResult)).toBe(true);

    const partition = partitionForksForHygieneCleanup(
      [parentArchivedFork, staleUnmodifiedFork, aheadFork],
      { 10: behindResult, 11: behindResult, 12: divergedResult },
      { 11: [activeWorkflow] },
      { staleDays: 180, nowMs },
    );

    expect(partition.candidates.map((c) => c.fork.id)).toEqual([10, 11]);
    expect(partition.parentArchivedCount).toBe(1);
    expect(partition.staleUnmodifiedCount).toBe(1);
    expect(partition.candidates[0].canDelete).toBe(true);
    expect(partition.candidates[0].preselected).toBe(true);
    expect(partition.candidates[1].hasActiveWorkflows).toBe(true);
    expect(partition.candidates[1].preselected).toBe(false);
  });

  it('builds bounded diffPreview from Compare payload prioritizing workflow and removed files', () => {
    const rawCommits = Array.from({ length: 20 }, (_, i) => ({
      sha: `${String(i + 1).padStart(7, '0')}abcdef1234567890`,
      html_url: `https://github.com/upstream/repo/commit/${i + 1}`,
      commit: {
        message: `commit #${i + 1}\n\nDetailed body line`,
        author: { name: `Author ${i + 1}`, date: '2026-08-01T00:00:00Z' },
      },
      author: { login: `dev${i + 1}` },
    }));
    const rawFiles = [
      ...Array.from({ length: 32 }, (_, i) => ({
        filename: `src/file-${i}.ts`,
        status: 'modified',
        additions: 5,
        deletions: 1,
        changes: 6,
      })),
      {
        filename: 'src/deleted.ts',
        status: 'removed',
        additions: 0,
        deletions: 50,
        changes: 50,
      },
      {
        filename: '.github/workflows/release.yml',
        status: 'modified',
        additions: 12,
        deletions: 3,
        changes: 15,
      },
    ];

    const result = classifyCompareResponse({
      status: 'behind',
      behind_by: 20,
      ahead_by: 0,
      total_commits: 20,
      commits: rawCommits,
      files: rawFiles,
    });

    expect(result.diffPreview).toBeDefined();
    expect(result.diffPreview!.commits).toHaveLength(15);
    expect(result.diffPreview!.commitsTruncated).toBe(true);
    expect(result.diffPreview!.totalCommits).toBe(20);
    // Most recent commit first, first-line message only
    expect(result.diffPreview!.commits[0].message).toBe('commit #20');
    expect(result.diffPreview!.commits[0].author).toBe('dev20');
    expect(result.diffPreview!.commits[0].shortSha).toBe('0000020');

    expect(result.diffPreview!.files).toHaveLength(30);
    expect(result.diffPreview!.filesTruncated).toBe(true);
    expect(result.diffPreview!.totalFiles).toBe(34);
    // Workflow file first, removed file second
    expect(result.diffPreview!.files[0].filename).toBe('.github/workflows/release.yml');
    expect(result.diffPreview!.files[0].isWorkflow).toBe(true);
    expect(result.diffPreview!.files[1].filename).toBe('src/deleted.ts');
    expect(result.diffPreview!.files[1].status).toBe('removed');
  });

  it('partitions (fork, branch) candidates across default and tracked non-default branches', () => {
    const fork = {
      ...makeFork(20, { default_branch: 'main' }),
      trackedBranches: ['dev', 'release/2.x'],
    };
    const mainBehind = classifyCompareResponse(
      { status: 'behind', behind_by: 2, ahead_by: 0 },
      { parentFullName: 'upstream/repo-20' },
    );
    const devBehind = classifyCompareResponse(
      { status: 'behind', behind_by: 4, ahead_by: 0 },
      { parentFullName: 'upstream/repo-20' },
    );
    const releaseDiverged = classifyCompareResponse(
      { status: 'diverged', behind_by: 1, ahead_by: 3 },
      { parentFullName: 'upstream/repo-20' },
    );

    const partition = partitionForksForSafeBatchSync(
      [fork],
      { 20: mainBehind },
      {},
      { 20: { dev: devBehind, 'release/2.x': releaseDiverged } },
    );

    expect(partition.candidates).toHaveLength(2);
    expect(partition.candidates.map((c) => c.branch)).toEqual(['main', 'dev']);
    expect(partition.candidates[0].isDefaultBranch).toBe(true);
    expect(partition.candidates[1].isDefaultBranch).toBe(false);
    expect(partition.excludedCount).toBe(1);
  });
});

describe('getForkEffectiveSidebarBucket', () => {
  it('elevates a fork to update or diverged when default branch is identical but a pinned branch needs sync', () => {
    const forkUpdate = { ...makeFork(101), trackedBranches: ['dev'] };
    const forkDiverged = { ...makeFork(102), trackedBranches: ['dev', 'release/1.x'] };
    const identical = classifyCompareResponse(
      { status: 'identical', behind_by: 0, ahead_by: 0 },
      { parentFullName: 'upstream/repo' },
    );
    const behind = classifyCompareResponse(
      { status: 'behind', behind_by: 3, ahead_by: 0 },
      { parentFullName: 'upstream/repo' },
    );
    const diverged = classifyCompareResponse(
      { status: 'diverged', behind_by: 2, ahead_by: 1 },
      { parentFullName: 'upstream/repo' },
    );

    expect(
      getForkEffectiveSidebarBucket(forkUpdate, { 101: identical }, { 101: { dev: behind } }),
    ).toBe('update');

    // Priority: diverged > update
    expect(
      getForkEffectiveSidebarBucket(
        forkDiverged,
        { 102: identical },
        { 102: { dev: behind, 'release/1.x': diverged } },
      ),
    ).toBe('diverged');
  });

  it('respects urgency priority diverged > update > failed > detached > unchecked > current and partitions mutually exclusively', () => {
    const forks = [
      { ...makeFork(1), trackedBranches: ['dev'] },
      { ...makeFork(2), trackedBranches: ['dev'] },
      { ...makeFork(3), trackedBranches: ['dev'] },
      { ...makeFork(4), trackedBranches: [] as string[] },
    ];
    const identical = classifyCompareResponse(
      { status: 'identical', behind_by: 0, ahead_by: 0 },
      { parentFullName: 'upstream/repo' },
    );
    const errorRes = createFailedForkResult('network', {
      parentFullName: 'upstream/repo',
    });
    const behind = classifyCompareResponse(
      { status: 'behind', behind_by: 1, ahead_by: 0 },
      { parentFullName: 'upstream/repo' },
    );

    const forkSyncMap = {
      1: identical,
      2: identical,
      3: identical,
    };
    const branchSyncMap = {
      1: { dev: errorRes },
      2: { dev: behind },
      3: {},
    };

    const buckets = forks.map((f) => getForkEffectiveSidebarBucket(f, forkSyncMap, branchSyncMap));
    expect(buckets).toEqual(['failed', 'update', 'unchecked', 'unchecked']);
    expect(buckets).toHaveLength(forks.length);
  });
});
