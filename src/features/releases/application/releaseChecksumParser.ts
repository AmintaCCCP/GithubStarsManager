import type { ReleaseAsset } from '../../../types';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const CHECKSUM_FILE_SUFFIX_RE = /\.(?:sha256|sha256sum|sha256sums|sha256\.txt|sha256sum\.txt)$/i;
const CHECKSUM_MANIFEST_NAME_RE =
  /^(?:sha256sums?|checksums?(?:[_.-]?sha256)?|shasums?(?:256)?)(?:\.txt|\.asc)?$/i;

/**
 * 规范化 SHA-256 哈希值（支持 `sha256:<64-hex>` 与裸 64 位十六进制字符串）。
 */
export function normalizeSha256(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/^sha-?256\s*:\s*/i, '').trim();
  return SHA256_HEX_RE.test(stripped) ? stripped.toLowerCase() : null;
}

function normalizeLookupName(name: string): string {
  return name
    .trim()
    .replace(/^[*./\\]+/, '')
    .replace(/^.*[\\/]/, '')
    .toLowerCase();
}

function normalizeGitHubAssetLookupName(name: string): string {
  return normalizeLookupName(name).replace(/\s+/g, '.');
}

/**
 * 解析校验清单文本（支持 GNU `sha256sum`、BSD `SHA256 (file) = hash`、以及 `file: hash` 等常见格式）。
 * 返回以规范化文件名（小写 basename）为 key、64 位小写 hex 为 value 的映射。
 */
