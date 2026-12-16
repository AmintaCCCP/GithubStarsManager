import type { Release, Repository } from '../types';
import type {
  DeviceTarget,
  InstallableArchitecture,
  InstallablePlatform,
} from '../types/installableAsset';
import {
  inferPlatformsFromReleases,
  inferPlatformsFromRepositoryMetadata,
  PLATFORM_DISPLAY_THRESHOLD,
} from './repoPlatformDetection';

export type AssetLinkInput = {
  index: number;
  name: string;
  url: string;
  contentType?: string;
  isSourceCode?: boolean;
  downloadCount?: number;
  assetId?: number;
};

export type NonInstallableReason =
  | 'source-archive'
  | 'checksum'
  | 'signature'
  | 'debug-symbols'
  | 'update-metadata'
  | 'media'
  | 'document'
  | 'sbom-attestation'
  | 'library-package'
  | 'unsupported-format';

export type PlatformSource = 'extension' | 'token' | 'content-type' | 'sibling' | 'repo-history' | 'repo-metadata';
export type ArchSource = 'declared' | 'sibling-implied' | 'none';

export type AssetVerdict =
  | { kind: 'non-installable'; reason: NonInstallableReason; detail: string }
  | { kind: 'incompatible'; detail: string }
  | {
      kind: 'compatible';
      platform: InstallablePlatform;
      platformSource: PlatformSource;
      architecture?: InstallableArchitecture;
      archSource: ArchSource;
      emulated: boolean;
      packageType: string;
      variants: string[];
      confidence: 'high' | 'medium' | 'low';
      detail: string;
    }
  | { kind: 'unknown'; detail: string };

export interface CurrentSystemEvaluation {
  matchesRelease: boolean;
  matchedLinkIndexes: Set<number>;
  orderedIndexes: number[];
  badges: Map<number, 'recommended' | 'emulated' | 'unverified'>;
  verdicts: Map<number, AssetVerdict>;
}

export interface RepositoryHints {
  otherReleases?: Array<Pick<Release, 'assets' | 'published_at'>>;
  repository?: Pick<Repository, 'topics' | 'description' | 'language'>;
}

export interface EvaluationOptions {
  /**
   * 默认 true：设备架构未知时按平台保守隐藏 32 位 ARM / Windows ARM 等架构包。
   * 未请求架构过滤的 API 调用方（`detectInstallableAssets` 不传 architecture）
   * 传 false，保持「不传架构就不过滤架构」的既有契约。
   */
  filterUnknownArchitecture?: boolean;
}

const SUPPORTED_PLATFORMS: readonly InstallablePlatform[] = ['windows', 'macos', 'linux', 'android'];

const FOREIGN_OS_TOKENS = new Set([
  'freebsd', 'openbsd', 'netbsd', 'dragonfly', 'dragonflybsd', 'solaris', 'illumos',
  'sunos', 'aix', 'plan9', 'haiku', 'wasm', 'wasi', 'ios', 'ipados', 'iphone',
  'tvos', 'watchos', 'visionos',
]);

const MACOS_TOKENS = new Set(['macos', 'mac', 'osx', 'darwin', 'apple', 'macosx', 'osx64', 'darwin' + '64']);
const WINDOWS_TOKENS = new Set(['windows', 'win', 'win32', 'win64', 'mingw', 'msvc']);
const LINUX_TOKENS = new Set([
  'linux', 'linux64', 'linux32', 'musllinux', 'manylinux', 'anylinux', 'ubuntu', 'debian',
  'fedora', 'alpine', 'musl', 'el7', 'el8', 'el9', 'appimage',
]);

const FOREIGN_ARCH_PATTERN = /^(?:mips|ppc|powerpc|s390x|riscv|loong|sparc)/;
const ARM32_PATTERN = /^arm(?:v[5-8][a-z]?|hf|el|eabi|32v\d*)?$/;
/** Tokens that may follow `…-linux-android` when it really is the end of a triple. */
const ANDROID_TRIPLE_TAIL = /^(?:tar|gz|tgz|xz|bz2|zst|zip|7z|appimage|apk|deb|rpm|msi|exe|dmg|pkg)$/;

