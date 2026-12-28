import type { TranslateFn } from '../i18n/useT';

export type PluginPermissionRisk = 'high' | 'medium' | 'low';

export interface PluginPermissionMetadata {
  permission: string;
  label: string;
  description: string;
  risk: PluginPermissionRisk;
  riskLabel: string;
  domain?: string;
}

interface BasePermissionDefinition {
  key: string;
  risk: PluginPermissionRisk;
}

const BASE_PERMISSION_DEFINITIONS: Record<string, BasePermissionDefinition> = {
  'repositories:read': { key: 'repositories-read', risk: 'medium' },
  'repositories:personal-read': { key: 'repositories-personal-read', risk: 'medium' },
  'repositories:write': { key: 'repositories-write', risk: 'high' },
  'privateRepositories:read': { key: 'private-repositories-read', risk: 'high' },
  'releases:read': { key: 'releases-read', risk: 'medium' },
  'gists:read': { key: 'gists-read', risk: 'medium' },
  storage: { key: 'storage', risk: 'low' },
  'clipboard:write': { key: 'clipboard-write', risk: 'low' },
  'external:open': { key: 'external-open', risk: 'medium' },
  'downloads:create': { key: 'downloads-create', risk: 'medium' },
  'ai:invoke': { key: 'ai-invoke', risk: 'high' },
  'web:search': { key: 'web-search', risk: 'high' },
};

const RISK_RANK: Record<PluginPermissionRisk, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export function getPluginPermissionRisk(permission: string): PluginPermissionRisk {
  const base = BASE_PERMISSION_DEFINITIONS[permission];
  if (base) return base.risk;
  if (permission.startsWith('network:')) return 'high';
  return 'medium';
}

export function sortPluginPermissionsByRisk(permissions: readonly string[]): string[] {
  return permissions
    .map((permission, index) => ({
      permission,
      index,
      rank: RISK_RANK[getPluginPermissionRisk(permission)],
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.permission);
}

export function getPluginPermissionBadgeClasses(risk: PluginPermissionRisk): string {
  switch (risk) {
    case 'high':
      return 'border border-destructive/30 bg-destructive-tint text-destructive';
    case 'medium':
      return 'border border-warning/30 bg-warning-tint text-warning';
    case 'low':
    default:
      return 'border border-subtle bg-fill-hover text-secondary';
  }
}

export function describePluginPermission(
  permission: string,
  t: TranslateFn,
): PluginPermissionMetadata {
  const risk = getPluginPermissionRisk(permission);
  const riskLabel = t(`plugins:pluginPermissions.risk-${risk}`);

  const base = BASE_PERMISSION_DEFINITIONS[permission];
  if (base) {
    return {
      permission,
      label: t(`plugins:pluginPermissions.${base.key}-label`),
      description: t(`plugins:pluginPermissions.${base.key}-desc`),
      risk,
      riskLabel,
    };
  }

  if (permission.startsWith('network:')) {
    const domain = permission.slice('network:'.length).trim() || permission;
    return {
      permission,
      label: t('plugins:pluginPermissions.network-domain-label', { domain }),
      description: t('plugins:pluginPermissions.network-domain-desc', { domain }),
      risk,
      riskLabel,
      domain,
    };
  }

  return {
    permission,
    label: permission,
    description: t('plugins:pluginPermissions.unknown-desc'),
    risk,
    riskLabel,
  };
}
