import { describe, expect, it } from 'vitest';
import { makeT } from '../i18n/useT';
import {
  describePluginPermission,
  getPluginPermissionRisk,
  sortPluginPermissionsByRisk,
} from './pluginPermissions';
import { toUserFacingError } from '../utils/userFacingError';

const tEn = makeT('en', 'app');
const tZh = makeT('zh', 'app');

describe('pluginPermissions', () => {
  it('describes all 12 base permissions with localized labels and risk tiers', () => {
    const basePermissions = [
      'repositories:read',
      'repositories:personal-read',
      'repositories:write',
      'privateRepositories:read',
      'releases:read',
      'gists:read',
      'storage',
      'clipboard:write',
      'external:open',
      'downloads:create',
      'ai:invoke',
      'web:search',
    ];

    for (const permission of basePermissions) {
      const enInfo = describePluginPermission(permission, tEn);
      const zhInfo = describePluginPermission(permission, tZh);
      expect(enInfo.label).not.toBe(permission);
      expect(zhInfo.label).not.toBe(permission);
      expect(enInfo.description.length).toBeGreaterThan(5);
      expect(['high', 'medium', 'low']).toContain(enInfo.risk);
    }
  });

  it('describes network:<domain> permissions as high risk with domain interpolated', () => {
    const info = describePluginPermission('network:api.example.com', tEn);
    expect(info.risk).toBe('high');
    expect(info.domain).toBe('api.example.com');
    expect(info.label).toContain('api.example.com');
    expect(info.description).toContain('api.example.com');
  });

  it('sorts permissions by risk tier (high -> medium -> low) preserving relative order', () => {
    const sorted = sortPluginPermissionsByRisk([
      'storage',
      'repositories:read',
      'ai:invoke',
      'clipboard:write',
      'network:api.github.com',
      'releases:read',
    ]);
    expect(sorted).toEqual([
      'ai:invoke',
      'network:api.github.com',
      'repositories:read',
      'releases:read',
      'storage',
      'clipboard:write',
    ]);
    expect(getPluginPermissionRisk('repositories:write')).toBe('high');
    expect(getPluginPermissionRisk('storage')).toBe('low');
  });

  it('maps all 7 manifestSchema.js error codes to localized user-facing plugin errors', () => {
    const codes = [
      'MANIFEST_FIELD_REQUIRED',
      'MANIFEST_FIELD_INVALID',
      'MANIFEST_UNKNOWN_FIELD',
      'MANIFEST_VERSION_UNSUPPORTED',
      'PLUGIN_API_VERSION_UNSUPPORTED',
      'MANIFEST_PERMISSION_UNKNOWN',
      'MANIFEST_PERMISSION_REQUIRED',
    ];
    for (const code of codes) {
      const msgEn = toUserFacingError({ code, message: `raw internal ${code}` }, 'en', {
        domain: 'plugin',
      });
      const msgZh = toUserFacingError({ code, message: `raw internal ${code}` }, 'zh', {
        domain: 'plugin',
      });
      expect(msgEn).not.toContain('raw internal');
      expect(msgZh).not.toContain('raw internal');
      expect(msgEn).not.toBe(msgZh);
    }
  });
});