const KNOWN_VIDEO_AUDIO = new Set([
  'mp4', 'webm', 'mov', 'mkv', 'avi', 'mp3', 'wav', 'ogg', 'flac',
]);
const KNOWN_IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'icns', 'bmp', 'tif', 'tiff', 'heic', 'avif']);
const KNOWN_DOCUMENTS = new Set(['pdf', 'md', 'txt', 'rst', 'html', 'htm']);
const KNOWN_CHECKSUM_EXTENSIONS = new Set(['sha1', 'sha256', 'sha512', 'md5', 'sum', 'b2']);
const KNOWN_SIGNATURE_EXTENSIONS = new Set(['sig', 'asc', 'minisig', 'p7s', 'pem', 'crt', 'cer', 'sigstore']);
const KNOWN_DEBUG_EXTENSIONS = new Set(['pdb', 'dsym', 'dbg', 'debug']);
const KNOWN_UPDATE_EXTENSIONS = new Set(['yml', 'yaml', 'json', 'jsonl', 'xml', 'blockmap', 'zsync', 'asar', 'nupkg', 'delta']);
const KNOWN_LIBRARY_EXTENSIONS = new Set(['whl', 'gem', 'crate', 'nupkg', 'jar', 'vsix', 'xpi', 'crx', 'aab']);
const KNOWN_DOCUMENT_MIME_TYPES = new Set(['application/pdf', 'text/markdown', 'text/html']);
const GENERIC_MIME_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/octet-stream',
  'application/gzip',
]);
const COMPOUND_EXTENSIONS: readonly string[] = [
  '.tar.gz',
  '.tar.xz',
  '.tar.bz2',
  '.tar.zst',
  '.app.zip',
  '.app.tar.gz',
];
const SERVER_VARIANT_TOKENS = new Set(['reh', 'server', 'headless', 'daemon', 'agent']);
const REDUCED_VARIANT_TOKENS = new Set(['minimal', 'minimalist', 'lite', 'slim']);
const ANDROID_UNIVERSAL_PACKAGES = new Set(['apk', 'xapk', 'apks']);
const ARCHITECTURE_TOKENS = new Set([
  'x86x64', 'x64', 'amd64', 'x86',
  'arm64', 'arm64e', 'arm64v8', 'aarch64',
  'ia32', '386', '32bit', '64bit',
  'universal', 'universal2', 'multiarch',
  'fat', 'allarch', 'arm32v7',
]);
const MACOS_PACKAGE_RANK: ReadonlyMap<string, number> = new Map([
  ['dmg', 0],
  ['pkg', 1],
  ['app-archive', 2],
  ['raw-binary', 3],
  ['zip', 4],
  ['tar', 5],
  ['compressed-binary', 6],
]);
const WINDOWS_PACKAGE_RANK: ReadonlyMap<string, number> = new Map([
  ['msi', 3],
  ['msix', 4],
  ['raw-binary', 5],
  ['7z', 6],
  ['zip', 7],
  ['rar', 8],
]);
const LINUX_PACKAGE_RANK: ReadonlyMap<string, number> = new Map([
  ['appimage', 0],
  ['deb', 1],
  ['rpm', 2],
  ['flatpak', 3],
  ['snap', 4],
  ['pacman', 5],
  ['raw-binary', 6],
  ['tar', 7],
  ['zip', 8],
  ['compressed-binary', 9],
]);
const ANDROID_PACKAGE_RANK: ReadonlyMap<string, number> = new Map([
  ['apk', 0],
  ['xapk', 1],
  ['apks', 2],
]);
const PLATFORM_NAME_PATTERN = /\b(?:windows|macos|linux|android)\b/;
const RAW_BINARY_PACKAGE_INFO: PackageInfo = {
  packageType: 'raw-binary',
  extension: '',
  decisivePlatform: null,
};
const CHECKSUM_NAME_PATTERN = /(?:^|[^a-z0-9])(?:checksums?|sha\d*sums?|sha2-\d+sums|md5sums?)(?=$|[^a-z0-9])/;
const ARCHIVE_SIGNATURE_PATTERN = /\.(?:sig|asc|minisig|p7s)\.(?:zip|7z|tar\.gz|tgz)$/;
const ARCHIVE_DEBUG_PATTERN = /\.(?:pdb|dsym|dbg|debug)\.(?:zip|7z|tar\.gz|tgz)$/;
const DEBUG_NAME_PATTERN = /(?:^|[^a-z0-9])(?:dsym|symbols?|debuginfo|dbgsym)(?=$|[^a-z0-9])/;
const SBOM_NAME_PATTERN = /(?:^|[^a-z0-9])(?:sbom|spdx|cyclonedx|attestation|provenance|intoto)(?=$|[^a-z0-9])/;
const ARCHIVE_UPDATE_PATTERN = /\.(?:blockmap|zsync|asar)\.(?:zip|7z|tar\.gz|tgz)$/;
const LATEST_YAML_PATTERN = /(?:^|[/\\])latest(?:-[a-z0-9]+)?\.ya?ml$/;
const SOURCE_NAME_PATTERN = /(?:^|[^a-z0-9])(?:source|src|sources)(?:[^a-z0-9]|$)/;
const ARCHIVE_WRAPPER_EXTENSIONS = new Set(['zip', '7z', 'tar.gz', 'tgz']);
const SOURCE_ARCHIVE_EXTENSIONS = new Set(['tar.gz', 'tgz', 'tar.xz', 'tar.bz2', 'zip']);
const NORMALIZE_PATTERN = /x86[-_]64|arm[-_]64|aarch[-_]64|arm[-_]32|apple[-_]?silicon|64[-_]?bit|32[-_]?bit/g;
const DISTRO_TOKEN_PATTERN = /^(?:fc\d+|el\d+)$/;
const I386_PATTERN = /^i[3-6]86$/;
const M_CHIP_PATTERN = /^m[1-4]$/;

interface PackageInfo {
  packageType: string;
  extension?: string;
  decisivePlatform: InstallablePlatform | null;
}

interface PackageTypeEntry {
  suffix: string;
  packageType: string;
  decisivePlatform: InstallablePlatform | null;
}

const PACKAGE_TYPE_ENTRIES: PackageTypeEntry[] = [
  { suffix: '.app.tar.gz', packageType: 'app-archive', decisivePlatform: 'macos' },
  { suffix: '.app.zip', packageType: 'app-archive', decisivePlatform: 'macos' },
  { suffix: '.pkg.tar.zst', packageType: 'pacman', decisivePlatform: 'linux' },
  { suffix: '.pkg.tar.xz', packageType: 'pacman', decisivePlatform: 'linux' },
  { suffix: '.flatpakref', packageType: 'flatpak', decisivePlatform: 'linux' },
  { suffix: '.appxbundle', packageType: 'msix', decisivePlatform: 'windows' },
  { suffix: '.msixbundle', packageType: 'msix', decisivePlatform: 'windows' },
  { suffix: '.appinstaller', packageType: 'msix', decisivePlatform: 'windows' },
  { suffix: '.appimage', packageType: 'appimage', decisivePlatform: 'linux' },
  { suffix: '.flatpak', packageType: 'flatpak', decisivePlatform: 'linux' },
  { suffix: '.tar.gz', packageType: 'tar', decisivePlatform: null },
  { suffix: '.tar.xz', packageType: 'tar', decisivePlatform: null },
  { suffix: '.tar.bz2', packageType: 'tar', decisivePlatform: null },
  { suffix: '.tar.zst', packageType: 'tar', decisivePlatform: null },
  { suffix: '.appx', packageType: 'msix', decisivePlatform: 'windows' },
  { suffix: '.msix', packageType: 'msix', decisivePlatform: 'windows' },
  { suffix: '.dmg', packageType: 'dmg', decisivePlatform: 'macos' },
  { suffix: '.pkg', packageType: 'pkg', decisivePlatform: 'macos' },
  { suffix: '.exe', packageType: 'exe', decisivePlatform: 'windows' },
  { suffix: '.msi', packageType: 'msi', decisivePlatform: 'windows' },
  { suffix: '.deb', packageType: 'deb', decisivePlatform: 'linux' },
  { suffix: '.rpm', packageType: 'rpm', decisivePlatform: 'linux' },
  { suffix: '.snap', packageType: 'snap', decisivePlatform: 'linux' },
  { suffix: '.apk', packageType: 'apk', decisivePlatform: 'android' },
  { suffix: '.xapk', packageType: 'xapk', decisivePlatform: 'android' },
  { suffix: '.apks', packageType: 'apks', decisivePlatform: 'android' },
  { suffix: '.aab', packageType: 'aab', decisivePlatform: 'android' },
  { suffix: '.tgz', packageType: 'tar', decisivePlatform: null },
  { suffix: '.txz', packageType: 'tar', decisivePlatform: null },
  { suffix: '.tbz2', packageType: 'tar', decisivePlatform: null },
  { suffix: '.tar', packageType: 'tar', decisivePlatform: null },
  { suffix: '.zip', packageType: 'zip', decisivePlatform: null },
  { suffix: '.7z', packageType: '7z', decisivePlatform: null },
  { suffix: '.rar', packageType: 'rar', decisivePlatform: null },
  { suffix: '.gz', packageType: 'compressed-binary', decisivePlatform: null },
  { suffix: '.xz', packageType: 'compressed-binary', decisivePlatform: null },
  { suffix: '.bz2', packageType: 'compressed-binary', decisivePlatform: null },
  { suffix: '.zst', packageType: 'compressed-binary', decisivePlatform: null },
];

