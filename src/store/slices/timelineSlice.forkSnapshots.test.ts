import { describe, expect, it } from 'vitest';
import {
  MAX_TRACKED_FORK_BRANCHES,
  applyForkBranchSyncSnapshots,
  applyForkSyncSnapshots,
  extractForkBranchSnapshotsMap,
  extractForkSyncMap,
  getForkTrackedBranches,
  normalizeForkSyncSnapshot,
  normalizePersistedForks,
  removeForkBranchRecord,
  toggleForkTrackedBranch,
  type ForkRepoWithSyncSnapshot,
  type ForkSyncSnapshot,
} from './timelineSlice';

const makeFork = (
  id: number,
  overrides: Partial<ForkRepoWithSyncSnapshot> = {},
): ForkRepoWithSyncSnapshot => ({
  id,
  name: `fork-${id}`,
  fork: true,
  full_name: `alice/fork-${id}`,
  description: null,
  html_url: `https://github.com/alice/fork-${id}`,
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  default_branch: 'main',
  owner: { login: 'alice', avatar_url: 'https://github.com/alice.png' },
  source: {
    id: id + 1000,
    full_name: `upstream/fork-${id}`,
    name: `fork-${id}`,
    description: null,
    html_url: `https://github.com/upstream/fork-${id}`,
    stargazers_count: 10,
    forks_count: 2,
    updated_at: '2026-01-02T00:00:00.000Z',
    owner: { login: 'upstream', avatar_url: 'https://github.com/upstream.png' },
  },
  ...overrides,
});

const validSnapshot: ForkSyncSnapshot = {
  status: 'behind',
  behindBy: 3,
  aheadBy: 0,
  compareUrl: 'https://github.com/alice/fork-1/compare/up:main...alice:main',
  parentFullName: 'up/fork-1',
  checkedAt: '2026-08-20T10:00:00.000Z',
  checkedBranch: 'main',
  riskSignals: {
    totalChangedFiles: 2,
    removedFilesCount: 0,
    removedFilesRatio: 0,
    highDeletionRisk: false,
    workflowFilesChanged: false,
    changedWorkflowPaths: [],
    hasActiveWorkflows: false,
    forkArchived: false,
    parentArchived: false,
    hasAnyRisk: false,
  },
};

