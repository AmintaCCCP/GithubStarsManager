import type { Release, ReleaseAsset } from '../types';

/**
 * Cap persisted release notes at 64 KiB so auto-generated mega-changelogs
 * cannot blow up the `releases` persistence shard or IndexedDB writes.
 */
export const MAX_PERSISTED_RELEASE_BODY_LENGTH = 64 * 1024;
const RELEASE_BODY_TRUNCATION_SUFFIX = '\n\n…';

const RELEASE_ASSET_ALLOWED_KEYS = new Set<string>([
  'id',
  'name',
  'size',
  'download_count',
  'browser_download_url',
  'content_type',
  'created_at',
  'updated_at',
  'digest',
]);

const RELEASE_ALLOWED_KEYS = new Set<string>([
  'id',
  'tag_name',
  'name',
  'body',
  'published_at',
  'html_url',
  'assets',
  'zipball_url',
  'tarball_url',
  'prerelease',
  'repository',
  'updated_asset_ids',
  'is_read',
]);

const REPOSITORY_REF_ALLOWED_KEYS = new Set<string>(['id', 'full_name', 'name']);

function hasUnexpectedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return true;
  }
  return false;
}

/**
 * Project a raw GitHub ReleaseAsset down to the fields the app actually uses.
 * Strips GitHub REST API bloat such as the nested `uploader` object (20+ URLs),
 * `node_id`, `url`, `label`, and `state`, which otherwise account for ~85% of
 * the `releases` persistence shard size.
 */
export function compactReleaseAsset(raw: ReleaseAsset): ReleaseAsset {
  const compacted: ReleaseAsset = {
    id: raw.id,
    name: raw.name,
    size: Number.isFinite(raw.size) ? raw.size : 0,
    download_count: Number.isFinite(raw.download_count) ? raw.download_count : 0,
    browser_download_url: raw.browser_download_url,
    content_type: raw.content_type ?? '',
    created_at: raw.created_at ?? '',
    updated_at: raw.updated_at ?? '',
  };
  if (typeof raw.digest === 'string' && raw.digest.length > 0) {
    compacted.digest = raw.digest;
  }
  return compacted;
}

export function truncateReleaseBody(body: string | null | undefined): string {
  const value = body ?? '';
  if (value.length <= MAX_PERSISTED_RELEASE_BODY_LENGTH) return value;
  return `${value.slice(
    0,
    MAX_PERSISTED_RELEASE_BODY_LENGTH - RELEASE_BODY_TRUNCATION_SUFFIX.length,
  )}${RELEASE_BODY_TRUNCATION_SUFFIX}`;
}

function isAssetAlreadyCompact(asset: unknown): boolean {
  if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return false;
  return !hasUnexpectedKeys(asset as Record<string, unknown>, RELEASE_ASSET_ALLOWED_KEYS);
}

function isReleaseAlreadyCompact(release: Release): boolean {
  if (!release || typeof release !== 'object') return false;
  if (hasUnexpectedKeys(release as unknown as Record<string, unknown>, RELEASE_ALLOWED_KEYS)) {
    return false;
  }
  if (typeof release.body === 'string' && release.body.length > MAX_PERSISTED_RELEASE_BODY_LENGTH) {
    return false;
  }
  if (
    release.repository &&
    hasUnexpectedKeys(
      release.repository as unknown as Record<string, unknown>,
      REPOSITORY_REF_ALLOWED_KEYS,
    )
  ) {
    return false;
  }
  if (release.assets !== undefined) {
    if (!Array.isArray(release.assets)) return false;
    for (const asset of release.assets) {
      if (!isAssetAlreadyCompact(asset)) return false;
    }
  }
  return true;
}

export function compactRelease(release: Release): Release {
  if (isReleaseAlreadyCompact(release)) return release;

  const assets = Array.isArray(release.assets)
    ? release.assets
        .filter((asset): asset is ReleaseAsset => Boolean(asset && typeof asset === 'object'))
        .map((asset) => (isAssetAlreadyCompact(asset) ? asset : compactReleaseAsset(asset)))
    : [];

  const body = truncateReleaseBody(release.body);

  const compacted: Release = {
    id: release.id,
    tag_name: release.tag_name,
    name: release.name ?? null,
    body,
    published_at: release.published_at,
    html_url: release.html_url,
    assets,
    repository: {
      id: release.repository?.id ?? 0,
      full_name: release.repository?.full_name ?? '',
      name: release.repository?.name ?? '',
    },
  };

  if (release.zipball_url !== undefined) compacted.zipball_url = release.zipball_url;
  if (release.tarball_url !== undefined) compacted.tarball_url = release.tarball_url;
  if (release.prerelease !== undefined) compacted.prerelease = release.prerelease;
  if (release.updated_asset_ids !== undefined) {
    compacted.updated_asset_ids = release.updated_asset_ids;
  }
  if (release.is_read !== undefined) compacted.is_read = release.is_read;

  return compacted;
}

/**
 * Compact and deduplicate a releases array only if any entry needs compaction
 * or has a duplicate ID. Preserves exact array reference when already compact
 * so sharded persistence dirty-checking does not rewrite unchanged snapshots.
 */
export function compactReleasesIfNeeded(releases: Release[]): Release[] {
  let changed = false;
  const seenIds = new Set<number>();
  const result: Release[] = [];

  for (let i = 0; i < releases.length; i += 1) {
    const release = releases[i];
    if (!release || typeof release !== 'object') {
      changed = true;
      continue;
    }
    if (seenIds.has(release.id)) {
      changed = true;
      continue;
    }
    seenIds.add(release.id);
    const compacted = compactRelease(release);
    if (compacted !== release) {
      changed = true;
    }
    result.push(compacted);
  }

  return changed ? result : releases;
}