const PACKAGE_INFO_BY_EXTENSION: ReadonlyMap<string, PackageTypeEntry> = new Map(
  PACKAGE_TYPE_ENTRIES.map((entry) => [entry.suffix.slice(1), entry]),
);
const APP_TAR_GZ_INFO = PACKAGE_INFO_BY_EXTENSION.get('app.tar.gz')!;
const APP_ZIP_INFO = PACKAGE_INFO_BY_EXTENSION.get('app.zip')!;
const PKG_TAR_ZST_INFO = PACKAGE_INFO_BY_EXTENSION.get('pkg.tar.zst')!;
const PKG_TAR_XZ_INFO = PACKAGE_INFO_BY_EXTENSION.get('pkg.tar.xz')!;

interface ScannedName {
  normalized: string;
  tokens: string[];
  declaredPlatforms: Set<InstallablePlatform>;
  hasForeignOs: boolean;
  declaredArchitectures: Set<InstallableArchitecture>;
  hasForeignArchitecture: boolean;
  hasWin32: boolean;
  hasWin64: boolean;
  androidTriple: boolean;
  ambiguousArchitecture: boolean;
  variants: string[];
  variantScore: number;
  variantTie: number;
}

const SCAN_NAME_CACHE_LIMIT = 5000;
const scanNameCache = new Map<string, ScannedName>();

function fileExtensionFromLower(lower: string): string {
  for (let i = 0; i < COMPOUND_EXTENSIONS.length; i++) {
    const suffix = COMPOUND_EXTENSIONS[i];
    if (lower.endsWith(suffix)) return suffix.slice(1);
  }
  const index = lower.lastIndexOf('.');
  return index >= 0 ? lower.slice(index + 1) : '';
}

function fileExtension(name: string): string {
  return fileExtensionFromLower(name.toLowerCase());
}

function detectPackageInfo(lower: string, extension: string): PackageInfo | null {
  if (!extension) return null;
  if (extension === 'tar.gz' && lower.endsWith('.app.tar.gz')) return APP_TAR_GZ_INFO;
  if (extension === 'zip' && lower.endsWith('.app.zip')) return APP_ZIP_INFO;
  if (extension === 'tar.zst' && lower.endsWith('.pkg.tar.zst')) return PKG_TAR_ZST_INFO;
  if (extension === 'tar.xz' && lower.endsWith('.pkg.tar.xz')) return PKG_TAR_XZ_INFO;
  return PACKAGE_INFO_BY_EXTENSION.get(extension) ?? null;
}

function basename(url: string): string {
  try {
    const path = new URL(url).pathname;
    return decodeURIComponent(path.slice(path.lastIndexOf('/') + 1));
  } catch {
    return '';
  }
}

function displayName(link: AssetLinkInput): string {
  if (link.assetId !== undefined || link.isSourceCode) return link.name;
  const fromUrl = basename(link.url);
  return fileExtension(fromUrl) ? fromUrl : link.name;
}

function sourceArchiveReason(lower: string, extension: string): boolean {
  if (lower.includes('源码')) return true;
  if (!SOURCE_ARCHIVE_EXTENSIONS.has(extension)) return false;
  return SOURCE_NAME_PATTERN.test(lower);
}

function nonInstallableReason(
  lower: string,
  extension: string,
  contentType: string | undefined,
  isSourceCode: boolean,
): NonInstallableReason | null {
  if (isSourceCode) return 'source-archive';
  const type = contentType ? contentType.toLowerCase() : '';

  if (KNOWN_IMAGES.has(extension) || KNOWN_VIDEO_AUDIO.has(extension)
    || (type && (type.startsWith('image/') || type.startsWith('video/') || type.startsWith('audio/')))) {
    return 'media';
  }
  if (KNOWN_DOCUMENTS.has(extension) || (type && KNOWN_DOCUMENT_MIME_TYPES.has(type))) {
    return 'document';
  }
  if (KNOWN_CHECKSUM_EXTENSIONS.has(extension)
    || CHECKSUM_NAME_PATTERN.test(lower)
    || (extension === 'txt' && lower.endsWith('.sha256.txt'))) {
    return 'checksum';
  }
  const isArchiveWrapper = ARCHIVE_WRAPPER_EXTENSIONS.has(extension);
  if (KNOWN_SIGNATURE_EXTENSIONS.has(extension)
    || (isArchiveWrapper && ARCHIVE_SIGNATURE_PATTERN.test(lower))) {
    return 'signature';
  }
  if (KNOWN_DEBUG_EXTENSIONS.has(extension)
    || (isArchiveWrapper && ARCHIVE_DEBUG_PATTERN.test(lower))
    || DEBUG_NAME_PATTERN.test(lower)) {
    return 'debug-symbols';
  }
  if (SBOM_NAME_PATTERN.test(lower)) {
    return 'sbom-attestation';
  }
  if (KNOWN_UPDATE_EXTENSIONS.has(extension)
    || (extension === 'gz' && lower.endsWith('.asar.gz'))
    || (isArchiveWrapper && ARCHIVE_UPDATE_PATTERN.test(lower))
    || lower === 'releases' || lower === '_update_spec'
    || ((extension === 'yml' || extension === 'yaml') && LATEST_YAML_PATTERN.test(lower))
    || (extension === 'xml' && lower.endsWith('.appcast.xml'))) {
    return 'update-metadata';
  }
  if (sourceArchiveReason(lower, extension)) return 'source-archive';
  if (KNOWN_LIBRARY_EXTENSIONS.has(extension)
    || (extension === 'ts' && lower.endsWith('.d.ts'))) {
    return 'library-package';
  }
  return null;
}

function normalizeMatch(match: string): string {
  const first = match.charCodeAt(0);
  if (first === 120) return 'x86x64'; // x
  if (first === 54) return '64bit'; // 6
  if (first === 51) return '32bit'; // 3
  if (match.charCodeAt(1) === 112) return 'applesilicon'; // ap...
  if (match.charCodeAt(1) === 97) return 'aarch64'; // aa...
  return match.charCodeAt(match.length - 1) === 52 ? 'arm64' : 'arm32';
}

function normalizeName(lower: string): string {
  return lower.replace(NORMALIZE_PATTERN, normalizeMatch);
}

