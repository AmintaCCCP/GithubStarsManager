import type { Release, ReleaseAsset } from '../types';

export type ReleaseAssetWithDigest = ReleaseAsset & {
  digest?: string | null;
};

const TRUSTED_GITHUB_AUTH_HOSTS = new Set(['api.github.com', 'github.com', 'codeload.github.com']);

/**
 * 校验用于携带 GitHub PAT 的下载地址是否属于官方受信任 HTTPS 主机。
 */
export function isTrustedGitHubAuthUrl(value: string | null | undefined): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return TRUSTED_GITHUB_AUTH_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function sanitizeArchiveTagSegment(tagName: string): string {
  return (
    tagName
      // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters
      .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
      .replace(/\.{2,}/g, '_')
      .trim()
  );
}

export interface ReleaseDownloadLink {
  id: string;
  name: string;
  url: string;
  authenticatedUrl?: string;
  authenticatedPath?: string;
  size: number | null;
  isSourceCode: boolean;
  assetId?: number;
  /** 资产自身的 updated_at（ISO 字符串）；Source code 条目没有。 */
  updatedAt?: string;
  /** GitHub 给出的 MIME 类型，供平台推断的 MIME 兜底层使用。 */
  contentType?: string;
  /** GitHub Release 资产自带的校验摘要（如 sha256:<hex>）。 */
  digest?: string | null;
}

export const buildReleaseDownloadLinks = (release: Release): ReleaseDownloadLink[] => {
  const links: ReleaseDownloadLink[] = release.assets.map((rawAsset) => {
    const asset = rawAsset as ReleaseAssetWithDigest;
    return {
      id: `asset-${asset.id}`,
      name: asset.name,
      url: asset.browser_download_url,
      authenticatedUrl: `https://api.github.com/repos/${release.repository.full_name}/releases/assets/${asset.id}`,
      authenticatedPath: `/repos/${release.repository.full_name}/releases/assets/${asset.id}`,
      size: asset.size,
      isSourceCode: false,
      assetId: asset.id,
      updatedAt: asset.updated_at,
      contentType: asset.content_type,
      ...(asset.digest !== undefined ? { digest: asset.digest } : {}),
    };
  });

  const safeTag = sanitizeArchiveTagSegment(release.tag_name) || 'source';

  if (release.zipball_url) {
    const trustedAuthUrl = isTrustedGitHubAuthUrl(release.zipball_url)
      ? release.zipball_url
      : undefined;
    links.push({
      id: `source-zip-${release.id}`,
      name: `Source code (${safeTag}.zip)`,
      url: release.zipball_url,
      ...(trustedAuthUrl ? { authenticatedUrl: trustedAuthUrl } : {}),
      authenticatedPath: `/repos/${release.repository.full_name}/zipball/${encodeURIComponent(release.tag_name)}`,
      size: null,
      isSourceCode: true,
    });
  }

  if (release.tarball_url) {
    const trustedAuthUrl = isTrustedGitHubAuthUrl(release.tarball_url)
      ? release.tarball_url
      : undefined;
    links.push({
      id: `source-tar-${release.id}`,
      name: `Source code (${safeTag}.tar.gz)`,
      url: release.tarball_url,
      ...(trustedAuthUrl ? { authenticatedUrl: trustedAuthUrl } : {}),
      authenticatedPath: `/repos/${release.repository.full_name}/tarball/${encodeURIComponent(release.tag_name)}`,
      size: null,
      isSourceCode: true,
    });
  }

  return links;
};
