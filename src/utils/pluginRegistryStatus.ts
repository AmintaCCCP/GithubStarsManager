import type { PluginRegistryEntry, PluginRemovalEntry } from '../services/pluginRegistryService';

const compareNumericIdentifiers = (left: string, right: string): number => {
  const a = left.replace(/^0+(?=\d)/, '');
  const b = right.replace(/^0+(?=\d)/, '');
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  return a === b ? 0 : (a > b ? 1 : -1);
};

/** 语义化版本比较；无法解析时返回 NaN，调用者须单独处理。 */
export const comparePluginVersions = (left: string, right: string): number => {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value).trim());
    return match ? { numbers: [match[1], match[2], match[3]], prerelease: match[4] ?? null } : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return NaN;
  for (let index = 0; index < 3; index += 1) {
    const comparison = compareNumericIdentifiers(a.numbers[index], b.numbers[index]);
    if (comparison !== 0) return comparison;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const leftParts = a.prerelease.split('.');
  const rightParts = b.prerelease.split('.');
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const x = leftParts[index];
    const y = rightParts[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const comparison = compareNumericIdentifiers(x, y);
      if (comparison !== 0) return comparison;
      continue;
    }
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
};

const REMOVAL_ACTION_PRIORITY: Record<PluginRemovalEntry['action'], number> = {
  revoke: 2,
  block: 1,
};

const findRemoval = (removed: PluginRemovalEntry[], pluginId: string, version: string): PluginRemovalEntry | null => (
  removed
    .filter((candidate) => (
      candidate.id === pluginId
      && (candidate.versions.length === 0 || candidate.versions.includes(version))
    ))
    .sort((left, right) => (
      REMOVAL_ACTION_PRIORITY[right.action] - REMOVAL_ACTION_PRIORITY[left.action]
      || right.date.localeCompare(left.date)
    ))[0] ?? null
);

/**
 * 在撤销/拉黑表里找匹配 (pluginId, version) 的记录；多条命中时 revoke 优先、
 * 日期新的优先。市场弹窗与已安装插件对照共用这一份实现。
 */
export const findPluginRemoval = findRemoval;

/** 客户端支持的 Plugin API 版本；注册表里声明别的版本的条目一律不采用。 */
export const SUPPORTED_API_VERSIONS = new Set(['1']);

/** 取"客户端支持的最高版本"——不是注册表里的最新版本。 */
export const pickInstallableEntry = (versions: PluginRegistryEntry[]): PluginRegistryEntry | null => {
  const compatible = versions
    .filter((entry) => SUPPORTED_API_VERSIONS.has(entry.apiVersion) && !Number.isNaN(comparePluginVersions(entry.version, entry.version)))
    .sort((left, right) => comparePluginVersions(right.version, left.version));
  return compatible[0] ?? null;
};