function isAlnumCharCode(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

const EMPTY_VARIANTS: string[] = [];

function scanName(name: string, lower = name.toLowerCase()): ScannedName {
  const cached = scanNameCache.get(name);
  if (cached) {
    scanNameCache.delete(name);
    scanNameCache.set(name, cached);
    return cached;
  }
  const normalized = normalizeName(lower);
  const tokens: string[] = [];
  const declaredPlatforms = new Set<InstallablePlatform>();
  const declaredArchitectures = new Set<InstallableArchitecture>();
  let hasForeignOs = false;
  let hasWasm = false;
  let hasJs = false;
  let hasGnu = false;
  let hasUnknown = false;
  let hasLinux = false;
  let hasForeignArchitecture = false;
  let hasWin32 = false;
  let hasWin64 = false;

  // Variant flags tracked in the same single pass to avoid allocating a Set
  let hasServerComponent = false;
  let hasCli = false;
  let hasPacked = false;
  let hasUnsigned = false;
  let hasReduced = false;
  let hasNoUpdate = false;
  let hasDebugBuild = false;
  let hasStore = false;
  let hasMusl = false;
  let hasGnuWindows = false;
  let hasUpdatesToken = false;
  let hasDisabledToken = false;
  let hasGoogleToken = false;

  const len = normalized.length;
  let prevTokenEnd = -1;
  let prevTokenAllDigits = false;
  let i = 0;

  while (i < len) {
    while (i < len && !isAlnumCharCode(normalized.charCodeAt(i))) i++;
    if (i >= len) break;
    const start = i;
    let allDigits = true;
    while (i < len) {
      const code = normalized.charCodeAt(i);
      if (!isAlnumCharCode(code)) break;
      if (code > 57) allDigits = false;
      i++;
    }
    const token = normalized.slice(start, i);
    const firstChar = token.charCodeAt(0);
    tokens.push(token);

    if (MACOS_TOKENS.has(token) || token === 'applesilicon') declaredPlatforms.add('macos');
    else if (WINDOWS_TOKENS.has(token)) declaredPlatforms.add('windows');
    else if (LINUX_TOKENS.has(token)
      || ((firstChar === 102 || firstChar === 101) && DISTRO_TOKEN_PATTERN.test(token))) {
      declaredPlatforms.add('linux');
    } else if (firstChar === 97 && token.startsWith('android')) {
      declaredPlatforms.add('android');
    }
    if (token === 'wasm') hasWasm = true;
    else if (token === 'js') hasJs = true;
    else if (token === 'gnu') { hasGnu = true; hasGnuWindows = true; }
    else if (token === 'unknown') hasUnknown = true;
    else if (token === 'linux') hasLinux = true;
    if (FOREIGN_OS_TOKENS.has(token)) hasForeignOs = true;
    if (token === 'win32') hasWin32 = true;
    else if (token === 'win64') hasWin64 = true;

    if (token === 'win64' || token === 'linux64' || token === 'osx64' || token === ('darwin' + '64')
      || token === 'x86x64' || token === 'amd64' || token === 'x64') {
      declaredArchitectures.add('x64');
    } else if (token === 'arm64' || token === 'aarch64' || token === 'arm64e' || token === 'arm64v8'
      || token === 'applesilicon') {
      declaredArchitectures.add('arm64');
    } else if (token === 'x86' || (firstChar === 105 && token.length === 4 && I386_PATTERN.test(token))
      || token === 'ia32' || token === '32bit') {
      declaredArchitectures.add('x86');
    } else if (token === '386') {
      if (start > 0) {
        const sep = normalized.charCodeAt(start - 1);
        const singleSep = prevTokenEnd === -1 ? start === 1 : start - prevTokenEnd === 1;
        if (singleSep && (sep === 45 || sep === 95) && !(prevTokenEnd !== -1 && prevTokenAllDigits)) {
          declaredArchitectures.add('x86');
        }
      }
    } else if ((firstChar === 97 && (token === 'arm32v7' || ARM32_PATTERN.test(token)))
      || token === 'gnueabihf' || token === 'musleabi' || token === 'musleabihf') {
      declaredArchitectures.add('arm');
    } else if (token === 'universal' || token === 'universal2' || token === 'multiarch'
      || token === 'fat' || token === 'allarch') {
      declaredArchitectures.add('universal');
    }
    if ((firstChar === 109 || firstChar === 112 || firstChar === 115 || firstChar === 114 || firstChar === 108)
      && FOREIGN_ARCH_PATTERN.test(token)) {
      hasForeignArchitecture = true;
    }

    // Variant token flags
    if (SERVER_VARIANT_TOKENS.has(token)) hasServerComponent = true;
    else if (REDUCED_VARIANT_TOKENS.has(token)) hasReduced = true;
    else if (token === 'cli') hasCli = true;
    else if (token === 'upx') hasPacked = true;
    else if (token === 'unsigned') hasUnsigned = true;
    else if (token === 'noupdate') hasNoUpdate = true;
    else if (token === 'debug' || token === 'dbg') hasDebugBuild = true;
    else if (token === 'play' || token === 'fdroid') hasStore = true;
    else if (token === 'mingw') hasGnuWindows = true;
    else if (token === 'updates') hasUpdatesToken = true;
    else if (token === 'disabled') hasDisabledToken = true;
    else if (token === 'google') hasGoogleToken = true;

    if (token === 'musl' || token === 'musllinux' || token === 'alpine'
      || (firstChar === 109 && token.startsWith('musleabi'))) {
      hasMusl = true;
    }

    prevTokenEnd = i;
    prevTokenAllDigits = allDigits;
  }

  if (hasWasm && hasJs) hasForeignOs = true;
  if (hasGnu && (hasUnknown || hasLinux)) {
    declaredPlatforms.add('linux');
  }
  if (!hasNoUpdate && hasUpdatesToken && hasDisabledToken && normalized.includes('updates-disabled')) {
    hasNoUpdate = true;
  }
  if (!hasStore && hasGoogleToken && normalized.includes('google-play')) {
    hasStore = true;
  }

  let variants = EMPTY_VARIANTS;
  let variantScore = 0;
  let variantTie = 0;
  if (hasServerComponent || hasCli || hasPacked || hasUnsigned || hasReduced
    || hasNoUpdate || hasDebugBuild || hasStore || hasMusl || hasGnuWindows) {
    variants = [];
    if (hasServerComponent) { variants.push('server-component'); variantScore += 1; }
    if (hasCli) { variants.push('cli'); variantScore += 1; }
    if (hasPacked) { variants.push('packed'); variantScore += 1; }
    // Unsigned remains a variant for explanation, but does not jump ahead of a
    // separate package form solely because of this flag.
    if (hasUnsigned) { variants.push('unsigned'); variantTie += 1; }
    if (hasReduced) { variants.push('reduced'); variantScore += 1; }
    if (hasNoUpdate) { variants.push('no-update'); variantTie += 1; }
    if (hasDebugBuild) { variants.push('debug-build'); variantScore += 2; }
    if (hasStore) { variants.push('store', 'google-play'); variantScore += 1; }
    if (hasMusl) { variants.push('musl'); variantScore += 1; }
    if (hasGnuWindows) { variants.push('gnu-windows'); variantScore += 1; }
  }

  let nonUniversalArchCount = 0;
  for (const arch of declaredArchitectures) {
    if (arch !== 'universal') nonUniversalArchCount++;
  }

  // Rust/NDK triples end with `-android` (aarch64-linux-android). A product
  // merely named after Android (`android-studio-…-linux`) is not a triple,
  // and neither is a name that keeps going after the target
  // (`tool-linux-android-sdk`).
  let androidTriple = false;
  if (declaredPlatforms.has('android') && declaredPlatforms.has('linux')) {
    for (let index = 0; index < tokens.length; index++) {
      if (tokens[index] === 'linux') {
        const target = tokens[index + 1] ?? '';
        const afterTarget = tokens[index + 2];
        if (target.startsWith('android')
          && (afterTarget === undefined || ANDROID_TRIPLE_TAIL.test(afterTarget))) {
          androidTriple = true;
          break;
        }
      }
    }
  }

  const result: ScannedName = {
    normalized,
    tokens,
    declaredPlatforms,
    hasForeignOs,
    declaredArchitectures,
    hasForeignArchitecture,
    hasWin32,
    hasWin64,
    androidTriple,
    ambiguousArchitecture: nonUniversalArchCount > 1,
    variants,
    variantScore,
    variantTie,
  };
  if (scanNameCache.size >= SCAN_NAME_CACHE_LIMIT) {
    const oldestKey = scanNameCache.keys().next().value;
    if (oldestKey !== undefined) scanNameCache.delete(oldestKey);
  }
  scanNameCache.set(name, result);
  return result;
}

function platformFromContentType(contentType: string | undefined, extension: string): InstallablePlatform | null {
  const type = contentType ? contentType.toLowerCase() : '';
  if (!type || GENERIC_MIME_TYPES.has(type)) {
    return null;
  }
  if (/android\.package-archive/.test(type)) return 'android';
  if (/apple-diskimage/.test(type)) return 'macos';
  if (/x-msi|x-ms-installer/.test(type) || (/x-msdownload/.test(type) && (!extension || extension === 'exe'))) return 'windows';
  if (/x-deb|redhat-package-manager|x-rpm/.test(type)) return 'linux';
  return null;
}

interface Classified {
  index: number;
  input: AssetLinkInput;
  name: string;
  lower: string;
  packageInfo: PackageInfo | null;
  scan: ScannedName;
  platform: InstallablePlatform | null;
  platformSource: PlatformSource;
  architecture?: InstallableArchitecture;
  archSource: ArchSource;
  ambiguousArchitecture: boolean;
  hasForeignArchitecture: boolean;
  incompatibleDetail?: string;
  nonInstallable?: NonInstallableReason;
  /** Platform stays unknown on purpose; sibling/repo inference must not fill it in. */
  ambiguousPlatform?: boolean;
  suppressed?: boolean;
  emulated?: boolean;
  confidence: 'high' | 'medium' | 'low';
  detail: string;
}

function applyPlatformArchitecture(entry: Classified, releaseHasWin64: boolean): void {
  if (!entry.platform || entry.nonInstallable || entry.incompatibleDetail) return;
  let declared: ReadonlySet<InstallableArchitecture> = entry.scan.declaredArchitectures;
  let hasNonUniversal = false;
  for (const architecture of declared) {
    if (architecture !== 'universal') {
      hasNonUniversal = true;
      break;
    }
  }
  if ((entry.platform === 'windows' || entry.platform === 'linux')
    && !hasNonUniversal
    && entry.scan.tokens.includes('64bit')) {
    const next = new Set(declared);
    next.add('x64');
    declared = next;
  }
  if (entry.platform === 'macos'
    && entry.scan.tokens.some((token) => M_CHIP_PATTERN.test(token))) {
    const next = declared === entry.scan.declaredArchitectures ? new Set(declared) : (declared as Set<InstallableArchitecture>);
    next.add('arm64');
    declared = next;
  }

  let nonUniversalCount = 0;
  for (const architecture of declared) {
    if (architecture !== 'universal') nonUniversalCount++;
  }
  entry.ambiguousArchitecture = nonUniversalCount > 1;
  if (declared.size > 0) {
    entry.architecture = declared.has('universal')
      ? 'universal'
      : declared.size === 1
        ? declared.values().next().value
        : 'universal';
    entry.archSource = 'declared';
  } else if (entry.scan.hasWin32 && releaseHasWin64 && entry.platform === 'windows') {
    entry.architecture = 'x86';
    entry.archSource = 'declared';
  } else if (entry.platform === 'macos' && entry.scan.tokens.includes('intel')) {
    entry.architecture = 'x64';
    entry.archSource = 'declared';
  } else if (entry.platform === 'android'
    && ANDROID_UNIVERSAL_PACKAGES.has(entry.packageInfo?.packageType ?? '')) {
    entry.architecture = 'universal';
    entry.archSource = 'none';
  }

  if (entry.platform === 'macos' && entry.architecture === 'arm') entry.architecture = 'arm64';
  if (entry.platform === 'windows' && entry.architecture === 'arm') entry.architecture = 'arm64';

  const decisivePlatform = entry.packageInfo?.decisivePlatform ?? null;
  if (entry.platformSource === 'token'
    || entry.platformSource === 'extension'
    || entry.platformSource === 'content-type') {
    if (decisivePlatform && entry.platform === decisivePlatform && entry.architecture
      && !entry.ambiguousArchitecture) {
      entry.confidence = 'high';
    } else {
      entry.confidence = 'medium';
    }
  }

  const platformLabel = entry.platform === 'macos'
    ? 'macOS'
    : entry.platform[0].toUpperCase() + entry.platform.slice(1);
  entry.detail = `${platformLabel}; ${entry.packageInfo?.packageType ?? 'unknown package'}; ${entry.architecture ?? 'architecture not declared'}`;
}

function classifyLink(
  link: AssetLinkInput,
  devicePlatform: InstallablePlatform | null,
  name: string,
  lower: string,
  scan: ScannedName,
): Classified {
  const extension = fileExtensionFromLower(lower);
  const packageInfo = detectPackageInfo(lower, extension);
  const exclusion = nonInstallableReason(lower, extension, link.contentType, link.isSourceCode === true);

  const base: Classified = {
    index: link.index,
    input: link,
    name,
    lower,
    packageInfo,
    scan,
    platform: null,
    platformSource: 'token',
    archSource: 'none',
    ambiguousArchitecture: scan.ambiguousArchitecture,
    hasForeignArchitecture: scan.hasForeignArchitecture,
    confidence: 'low',
    detail: '',
  };
  if (extension === 'ipa') {
    return { ...base, incompatibleDetail: 'targets iOS, an unsupported operating system' };
  }
  if (exclusion) return { ...base, nonInstallable: exclusion, detail: exclusion };

  if (!packageInfo) {
    if (extension) return { ...base, nonInstallable: 'unsupported-format', detail: `unsupported .${extension}` };
    if (scan.declaredPlatforms.size === 0 && scan.declaredArchitectures.size === 0
      && !scan.hasForeignArchitecture && !platformFromContentType(link.contentType, extension)) {
      return base;
    }
    base.packageInfo = RAW_BINARY_PACKAGE_INFO;
  }

  const decisivePlatform = base.packageInfo?.decisivePlatform ?? null;
  let declared: ReadonlySet<InstallablePlatform> = scan.declaredPlatforms;
  // Android shares the Linux kernel, so `*-linux-android` triples are Android.
  // Otherwise keep both tokens: an Android-named product can still ship a
  // Linux build, and dropping Linux would hide it from Linux users.
  if (scan.androidTriple && declared.has('android') && declared.has('linux')) {
    const next = new Set(declared);
    next.delete('linux');
    declared = next;
  }

  if (declared.size === 0 && scan.hasForeignOs) {
    return { ...base, incompatibleDetail: 'targets an unsupported operating system' };
  }
  if (declared.size === 1) {
    const tokenPlatform = declared.values().next().value!;
    // Alpine Linux also ships .apk packages, so an explicit Linux token wins.
    const alpineApk = decisivePlatform === 'android' && tokenPlatform === 'linux'
      && base.packageInfo?.packageType === 'apk';
    if (decisivePlatform && decisivePlatform !== tokenPlatform && !alpineApk) {
      return {
        ...base,
        incompatibleDetail: `package extension targets ${decisivePlatform} but filename declares ${tokenPlatform}`,
      };
    }
    base.platform = tokenPlatform;
    base.platformSource = 'token';
  } else if (declared.size > 1) {
    // The package format is stronger evidence than a stray product-name token
    // (`android-studio-…-linux.deb` is a Linux package).
    base.platform = decisivePlatform && declared.has(decisivePlatform) ? decisivePlatform : null;
    if (base.platform) base.platformSource = 'extension';
  } else if (decisivePlatform) {
    // An unlabelled .apk is ambiguous on Linux (Alpine packages use .apk too),
    // so keep it as an unverified candidate instead of hiding it there.
    const ambiguousAlpineApk = decisivePlatform === 'android'
      && base.packageInfo?.packageType === 'apk' && devicePlatform === 'linux';
    base.platform = ambiguousAlpineApk ? null : decisivePlatform;
    base.ambiguousPlatform = ambiguousAlpineApk;
    if (!ambiguousAlpineApk) base.platformSource = 'extension';
  } else {
    const fromMime = platformFromContentType(link.contentType, extension);
    if (fromMime) {
      base.platform = fromMime;
      base.platformSource = 'content-type';
    } else if (scan.hasForeignOs) {
      return { ...base, incompatibleDetail: 'targets an unsupported operating system' };
    }
  }
  if (!base.platform && scan.hasForeignArchitecture) {
    return { ...base, incompatibleDetail: 'targets an unsupported architecture' };
  }

  if (!base.platform) {
    base.detail = declared.size > 1
      ? `filename declares multiple platforms (${[...declared].join(', ')})`
      : `Unknown platform; ${base.packageInfo?.packageType ?? 'unknown package'}; architecture not declared`;
  }
  return base;
}

function architectureCompatibility(
  platform: InstallablePlatform,
  architecture: InstallableArchitecture | undefined,
  devicePlatform: InstallablePlatform | null,
  deviceArchitecture: DeviceTarget['architecture'],
  hasForeignArchitecture: boolean,
  filterUnknownArchitecture: boolean,
): { compatible: boolean; emulated: boolean } {
  if (devicePlatform && platform !== devicePlatform) return { compatible: false, emulated: false };
  if (hasForeignArchitecture) return { compatible: false, emulated: false };
  if (!architecture || architecture === 'universal') return { compatible: true, emulated: false };
  if (!devicePlatform && !deviceArchitecture) return { compatible: true, emulated: false };

  if (!deviceArchitecture) {
    if (!filterUnknownArchitecture) return { compatible: true, emulated: false };
    if (platform === 'macos' || platform === 'windows') {
      return { compatible: architecture !== 'arm', emulated: false };
    }
    if (platform === 'linux') {
      // Accepted: unknown Linux architecture hides arm32 and foreign binaries;
      // desktop browsers almost always expose architecture, and retaining them
      // would flood common x64 devices with unrelated builds.
      return { compatible: architecture === 'x64' || architecture === 'arm64', emulated: false };
    }
    return { compatible: true, emulated: false };
  }

  if (architecture === deviceArchitecture) return { compatible: true, emulated: false };
  if (platform === 'macos' && deviceArchitecture === 'arm64' && architecture === 'x64') {
    return { compatible: true, emulated: true };
  }
  if (platform === 'windows' && deviceArchitecture === 'arm64'
    && (architecture === 'x64' || architecture === 'x86')) {
    return { compatible: true, emulated: true };
  }
  if (platform === 'windows' && deviceArchitecture === 'x64' && architecture === 'x86') {
    return { compatible: true, emulated: true };
  }
  if (platform === 'android' && deviceArchitecture === 'arm64' && architecture === 'arm') {
    return { compatible: true, emulated: true };
  }
  if (platform === 'android' && deviceArchitecture === 'x64' && architecture === 'x86') {
    return { compatible: true, emulated: true };
  }
  return { compatible: false, emulated: false };
}

function repoPlatforms(hints: RepositoryHints | undefined): Array<{ platform: InstallablePlatform; source: 'repo-history' | 'repo-metadata' }> {
  if (!hints) return [];
  const weights = new Map<InstallablePlatform, { weight: number; source: 'repo-history' | 'repo-metadata' }>();
  const add = (platform: string, weight: number, source: 'repo-history' | 'repo-metadata') => {
    if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(platform)) return;
    const typed = platform as InstallablePlatform;
    const current = weights.get(typed);
    if (!current || current.weight < weight) weights.set(typed, { weight, source });
    else current.weight += weight;
  };
  if (hints.otherReleases?.length) {
    for (const signal of inferPlatformsFromReleases(hints.otherReleases)) add(signal.platform, signal.weight, 'repo-history');
  }
  if (hints.repository) {
    for (const signal of inferPlatformsFromRepositoryMetadata(hints.repository)) add(signal.platform, signal.weight, 'repo-metadata');
  }
  return [...weights.entries()]
    .filter(([, value]) => value.weight >= PLATFORM_DISPLAY_THRESHOLD)
    .map(([platform, value]) => ({ platform, source: value.source }));
}

