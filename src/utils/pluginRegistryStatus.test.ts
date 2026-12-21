import { describe, expect, it } from 'vitest';
import {
  comparePluginVersions,
  findPluginRemoval,
  pickInstallableEntry,
} from './pluginRegistryStatus';
import type { PluginRegistryEntry, PluginRemovalEntry } from '../services/pluginRegistryService';

const entry = (overrides: Partial<PluginRegistryEntry> = {}): PluginRegistryEntry => ({
  id: 'com.example.health',
  version: '1.3.0',
  apiVersion: '1',
  source: 'https://github.com/example/health',
  releaseUrl: 'https://github.com/example/health/releases/download/v1.3.0/health.zip',
  sha256: 'a'.repeat(64),
  permissions: ['repositories:read'],
  networkTargets: [],
  dataUsage: '只读本地仓库元数据，不外发。',
  review: { status: 'approved', date: '2026-09-21', commit: 'b'.repeat(40) },
  ...overrides,
});

describe('comparePluginVersions', () => {
  it('orders releases and prereleases like semver', () => {
    expect(comparePluginVersions('1.2.0', '1.2.0')).toBe(0);
    expect(comparePluginVersions('1.3.0', '1.2.9')).toBe(1);
    expect(comparePluginVersions('1.0.0-beta.2', '1.0.0')).toBe(-1);
    expect(comparePluginVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1);
    expect(comparePluginVersions('1.10.0+build.1', '1.9.0')).toBe(1);
    expect(comparePluginVersions('1.0.0+build.1', '1.0.0+build.2')).toBe(0);
    expect(Number.isNaN(comparePluginVersions('1.2.0garbage', '1.2.0'))).toBe(true);
    expect(comparePluginVersions('9007199254740993.0.0', '9007199254740992.0.0')).toBe(1);
    expect(comparePluginVersions('1.0.0-beta.9007199254740993', '1.0.0-beta.9007199254740992')).toBe(1);
    expect(comparePluginVersions('1.0.0-beta.01.2', '1.0.0-beta.1.3')).toBe(-1);
  });
});

describe('pickInstallableEntry', () => {
  it('takes the highest version the client supports, not the newest in the registry', () => {
    const picked = pickInstallableEntry([
      entry({ version: '2.0.0', apiVersion: '2' }),
      entry({ version: '1.1.0' }),
      entry({ version: '1.4.0' }),
    ]);
    expect(picked?.version).toBe('1.4.0');
  });

  it('returns null when nothing is compatible', () => {
    expect(pickInstallableEntry([entry({ apiVersion: '9' })])).toBeNull();
  });
});

describe('findPluginRemoval', () => {
  it('matches revoked and blocked versions with the reason and ignores other versions', () => {
    const removed: PluginRemovalEntry[] = [
      { id: 'com.example.health', versions: ['1.0.0'], reason: '未声明就向第三方发送了仓库列表', date: '2026-09-21', action: 'revoke' },
    ];
    expect(findPluginRemoval(removed, 'com.example.health', '1.0.0')).toMatchObject({
      reason: '未声明就向第三方发送了仓库列表',
      action: 'revoke',
    });

    // 撤销表里只列了 1.0.0，装的是 1.3.0 就不该被牵连
    expect(findPluginRemoval(removed, 'com.example.health', '1.3.0')).toBeNull();
  });

  it('treats an empty version list as "every version of this plugin"', () => {
    const removed: PluginRemovalEntry[] = [
      { id: 'com.example.health', versions: [], reason: '整包恶意，所有版本都撤销', date: '2026-09-21', action: 'block' },
    ];
    expect(findPluginRemoval(removed, 'com.example.health', '9.9.9')).toMatchObject({
      action: 'block',
      reason: '整包恶意，所有版本都撤销',
    });
  });

  it('checks every matching removal record and prioritizes revoke over block', () => {
    const removed: PluginRemovalEntry[] = [
      { id: 'com.example.health', versions: ['2.0.0'], reason: 'Only version 2 is blocked here', date: '2026-09-22', action: 'block' },
      { id: 'com.example.health', versions: [], reason: 'All versions are blocked pending review', date: '2026-09-21', action: 'block' },
      { id: 'com.example.health', versions: ['1.0.0'], reason: 'Version 1 must be revoked immediately', date: '2026-09-20', action: 'revoke' },
    ];

    expect(findPluginRemoval(removed, 'com.example.health', '1.0.0')).toMatchObject({
      action: 'revoke',
      reason: 'Version 1 must be revoked immediately',
    });
  });
});
