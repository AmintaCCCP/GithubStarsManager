import type { ElectronLocalAppInfo } from '../../../types/electron-desktop-extensions';
import type { LocalAppTarget, RepoReleaseRule } from '../../../types/releaseMonitor';
import { compareReleaseVersions } from './releaseRuleEngine';

export interface LocalAppMatchRepoInput {
  full_name: string;
  name?: string;
}

export type LocalAppMatchConfidence = 'high' | 'low' | 'conflict';

export type LocalAppMatchReason =
  | 'bundle_owner_repo'
  | 'bundle_repo_and_name'
  | 'exact_name_and_path'
  | 'partial_name'
  | 'bundle_partial'
  | 'ambiguous_conflict';

export interface LocalAppMatchCandidate {
  repoFullName: string;
  repoKey: string;
  app: ElectronLocalAppInfo;
  confidence: LocalAppMatchConfidence;
  reason: LocalAppMatchReason;
  score: number;
}

export interface LocalAppMatchResult {
  /** High-confidence, unique, unambiguous matches for repos without manual rules */
  autoBindable: LocalAppMatchCandidate[];
  /** Low-confidence or conflict candidates keyed by normalized repoKey */
  candidatesByRepo: Record<string, LocalAppMatchCandidate[]>;
  /** Flat list of reviewable candidates (one or more per repo) for empty-state guidance */
  reviewCandidates: LocalAppMatchCandidate[];
}

const GENERIC_BUNDLE_SEGMENTS = new Set([
  'com',
  'org',
  'io',
  'net',
  'app',
  'dev',
  'co',
  'me',
  'ai',
  'xyz',
  'github',
  'desktop',
  'client',
  'mac',
  'macos',
  'osx',
  'win',
  'win32',
  'windows',
  'linux',
  'electron',
  'helper',
  'gui',
  'release',
  'stable',
  'beta',
  'nightly',
]);

const GENERIC_APP_NAMES = new Set([
  'app',
  'application',
  'cli',
  'code',
  'core',
  'tool',
  'tools',
  'utils',
  'util',
  'client',
  'desktop',
  'server',
  'helper',
  'manager',
  'updater',
  'launcher',
  'viewer',
  'editor',
  'player',
  'notes',
  'chat',
  'mail',
  'docs',
  'web',
  'test',
  'demo',
  'example',
  'plugin',
  'sdk',
  'api',
  'ui',
  'go',
  'git',
  'node',
  'python',
  'rust',
]);

function normalizeRepoKey(fullName: string): string {
  return fullName.trim().toLowerCase();
}

function compactToken(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.(app|exe|dmg|pkg|msi|appimage)$/i, '')
    .replace(/[^a-z0-9]+/g, '');
}

function extractPathBasename(installPath: string | undefined): string {
  if (!installPath) return '';
  const trimmed = installPath.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return '';
  const segments = trimmed.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? '';
}

function extractPathTokens(installPath: string | undefined): string[] {
  if (!installPath) return [];
  return installPath
    .trim()
    .split(/[\\/]/)
    .map((segment) => compactToken(segment))
    .filter(Boolean);
}

function extractBundleSegments(bundleId: string | undefined): string[] {
  if (!bundleId) return [];
  return bundleId
    .trim()
    .toLowerCase()
    .split('.')
    .map((segment) => compactToken(segment))
    .filter(Boolean);
}

export function getStableLocalAppKey(app: ElectronLocalAppInfo): string {
  const bundleId = app.bundle_id?.trim().toLowerCase() || '';
  const installPath = app.install_path?.trim().toLowerCase() || '';
  const registryKey = app.registry_key?.trim().toLowerCase() || '';
  const displayName = app.display_name.trim().toLowerCase();
  if (bundleId && installPath) {
    return `${app.type}:${bundleId}@${installPath}`;
  }
  if (bundleId && registryKey) {
    return `${app.type}:${bundleId}@${registryKey}`;
  }
  const identity = bundleId || installPath || registryKey || displayName;
  return `${app.type}:${identity}`;
}

export function toLocalAppTarget(app: ElectronLocalAppInfo): LocalAppTarget {
  return {
    type: app.type,
    display_name: app.display_name,
    ...(app.bundle_id ? { bundle_id: app.bundle_id } : {}),
    ...(app.registry_key ? { registry_key: app.registry_key } : {}),
    ...(app.install_path ? { install_path: app.install_path } : {}),
    ...(app.team_id ? { team_id: app.team_id } : {}),
  };
}

export function hasManualLocalBinding(rule: RepoReleaseRule | undefined): boolean {
  if (!rule) return false;
  return Boolean(rule.installed_version?.trim() || rule.local_target);
}

