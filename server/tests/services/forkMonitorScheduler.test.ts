import { beforeEach, describe, expect, it, vi } from 'vitest';

const getDbMock = vi.fn();
const proxyRequestMock = vi.fn();

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => getDbMock(),
}));
vi.mock('../../src/config.js', () => ({
  config: { encryptionKey: 'a'.repeat(64) },
}));
vi.mock('../../src/services/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    errorFromError: vi.fn(),
  },
}));
vi.mock('../../src/services/proxyService.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/proxyService.js')>();
  return {
    ...original,
    proxyRequest: (...args: Parameters<typeof original.proxyRequest>) => proxyRequestMock(...args),
  };
});

const {
  ForkMonitorScheduler,
  loadServerForkMonitorBranchStatuses,
  loadServerForkMonitorConfig,
  loadServerForkMonitorStatuses,
  redactServerForkMonitorConfig,
  saveServerForkMonitorConfig,
} = await import('../../src/services/forkMonitorScheduler.js');

function createMemorySettingsDb() {
  const rows = new Map<string, string>();
  const db = {
    prepare: () => ({
      get: (key: string) => (rows.has(key) ? { value: rows.get(key) } : undefined),
      run: (key: string, value: string) => {
        rows.set(key, value);
        return { changes: 1 };
      },
    }),
  };
  getDbMock.mockReturnValue(db);
  return rows;
}

