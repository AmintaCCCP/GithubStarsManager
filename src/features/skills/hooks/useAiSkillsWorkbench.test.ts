import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedSkillItem } from '../../../types/aiSkills';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  loadCachedRemoteSkills: vi.fn(() => []),
  loadSkillAiAnalyses: vi.fn(() => ({})),
  loadRemoteSkillFiles: vi.fn(),
  probeStarredRepositoriesForSkills: vi.fn(),
  analyzeSkillWithAi: vi.fn(),
  starSkillSourceRepo: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({
      repositories: [],
      githubToken: 'ghp_test_token',
      language: 'zh',
      aiConfigs: [],
      activeAIConfig: null,
    }),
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
  useT: () => (key: string) => key,
}));

vi.mock('../../../services/skillsService', () => ({
  loadCachedRemoteSkills: mocks.loadCachedRemoteSkills,
  loadSkillAiAnalyses: mocks.loadSkillAiAnalyses,
  loadRemoteSkillFiles: mocks.loadRemoteSkillFiles,
  probeStarredRepositoriesForSkills: mocks.probeStarredRepositoriesForSkills,
  analyzeSkillWithAi: mocks.analyzeSkillWithAi,
  starSkillSourceRepo: mocks.starSkillSourceRepo,
}));

import { useAiSkillsWorkbench } from './useAiSkillsWorkbench';

describe('useAiSkillsWorkbench', () => {
  const originalElectronAPI = window.electronAPI;
  let scanLocalMock: ReturnType<typeof vi.fn>;
  let getTargetsMock: ReturnType<typeof vi.fn>;
  let installOrUpdateMock: ReturnType<typeof vi.fn>;
  let listBackupsMock: ReturnType<typeof vi.fn>;
  let selectPathMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mocks.toast.mockClear();
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.loadRemoteSkillFiles.mockReset();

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
      forceOverwrite: false,
    });
    expect(installOrUpdateMock).toHaveBeenNthCalledWith(2, {
      targetDir: '/Users/tester/.claude/skills',
      relativePath: 'code-review/scripts/lint.sh',
      content: '#!/usr/bin/env bash\necho ok\n',
      sourceRepo: 'acme/skills',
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
});