function normalizePathKey(raw: string | undefined): string {
  if (!raw) return '';
  return raw.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function normalizeLowerTrim(raw: string | undefined): string {
  return raw ? raw.trim().toLowerCase() : '';
}

function pickHighestVersionApp(
  candidates: readonly ElectronLocalAppInfo[],
  tieBreaker?: (a: ElectronLocalAppInfo, b: ElectronLocalAppInfo) => number,
): ElectronLocalAppInfo {
  return [...candidates].sort((a, b) => {
    const cmp = compareReleaseVersions(b.version, a.version);
    if (cmp !== null && cmp !== 0) return cmp;
    const aHasVer = Boolean(a.version?.trim());
    const bHasVer = Boolean(b.version?.trim());
    if (aHasVer !== bHasVer) return bHasVer ? 1 : -1;
    if (tieBreaker) {
      const tie = tieBreaker(a, b);
      if (tie !== 0) return tie;
    }
    return 0;
  })[0];
}

const SHARED_WINDOWS_INSTALL_ROOT_RE =
  /^[a-z]:\/(?:program files|program files \(x86\)|windows(?:\/(?:system32|syswow64))?|programdata|tools|apps|applications|bin|usr|opt|temp|tmp)$/;

const SHARED_WINDOWS_USER_DIR_RE =
  /^[a-z]:\/users\/[^/]+(?:\/(?:appdata(?:\/(?:local|local\/programs|roaming|locallow))?|desktop|downloads|documents|programs|tools|bin))?$/;

function isSharedWindowsInstallDir(normalizedPath: string): boolean {
  if (!normalizedPath || normalizedPath === '/' || /^[a-z]:$/.test(normalizedPath)) {
    return true;
  }
  return (
    SHARED_WINDOWS_INSTALL_ROOT_RE.test(normalizedPath) ||
    SHARED_WINDOWS_USER_DIR_RE.test(normalizedPath)
  );
}

function extractDisplayNameTokens(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  const tokens = raw
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter((token) => token.length >= 2 && !GENERIC_APP_NAMES.has(token));
  return new Set(tokens);
}

function hasDisplayNameTokenOverlap(a: string | undefined, b: string | undefined): boolean {
  const tokensA = extractDisplayNameTokens(a);
  if (tokensA.size === 0) return false;
  const tokensB = extractDisplayNameTokens(b);
  for (const token of tokensA) {
    if (tokensB.has(token)) return true;
  }
  return false;
}

/**
 * Matches an existing concrete `LocalAppTarget` against freshly scanned desktop apps
 * so already-bound repos can detect externally installed version updates.
 */
export function findMatchingScannedAppForTarget(
  target: LocalAppTarget,
  apps: readonly ElectronLocalAppInfo[],
): ElectronLocalAppInfo | null {
  if (!target || target.type === 'manual' || apps.length === 0) return null;

  const targetPathKey = normalizePathKey(target.install_path);
  const targetBundleId = normalizeLowerTrim(target.bundle_id);
  const targetRegistryKey = normalizeLowerTrim(target.registry_key);
  const targetDisplayName = normalizeLowerTrim(target.display_name);

  if (target.type === 'macos_app') {
    const macApps = apps.filter((app) => app.type === 'macos_app');
    if (targetPathKey) {
      const exactPath = macApps.find((app) => {
        if (normalizePathKey(app.install_path) !== targetPathKey) return false;
        const appBundleId = normalizeLowerTrim(app.bundle_id);
        return !targetBundleId || !appBundleId || appBundleId === targetBundleId;
      });
      if (exactPath) return exactPath;
    }
    if (targetBundleId) {
      const sameBundle = macApps.filter(
        (app) => normalizeLowerTrim(app.bundle_id) === targetBundleId,
      );
      if (sameBundle.length === 1) return sameBundle[0];
      if (sameBundle.length > 1) return pickHighestVersionApp(sameBundle);
    }
    return null;
  }

  if (target.type === 'windows_registry') {
    const winApps = apps.filter((app) => app.type === 'windows_registry');

    // Tier 1: high-confidence identity match via registry_key or exact display_name
    // (scanWindowsRegistryApps deduplicates by display_name keeping highest version,
    // so upgrades that rotate uninstall GUIDs still match here).
    const identityMatches = winApps.filter((app) => {
      if (targetRegistryKey && normalizeLowerTrim(app.registry_key) === targetRegistryKey) {
        return true;
      }
      if (targetDisplayName && normalizeLowerTrim(app.display_name) === targetDisplayName) {
        return true;
      }
      return false;
    });
    if (identityMatches.length === 1) return identityMatches[0];
    if (identityMatches.length > 1) {
      return pickHighestVersionApp(identityMatches, (a, b) => {
        const aReg = targetRegistryKey && normalizeLowerTrim(a.registry_key) === targetRegistryKey;
        const bReg = targetRegistryKey && normalizeLowerTrim(b.registry_key) === targetRegistryKey;
        if (aReg !== bReg) return bReg ? 1 : -1;
        return 0;
      });
    }

    // Tier 2: install_path fallback only when Tier 1 misses, excluding shared/system root dirs,
    // and requiring non-conflicting display_name (token overlap when both sides have tokens).
    if (targetPathKey && !isSharedWindowsInstallDir(targetPathKey)) {
      const pathMatches = winApps.filter(
        (app) => normalizePathKey(app.install_path) === targetPathKey,
      );
      if (pathMatches.length === 1) {
        const candidate = pathMatches[0];
        const targetTokens = extractDisplayNameTokens(target.display_name);
        const candidateTokens = extractDisplayNameTokens(candidate.display_name);
        if (
          targetTokens.size === 0 ||
          candidateTokens.size === 0 ||
          hasDisplayNameTokenOverlap(target.display_name, candidate.display_name)
        ) {
          return candidate;
        }
        return null;
      }
      if (pathMatches.length > 1) {
        const nameOverlapped = pathMatches.filter((app) =>
          hasDisplayNameTokenOverlap(target.display_name, app.display_name),
        );
        if (nameOverlapped.length === 1) return nameOverlapped[0];
        if (nameOverlapped.length > 1) return pickHighestVersionApp(nameOverlapped);
      }
    }

    return null;
  }

  if (target.type === 'executable' && targetPathKey) {
    return (
      apps.find(
        (app) => app.type === 'executable' && normalizePathKey(app.install_path) === targetPathKey,
      ) ?? null
    );
  }

  return null;
}

export interface BoundTargetUpdateEntry {
  repoFullName: string;
  repoKey: string;
  installedVersion: string;
  localTarget: LocalAppTarget;
}

export interface BoundTargetProbeEntry {
  repoFullName: string;
  repoKey: string;
  target: LocalAppTarget;
  currentVersion: string;
}

export interface BoundTargetRefreshPlan {
  scannedUpdates: BoundTargetUpdateEntry[];
  targetsToProbe: BoundTargetProbeEntry[];
}

function hasTargetMetadataChanged(prev: LocalAppTarget, next: LocalAppTarget): boolean {
  return (
    prev.type !== next.type ||
    normalizeLowerTrim(prev.display_name) !== normalizeLowerTrim(next.display_name) ||
    normalizeLowerTrim(prev.bundle_id) !== normalizeLowerTrim(next.bundle_id) ||
    normalizeLowerTrim(prev.registry_key) !== normalizeLowerTrim(next.registry_key) ||
    normalizePathKey(prev.install_path) !== normalizePathKey(next.install_path) ||
    normalizeLowerTrim(prev.team_id) !== normalizeLowerTrim(next.team_id)
  );
}

/**
 * Resolves version and metadata refreshes for subscribed repositories that are
 * already bound to a concrete local target (`macos_app`, `windows_registry`, or `executable`).
 * Manual-only rules (no `local_target` or `type === 'manual'`) are strictly untouched.
 */
export function resolveBoundTargetUpdates(
  apps: readonly ElectronLocalAppInfo[],
  repositories: readonly LocalAppMatchRepoInput[],
  existingRules: Record<string, RepoReleaseRule> = {},
): BoundTargetRefreshPlan {
  const uniqueRepos = new Map<string, LocalAppMatchRepoInput>();
  for (const repo of repositories) {
    const key = normalizeRepoKey(repo.full_name);
    if (key && !uniqueRepos.has(key)) {
      uniqueRepos.set(key, repo);
    }
  }

  const scannedUpdates: BoundTargetUpdateEntry[] = [];
  const targetsToProbe: BoundTargetProbeEntry[] = [];

  for (const [repoKey, repo] of uniqueRepos) {
    const rule = existingRules[repoKey];
    const target = rule?.local_target;
    if (!target || target.type === 'manual') continue;

    const repoFullName = repo.full_name.trim();
    const currentVersion = rule.installed_version?.trim() || '';
    const matchedApp = findMatchingScannedAppForTarget(target, apps);

    if (matchedApp) {
      const nextVersion = matchedApp.version?.trim() || '';
      if (!nextVersion) continue;
      const mergedTarget: LocalAppTarget = {
        ...toLocalAppTarget(matchedApp),
        ...(target.team_id && !matchedApp.team_id ? { team_id: target.team_id } : {}),
        ...(target.version_args?.length ? { version_args: target.version_args } : {}),
      };
      if (nextVersion !== currentVersion || hasTargetMetadataChanged(target, mergedTarget)) {
        scannedUpdates.push({
          repoFullName,
          repoKey,
          installedVersion: nextVersion,
          localTarget: mergedTarget,
        });
      }
      continue;
    }

    targetsToProbe.push({
      repoFullName,
      repoKey,
      target,
      currentVersion,
    });
  }

  return { scannedUpdates, targetsToProbe };
}

function evaluatePair(
  repo: LocalAppMatchRepoInput,
  app: ElectronLocalAppInfo,
): LocalAppMatchCandidate | null {
  const repoFullName = repo.full_name.trim();
  if (!repoFullName) return null;
  const repoKey = normalizeRepoKey(repoFullName);
  const slashIdx = repoFullName.indexOf('/');
  const rawOwner = slashIdx >= 0 ? repoFullName.slice(0, slashIdx) : '';
  const rawRepoName =
    repo.name?.trim() || (slashIdx >= 0 ? repoFullName.slice(slashIdx + 1) : repoFullName);

  const ownerCompact = compactToken(rawOwner);
  const repoCompact = compactToken(rawRepoName);
  if (!repoCompact || repoCompact.length < 2) return null;

  const displayCompact = compactToken(app.display_name);
  const pathBaseCompact = compactToken(extractPathBasename(app.install_path));
  const pathTokens = extractPathTokens(app.install_path);
  const bundleSegments = extractBundleSegments(app.bundle_id);
  const meaningfulBundleSegments = bundleSegments.filter(
    (segment) => !GENERIC_BUNDLE_SEGMENTS.has(segment),
  );
  const hasVersion = Boolean(app.version?.trim());
  const isGenericName = GENERIC_APP_NAMES.has(repoCompact);

  const isOwnerSegment = (segment: string): boolean =>
    ownerCompact.length >= 2 && segment === ownerCompact;

  const ownerSegmentIndices: number[] = [];
  const repoSegmentIndices: number[] = [];
  meaningfulBundleSegments.forEach((segment, idx) => {
    if (isOwnerSegment(segment)) {
      ownerSegmentIndices.push(idx);
    }
    if (repoCompact.length >= 3 && segment === repoCompact) {
      repoSegmentIndices.push(idx);
    }
  });

  const bundleHasOwner = ownerSegmentIndices.length > 0;
  const bundleHasRepo = repoSegmentIndices.length > 0;
  const bundleHasDistinctOwnerAndRepo = ownerSegmentIndices.some((ownerIdx) =>
    repoSegmentIndices.some((repoIdx) => ownerIdx !== repoIdx),
  );

  const exactDisplayMatch = displayCompact.length >= 2 && displayCompact === repoCompact;
  const exactPathBaseMatch = pathBaseCompact.length >= 2 && pathBaseCompact === repoCompact;
  const pathContainsRepo =
    repoCompact.length >= 4 &&
    pathTokens.some((token) => token === repoCompact || token.startsWith(`${repoCompact}gui`));

  // Tier 1 (High): reverse-DNS bundle_id matches owner and repo on distinct segments
  if (bundleHasDistinctOwnerAndRepo) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: hasVersion ? 'high' : 'low',
      reason: 'bundle_owner_repo',
      score: hasVersion ? 100 : 65,
    };
  }

  // Tier 2 (High): bundle_id explicitly contains repo segment AND display_name or install_path confirms it
  if (
    bundleHasRepo &&
    !isGenericName &&
    (exactDisplayMatch || exactPathBaseMatch || pathContainsRepo)
  ) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: hasVersion ? 'high' : 'low',
      reason: 'bundle_repo_and_name',
      score: hasVersion ? 92 : 60,
    };
  }

  // Tier 3 (High): non-generic exact display_name + matching install_path when bundle_id doesn't contradict
  const bundleContradicts =
    meaningfulBundleSegments.length > 0 && !bundleHasRepo && !bundleHasOwner;
  if (
    !bundleContradicts &&
    !isGenericName &&
    repoCompact.length >= 4 &&
    exactDisplayMatch &&
    (exactPathBaseMatch || pathContainsRepo)
  ) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: hasVersion ? 'high' : 'low',
      reason: 'exact_name_and_path',
      score: hasVersion ? 86 : 55,
    };
  }

  // Low-confidence candidates (never auto-bound; surfaced for user confirmation)
  if (bundleHasRepo) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: 'low',
      reason: 'bundle_partial',
      score: 50,
    };
  }

  if (exactDisplayMatch || exactPathBaseMatch) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: 'low',
      reason: 'partial_name',
      score: 48,
    };
  }

  const displayTokens = app.display_name
    .trim()
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter(Boolean);
  const minLen = Math.min(displayCompact.length, repoCompact.length);
  const maxLen = Math.max(displayCompact.length, repoCompact.length);
  if (
    !isGenericName &&
    ((repoCompact.length >= 4 && displayTokens.includes(repoCompact)) ||
      (minLen >= 4 &&
        maxLen > 0 &&
        minLen / maxLen >= 0.45 &&
        (displayCompact.includes(repoCompact) || repoCompact.includes(displayCompact))))
  ) {
    return {
      repoFullName,
      repoKey,
      app,
      confidence: 'low',
      reason: 'partial_name',
      score: 40,
    };
  }

  return null;
}

