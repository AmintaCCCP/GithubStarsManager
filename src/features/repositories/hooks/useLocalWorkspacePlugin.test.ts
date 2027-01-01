import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../../store/useAppStore');

import { useAppStore } from '../../../store/useAppStore';
import {
  buildGitCloneUrl,
  isLocalWorkspaceSupported,
  LOCAL_WORKSPACE_PLUGIN_ID,
  resetLocalWorkspacePluginInitForTests,
  useLocalWorkspacePlugin,
} from './useLocalWorkspacePlugin';

describe('useLocalWorkspacePlugin', () => {
  beforeEach(() => {
    resetLocalWorkspacePluginInitForTests();
    useAppStore.getState().setLocalWorkspaceRepoMap({});
    useAppStore.getState().setLocalWorkspaceState({
      supported: false,
      initialized: false,
      isScanning: false,
    });
  });

  afterEach(() => {
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
    vi.restoreAllMocks();
  });

  it('normalizes git clone URLs cleanly', () => {
    expect(buildGitCloneUrl('https://github.com/owner/repo')).toBe(
      'https://github.com/owner/repo.git',
    );
    expect(buildGitCloneUrl('https://github.com/owner/repo/')).toBe(
      'https://github.com/owner/repo.git',
    );
    expect(buildGitCloneUrl('https://github.com/owner/repo.git')).toBe(
      'https://github.com/owner/repo.git',
    );
  });

  it('degrades gracefully on web when electronAPI.plugins.runAction is absent', async () => {
    expect(isLocalWorkspaceSupported()).toBe(false);
    const { result } = renderHook(() => useLocalWorkspacePlugin());
    const repos = await act(async () => result.current.scanWorkspace());
    expect(repos).toEqual([]);
    expect(result.current.localWorkspace.supported).toBe(false);
  });

  it('scans workspace and delegates openInEditor / openInTerminal to builtin.local-workspace', async () => {
    const runAction = vi.fn(
      async (req: { pluginId: string; actionId: string; payload?: unknown }) => {
        if (req.actionId === 'scan') {
          return {
            success: true,
            result: {
              type: 'json',
              data: {
                repos: [
                  {
                    fullName: 'Owner/Demo',
                    localPath: '/work/demo',
                    branch: 'main',
                    remoteUrl: 'https://github.com/Owner/Demo.git',
                  },
                ],
                scannedAt: '2026-01-01T00:00:00Z',
              },
            },
          };
        }
        return { success: true, result: { type: 'json', data: { launched: true } } };
      },
    );

    (
      window as unknown as { electronAPI: { plugins: { runAction: typeof runAction } } }
    ).electronAPI = {
      plugins: { runAction },
    };

    expect(isLocalWorkspaceSupported()).toBe(true);
    const { result } = renderHook(() => useLocalWorkspacePlugin());

    const matches = await act(async () => result.current.scanWorkspace(['/work']));
    expect(matches).toHaveLength(1);
    expect(useAppStore.getState().localWorkspace.repoPathMap['owner/demo']?.path).toBe(
      '/work/demo',
    );

    const opened = await act(async () => result.current.openInEditor('/work/demo', 'vscode'));
    expect(opened).toBe(true);
    expect(runAction).toHaveBeenCalledWith({
      pluginId: LOCAL_WORKSPACE_PLUGIN_ID,
      actionId: 'openInEditor',
      payload: { localPath: '/work/demo', editorId: 'vscode' },
    });
  });

  it('refreshes Git status, pulls a single repo safely, and tracks batchSyncLocalRepos progress', async () => {
    const runAction = vi.fn(
      async (req: { pluginId: string; actionId: string; payload?: Record<string, unknown> }) => {
        if (req.actionId === 'getGitStatus') {
          return {
            success: true,
            result: {
              type: 'json',
              data: {
                statuses: [
                  {
                    repoFullName: 'Owner/Demo',
                    localPath: '/work/demo',
                    gitStatus: {
                      branch: 'main',
                      upstream: 'origin/main',
                      detached: false,
                      dirty: false,
                      ahead: 0,
                      behind: 3,
                      stagedCount: 0,
                      modifiedCount: 0,
                      untrackedCount: 0,
                      checkedAt: 1000,
                      error: null,
                    },
                  },
                ],
              },
            },
          };
        }
        if (req.actionId === 'pullRepo') {
          return {
            success: true,
            result: {
              type: 'json',
              data: {
                status: 'updated',
                gitStatus: {
                  branch: 'main',
                  upstream: 'origin/main',
                  detached: false,
                  dirty: false,
                  ahead: 0,
                  behind: 0,
                  stagedCount: 0,
                  modifiedCount: 0,
                  untrackedCount: 0,
                  checkedAt: 2000,
                  error: null,
                },
              },
            },
          };
        }
        if (req.actionId === 'batchSyncRepos') {
          return {
            success: true,
            result: {
              type: 'json',
              data: {
                mode: 'pull',
                results: [
                  {
                    repoFullName: 'Owner/Demo',
                    localPath: '/work/demo',
                    status: 'skipped',
                    reason: 'dirty_worktree',
                    gitStatus: {
                      branch: 'main',
                      upstream: 'origin/main',
                      detached: false,
                      dirty: true,
                      ahead: 0,
                      behind: 1,
                      stagedCount: 0,
                      modifiedCount: 1,
                      untrackedCount: 0,
                      checkedAt: 3000,
                      error: null,
                    },
                  },
                ],
                summary: { total: 1, updated: 0, upToDate: 0, skipped: 1, failed: 0 },
              },
            },
          };
        }
        return { success: true, result: { type: 'json', data: {} } };
      },
    );

    (
      window as unknown as { electronAPI: { plugins: { runAction: typeof runAction } } }
    ).electronAPI = {
      plugins: { runAction },
    };

    const repoMatch = {
      repoFullName: 'Owner/Demo',
      path: '/work/demo',
      branch: 'main',
      remoteUrl: 'https://github.com/Owner/Demo.git',
      scannedAt: 1,
    };
    useAppStore.getState().setLocalWorkspaceRepoMap({ 'owner/demo': repoMatch });

    const { result } = renderHook(() => useLocalWorkspacePlugin());

    await act(async () => {
      await result.current.refreshGitStatus();
    });
    expect(useAppStore.getState().localWorkspace.repoPathMap['owner/demo']?.gitStatus?.behind).toBe(
      3,
    );

    await act(async () => {
      await result.current.pullLocalRepo(repoMatch);
    });
    expect(useAppStore.getState().localWorkspace.repoPathMap['owner/demo']?.gitStatus?.behind).toBe(
      0,
    );

    const batchState = await act(async () =>
      result.current.batchSyncLocalRepos([repoMatch], 'pull'),
    );
    expect(batchState?.running).toBe(false);
    expect(batchState?.results[0]?.status).toBe('skipped');
    expect(batchState?.results[0]?.reason).toBe('dirty_worktree');
    expect(useAppStore.getState().localWorkspace.repoPathMap['owner/demo']?.gitStatus?.dirty).toBe(
      true,
    );
  });
});