function packageRank(platform: InstallablePlatform, packageType: string, lower: string): number {
  if (platform === 'macos') {
    return MACOS_PACKAGE_RANK.get(packageType) ?? MACOS_PACKAGE_RANK.size;
  }
  if (platform === 'windows') {
    if (packageType === 'exe') {
      if (lower.includes('usersetup')) return 0;
      if (lower.includes('setup') || lower.includes('installer')) return 1;
      return 2;
    }
    return WINDOWS_PACKAGE_RANK.get(packageType) ?? (WINDOWS_PACKAGE_RANK.size + 3);
  }
  if (platform === 'linux') {
    return LINUX_PACKAGE_RANK.get(packageType) ?? LINUX_PACKAGE_RANK.size;
  }
  return ANDROID_PACKAGE_RANK.get(packageType) ?? ANDROID_PACKAGE_RANK.size;
}

function architectureRank(
  architecture: InstallableArchitecture | undefined,
  deviceArchitecture: DeviceTarget['architecture'],
  platform: InstallablePlatform,
): number {
  if (architecture === 'universal') return 1;
  if (!architecture) return 2;
  if (deviceArchitecture) return architecture === deviceArchitecture ? 0 : 1;
  if (platform === 'macos') return architecture === 'arm64' ? 0 : architecture === 'x64' ? 1 : 2;
  if (platform === 'android') {
    return architecture === 'arm64' ? 0 : architecture === 'arm' ? 1 : architecture === 'x64' ? 2 : 3;
  }
  return architecture === 'x64' ? 0 : 1;
}

