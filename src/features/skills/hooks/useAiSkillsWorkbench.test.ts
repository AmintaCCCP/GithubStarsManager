import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  RemoteDiscoveredSkill,
  SkillFileEntry,
  UnifiedSkillItem,
} from '../../../types/aiSkills';
import type { ProbeSessionCheckpoint } from '../../../services/skillsService';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  // Identity translator that still records interpolation params so tests can
  // assert on counts passed to toasts (e.g. restored/conflicts/failed).
  t: vi.fn((key: string) => key),
  loadCachedRemoteSkills: vi.fn(() => []),
  loadSkillAiAnalyses: vi.fn(() => ({})),
  loadProbeSessionCheckpoint: vi.fn((): ProbeSessionCheckpoint | null => null),
  saveProbeSessionCheckpoint: vi.fn(),
  loadRemoteSkillFiles: vi.fn(),
  probeStarredRepositoriesForSkills: vi.fn(),
  analyzeSkillWithAi: vi.fn(),
  starSkillSourceRepo: vi.fn(),
  storeState: {
    repositories: [] as unknown[],
    githubToken: 'ghp_test_token',
    language: 'zh',
    aiConfigs: [] as unknown[],
    activeAIConfig: null as string | null,
  },
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) => selector(mocks.storeState),
}));

vi.mock('../../../services/electronProxy', () => ({
  isElectron: () => true,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
    confirm: mocks.confirm,
  }),
}));

vi.mock('../../../i18n/useT', () => ({
  useT: () => mocks.t,
}));

vi.mock('../../../services/skillsService', () => ({
  loadCachedRemoteSkills: mocks.loadCachedRemoteSkills,
  loadSkillAiAnalyses: mocks.loadSkillAiAnalyses,
  loadRemoteSkillFiles: mocks.loadRemoteSkillFiles,
  loadRemoteSkillSingleFile: vi.fn(
    async (params: {
      skill: RemoteDiscoveredSkill;
      file: SkillFileEntry;
      githubToken: string;
      signal?: AbortSignal;
    }) => {
      const files = await mocks.loadRemoteSkillFiles({
        skill: params.skill,
        githubToken: params.githubToken,
        signal: params.signal,
      });
      return Array.isArray(files) && files[0] ? files[0] : params.file;
    },
  ),
  loadProbeSessionCheckpoint: mocks.loadProbeSessionCheckpoint,
  saveProbeSessionCheckpoint: mocks.saveProbeSessionCheckpoint,
  runSkillsStorageAutoCleanup: vi.fn(() => ({
    summary: {
      removedRemoteCount: 0,
      removedAiAnalysisCount: 0,
      prunedScenarioSkillIdsCount: 0,
      prunedBatchIdsCount: 0,
      totalCleaned: 0,
    },
    cleanedRemoteSkills: [],
    cleanedAiAnalyses: {},
  })),
  runDeepSkillsCacheCleanup: vi.fn(() => ({
    summary: {
      removedRemoteCount: 0,
      removedAiAnalysisCount: 0,
      prunedScenarioSkillIdsCount: 0,
      prunedBatchIdsCount: 0,
      totalCleaned: 0,
    },
    cleanedRemoteSkills: [],
    cleanedAiAnalyses: {},
  })),
  probeStarredRepositoriesForSkills: mocks.probeStarredRepositoriesForSkills,
  analyzeSkillWithAi: mocks.analyzeSkillWithAi,
  starSkillSourceRepo: mocks.starSkillSourceRepo,
  SKILL_AI_PROMPT_VERSION: 'v2',
  computeSkillContentFingerprint: (skill: { id: string; local?: { content?: string } }) =>
    `fp:${skill.id}:${skill.local?.content ?? ''}`,
}));

import { useAiSkillsWorkbench } from './useAiSkillsWorkbench';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createRemoteSkill(overrides: Partial<RemoteDiscoveredSkill> = {}): RemoteDiscoveredSkill {
  return {
    id: 'remote:acme/skills:.claude/skills/code-review',
    name: 'Code Review',
    slug: 'code-review',
    description: 'Reviews pull requests',
    repoFullName: 'acme/skills',
    repoHtmlUrl: 'https://github.com/acme/skills',
    defaultBranch: 'main',
    commitSha: 'abc123',
    kind: 'claude_skill',
    rootPath: '.claude/skills/code-review',
    entryPath: '.claude/skills/code-review/SKILL.md',
    files: [],
    ...overrides,
  };
}

function createUnifiedRemoteSkill(
  remote: RemoteDiscoveredSkill,
  overrides: Partial<UnifiedSkillItem> = {},
): UnifiedSkillItem {
  return {
    id: remote.id,
    slug: remote.slug,
    name: remote.name,
    description: remote.description,
    status: 'remote_only',
    sourceRepo: remote.repoFullName,
    sourcePath: remote.rootPath,
    remote,
    ...overrides,
  };
}

