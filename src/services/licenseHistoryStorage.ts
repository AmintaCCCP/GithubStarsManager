import type { Repository } from '../types';
import type { RepositoryLicenseChange } from '../types/health';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../utils/licenseFilter';

const STORAGE_KEY = 'gsm_repository_license_history_v1';
const MAX_STORED_ENTRIES = 1000;

type LicenseHistoryMap = Record<string, RepositoryLicenseChange>;

function readMap(): LicenseHistoryMap {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as LicenseHistoryMap;
  } catch {
    return {};
  }
}

function writeMap(map: LicenseHistoryMap): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(map);
    if (entries.length > MAX_STORED_ENTRIES) {
      entries.sort((a, b) => b[1].detectedAt.localeCompare(a[1].detectedAt));
      const trimmed = Object.fromEntries(entries.slice(0, MAX_STORED_ENTRIES));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * 对比同步前后的仓库列表，记录发生许可证变更的客观事实（独立于 Repository 核心同步指纹）。
 * 仅当同步前后的归一化 SPDX 标识均有效或从有效许可证变为未声明（NOASSERTION/null）且不一致时记录。
 */
export function recordLicenseChangesFromSync(
  previousRepositories: readonly Pick<Repository, 'id' | 'license'>[],
  incomingRepositories: readonly Pick<Repository, 'id' | 'license'>[],
  nowIso: string = new Date().toISOString(),
): number {
  if (previousRepositories.length === 0 || incomingRepositories.length === 0) return 0;

  const previousById = new Map<number, string>();
  for (const repo of previousRepositories) {
    if (repo.license === undefined) continue;
    previousById.set(repo.id, normalizeLicense(repo.license));
  }

  let recordedCount = 0;
  let history: LicenseHistoryMap | null = null;

  for (const incoming of incomingRepositories) {
    if (incoming.license === undefined) continue;
    const prevNormalized = previousById.get(incoming.id);
    if (!prevNormalized) continue;

    const nextNormalized = normalizeLicense(incoming.license);
    if (prevNormalized === nextNormalized) continue;
    // 跳过「此前本来无许可证，现在也无许可证」或从无到无的情况；
    // 允许捕获：有效 -> 另一个有效（如 MIT -> AGPL-3.0 / BSL-1.1）、有效 -> NOASSERTION/null、以及无 -> 有效
    if (prevNormalized === NO_LICENSE_SENTINEL && nextNormalized === NO_LICENSE_SENTINEL) {
      continue;
    }

    if (history === null) {
      history = readMap();
    }
    history[String(incoming.id)] = {
      previousLicense: prevNormalized === NO_LICENSE_SENTINEL ? 'NOASSERTION' : prevNormalized,
      currentLicense: nextNormalized === NO_LICENSE_SENTINEL ? 'NOASSERTION' : nextNormalized,
      detectedAt: nowIso,
    };
    recordedCount += 1;
  }

  if (history !== null && recordedCount > 0) {
    writeMap(history);
  }

  return recordedCount;
}

export function getRepositoryLicenseChange(repoId: number): RepositoryLicenseChange | null {
  const map = readMap();
  return map[String(repoId)] ?? null;
}

export function clearRepositoryLicenseChange(repoId: number): void {
  const map = readMap();
  const key = String(repoId);
  if (!(key in map)) return;
  delete map[key];
  writeMap(map);
}

export function clearAllRepositoryLicenseHistory(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
