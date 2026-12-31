import { beforeEach, describe, expect, it } from 'vitest';
import {
  loadReleaseMonitorSnapshot,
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
});