describe('timelineSlice fork sync snapshot helpers', () => {
  it('validates and normalizes fork sync snapshots, rejecting invalid or unchecked records', () => {
    expect(normalizeForkSyncSnapshot(null)).toBeUndefined();
    expect(
      normalizeForkSyncSnapshot({ status: 'unchecked', checkedAt: '2026-08-20T00:00:00Z' }),
    ).toBeUndefined();
    expect(
      normalizeForkSyncSnapshot({ status: 'behind', checkedAt: 'invalid-date' }),
    ).toBeUndefined();

    const normalized = normalizeForkSyncSnapshot(
      {
        status: 'behind',
        behindBy: 5,
        aheadBy: -1,
        checkedAt: '2026-08-20T10:00:00.000Z',
      },
      'develop',
    );
    expect(normalized).toMatchObject({
      status: 'behind',
      behindBy: 5,
      aheadBy: 0,
      checkedAt: '2026-08-20T10:00:00.000Z',
      checkedBranch: 'develop',
    });
  });

  it('preserves array and item references in normalizePersistedForks when forks have no syncSnapshot', () => {
    const forks = [makeFork(1), makeFork(2)];
    const result = normalizePersistedForks(forks);
    expect(result).toBe(forks);
    expect(result[0]).toBe(forks[0]);
  });

  it('strips invalid syncSnapshot while keeping valid ones in normalizePersistedForks', () => {
    const validFork = makeFork(1, { syncSnapshot: validSnapshot });
    const invalidFork = makeFork(2, {
      syncSnapshot: { status: 'bogus', checkedAt: 'bad' } as unknown as ForkSyncSnapshot,
    });
    const normalized = normalizePersistedForks([validFork, invalidFork]);
    expect(extractForkSyncMap(normalized)).toEqual({
      1: validSnapshot,
    });
    expect((normalized[1] as ForkRepoWithSyncSnapshot).syncSnapshot).toBeUndefined();
  });

  it('applies snapshots via applyForkSyncSnapshots without mutating unaffected forks', () => {
    const fork1 = makeFork(1);
    const fork2 = makeFork(2);
    const updated = applyForkSyncSnapshots([fork1, fork2], new Map([[1, validSnapshot]]));
    expect(updated[1]).toBe(fork2);
    expect(extractForkSyncMap(updated)).toEqual({ 1: validSnapshot });
  });

  it('re-normalizes corrupted riskSignals fields even when hasAnyRisk matches', () => {
    const corruptedFork = makeFork(1, {
      syncSnapshot: {
        ...validSnapshot,
        riskSignals: {
          ...validSnapshot.riskSignals,
          totalChangedFiles: -5,
          changedWorkflowPaths: [123 as unknown as string, 'ok.yml'],
        },
      },
    });
    const input = [corruptedFork];
    const normalized = normalizePersistedForks(input);
    expect(normalized).not.toBe(input);
    const snapshot = (normalized[0] as ForkRepoWithSyncSnapshot).syncSnapshot!;
    expect(snapshot.riskSignals.totalChangedFiles).toBe(0);
    expect(snapshot.riskSignals.changedWorkflowPaths).toEqual(['ok.yml']);
  });

  it('normalizes trackedBranches (excluding default branch and enforcing max 5) and branchSnapshots', () => {
    const devSnapshot: ForkSyncSnapshot = {
      ...validSnapshot,
      checkedBranch: 'dev',
      behindBy: 2,
    };
    const fork = makeFork(1, {
      default_branch: 'main',
      trackedBranches: [
        'main',
        'dev',
        'dev',
        'release/1',
        'release/2',
        'release/3',
        'release/4',
        'release/5',
      ],
      branchSnapshots: {
        main: validSnapshot,
        dev: devSnapshot,
        broken: { status: 'bogus', checkedAt: 'invalid' } as unknown as ForkSyncSnapshot,
      },
    });
    const normalized = normalizePersistedForks([fork]);
    expect(getForkTrackedBranches(normalized[0])).toEqual([
      'dev',
      'release/1',
      'release/2',
      'release/3',
      'release/4',
    ]);
    expect(getForkTrackedBranches(normalized[0])).toHaveLength(MAX_TRACKED_FORK_BRANCHES);
    expect(extractForkBranchSnapshotsMap(normalized)).toEqual({
      1: { dev: devSnapshot },
    });
    expect((normalized[0] as ForkRepoWithSyncSnapshot).branchSnapshots?.main).toBeUndefined();
  });

  it('toggles tracked branches with max 5 limit and removes branch records cleanly', () => {
    let forks: ForkRepoWithSyncSnapshot[] = [makeFork(1)];
    for (let i = 1; i <= MAX_TRACKED_FORK_BRANCHES; i += 1) {
      const res = toggleForkTrackedBranch(forks, 1, `feature-${i}`);
      expect(res.tracked).toBe(true);
      expect(res.limitReached).toBeFalsy();
      forks = res.forks as ForkRepoWithSyncSnapshot[];
    }
    const overLimit = toggleForkTrackedBranch(forks, 1, 'feature-6');
    expect(overLimit.tracked).toBe(false);
    expect(overLimit.limitReached).toBe(true);

    // Default branch is never tracked
    const defaultAttempt = toggleForkTrackedBranch(forks, 1, 'main');
    expect(defaultAttempt.tracked).toBe(false);

    // Apply branch snapshot and then remove branch record
    const featureSnapshot: ForkSyncSnapshot = { ...validSnapshot, checkedBranch: 'feature-1' };
    const withBranchSnapshot = applyForkBranchSyncSnapshots(forks, [
      { forkId: 1, branch: 'feature-1', snapshot: featureSnapshot },
    ]);
    expect(extractForkBranchSnapshotsMap(withBranchSnapshot)[1]?.['feature-1']).toEqual(
      featureSnapshot,
    );

    const afterRemoval = removeForkBranchRecord(withBranchSnapshot, 1, 'feature-1');
    expect(getForkTrackedBranches(afterRemoval[0])).not.toContain('feature-1');
    expect(extractForkBranchSnapshotsMap(afterRemoval)[1]?.['feature-1']).toBeUndefined();
  });
});
