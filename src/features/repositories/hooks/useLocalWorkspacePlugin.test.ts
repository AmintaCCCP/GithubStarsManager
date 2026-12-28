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
});