describe('forkMonitorScheduler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createMemorySettingsDb();
  });

  it('persists config with encrypted token and runs read-only Compare checks', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 60,
      githubToken: 'test-token-value',
      forks: [
        {
          id: 1,
          full_name: 'alice/demo',
          default_branch: 'main',
          parent_full_name: 'upstream/demo',
        },
        {
          id: 2,
          full_name: 'alice/div',
          default_branch: 'main',
          parent_full_name: 'upstream/div',
        },
      ],
    });

    const loaded = loadServerForkMonitorConfig();
    expect(loaded.enabled).toBe(true);
    expect(loaded.githubToken).toBe('test-token-value');
    expect(loaded.forks).toHaveLength(2);

    proxyRequestMock.mockImplementation(async (req: { url: string; method: string }) => {
      expect(req.method).toBe('GET');
      if (req.url.includes('alice/demo')) {
        return {
          status: 200,
          headers: {},
          data: {
            status: 'behind',
            behind_by: 3,
            ahead_by: 0,
            html_url: 'https://github.com/compare/1',
          },
        };
      }
      return {
        status: 200,
        headers: {},
        data: {
          status: 'diverged',
          behind_by: 2,
          ahead_by: 1,
          html_url: 'https://github.com/compare/2',
        },
      };
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();
    expect(result.checkedCount).toBe(2);
    expect(result.behindCount).toBe(1);
    expect(result.divergedCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(result.rateLimited).toBe(false);

    const statuses = loadServerForkMonitorStatuses();
    expect(statuses['alice/demo']?.status).toBe('behind');
    expect(statuses['alice/demo']?.behindBy).toBe(3);
    expect(statuses['alice/div']?.status).toBe('diverged');
  });

  it('aborts round immediately when GitHub returns HTTP 429 rate limit', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 30,
      forks: Array.from({ length: 6 }, (_, i) => ({
        id: i + 1,
        full_name: `alice/repo-${i + 1}`,
        default_branch: 'main',
        parent_full_name: `upstream/repo-${i + 1}`,
      })),
    });

    proxyRequestMock.mockResolvedValue({
      status: 429,
      headers: {},
      data: { message: 'API rate limit exceeded' },
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();
    expect(result.rateLimited).toBe(true);
    expect(result.failedCount).toBeGreaterThanOrEqual(1);
    expect(proxyRequestMock.mock.calls.length).toBeLessThan(6);
  });

  it('aborts round on secondary 403 rate limit responses without remaining headers', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 30,
      forks: Array.from({ length: 4 }, (_, i) => ({
        id: i + 1,
        full_name: `alice/repo-${i + 1}`,
        default_branch: 'main',
        parent_full_name: `upstream/repo-${i + 1}`,
      })),
    });

    proxyRequestMock.mockResolvedValue({
      status: 403,
      headers: {},
      data: { message: 'You have exceeded a secondary rate limit. Please wait a few minutes.' },
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();
    expect(result.rateLimited).toBe(true);
    expect(proxyRequestMock.mock.calls.length).toBeLessThan(4);
  });

  it('redacts the stored token and preserves it when a masked value is saved back', () => {
    saveServerForkMonitorConfig({
      enabled: true,
      githubToken: 'test-token-value',
      forks: [{ id: 1, full_name: 'alice/demo', parent_full_name: 'upstream/demo' }],
    });

    const loaded = loadServerForkMonitorConfig();
    const redacted = redactServerForkMonitorConfig(loaded);
    expect(redacted.githubToken).toBe('***');

    saveServerForkMonitorConfig({
      enabled: true,
      githubToken: redacted.githubToken,
      forks: [{ id: 1, full_name: 'alice/demo', parent_full_name: 'upstream/demo' }],
    });
    expect(loadServerForkMonitorConfig().githubToken).toBe('test-token-value');
  });

  it('polls tracked non-default branches alongside default branch and stores per-branch statuses', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 60,
      githubToken: 'test-token-value',
      forks: [
        {
          id: 1,
          full_name: 'alice/demo',
          default_branch: 'main',
          parent_full_name: 'upstream/demo',
          tracked_branches: ['dev', 'release/1.x'],
        },
      ],
    });

    proxyRequestMock.mockImplementation(async (req: { url: string }) => {
      if (req.url.includes('upstream:dev...alice:dev')) {
        return {
          status: 200,
          headers: {},
          data: { status: 'behind', behind_by: 4, ahead_by: 0 },
        };
      }
      if (req.url.includes('upstream:release/1.x...alice:release/1.x')) {
        return {
          status: 200,
          headers: {},
          data: { status: 'diverged', behind_by: 1, ahead_by: 2 },
        };
      }
      return {
        status: 200,
        headers: {},
        data: { status: 'identical', behind_by: 0, ahead_by: 0 },
      };
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();
    expect(result.checkedCount).toBe(3);
    expect(result.behindCount).toBe(1);
    expect(result.divergedCount).toBe(1);
    expect(result.rateLimited).toBe(false);

    const statuses = loadServerForkMonitorStatuses();
    const branchStatuses = loadServerForkMonitorBranchStatuses();
    expect(statuses['alice/demo']?.status).toBe('identical');
    expect(branchStatuses['alice/demo']?.dev?.status).toBe('behind');
    expect(branchStatuses['alice/demo']?.dev?.behindBy).toBe(4);
    expect(branchStatuses['alice/demo']?.['release/1.x']?.status).toBe('diverged');
    expect(scheduler.getStatus().branchStatuses['alice/demo']?.dev?.behindBy).toBe(4);
  });

  it('compares the default branch with upstream default_branch and flags missing pinned upstream branches', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 60,
      githubToken: 'test-token-value',
      forks: [
        {
          id: 1,
          full_name: 'alice/demo',
          default_branch: 'trunk',
          parent_full_name: 'upstream/demo',
          parent_default_branch: 'master',
          tracked_branches: ['feat/local-only'],
        },
      ],
    });

    proxyRequestMock.mockImplementation(async (req: { url: string }) => {
      if (req.url.includes('/compare/upstream:master...alice:trunk')) {
        return {
          status: 200,
          headers: {},
          data: { status: 'behind', behind_by: 2, ahead_by: 0 },
        };
      }
      if (req.url.includes('/compare/upstream:feat/local-only...alice:feat/local-only')) {
        return { status: 404, headers: {}, data: { message: 'Not Found' } };
      }
      return { status: 200, headers: {}, data: { status: 'identical', behind_by: 0, ahead_by: 0 } };
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();

    expect(result.checkedCount).toBe(2);
    expect(result.behindCount).toBe(1);
    expect(result.failedCount).toBe(0);
    expect(loadServerForkMonitorStatuses()['alice/demo']?.status).toBe('behind');
    expect(loadServerForkMonitorBranchStatuses()['alice/demo']?.['feat/local-only']?.status).toBe(
      'upstream_missing',
    );
  });

  it('resolves upstream default_branch for legacy configs without parent_default_branch', async () => {
    saveServerForkMonitorConfig({
      enabled: true,
      intervalMinutes: 60,
      githubToken: 'test-token-value',
      forks: [
        {
          id: 1,
          full_name: 'alice/demo',
          default_branch: 'trunk',
          parent_full_name: 'upstream/demo',
        },
      ],
    });

    proxyRequestMock.mockImplementation(async (req: { url: string }) => {
      if (req.url === 'https://api.github.com/repos/upstream/demo') {
        return { status: 200, headers: {}, data: { default_branch: 'master' } };
      }
      if (req.url.includes('/compare/upstream:master...alice:trunk')) {
        return {
          status: 200,
          headers: {},
          data: { status: 'behind', behind_by: 1, ahead_by: 0 },
        };
      }
      return { status: 404, headers: {}, data: {} };
    });

    const scheduler = new ForkMonitorScheduler();
    const result = await scheduler.runOnce();

    expect(result.behindCount).toBe(1);
    expect(loadServerForkMonitorStatuses()['alice/demo']?.status).toBe('behind');
  });
});