export function parseChecksumFileText(content: string): Map<string, string> {
  const result = new Map<string, string>();
  if (typeof content !== 'string' || !content.trim()) return result;

  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    // 1. BSD 格式: SHA256 (filename) = <64-hex>
    const bsdMatch = line.match(/^SHA256\s*\((.+?)\)\s*=\s*([0-9a-f]{64})\b/i);
    if (bsdMatch) {
      const fileName = normalizeLookupName(bsdMatch[1]);
      const hash = bsdMatch[2].toLowerCase();
      if (fileName) result.set(fileName, hash);
      continue;
    }

    // 2. GNU 格式: <64-hex>  filename 或 <64-hex> *filename 或 <64-hex> ./filename
    const gnuMatch = line.match(/^([0-9a-f]{64})\s+\*?(.+?)\s*$/i);
    if (gnuMatch) {
      const hash = gnuMatch[1].toLowerCase();
      const fileName = normalizeLookupName(gnuMatch[2]);
      if (fileName) result.set(fileName, hash);
      continue;
    }

    // 3. 反向格式: filename: <64-hex> 或 filename <64-hex>
    const reverseMatch = line.match(/^([^\s:|`]+)\s*[:=|\s]+\s*(?:sha256:)?([0-9a-f]{64})\b/i);
    if (reverseMatch) {
      const fileName = normalizeLookupName(reverseMatch[1]);
      const hash = reverseMatch[2].toLowerCase();
      if (fileName) result.set(fileName, hash);
    }
  }

  return result;
}

/**
 * 在校验文件文本中查找指定资产名对应的 SHA-256。
 * 若校验文件是单文件 `.sha256`（仅含一个裸哈希），当 `allowSingleBareHash` 为 true 时直接返回该哈希。
 */
export function lookupSha256InChecksumText(
  content: string,
  targetAssetName: string,
  allowSingleBareHash = false,
): string | null {
  const parsed = parseChecksumFileText(content);
  const key = normalizeLookupName(targetAssetName);
  const direct = parsed.get(key);
  if (direct) return direct;

  // 回退匹配：GitHub Releases 上传含空格文件名时会自动将连续空白替换为点号，
  // 兼容 v0.9.5–v0.9.7 历史发布及第三方含空格校验清单；若存在多个不同哈希冲突则拒绝猜测。
  if (key) {
    const fallbackKey = normalizeGitHubAssetLookupName(targetAssetName);
    const matchedHashes = new Set<string>();
    for (const [entryKey, hash] of parsed.entries()) {
      if (normalizeGitHubAssetLookupName(entryKey) === fallbackKey) {
        matchedHashes.add(hash);
      }
    }
    if (matchedHashes.size === 1) {
      return [...matchedHashes][0];
    }
  }

  if (allowSingleBareHash) {
    const nonEmptyLines = content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (nonEmptyLines.length === 1) {
      const single = normalizeSha256(nonEmptyLines[0]);
      if (single) return single;
    }
  }

  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 从 Release 正文（Markdown 表格、代码块或行内文本）提取与目标资产名关联的 SHA-256。
 */
export function extractInlineSha256FromBody(
  body: string | null | undefined,
  targetAssetName: string,
): string | null {
  if (!body || !targetAssetName) return null;
  const targetKey = normalizeLookupName(targetAssetName);
  if (!targetKey) return null;

  // 先尝试按行解析（覆盖代码块内的 sha256sum 输出、BSD 格式及 Markdown 表格行）
  const lines = body.split(/\r?\n/);
  const escapedName = escapeRegExp(targetKey);
  const nameRe = new RegExp(`(^|[^a-z0-9._-])${escapedName}($|[^a-z0-9._-])`, 'i');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || !nameRe.test(line)) continue;
    const hashMatch = line.match(/(?:sha256:)?\b([0-9a-f]{64})\b/i);
    if (hashMatch) {
      return hashMatch[1].toLowerCase();
    }
  }

  // 兜底：若正文中直接贴了多行校验清单块
  return lookupSha256InChecksumText(body, targetAssetName, false);
}

/**
 * 判断资产文件名是否为 SHA-256 校验清单文件。
 */
export function isChecksumManifestAsset(assetName: string): boolean {
  const lower = assetName.trim().toLowerCase();
  if (!lower) return false;
  if (CHECKSUM_FILE_SUFFIX_RE.test(lower)) return true;
  if (CHECKSUM_MANIFEST_NAME_RE.test(lower)) return true;
  return (
    lower.includes('sha256') &&
    (lower.endsWith('.txt') || lower.endsWith('.sum') || !lower.includes('.'))
  );
}

export interface ChecksumManifestCandidate {
  asset: ReleaseAsset;
  /** 是否为该资产专属的单文件校验和（如 `app.dmg.sha256`） */
  isDedicatedFile: boolean;
}

/**
 * 为目标资产查找同 Release 中可用于解析期望 SHA-256 的校验文件候选（按匹配优先级排序）。
 */
export function findChecksumManifestCandidates(
  assets: readonly ReleaseAsset[],
  targetAssetName: string,
): ChecksumManifestCandidate[] {
  const targetLower = targetAssetName.trim().toLowerCase();
  if (!targetLower || isChecksumManifestAsset(targetLower)) return [];

  const dedicated: ChecksumManifestCandidate[] = [];
  const shared: ChecksumManifestCandidate[] = [];

  for (const asset of assets) {
    const nameLower = asset.name.trim().toLowerCase();
    if (!isChecksumManifestAsset(nameLower)) continue;
    const isSuffixedChecksumFile = CHECKSUM_FILE_SUFFIX_RE.test(nameLower);
    const isSharedManifestName = CHECKSUM_MANIFEST_NAME_RE.test(nameLower);

    if (
      nameLower === `${targetLower}.sha256` ||
      nameLower === `${targetLower}.sha256.txt` ||
      nameLower === `${targetLower}.sha256sum` ||
      nameLower === `${targetLower}.sha256sum.txt`
    ) {
      dedicated.push({ asset, isDedicatedFile: true });
    } else if (
      (!isSuffixedChecksumFile || isSharedManifestName) &&
      (isSharedManifestName ||
        (nameLower.includes('sha256') && !nameLower.startsWith(`${targetLower}.`)))
    ) {
      shared.push({ asset, isDedicatedFile: false });
    }
  }

  return [...dedicated, ...shared];
}

export type ExpectedSha256Source = 'github-digest' | 'release-body' | 'checksum-file';

export interface SyncExpectedSha256Result {
  sha256: string;
  source: Exclude<ExpectedSha256Source, 'checksum-file'>;
}

/**
 * 同步解析资产的期望 SHA-256（优先级 1: GitHub 资产原生 `digest`；优先级 2: Release 正文内联哈希）。
 */
export function resolveSyncExpectedSha256(
  asset: { name: string; digest?: string | null },
  releaseBody: string | null | undefined,
): SyncExpectedSha256Result | null {
  const fromDigest = normalizeSha256(asset.digest);
  if (fromDigest) {
    return { sha256: fromDigest, source: 'github-digest' };
  }

  const fromBody = extractInlineSha256FromBody(releaseBody, asset.name);
  if (fromBody) {
    return { sha256: fromBody, source: 'release-body' };
  }

  return null;
}