/**
 * Matches locally scanned desktop applications against subscribed repositories.
 * - High-confidence, unique (1-to-1) matches for repos without manual rules are placed in `autoBindable`.
 * - Low-confidence matches or many-to-one / one-to-many conflicts are NEVER auto-bound; they are
 *   returned in `candidatesByRepo` and `reviewCandidates` for explicit user confirmation.
 */
export function matchLocalAppsToRepos(
  apps: readonly ElectronLocalAppInfo[],
  repositories: readonly LocalAppMatchRepoInput[],
  existingRules: Record<string, RepoReleaseRule> = {},
): LocalAppMatchResult {
  const uniqueRepos = new Map<string, LocalAppMatchRepoInput>();
  for (const repo of repositories) {
    const key = normalizeRepoKey(repo.full_name);
    if (key && !uniqueRepos.has(key)) {
      uniqueRepos.set(key, repo);
    }
  }

  const uniqueApps = new Map<string, ElectronLocalAppInfo>();
  for (const app of apps) {
    const key = getStableLocalAppKey(app);
    if (!uniqueApps.has(key)) {
      uniqueApps.set(key, app);
    }
  }

  const allMatches: LocalAppMatchCandidate[] = [];
  for (const repo of uniqueRepos.values()) {
    for (const app of uniqueApps.values()) {
      const candidate = evaluatePair(repo, app);
      if (candidate) {
        allMatches.push(candidate);
      }
    }
  }

  // Detect 1-to-many (repo -> multiple high-confidence apps) and many-to-1 (multiple repos -> same app) conflicts
  const highMatches = allMatches.filter((item) => item.confidence === 'high');
  const highCountByRepo = new Map<string, number>();
  const highCountByApp = new Map<string, number>();
  for (const item of highMatches) {
    highCountByRepo.set(item.repoKey, (highCountByRepo.get(item.repoKey) ?? 0) + 1);
    const appKey = getStableLocalAppKey(item.app);
    highCountByApp.set(appKey, (highCountByApp.get(appKey) ?? 0) + 1);
  }

  const autoBindable: LocalAppMatchCandidate[] = [];
  const candidatesByRepo: Record<string, LocalAppMatchCandidate[]> = {};

  for (const match of allMatches) {
    const appKey = getStableLocalAppKey(match.app);
    const isConflict =
      match.confidence === 'high' &&
      ((highCountByRepo.get(match.repoKey) ?? 0) > 1 || (highCountByApp.get(appKey) ?? 0) > 1);

    const resolved: LocalAppMatchCandidate = isConflict
      ? { ...match, confidence: 'conflict', reason: 'ambiguous_conflict' }
      : match;

    const hasManualRule = hasManualLocalBinding(existingRules[resolved.repoKey]);
    if (resolved.confidence === 'high' && !hasManualRule) {
      autoBindable.push(resolved);
      continue;
    }

    if (!hasManualRule) {
      const list = candidatesByRepo[resolved.repoKey] ?? [];
      list.push(resolved);
      candidatesByRepo[resolved.repoKey] = list;
    }
  }

  const reviewCandidates: LocalAppMatchCandidate[] = [];
  for (const repoKey of Object.keys(candidatesByRepo)) {
    candidatesByRepo[repoKey].sort((a, b) => b.score - a.score);
    // Keep top candidates per repo
    candidatesByRepo[repoKey] = candidatesByRepo[repoKey].slice(0, 3);
    reviewCandidates.push(candidatesByRepo[repoKey][0]);
  }
  reviewCandidates.sort((a, b) => b.score - a.score);

  return {
    autoBindable,
    candidatesByRepo,
    reviewCandidates,
  };
}
