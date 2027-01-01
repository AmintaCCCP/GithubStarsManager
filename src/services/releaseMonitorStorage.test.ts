import { beforeEach, describe, expect, it } from 'vitest';
import {
  applyAutoBoundLocalApps,
  loadReleaseMonitorSnapshot,
  refreshBoundLocalAppVersions,
  saveRepoReleaseRule,
  updateRepoInstalledVersion,
} from './releaseMonitorStorage';

describe('releaseMonitorStorage local updater fields', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('preserves installed_version, local_target, and post_download_hook when saving regex rules', () => {
    saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: 'v1.2.0',
      installed_at: '2026-01-01T00:00:00Z',
      local_target: {
        type: 'macos_app',
        install_path: '/Applications/MyApp.app',
        bundle_id: 'com.example.myapp',
        display_name: 'MyApp',
      },
      post_download_hook: {
        enabled: true,
        type: 'brew',
        command: 'brew upgrade --cask myapp',
      },
    });

    const before = loadReleaseMonitorSnapshot('acct-1').repoRules['owner/app'];
    expect(before?.installed_version).toBe('v1.2.0');

    saveRepoReleaseRule('acct-1', 'owner/app', {
      ...before!,
      version_include_regex: '^v\\d+',
    });

    const after = loadReleaseMonitorSnapshot('acct-1').repoRules['owner/app'];
    expect(after?.version_include_regex).toBe('^v\\d+');
    expect(after?.installed_version).toBe('v1.2.0');
    expect(after?.local_target?.bundle_id).toBe('com.example.myapp');
    expect(after?.post_download_hook?.enabled).toBe(true);
    expect(after?.post_download_hook?.type).toBe('brew');
  });

  it('clears local_target and post_download_hook when explicitly null', () => {
    saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      local_target: { type: 'executable', install_path: '/usr/local/bin/app' },
      post_download_hook: {
        enabled: true,
        type: 'custom',
        command: 'echo updated',
      },
    });

    const afterUnbind = saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      local_target: null,
      post_download_hook: null,
    });
    expect(afterUnbind.repoRules['owner/app']).toBeUndefined();

    saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'include',
      version_include_regex: '^v',
      version_exclude_regex: '',
      local_target: { type: 'executable', install_path: '/usr/local/bin/app' },
      post_download_hook: {
        enabled: true,
        type: 'custom',
        command: 'echo updated',
      },
    });
    const afterClear = saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'include',
      version_include_regex: '^v',
      version_exclude_regex: '',
      local_target: null,
      post_download_hook: null,
    });
    expect(afterClear.repoRules['owner/app']?.local_target).toBeUndefined();
    expect(afterClear.repoRules['owner/app']?.post_download_hook).toBeUndefined();
  });

  it('preserves existing local_target and post_download_hook when omitted', () => {
    saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      local_target: { type: 'executable', install_path: '/usr/local/bin/app' },
      post_download_hook: {
        enabled: false,
        type: 'custom',
        command: 'echo updated',
      },
    });

    const after = saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'exclude',
      version_include_regex: '',
      version_exclude_regex: 'nightly',
    });
    expect(after.repoRules['owner/app']?.local_target?.install_path).toBe('/usr/local/bin/app');
    expect(after.repoRules['owner/app']?.post_download_hook?.command).toBe('echo updated');
  });

  it('deletes the rule when reset clears all custom fields', () => {
    saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'exclude',
      version_include_regex: '^v',
      version_exclude_regex: '',
      installed_version: 'v1.0.0',
      installed_at: '2026-01-01T00:00:00Z',
      local_target: { type: 'executable', install_path: '/usr/local/bin/app' },
      post_download_hook: {
        enabled: true,
        type: 'custom',
        command: 'echo updated',
      },
    });

    const after = saveRepoReleaseRule('acct-1', 'owner/app', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '',
      local_target: null,
      post_download_hook: null,
    });
    expect(after.repoRules['owner/app']).toBeUndefined();
  });

  it('updates installed_version via updateRepoInstalledVersion', () => {
    saveRepoReleaseRule('acct-1', 'owner/tool', {
      prerelease_mode: 'exclude',
      version_include_regex: '^v',
      version_exclude_regex: '',
    });

    const next = updateRepoInstalledVersion('acct-1', 'owner/tool', 'v2.0.0', {
      localTarget: { type: 'executable', install_path: '/usr/local/bin/tool' },
    });

    const rule = next.repoRules['owner/tool'];
    expect(rule?.installed_version).toBe('v2.0.0');
    expect(rule?.installed_at).toBeTruthy();
    expect(rule?.prerelease_mode).toBe('exclude');
    expect(rule?.local_target?.install_path).toBe('/usr/local/bin/tool');
  });

  it('applies high-confidence auto-bound local apps without overwriting manual rules', () => {
    saveRepoReleaseRule('acct-1', 'owner/manual', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: 'v1.0.0',
    });

    const { snapshot, appliedRepoKeys } = applyAutoBoundLocalApps('acct-1', [
      {
        repoFullName: 'owner/manual',
        installedVersion: 'v9.9.9',
        localTarget: { type: 'macos_app', display_name: 'Manual', bundle_id: 'com.owner.manual' },
      },
      {
        repoFullName: 'owner/auto',
        installedVersion: 'v1.5.0',
        localTarget: { type: 'macos_app', display_name: 'Auto', bundle_id: 'com.owner.auto' },
      },
    ]);

    expect(appliedRepoKeys).toEqual(['owner/auto']);
    expect(snapshot.repoRules['owner/manual']?.installed_version).toBe('v1.0.0');
    expect(snapshot.repoRules['owner/manual']?.local_target).toBeUndefined();
    expect(snapshot.repoRules['owner/auto']?.installed_version).toBe('v1.5.0');
    expect(snapshot.repoRules['owner/auto']?.local_target?.bundle_id).toBe('com.owner.auto');
  });

  it('refreshes bound concrete targets while preserving manual-only rules and version_args', () => {
    saveRepoReleaseRule('acct-1', 'owner/bound-mac', {
      prerelease_mode: 'exclude',
      version_include_regex: '^v',
      version_exclude_regex: '',
      installed_version: '1.0.0',
      local_target: {
        type: 'macos_app',
        display_name: 'BoundMac',
        bundle_id: 'com.owner.boundmac',
        install_path: '/Users/dev/Applications/BoundMac.app',
        team_id: 'TEAM999',
      },
    });
    saveRepoReleaseRule('acct-1', 'owner/bound-cli', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '14.0.0',
      local_target: {
        type: 'executable',
        display_name: 'cli',
        install_path: '/usr/local/bin/cli',
        version_args: ['--version'],
      },
    });
    saveRepoReleaseRule('acct-1', 'owner/manual-version', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '1.0.0',
    });
    saveRepoReleaseRule('acct-1', 'owner/manual-target', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '1.0.0',
      local_target: { type: 'manual', display_name: 'Manual' },
    });

    const { snapshot, updatedRepoKeys } = refreshBoundLocalAppVersions('acct-1', [
      {
        repoFullName: 'owner/bound-mac',
        installedVersion: '2.0.0',
        localTarget: {
          type: 'macos_app',
          display_name: 'BoundMac',
          bundle_id: 'com.owner.boundmac',
          install_path: '/Applications/BoundMac.app',
        },
      },
      {
        repoFullName: 'owner/bound-cli',
        installedVersion: '14.1.1',
      },
      {
        repoFullName: 'owner/manual-version',
        installedVersion: '9.9.9',
      },
      {
        repoFullName: 'owner/manual-target',
        installedVersion: '9.9.9',
      },
      {
        repoFullName: 'owner/unbound',
        installedVersion: '3.0.0',
      },
    ]);

    expect(updatedRepoKeys.sort()).toEqual(['owner/bound-cli', 'owner/bound-mac']);
    expect(snapshot.repoRules['owner/bound-mac']?.installed_version).toBe('2.0.0');
    expect(snapshot.repoRules['owner/bound-mac']?.prerelease_mode).toBe('exclude');
    expect(snapshot.repoRules['owner/bound-mac']?.local_target?.install_path).toBe(
      '/Applications/BoundMac.app',
    );
    expect(snapshot.repoRules['owner/bound-mac']?.local_target?.team_id).toBe('TEAM999');

    expect(snapshot.repoRules['owner/bound-cli']?.installed_version).toBe('14.1.1');
    expect(snapshot.repoRules['owner/bound-cli']?.local_target?.version_args).toEqual([
      '--version',
    ]);

    expect(snapshot.repoRules['owner/manual-version']?.installed_version).toBe('1.0.0');
    expect(snapshot.repoRules['owner/manual-target']?.installed_version).toBe('1.0.0');
    expect(snapshot.repoRules['owner/unbound']).toBeUndefined();
  });
});