function confidenceRank(confidence: 'high' | 'medium' | 'low'): number {
  return confidence === 'high' ? 0 : confidence === 'medium' ? 1 : 2;
}

function isArchitectureToken(token: string): boolean {
  return ARCHITECTURE_TOKENS.has(token)
    || /^i[3-6]86$/.test(token)
    || ARM32_PATTERN.test(token);
}

/** Product identity with architecture markers removed, so only same-product siblings vote. */
function productStem(scan: ScannedName): string {
  return scan.tokens.filter((token) => !isArchitectureToken(token)).join('');
}

function platformNameRank(normalizedName: string): number {
  return PLATFORM_NAME_PATTERN.test(normalizedName) ? 0 : 1;
}

export function evaluateCurrentSystem(
  links: AssetLinkInput[],
  device: DeviceTarget,
  hints?: RepositoryHints,
  options: EvaluationOptions = {},
): CurrentSystemEvaluation {
  const filterUnknownArchitecture = options.filterUnknownArchitecture !== false;
  let releaseHasWin64 = false;
  let isSorted = true;
  const preparedLinks = links.map((link, position) => {
    if (position > 0 && links[position - 1].index > link.index) isSorted = false;
    const name = displayName(link);
    const lower = name.toLowerCase();
    const scan = scanName(name, lower);
    if (scan.hasWin64) releaseHasWin64 = true;
    return { link, name, lower, scan };
  });
  if (!isSorted) {
    preparedLinks.sort((left, right) => left.link.index - right.link.index);
  }
  const classified = preparedLinks.map(({ link, name, lower, scan }) =>
    classifyLink(link, device.platform, name, lower, scan));

  // .jar/.vsix/.xpi/.crx are normally library packages. If the release has no
  // other installable product, retain them as unconfirmed candidates.
  const hasNonLibraryInstallable = classified.some((entry) => !entry.nonInstallable);
  if (!hasNonLibraryInstallable) {
    for (const entry of classified) {
      if (entry.nonInstallable === 'library-package'
        && /\.(?:jar|vsix|xpi|crx)$/.test(entry.lower)
        && !/sources?/.test(entry.lower)) {
        entry.nonInstallable = undefined;
        entry.detail = 'library package treated as an unconfirmed runnable artifact';
      }
    }
  }

  const knownPlatforms = new Set<InstallablePlatform>();
  for (const entry of classified) {
    if (!entry.nonInstallable && !entry.incompatibleDetail && entry.platform) knownPlatforms.add(entry.platform);
  }

  for (const entry of classified) {
    if (entry.nonInstallable || entry.incompatibleDetail || entry.ambiguousPlatform) continue;
    if (!entry.platform) {
      if (knownPlatforms.size === 1) {
        entry.platform = knownPlatforms.values().next().value!;
        entry.platformSource = 'sibling';
        entry.confidence = 'medium';
      } else if (knownPlatforms.size >= 2) {
        const matchesDevice = !!device.platform && knownPlatforms.has(device.platform);
        if (!matchesDevice) entry.incompatibleDetail = 'release targets other platforms';
        else entry.suppressed = true;
      }
    }
  }

  const repo = knownPlatforms.size === 0 ? repoPlatforms(hints) : [];
  if (repo.length > 0) {
    const repoSet = new Set(repo.map((entry) => entry.platform));
    for (const entry of classified) {
      if (entry.nonInstallable || entry.incompatibleDetail || entry.platform
        || entry.ambiguousPlatform) continue;
      if (device.platform && repoSet.size === 1 && repoSet.has(device.platform)) {
        entry.platform = device.platform;
        entry.platformSource = repo[0].source;
        entry.confidence = 'low';
      } else if (device.platform && !repoSet.has(device.platform)) {
        entry.incompatibleDetail = 'repository targets other platforms';
      }
    }
  }

  let hasUnlabelledArchCandidate = false;
  for (const entry of classified) {
    applyPlatformArchitecture(entry, releaseHasWin64);
    if (!entry.nonInstallable && !entry.incompatibleDetail && entry.platform
      && !entry.architecture && entry.packageInfo) {
      hasUnlabelledArchCandidate = true;
    }
  }

  // Infer the unlabelled sibling's architecture within the same package family.
  if (hasUnlabelledArchCandidate) {
    const siblingArchIndex = new Map<string, Set<InstallableArchitecture>>();
    for (const sibling of classified) {
      if (sibling.nonInstallable || !sibling.platform || !sibling.packageInfo
        || sibling.archSource !== 'declared' || !sibling.architecture) continue;
      const key = `${sibling.platform}\0${sibling.packageInfo.packageType}\0${productStem(sibling.scan)}`;
      let archs = siblingArchIndex.get(key);
      if (!archs) {
        archs = new Set<InstallableArchitecture>();
        siblingArchIndex.set(key, archs);
      }
      archs.add(sibling.architecture);
    }

    for (const entry of classified) {
      if (entry.nonInstallable || entry.incompatibleDetail || !entry.platform
        || entry.architecture || !entry.packageInfo) continue;
      const key = `${entry.platform}\0${entry.packageInfo.packageType}\0${productStem(entry.scan)}`;
      const siblingArchitectures = siblingArchIndex.get(key);
      if (!siblingArchitectures) continue;
      let inferred: InstallableArchitecture | undefined;
      if (entry.platform === 'windows') {
        if (siblingArchitectures.has('x64')) inferred = 'x86';
        else if (siblingArchitectures.size === 1 && siblingArchitectures.has('arm64')) inferred = 'x64';
      } else if ((entry.platform === 'linux' || entry.platform === 'macos')
        && siblingArchitectures.has('arm64') && !siblingArchitectures.has('x64')) {
        inferred = 'x64';
      }
      if (inferred) {
        entry.architecture = inferred;
        entry.archSource = 'sibling-implied';
        entry.confidence = 'medium';
      }
    }
  }

  for (const entry of classified) {
    if (entry.nonInstallable || entry.incompatibleDetail || !entry.platform) continue;
    const compatibility = architectureCompatibility(
      entry.platform,
      entry.architecture,
      device.platform,
      device.architecture,
      entry.hasForeignArchitecture,
      filterUnknownArchitecture,
    );
    if (!compatibility.compatible) {
      if (device.platform && entry.platform !== device.platform) {
        entry.incompatibleDetail = `targets ${entry.platform}, this device is ${device.platform}`;
      } else if (entry.hasForeignArchitecture) {
        entry.incompatibleDetail = `targets ${entry.architecture ?? 'an unsupported architecture'}`;
      } else {
        entry.incompatibleDetail = `targets ${entry.architecture ?? 'an unsupported architecture'}, this device is ${device.architecture ?? 'unknown'}`;
      }
      entry.emulated = false;
    } else {
      entry.emulated = compatibility.emulated;
      if (entry.platformSource === 'extension' && entry.archSource === 'declared'
        && !entry.ambiguousArchitecture) entry.confidence = 'high';
      else if (entry.platformSource === 'sibling' || entry.archSource === 'sibling-implied') {
        entry.confidence = entry.confidence === 'low' ? 'low' : 'medium';
      }
    }
  }

  // Prefer native builds when the same platform offers one. Emulated builds
  // remain available through "Show all", but are not part of the default list.
  const nativePlatforms = new Set<InstallablePlatform>();
  for (const entry of classified) {
    if (entry.platform && entry.platform !== 'android'
      && !entry.nonInstallable && !entry.incompatibleDetail && !entry.emulated) {
      nativePlatforms.add(entry.platform);
    }
  }
  if (nativePlatforms.size > 0) {
    for (const entry of classified) {
      if (entry.platform && !entry.nonInstallable && !entry.incompatibleDetail
        && entry.emulated && nativePlatforms.has(entry.platform)) {
        entry.suppressed = true;
      }
    }
  }

  const compatible: Classified[] = [];
  const unknowns: Classified[] = [];
  for (const entry of classified) {
    if (entry.nonInstallable || entry.incompatibleDetail || entry.suppressed) continue;
    if (entry.platform) compatible.push(entry);
    else unknowns.push(entry);
  }

  let orderedCompatible = compatible;
  if (compatible.length > 1) {
    const rankedCompatible = compatible.map((entry) => ({
      entry,
      emulated: entry.emulated ? 1 : 0,
      variantScore: entry.scan.variantScore,
      packageRank: packageRank(entry.platform!, entry.packageInfo?.packageType ?? '', entry.lower),
      architectureRank: architectureRank(entry.architecture, device.architecture, entry.platform!),
      variantTie: entry.scan.variantTie,
      confidenceRank: confidenceRank(entry.confidence),
      downloadCount: entry.input.downloadCount ?? 0,
      platformNameRank: platformNameRank(entry.scan.normalized),
    }));
    rankedCompatible.sort((left, right) =>
      left.emulated - right.emulated
      || left.variantScore - right.variantScore
      || left.packageRank - right.packageRank
      || left.architectureRank - right.architectureRank
      || left.variantTie - right.variantTie
      || left.confidenceRank - right.confidenceRank
      || right.downloadCount - left.downloadCount
      || left.platformNameRank - right.platformNameRank
      || left.entry.index - right.entry.index,
    );
    orderedCompatible = rankedCompatible.map((item) => item.entry);
  }

  const orderedIndexes = [...orderedCompatible, ...unknowns].map((entry) => entry.index);
  const matchedLinkIndexes = new Set(orderedIndexes);
  const badges = new Map<number, 'recommended' | 'emulated' | 'unverified'>();
  const first = orderedCompatible[0];
  if (first && first.confidence === 'high' && !first.emulated
    && (first.archSource !== 'none' || first.architecture === 'universal')) {
    badges.set(first.index, 'recommended');
  }
  for (const entry of classified) {
    if (entry.nonInstallable || entry.incompatibleDetail || !entry.emulated) continue;
    badges.set(entry.index, 'emulated');
  }
  for (const entry of unknowns) badges.set(entry.index, 'unverified');

  const verdicts = new Map<number, AssetVerdict>();
  for (const entry of classified) {
    if (entry.nonInstallable) {
      verdicts.set(entry.index, {
        kind: 'non-installable',
        reason: entry.nonInstallable,
        detail: entry.detail,
      });
    } else if (entry.incompatibleDetail) {
      verdicts.set(entry.index, { kind: 'incompatible', detail: entry.incompatibleDetail });
    } else if (entry.platform && !entry.suppressed) {
      verdicts.set(entry.index, {
        kind: 'compatible',
        platform: entry.platform,
        platformSource: entry.platformSource,
        architecture: entry.architecture,
        archSource: entry.archSource,
        emulated: entry.emulated === true,
        packageType: entry.packageInfo?.packageType ?? 'raw-binary',
        variants: entry.scan.variants,
        confidence: entry.confidence,
        detail: entry.detail,
      });
    } else if (entry.suppressed && entry.emulated) {
      verdicts.set(entry.index, {
        kind: 'incompatible',
        detail: 'emulated build hidden because a native build is available',
      });
    } else {
      verdicts.set(entry.index, {
        kind: 'unknown',
        detail: entry.suppressed ? 'suppressed by sibling platform evidence' : entry.detail || 'platform not declared',
      });
    }
  }

  return {
    matchesRelease: matchedLinkIndexes.size > 0,
    matchedLinkIndexes,
    orderedIndexes,
    badges,
    verdicts,
  };
}