describe('useAiSkillsWorkbench', () => {
  const originalElectronAPI = window.electronAPI;
  let scanLocalMock: ReturnType<typeof vi.fn>;
  let getTargetsMock: ReturnType<typeof vi.fn>;
  let installOrUpdateMock: ReturnType<typeof vi.fn>;
  let listBackupsMock: ReturnType<typeof vi.fn>;
  let selectPathMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mocks.toast.mockClear();
    mocks.t.mockClear();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.loadRemoteSkillFiles.mockReset();
    mocks.probeStarredRepositoriesForSkills.mockReset();
    mocks.analyzeSkillWithAi.mockReset();
    mocks.loadCachedRemoteSkills.mockReset().mockReturnValue([]);
    mocks.loadSkillAiAnalyses.mockReset().mockReturnValue({});
    mocks.loadProbeSessionCheckpoint.mockReset().mockReturnValue(null);
    mocks.saveProbeSessionCheckpoint.mockReset();
    mocks.storeState.repositories = [];
    mocks.storeState.githubToken = 'ghp_test_token';
    mocks.storeState.aiConfigs = [];
    mocks.storeState.activeAIConfig = null;

    scanLocalMock = vi.fn().mockResolvedValue({ ok: true, skills: [] });
    getTargetsMock = vi.fn().mockResolvedValue({
      ok: true,
      targets: [
        {
          id: 'claude',
          label: 'Claude Code (~/.claude/skills)',
          dirPath: '/Users/tester/.claude/skills',
        },
        {
          id: 'codex',
          label: 'Codex (~/.codex/skills)',
          dirPath: '/Users/tester/.codex/skills',
        },
        {
          id: 'cursor',
          label: 'Cursor (~/.cursor/rules)',
          dirPath: '/Users/tester/.cursor/rules',
        },
        {
          id: 'agents',
          label: 'Agents (~/.agents/skills)',
          dirPath: '/Users/tester/.agents/skills',
        },
      ],
    });
    installOrUpdateMock = vi.fn().mockResolvedValue({ ok: true });
    listBackupsMock = vi.fn().mockResolvedValue({ ok: true, backups: [] });
    selectPathMock = vi.fn().mockResolvedValue({
      ok: true,
      canceled: false,
      filePath: '/Users/tester/workspace/my-project',
    });

    window.electronAPI = {
      setProxy: vi.fn(),
      testProxy: vi.fn(),
      skills: {
        scanLocal: scanLocalMock,
        getTargets: getTargetsMock,
        installOrUpdate: installOrUpdateMock,
        rollback: vi.fn().mockResolvedValue({ ok: true }),
        listBackups: listBackupsMock,
        openDir: vi.fn().mockResolvedValue({ ok: true }),
      },
      localApps: {
        scan: vi.fn(),
        probeVersion: vi.fn(),
        selectPath: selectPathMock,
        applyUpdate: vi.fn(),
        rollback: vi.fn(),
        listBackups: vi.fn(),
        runHook: vi.fn(),
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    window.electronAPI = originalElectronAPI;
  });

  it('installs remote_only skill to default claude root and syncs all multi-file assets', async () => {
    mocks.loadRemoteSkillFiles.mockResolvedValue([
      {
        path: '.claude/skills/code-review/SKILL.md',
        relativePath: 'SKILL.md',
        content: '# Code Review\n',
      },
      {
        path: '.claude/skills/code-review/scripts/lint.sh',
        relativePath: 'scripts/lint.sh',
        content: '#!/usr/bin/env bash\necho ok\n',
      },
    ]);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    const remoteOnlySkill: UnifiedSkillItem = {
      id: 'remote:acme/skills:.claude/skills/code-review',
      slug: 'code-review',
      name: 'Code Review',
      description: 'Reviews pull requests',
      status: 'remote_only',
      sourceRepo: 'acme/skills',
      remote: {
        id: 'remote:acme/skills:.claude/skills/code-review',
        name: 'Code Review',
        slug: 'code-review',
        description: 'Reviews pull requests',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'abc123',
        kind: 'claude_skill',
        rootPath: '.claude/skills/code-review',
        entryPath: '.claude/skills/code-review/SKILL.md',
        files: [],
      },
    };

    let installed = false;
    await act(async () => {
      installed = await result.current.installOrSyncSkill(remoteOnlySkill, 'claude');
    });

    expect(installed).toBe(true);
    expect(installOrUpdateMock).toHaveBeenCalledTimes(2);
    expect(installOrUpdateMock).toHaveBeenNthCalledWith(1, {
      targetDir: '/Users/tester/.claude/skills',
      relativePath: 'code-review/SKILL.md',
      content: '# Code Review\n',
      sourceRepo: 'acme/skills',
      sourcePath: '.claude/skills/code-review',
      remoteSha: 'abc123',
      forceOverwrite: false,
    });
    expect(installOrUpdateMock).toHaveBeenNthCalledWith(2, {
      targetDir: '/Users/tester/.claude/skills',
      relativePath: 'code-review/scripts/lint.sh',
      content: '#!/usr/bin/env bash\necho ok\n',
      sourceRepo: 'acme/skills',
      sourcePath: '.claude/skills/code-review',
      remoteSha: 'abc123',
      forceOverwrite: false,
    });
  });

  it('updates an already-installed skill into the skill root without double-nesting slug', async () => {
    mocks.loadRemoteSkillFiles.mockResolvedValue([
      {
        path: '.claude/skills/code-review/SKILL.md',
        relativePath: 'SKILL.md',
        content: '# Code Review v2\n',
      },
    ]);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    const installedSkill: UnifiedSkillItem = {
      id: 'unified:code-review',
      slug: 'code-review',
      name: 'Code Review',
      description: 'Reviews pull requests',
      status: 'update_available',
      sourceRepo: 'acme/skills',
      local: {
        id: 'local:1',
        name: 'Code Review',
        slug: 'code-review',
        description: 'Old',
        rootId: 'claude',
        rootLabel: 'Claude Code (~/.claude/skills)',
        dirPath: '/Users/tester/.claude/skills/code-review',
        entryFilePath: '/Users/tester/.claude/skills/code-review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'oldhash',
        content: '# Code Review v1\n',
        isManaged: true,
        isReadOnly: false,
        files: ['code-review/SKILL.md'],
        meta: { source_repo: 'acme/skills', content_hash: 'oldhash' },
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      remote: {
        id: 'remote:acme/skills:.claude/skills/code-review',
        name: 'Code Review',
        slug: 'code-review',
        description: 'Reviews pull requests',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'def456',
        kind: 'claude_skill',
        rootPath: '.claude/skills/code-review',
        entryPath: '.claude/skills/code-review/SKILL.md',
        files: [],
      },
    };

    let updated = false;
    await act(async () => {
      updated = await result.current.installOrSyncSkill(installedSkill, 'claude');
    });

    expect(updated).toBe(true);
    expect(installOrUpdateMock).toHaveBeenCalledTimes(1);
    const callArg = installOrUpdateMock.mock.calls[0][0];
    expect(callArg.targetDir).toBe('/Users/tester/.claude/skills');
    expect(callArg.relativePath).toBe('code-review/SKILL.md');
    expect(callArg.targetDir).not.toContain('/code-review');
    expect(callArg.sourcePath).toBe('.claude/skills/code-review');
    expect(callArg.remoteSha).toBe('def456');
  });

  it('calls localApps.selectPath with directory mode in scanWorkspace', async () => {
    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.scanWorkspace();
    });

    expect(selectPathMock).toHaveBeenCalledWith('directory');
    expect(scanLocalMock).toHaveBeenCalledWith({
      workspaceRoots: ['/Users/tester/workspace/my-project'],
    });
  });

  it('maps Electron source metadata into local skill meta with base content hash fallback', async () => {
    scanLocalMock.mockResolvedValue({
      ok: true,
      skills: [
        {
          id: 'local:base-hash',
          scope: 'claude',
          rootDir: '/Users/tester/.claude/skills',
          filePath: '/Users/tester/.claude/skills/review/SKILL.md',
          relativePath: 'review/SKILL.md',
          fileName: 'SKILL.md',
          name: 'review',
          description: 'Review skill',
          sourceRepo: 'acme/skills',
          sourcePath: '.claude/skills/review',
          remoteSha: 'sha-1',
          baseContentHash: 'base-hash',
          managed: true,
          content: '# Review',
          contentHash: 'wrapped-hash',
          sizeBytes: 8,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'local:content-hash',
          scope: 'codex',
          rootDir: '/Users/tester/.codex/skills',
          filePath: '/Users/tester/.codex/skills/lint/SKILL.md',
          relativePath: 'lint/SKILL.md',
          fileName: 'SKILL.md',
          name: 'lint',
          description: 'Lint skill',
          sourceRepo: 'acme/skills',
          managed: true,
          content: '# Lint',
          contentHash: 'current-hash',
          sizeBytes: 6,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.unifiedSkills).toHaveLength(2));

    const baseHashSkill = result.current.unifiedSkills.find(
      (item) => item.local?.id === 'local:base-hash',
    );
    expect(baseHashSkill?.local?.meta).toEqual({
      source_repo: 'acme/skills',
      source_path: '.claude/skills/review',
      remote_sha: 'sha-1',
      content_hash: 'base-hash',
    });

    const contentHashSkill = result.current.unifiedSkills.find(
      (item) => item.local?.id === 'local:content-hash',
    );
    expect(contentHashSkill?.local?.meta).toEqual({
      source_repo: 'acme/skills',
      source_path: undefined,
      remote_sha: undefined,
      content_hash: 'current-hash',
    });
  });

  it('ignores stale preview responses when switching skills', async () => {
    const backupsA = createDeferred<{ ok: boolean; backups: unknown[] }>();
    const backupsB = createDeferred<{ ok: boolean; backups: unknown[] }>();
    const filesA = createDeferred<SkillFileEntry[]>();
    const filesB = createDeferred<SkillFileEntry[]>();
    listBackupsMock
      .mockImplementationOnce(() => backupsA.promise)
      .mockImplementationOnce(() => backupsB.promise);
    mocks.loadRemoteSkillFiles.mockImplementation(({ skill }: { skill: RemoteDiscoveredSkill }) =>
      skill.id === remoteB.id ? filesB.promise : filesA.promise,
    );

    const remoteA = createRemoteSkill({
      id: 'remote:acme/skills:.claude/skills/a',
      slug: 'a',
      name: 'A',
      rootPath: '.claude/skills/a',
      entryPath: '.claude/skills/a/SKILL.md',
    });
    const remoteB = createRemoteSkill({
      id: 'remote:acme/skills:.claude/skills/b',
      slug: 'b',
      name: 'B',
      rootPath: '.claude/skills/b',
      entryPath: '.claude/skills/b/SKILL.md',
    });
    const localA = {
      id: 'local:a',
      name: 'A',
      slug: 'a',
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: '/tmp/a',
      entryFilePath: '/tmp/a/SKILL.md',
      entryFileName: 'SKILL.md',
      contentHash: 'hash-a',
      content: 'Local A',
      isManaged: true,
      files: ['SKILL.md'],
      meta: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const localB = {
      ...localA,
      id: 'local:b',
      name: 'B',
      slug: 'b',
      dirPath: '/tmp/b',
      entryFilePath: '/tmp/b/SKILL.md',
      content: 'Local B',
    };
    const skillA = createUnifiedRemoteSkill(remoteA, { local: localA });
    const skillB = createUnifiedRemoteSkill(remoteB, { local: localB });

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    act(() => result.current.selectSkill(skillA));
    act(() => result.current.selectSkill(skillB));

    await act(async () => {
      backupsB.resolve({
        ok: true,
        backups: [
          {
            id: 'backup-b',
            targetPath: '/tmp/b/SKILL.md',
            relativePath: 'b/SKILL.md',
            sourceRepo: 'acme/skills',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      });
    });
    await act(async () => {
      filesB.resolve([
        {
          path: '.claude/skills/b/SKILL.md',
          relativePath: 'SKILL.md',
          content: 'Remote B',
        },
      ]);
    });

    await waitFor(() => expect(result.current.previewFiles[0]?.content).toBe('Remote B'));
    await waitFor(() => expect(result.current.backups[0]?.id).toBe('backup-b'));
    expect(result.current.localEntryContent).toBe('Local B');
    expect(result.current.loadingPreview).toBe(false);

    await act(async () => {
      backupsA.resolve({
        ok: true,
        backups: [
          {
            id: 'backup-a',
            targetPath: '/tmp/a/SKILL.md',
            relativePath: 'a/SKILL.md',
            sourceRepo: 'acme/skills',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      });
      filesA.resolve([
        {
          path: '.claude/skills/a/SKILL.md',
          relativePath: 'SKILL.md',
          content: 'Remote A',
        },
      ]);
    });

    expect(result.current.previewFiles[0]?.content).toBe('Remote B');
    expect(result.current.backups[0]?.id).toBe('backup-b');
    expect(result.current.localEntryContent).toBe('Local B');
    expect(result.current.loadingPreview).toBe(false);
  });

  it('ignores a stale remote preview response that resolves after the newer skill', async () => {
    const filesA = createDeferred<SkillFileEntry[]>();
    const filesB = createDeferred<SkillFileEntry[]>();
    const remoteA = createRemoteSkill({
      id: 'remote:acme/skills:.claude/skills/a',
      slug: 'a',
      name: 'A',
      rootPath: '.claude/skills/a',
      entryPath: '.claude/skills/a/SKILL.md',
    });
    const remoteB = createRemoteSkill({
      id: 'remote:acme/skills:.claude/skills/b',
      slug: 'b',
      name: 'B',
      rootPath: '.claude/skills/b',
      entryPath: '.claude/skills/b/SKILL.md',
    });
    mocks.loadRemoteSkillFiles.mockImplementation(({ skill }: { skill: RemoteDiscoveredSkill }) =>
      skill.id === remoteB.id ? filesB.promise : filesA.promise,
    );
    const skillA = createUnifiedRemoteSkill(remoteA);
    const skillB = createUnifiedRemoteSkill(remoteB);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    act(() => result.current.selectSkill(skillA));
    act(() => result.current.selectSkill(skillB));

    await act(async () => {
      filesB.resolve([
        {
          path: '.claude/skills/b/SKILL.md',
          relativePath: 'SKILL.md',
          content: 'Remote B',
        },
      ]);
    });
    await waitFor(() => expect(result.current.previewFiles[0]?.content).toBe('Remote B'));

    await act(async () => {
      filesA.resolve([
        {
          path: '.claude/skills/a/SKILL.md',
          relativePath: 'SKILL.md',
          content: 'Remote A',
        },
      ]);
    });

    const callForA = mocks.loadRemoteSkillFiles.mock.calls.find(
      ([args]) => args.skill.id === remoteA.id,
    );
    expect(callForA?.[0].signal.aborted).toBe(true);
    expect(result.current.previewFiles[0]?.content).toBe('Remote B');
    expect(result.current.loadingPreview).toBe(false);
  });

  it('reloads remote files during install when previewFiles belong to another skill', async () => {
    const skillA = createUnifiedRemoteSkill(createRemoteSkill());
    const remoteB = createRemoteSkill({
      id: 'remote:acme/skills:.claude/skills/lint',
      slug: 'lint',
      name: 'Lint',
      commitSha: 'def456',
      rootPath: '.claude/skills/lint',
      entryPath: '.claude/skills/lint/SKILL.md',
    });
    const skillB = createUnifiedRemoteSkill(remoteB);
    mocks.loadRemoteSkillFiles.mockImplementation(({ skill }: { skill: RemoteDiscoveredSkill }) =>
      Promise.resolve(
        skill.id === remoteB.id
          ? [
              {
                path: '.claude/skills/lint/SKILL.md',
                relativePath: 'SKILL.md',
                content: 'Remote B',
              },
            ]
          : [
              {
                path: '.claude/skills/code-review/SKILL.md',
                relativePath: 'SKILL.md',
                content: 'Remote A',
              },
            ],
      ),
    );

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    act(() => result.current.selectSkill(skillA));
    await waitFor(() => expect(result.current.previewFiles[0]?.content).toBe('Remote A'));

    let installed = false;
    await act(async () => {
      installed = await result.current.installOrSyncSkill(skillB, 'claude');
    });

    expect(installed).toBe(true);
    expect(mocks.loadRemoteSkillFiles.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(mocks.loadRemoteSkillFiles.mock.calls[1][0].skill.id).toBe(remoteB.id);
    expect(installOrUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'Remote B',
        relativePath: 'lint/SKILL.md',
        sourcePath: '.claude/skills/lint',
        remoteSha: 'def456',
      }),
    );
  });

  it('aborts install when any remote file lacks content', async () => {
    const skill = createUnifiedRemoteSkill(createRemoteSkill());
    mocks.loadRemoteSkillFiles.mockResolvedValue([
      {
        path: '.claude/skills/code-review/SKILL.md',
        relativePath: 'SKILL.md',
        content: 'ok',
      },
      {
        path: '.claude/skills/code-review/scripts/run.sh',
        relativePath: 'scripts/run.sh',
      },
    ]);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let installed = true;
    await act(async () => {
      installed = await result.current.installOrSyncSkill(skill, 'claude');
    });

    expect(installed).toBe(false);
    expect(installOrUpdateMock).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.sync-failed', 'error');
  });

  it('reports install failure when remote file loading throws', async () => {
    const skill = createUnifiedRemoteSkill(createRemoteSkill());
    mocks.loadRemoteSkillFiles.mockRejectedValue(
      new Error('Failed to load 1 skill file(s): SKILL.md: boom'),
    );

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let installed = true;
    await act(async () => {
      installed = await result.current.installOrSyncSkill(skill, 'claude');
    });

    expect(installed).toBe(false);
    expect(installOrUpdateMock).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.sync-failed', 'error');
  });

  it('ignores stale duplicate probe results and keeps the active probe loading', async () => {
    const first = createDeferred<RemoteDiscoveredSkill[]>();
    const second = createDeferred<RemoteDiscoveredSkill[]>();
    let firstSignal: AbortSignal | undefined;
    mocks.probeStarredRepositoriesForSkills
      .mockImplementationOnce((params: { signal?: AbortSignal }) => {
        firstSignal = params.signal;
        return first.promise;
      })
      .mockImplementationOnce(() => second.promise);

    const oldRemote = createRemoteSkill({ id: 'remote:acme/skills:old', slug: 'old' });
    const newRemote = createRemoteSkill({ id: 'remote:acme/skills:new', slug: 'new' });
    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let firstRun!: Promise<void>;
    let secondRun!: Promise<void>;
    act(() => {
      firstRun = result.current.probeRemote();
    });
    expect(result.current.probingRemote).toBe(true);
    act(() => {
      secondRun = result.current.probeRemote();
    });
    expect(firstSignal?.aborted).toBe(true);

    await act(async () => {
      first.resolve([oldRemote]);
      await firstRun;
    });
    expect(result.current.probingRemote).toBe(true);
    expect(result.current.unifiedSkills.some((item) => item.slug === 'old')).toBe(false);

    await act(async () => {
      second.resolve([newRemote]);
      await secondRun;
    });
    expect(result.current.probingRemote).toBe(false);
    expect(result.current.unifiedSkills.some((item) => item.slug === 'new')).toBe(true);
  });

  it('aborts an in-flight probe on unmount without surfacing an error', async () => {
    let capturedSignal: AbortSignal | undefined;
    mocks.probeStarredRepositoriesForSkills.mockImplementationOnce(
      (params: { signal?: AbortSignal }) => {
        capturedSignal = params.signal;
        return new Promise<RemoteDiscoveredSkill[]>((_resolve, reject) => {
          params.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        });
      },
    );

    const { result, unmount } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let probePromise!: Promise<void>;
    act(() => {
      probePromise = result.current.probeRemote();
    });
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
    await probePromise;
    expect(mocks.toast).not.toHaveBeenCalledWith('aiSkills.remote-probe-failed', 'error');
  });

  it('clears a paused checkpoint when stop wins the pause/stop race', async () => {
    const deferred = createDeferred<RemoteDiscoveredSkill[]>();
    mocks.probeStarredRepositoriesForSkills.mockImplementationOnce(() => deferred.promise);
    mocks.loadProbeSessionCheckpoint.mockReturnValue({
      pendingRepoFullNames: ['acme/skills'],
      completed: 0,
      total: 1,
      skipped: 0,
      discoveredCount: 0,
      forceFull: false,
      paused: true,
      updatedAt: '2026-01-01T00:00:00Z',
    });

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let run!: Promise<void>;
    act(() => {
      run = result.current.probeRemote();
    });
    act(() => {
      result.current.pauseProbe();
    });
    act(() => {
      result.current.stopProbe();
    });

    await act(async () => {
      deferred.resolve([]);
      await run;
    });

    expect(result.current.probeStatus).toBe('idle');
    expect(mocks.saveProbeSessionCheckpoint).toHaveBeenLastCalledWith(null);
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.probe-stopped-toast', 'info');
  });

  it('surfaces remote file loading failures during single-skill analysis', async () => {
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';
    mocks.loadRemoteSkillFiles.mockRejectedValue(
      new Error('Failed to load 1 skill file(s): SKILL.md: boom'),
    );
    const skill = createUnifiedRemoteSkill(createRemoteSkill());

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let analysis = { skillId: 'unexpected' };
    await act(async () => {
      analysis = (await result.current.analyzeSingleSkill(skill)) as typeof analysis;
    });

    expect(analysis).toBeNull();
    expect(mocks.analyzeSkillWithAi).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.ai-analyze-failed', 'error');
  });

  it('refreshes local skills automatically when gsm:skills-local-changed is dispatched', async () => {
    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));
    const initialCalls = scanLocalMock.mock.calls.length;

    act(() => {
      window.dispatchEvent(new CustomEvent('gsm:skills-local-changed'));
    });

    await waitFor(() => expect(scanLocalMock.mock.calls.length).toBeGreaterThan(initialCalls));
  });

  it('batch-analyzes more than 10 skills incrementally while skipping up-to-date entries', async () => {
    localStorage.clear();
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';

    const localEntries = Array.from({ length: 12 }, (_, idx) => ({
      id: `local:s-${idx}`,
      scope: 'claude' as const,
      rootDir: '/Users/tester/.claude/skills',
      filePath: `/Users/tester/.claude/skills/s-${idx}/SKILL.md`,
      relativePath: `s-${idx}/SKILL.md`,
      fileName: 'SKILL.md',
      name: `Skill ${idx}`,
      description: `Desc ${idx}`,
      managed: false,
      enabled: true,
      content: `# Skill ${idx}`,
      contentHash: `hash-${idx}`,
      sizeBytes: 12,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    scanLocalMock.mockResolvedValue({ ok: true, skills: localEntries });
    // Mark s-0 as already analyzed with current promptVersion and contentHash
    mocks.loadSkillAiAnalyses.mockReturnValue({
      'local:s-0': {
        skillId: 'local:s-0',
        description: 'Already done',
        tags: ['Cached'],
        language: 'zh',
        analyzedAt: '2026-01-01T00:00:00.000Z',
        promptVersion: 'v2',
        contentHash: 'fp:local:s-0:# Skill 0',
      },
    });
    mocks.analyzeSkillWithAi.mockImplementation(async ({ skill }: { skill: UnifiedSkillItem }) => ({
      skillId: skill.id,
      description: `AI ${skill.name}`,
      tags: ['AI'],
      language: 'zh',
      analyzedAt: '2026-01-02T00:00:00.000Z',
      promptVersion: 'v2',
      contentHash: `fp:${skill.id}:${skill.local?.content ?? ''}`,
    }));

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.unifiedSkills).toHaveLength(12));

    await act(async () => {
      await result.current.analyzeBatchSkills();
    });

    // 11 skills analyzed (s-0 skipped because up-to-date, and >10 limit lifted!)
    expect(mocks.analyzeSkillWithAi).toHaveBeenCalledTimes(11);
  });

  it('respects explicit skills subset in analyzeBatchSkills and prevents aborted run from overwriting newer batch', async () => {
    localStorage.clear();
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';

    const localEntries = [0, 1, 2].map((idx) => ({
      id: `local:b-${idx}`,
      scope: 'claude' as const,
      rootDir: '/Users/tester/.claude/skills',
      filePath: `/Users/tester/.claude/skills/b-${idx}/SKILL.md`,
      relativePath: `b-${idx}/SKILL.md`,
      fileName: 'SKILL.md',
      name: `Batch ${idx}`,
      description: `Desc ${idx}`,
      managed: false,
      enabled: true,
      content: `# Batch ${idx}`,
      contentHash: `hash-b-${idx}`,
      sizeBytes: 12,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }));
    scanLocalMock.mockResolvedValue({ ok: true, skills: localEntries });

    const firstDeferred = createDeferred<{
      skillId: string;
      description: string;
      tags: string[];
      language: string;
      analyzedAt: string;
      promptVersion: string;
      contentHash: string;
    }>();

    mocks.analyzeSkillWithAi
      .mockImplementationOnce(() => firstDeferred.promise)
      .mockImplementation(async ({ skill }: { skill: UnifiedSkillItem }) => ({
        skillId: skill.id,
        description: `Done ${skill.name}`,
        tags: ['OK'],
        language: 'zh',
        analyzedAt: '2026-01-02T00:00:00.000Z',
        promptVersion: 'v2',
        contentHash: `fp:${skill.id}:${skill.local?.content ?? ''}`,
      }));

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.unifiedSkills).toHaveLength(3));

    // Start first batch with only 1 skill subset, then cancel it
    let firstBatchPromise!: Promise<void>;
    act(() => {
      firstBatchPromise = result.current.analyzeBatchSkills({
        skills: [result.current.unifiedSkills[0]],
      });
    });
    expect(result.current.batchAnalyzing).toBe(true);

    act(() => {
      result.current.cancelBatchAnalyze();
    });
    expect(result.current.batchAnalyzing).toBe(false);
    expect(result.current.batchProgress?.interrupted).toBe(true);

    // Dismiss cancelled banner
    act(() => {
      result.current.dismissBatchProgress();
    });
    expect(result.current.batchProgress).toBeNull();

    // Start a second batch with a different subset while first deferred resolves late
    let secondBatchPromise!: Promise<void>;
    act(() => {
      secondBatchPromise = result.current.analyzeBatchSkills({
        skills: [result.current.unifiedSkills[1]],
      });
    });

    await act(async () => {
      firstDeferred.resolve({
        skillId: 'local:b-0',
        description: 'Late',
        tags: [],
        language: 'zh',
        analyzedAt: '2026-01-02T00:00:00.000Z',
        promptVersion: 'v2',
        contentHash: 'fp:local:b-0:# Batch 0',
      });
      await Promise.all([firstBatchPromise, secondBatchPromise]);
    });

    // Second batch completed cleanly without being marked interrupted by first batch's finally
    expect(result.current.batchAnalyzing).toBe(false);
    expect(result.current.batchProgress).toBeNull();
  });

  it('discards a stale duplicate single-skill analysis result', async () => {
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';
    const localEntries = [
      {
        id: 'local:dup-1',
        scope: 'claude' as const,
        rootDir: '/Users/tester/.claude/skills',
        filePath: '/Users/tester/.claude/skills/dup-1/SKILL.md',
        relativePath: 'dup-1/SKILL.md',
        fileName: 'SKILL.md',
        name: 'Duplicate Analysis',
        description: 'Desc',
        managed: false,
        enabled: true,
        content: '# Duplicate Analysis',
        contentHash: 'hash-dup',
        sizeBytes: 20,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    scanLocalMock.mockResolvedValue({ ok: true, skills: localEntries });

    const first = createDeferred<{
      skillId: string;
      description: string;
      tags: string[];
      language: string;
      analyzedAt: string;
      promptVersion: string;
      contentHash: string;
    }>();
    const second = createDeferred<{
      skillId: string;
      description: string;
      tags: string[];
      language: string;
      analyzedAt: string;
      promptVersion: string;
      contentHash: string;
    }>();
    mocks.analyzeSkillWithAi
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.unifiedSkills).toHaveLength(1));
    const skill = result.current.unifiedSkills[0];

    let firstRun!: Promise<unknown>;
    let secondRun!: Promise<unknown>;
    act(() => {
      firstRun = result.current.analyzeSingleSkill(skill);
    });
    expect(result.current.analyzingSkillIds.has(skill.id)).toBe(true);
    act(() => {
      secondRun = result.current.analyzeSingleSkill(skill);
    });

    await act(async () => {
      second.resolve({
        skillId: skill.id,
        description: 'Fresh analysis',
        tags: ['Fresh'],
        language: 'zh',
        analyzedAt: '2026-01-02T00:00:00.000Z',
        promptVersion: 'v2',
        contentHash: 'fp:local:dup-1:# Duplicate Analysis',
      });
      await secondRun;
    });
    expect(result.current.unifiedSkills[0].aiAnalysis?.description).toBe('Fresh analysis');
    expect(result.current.analyzingSkillIds.has(skill.id)).toBe(false);

    await act(async () => {
      first.resolve({
        skillId: skill.id,
        description: 'Stale analysis',
        tags: ['Stale'],
        language: 'zh',
        analyzedAt: '2026-01-02T00:00:00.000Z',
        promptVersion: 'v2',
        contentHash: 'fp:local:dup-1:# Duplicate Analysis',
      });
      await firstRun;
    });
    expect(result.current.unifiedSkills[0].aiAnalysis?.description).toBe('Fresh analysis');
    expect(result.current.analyzingSkillIds.has(skill.id)).toBe(false);
  });

  it('waits for the initial local scan before auto-resuming an interrupted batch', async () => {
    localStorage.clear();
    localStorage.setItem(
      'gsm:ai-skills-batch-progress:v1',
      JSON.stringify({
        pendingIds: ['local:auto-1'],
        failedIds: [],
        total: 1,
        completed: 0,
        language: 'zh',
      }),
    );
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';
    mocks.analyzeSkillWithAi.mockImplementation(async ({ skill }: { skill: UnifiedSkillItem }) => ({
      skillId: skill.id,
      description: 'Resumed',
      tags: [],
      language: 'zh',
      analyzedAt: '2026-01-02T00:00:00.000Z',
      promptVersion: 'v2',
      contentHash: 'fp:local:auto-1:# Auto',
    }));

    const scanDeferred = createDeferred<{ ok: boolean; skills: unknown[] }>();
    scanLocalMock.mockImplementationOnce(() => scanDeferred.promise);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.scanningLocal).toBe(true));
    expect(mocks.analyzeSkillWithAi).not.toHaveBeenCalled();
    expect(localStorage.getItem('gsm:ai-skills-batch-progress:v1')).not.toBeNull();

    await act(async () => {
      scanDeferred.resolve({
        ok: true,
        skills: [
          {
            id: 'local:auto-1',
            scope: 'claude',
            rootDir: '/Users/tester/.claude/skills',
            filePath: '/Users/tester/.claude/skills/auto-1/SKILL.md',
            relativePath: 'auto-1/SKILL.md',
            fileName: 'SKILL.md',
            name: 'Auto Resume',
            description: 'Desc',
            managed: false,
            enabled: true,
            content: '# Auto',
            contentHash: 'hash-auto',
            sizeBytes: 6,
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      });
    });

    await waitFor(() => expect(mocks.analyzeSkillWithAi).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(localStorage.getItem('gsm:ai-skills-batch-progress:v1')).toBeNull());
  });

  it('clears a corrupt or empty batch checkpoint after the initial scan', async () => {
    localStorage.clear();
    localStorage.setItem(
      'gsm:ai-skills-batch-progress:v1',
      JSON.stringify({ pendingIds: [], total: 0, completed: 0, language: 'zh' }),
    );
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));
    await waitFor(() => expect(localStorage.getItem('gsm:ai-skills-batch-progress:v1')).toBeNull());
    expect(mocks.analyzeSkillWithAi).not.toHaveBeenCalled();
  });

  it('aborts an in-flight manual analysis on unmount without surfacing an error', async () => {
    mocks.storeState.aiConfigs = [{ id: 'ai-1' }];
    mocks.storeState.activeAIConfig = 'ai-1';
    scanLocalMock.mockResolvedValue({
      ok: true,
      skills: [
        {
          id: 'local:unmount-1',
          scope: 'claude',
          rootDir: '/Users/tester/.claude/skills',
          filePath: '/Users/tester/.claude/skills/unmount-1/SKILL.md',
          relativePath: 'unmount-1/SKILL.md',
          fileName: 'SKILL.md',
          name: 'Unmount Skill',
          description: 'Desc',
          managed: false,
          enabled: true,
          content: '# Unmount',
          contentHash: 'hash-unmount',
          sizeBytes: 9,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    let capturedSignal: AbortSignal | undefined;
    mocks.analyzeSkillWithAi.mockImplementationOnce((params: { signal?: AbortSignal }) => {
      capturedSignal = params.signal;
      return new Promise((_resolve, reject) => {
        params.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
    });

    const { result, unmount } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.unifiedSkills).toHaveLength(1));
    const skill = result.current.unifiedSkills[0];

    let analysisRun!: Promise<unknown>;
    act(() => {
      analysisRun = result.current.analyzeSingleSkill(skill);
    });
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
    await analysisRun;
    expect(mocks.toast).not.toHaveBeenCalledWith('aiSkills.ai-analyze-failed', 'error');
  });

  it('fetches full remote files when installing a multi-file remote skill after on-demand preview', async () => {
    const remote = createRemoteSkill({
      files: [
        { path: '.claude/skills/code-review/SKILL.md', relativePath: 'SKILL.md' },
        { path: '.claude/skills/code-review/rules.md', relativePath: 'rules.md' },
      ],
    });
    const skill = createUnifiedRemoteSkill(remote);

    // 1st call from loadRemoteSkillSingleFile returns only the entry file;
    // 2nd call from installOrSyncSkill via loadRemoteSkillFiles returns all files with content.
    mocks.loadRemoteSkillFiles
      .mockResolvedValueOnce([
        {
          path: '.claude/skills/code-review/SKILL.md',
          relativePath: 'SKILL.md',
          content: '# Entry',
        },
      ])
      .mockResolvedValueOnce([
        {
          path: '.claude/skills/code-review/SKILL.md',
          relativePath: 'SKILL.md',
          content: '# Entry',
        },
        {
          path: '.claude/skills/code-review/rules.md',
          relativePath: 'rules.md',
          content: '# Rules',
        },
      ])
      .mockResolvedValueOnce([
        {
          path: '.claude/skills/code-review/SKILL.md',
          relativePath: 'SKILL.md',
          content: '# Entry',
        },
      ]);

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.selectSkill(skill);
    });
    // Preview files contain entry content, while secondary file has undefined content
    expect(result.current.previewFiles).toHaveLength(2);
    expect(result.current.previewFiles[0].content).toBe('# Entry');
    expect(result.current.previewFiles[1].content).toBeUndefined();

    let ok = false;
    await act(async () => {
      ok = await result.current.installOrSyncSkill(skill, 'claude');
    });

    expect(ok).toBe(true);
    expect(installOrUpdateMock).toHaveBeenCalledTimes(2);
    expect(installOrUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePath: 'code-review/SKILL.md',
        content: '# Entry',
      }),
    );
    expect(installOrUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePath: 'code-review/rules.md',
        content: '# Rules',
      }),
    );
  });

  it('reports error and returns false when batch IPC fails with empty results', async () => {
    const setSkillEnabledMock = vi
      .fn()
      .mockResolvedValue({ ok: false, results: [], error: 'IPC error' });
    const deleteSkillMock = vi
      .fn()
      .mockResolvedValue({ ok: false, results: [], error: 'Delete IPC error' });
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        setSkillEnabled: setSkillEnabledMock,
        deleteSkill: deleteSkillMock,
      },
    } as typeof window.electronAPI;

    const localSkill: UnifiedSkillItem = {
      id: 'local:batch-1',
      slug: 'batch-1',
      name: 'Batch Skill',
      description: 'Desc',
      status: 'local_only',
      local: {
        id: 'local:batch-1',
        slug: 'batch-1',
        name: 'Batch Skill',
        description: 'Desc',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/Users/tester/.claude/skills/batch-1',
        entryFilePath: '/Users/tester/.claude/skills/batch-1/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'h1',
        content: '# Batch',
        isManaged: true,
        isReadOnly: false,
        enabled: true,
        files: ['batch-1/SKILL.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
    };

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.batchSetLocalSkillsEnabled([localSkill], false);
    });
    expect(mocks.toast).toHaveBeenCalledWith('IPC error', 'error');

    let deleted = true;
    await act(async () => {
      deleted = await result.current.batchDeleteLocalSkills([localSkill]);
    });
    expect(deleted).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('Delete IPC error', 'error');
  });

  it('toasts github-token-required when batchUpdateLocalSkills is called without token and updates all non-symlink instances when token is present', async () => {
    mocks.storeState.githubToken = '';
    const remote = createRemoteSkill({ commitSha: 'new-sha' });
    const multiInstanceSkill: UnifiedSkillItem = {
      id: remote.id,
      slug: 'code-review',
      name: 'Code Review',
      description: 'Reviews PRs',
      status: 'update_available',
      remote,
      local: {
        id: 'local:claude',
        slug: 'code-review',
        name: 'Code Review',
        description: 'Reviews PRs',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/Users/tester/.claude/skills/code-review',
        entryFilePath: '/Users/tester/.claude/skills/code-review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'h1',
        content: '# Old',
        isManaged: true,
        isReadOnly: false,
        enabled: true,
        files: ['code-review/SKILL.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      localInstances: [
        {
          id: 'local:claude',
          rootId: 'claude',
          rootLabel: 'Claude',
          rootDir: '/Users/tester/.claude/skills',
          dirPath: '/Users/tester/.claude/skills/code-review',
          entryFilePath: '/Users/tester/.claude/skills/code-review/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: true,
          isManaged: true,
          isReadOnly: false,
          isSymlink: false,
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'local:codex',
          rootId: 'codex',
          rootLabel: 'Codex',
          rootDir: '/Users/tester/.codex/skills',
          dirPath: '/Users/tester/.codex/skills/code-review',
          entryFilePath: '/Users/tester/.codex/skills/code-review/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: true,
          isManaged: true,
          isReadOnly: false,
          isSymlink: false,
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'local:cursor',
          rootId: 'cursor',
          rootLabel: 'Cursor',
          rootDir: '/Users/tester/.cursor/rules',
          dirPath: '/Users/tester/.cursor/rules/code-review',
          entryFilePath: '/Users/tester/.cursor/rules/code-review/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: true,
          isManaged: true,
          isReadOnly: false,
          isSymlink: true,
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'local:disabled',
          rootId: 'claude',
          rootLabel: 'Claude',
          rootDir: '/Users/tester/.claude/skills',
          dirPath: '/Users/tester/.claude/skills/code-review-disabled',
          entryFilePath: '/Users/tester/.claude/skills/code-review-disabled/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: false,
          isManaged: true,
          isReadOnly: false,
          isSymlink: false,
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    };

    const { result, rerender } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.batchUpdateLocalSkills([multiInstanceSkill]);
    });
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.github-token-required', 'error');

    mocks.storeState.githubToken = 'ghp_test_token';
    rerender();
    mocks.loadRemoteSkillFiles.mockResolvedValueOnce([
      { path: '.claude/skills/code-review/SKILL.md', relativePath: 'SKILL.md', content: '# New' },
    ]);

    await act(async () => {
      await result.current.batchUpdateLocalSkills([multiInstanceSkill]);
    });
    // Should update claude and codex (non-symlink), skipping cursor (symlink)
    expect(installOrUpdateMock).toHaveBeenCalledTimes(2);
    expect(installOrUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetDir: '/Users/tester/.claude/skills' }),
    );
    expect(installOrUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({ targetDir: '/Users/tester/.codex/skills' }),
    );
  });

  it('does not pass another agent disabledId in setAgentInjection', async () => {
    const setAgentInjectionMock = vi.fn().mockResolvedValue({ ok: true, mode: 'symlink' });
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        setAgentInjection: setAgentInjectionMock,
      },
    } as typeof window.electronAPI;

    const skill: UnifiedSkillItem = {
      id: 'local:claude-disabled',
      slug: 'my-skill',
      name: 'My Skill',
      description: 'Desc',
      status: 'local_only',
      local: {
        id: 'local:claude-disabled',
        slug: 'my-skill',
        name: 'My Skill',
        description: 'Desc',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/Users/tester/.claude/skills/my-skill',
        entryFilePath: '/Users/tester/.claude/skills/my-skill/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'h1',
        content: '# Skill',
        isManaged: true,
        isReadOnly: false,
        enabled: false,
        disabledId: 'claude-quarantine-123',
        files: ['my-skill/SKILL.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
      localInstances: [
        {
          id: 'local:claude-disabled',
          rootId: 'claude',
          rootLabel: 'Claude',
          rootDir: '/Users/tester/.claude/skills',
          dirPath: '/Users/tester/.claude/skills/my-skill',
          entryFilePath: '/Users/tester/.claude/skills/my-skill/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: false,
          disabledId: 'claude-quarantine-123',
          isManaged: true,
          isReadOnly: false,
          contentHash: 'h1',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    };

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.setAgentInjection(skill, 'codex', true);
    });
    expect(setAgentInjectionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'codex',
        enabled: true,
        disabledId: undefined,
      }),
    );
  });

  it('shows error toast when openSkillDir returns ok: false or throws', async () => {
    const openDirMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'ENOENT: missing dir' })
      .mockRejectedValueOnce(new Error('IPC error'));
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        openDir: openDirMock,
      },
    } as typeof window.electronAPI;

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.openSkillDir('/tmp/missing');
    });
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.open-dir-failed-reason', 'error');

    mocks.toast.mockClear();
    await act(async () => {
      await result.current.openSkillDir('/tmp/throw');
    });
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.open-dir-failed', 'error');
  });

  it('tracks scanningWorkspace loading state, prevents concurrent scans, and reports scan errors', async () => {
    const selectDeferred = createDeferred<{ ok: boolean; filePath?: string }>();
    const selectPathMock = vi.fn().mockImplementation(() => selectDeferred.promise);
    const scanLocalCustom = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, roots: [], skills: [] })
      .mockResolvedValueOnce({ ok: false, error: 'Permission denied' });

    window.electronAPI = {
      ...window.electronAPI,
      localApps: {
        selectPath: selectPathMock,
      },
      skills: {
        ...window.electronAPI!.skills!,
        scanLocal: scanLocalCustom,
      },
    } as unknown as typeof window.electronAPI;

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(scanLocalCustom).toHaveBeenCalledTimes(1));

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = result.current.scanWorkspace();
      p2 = result.current.scanWorkspace();
    });
    expect(result.current.scanningWorkspace).toBe(true);
    // Second concurrent call is ignored
    expect(selectPathMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      selectDeferred.resolve({ ok: true, filePath: '/tmp/my-project' });
      await Promise.all([p1, p2]);
    });

    expect(result.current.scanningWorkspace).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('Permission denied', 'error');
  });

  it('loads matching backups in loadSkillPreview even when skill is remote_only (deleted locally)', async () => {
    listBackupsMock.mockResolvedValueOnce({
      ok: true,
      backups: [
        {
          id: 'bk-deleted-review',
          targetPath: '/Users/tester/.claude/skills/review',
          relativePath: 'review',
          sourceRepo: 'acme/skills',
          reason: 'delete',
          createdAt: '2026-04-10T10:00:00.000Z',
        },
      ],
    });
    mocks.loadRemoteSkillFiles.mockResolvedValueOnce([
      {
        path: '.claude/skills/review/SKILL.md',
        relativePath: 'SKILL.md',
        content: '# Review',
      },
    ]);

    const remoteOnlySkill = createUnifiedRemoteSkill(createRemoteSkill({ slug: 'review' }));
    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    act(() => result.current.selectSkill(remoteOnlySkill));

    await waitFor(() => expect(result.current.backups).toHaveLength(1));
    expect(result.current.backups[0].id).toBe('bk-deleted-review');
  });

  it('shows conflict error toast when restoreBackupById fails with TARGET_EXISTS', async () => {
    // Realistic payload from skillsManager.rollbackSkill: the conflict is signalled via
    // `errorCode`, while `error` is a human-readable sentence that never mentions the code.
    const rollbackMock = vi.fn().mockResolvedValueOnce({
      ok: false,
      errorCode: 'TARGET_EXISTS',
      targetPath: '/Users/tester/.claude/skills/conflict',
      error: 'Refusing to overwrite an existing skill directory during delete rollback',
    });
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        rollback: rollbackMock,
      },
    } as typeof window.electronAPI;

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    let restored = true;
    await act(async () => {
      restored = await result.current.restoreBackupById('bk-conflict');
    });

    expect(restored).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.backup-restore-conflict', 'error');
    expect(mocks.toast).not.toHaveBeenCalledWith(
      expect.stringContaining('Refusing to overwrite'),
      'error',
    );
  });

  it('reports undo-delete conflicts separately from failures using the real rollback payload', async () => {
    const rollbackMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, snapshotId: 'snap-ok' })
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'TARGET_EXISTS',
        error: 'Refusing to overwrite an existing skill directory during delete rollback',
      })
      .mockRejectedValueOnce(new Error('EACCES'));
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        rollback: rollbackMock,
      },
    } as typeof window.electronAPI;

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));
    scanLocalMock.mockClear();
    listBackupsMock.mockClear();

    await act(async () => {
      await result.current.undoDeleteSnapshots(['snap-ok', 'snap-conflict', 'snap-fail']);
    });

    expect(rollbackMock).toHaveBeenCalledTimes(3);
    // A conflict must be surfaced as a conflict, not folded into "failed".
    expect(mocks.t).toHaveBeenCalledWith('aiSkills.undo-delete-partial', {
      restored: 1,
      conflicts: 1,
      failed: 1,
    });
    expect(mocks.toast).toHaveBeenCalledWith('aiSkills.undo-delete-partial', 'warning');
    expect(mocks.toast).not.toHaveBeenCalledWith(
      'aiSkills.undo-delete-success',
      'success',
      expect.anything(),
    );
    // Partial restore still refreshes local skills and the backup list once.
    expect(scanLocalMock).toHaveBeenCalledTimes(1);
    expect(listBackupsMock).toHaveBeenCalledTimes(1);
  });

  it('ignores repeated undo requests for the same snapshot ids but accepts new ones', async () => {
    const rollbackMock = vi.fn().mockResolvedValue({ ok: true, snapshotId: 'snap-ok' });
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        rollback: rollbackMock,
      },
    } as typeof window.electronAPI;

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    // Double-click on the toast action: both invocations race before the first completes.
    await act(async () => {
      await Promise.all([
        result.current.undoDeleteSnapshots(['snap-1']),
        result.current.undoDeleteSnapshots(['snap-1']),
      ]);
      // A later click after the first undo finished must also be a no-op.
      await result.current.undoDeleteSnapshots(['snap-1']);
    });
    expect(rollbackMock).toHaveBeenCalledTimes(1);
    expect(rollbackMock).toHaveBeenCalledWith('snap-1');

    // A fresh delete yields new snapshot ids; those must still be restorable.
    await act(async () => {
      await result.current.undoDeleteSnapshots(['snap-1', 'snap-2']);
    });
    expect(rollbackMock).toHaveBeenCalledTimes(2);
    expect(rollbackMock).toHaveBeenLastCalledWith('snap-2');
  });

  it('asks confirmation before batchUpdateLocalSkills overwrites local files and aborts when cancelled', async () => {
    mocks.confirm.mockResolvedValueOnce(false);
    const installSkillMock = vi.fn();
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        installSkill: installSkillMock,
      },
    } as typeof window.electronAPI;

    const remote = createRemoteSkill({ slug: 'review' });
    const updatableSkill = createUnifiedRemoteSkill(remote, {
      status: 'update_available',
      local: {
        id: 'local:review',
        name: 'Review',
        slug: 'review',
        description: '',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/review',
        entryFilePath: '/tmp/review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'old-hash',
        content: '# Old',
        isManaged: true,
        isReadOnly: false,
        enabled: true,
        files: ['SKILL.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
    });

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.batchUpdateLocalSkills([updatableSkill]);
    });

    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(installSkillMock).not.toHaveBeenCalled();
  });

  it('attaches undo toast action after batchDeleteLocalSkills succeeds with snapshotIds', async () => {
    mocks.confirm.mockResolvedValueOnce(true);
    const deleteSkillMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      deletedCount: 1,
      snapshotIds: ['snap-batch-1'],
    });
    window.electronAPI = {
      ...window.electronAPI,
      skills: {
        ...window.electronAPI!.skills!,
        deleteSkill: deleteSkillMock,
      },
    } as typeof window.electronAPI;

    const localSkill: UnifiedSkillItem = {
      id: 'local:del-1',
      slug: 'del-1',
      name: 'Del 1',
      description: '',
      status: 'local_only',
      local: {
        id: 'local:del-1',
        slug: 'del-1',
        name: 'Del 1',
        description: '',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/del-1',
        entryFilePath: '/tmp/del-1/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'h1',
        content: '# Del',
        isManaged: false,
        isReadOnly: false,
        enabled: true,
        files: ['SKILL.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
    };

    const { result } = renderHook(() => useAiSkillsWorkbench());
    await waitFor(() => expect(result.current.roots).toHaveLength(4));

    await act(async () => {
      await result.current.batchDeleteLocalSkills([localSkill]);
    });

    expect(mocks.toast).toHaveBeenCalledWith(
      'aiSkills.batch-delete-success',
      'success',
      expect.objectContaining({
        duration: 8000,
        action: expect.objectContaining({ label: 'aiSkills.undo-delete' }),
      }),
    );
  });
});
