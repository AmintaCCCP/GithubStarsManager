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

export type PlatformSource =
  'extension' | 'token' | 'content-type' | 'sibling' | 'repo-history' | 'repo-metadata';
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

const SUPPORTED_PLATFORMS: readonly InstallablePlatform[] = [
  'windows',
  'macos',
  'linux',
  'android',
];

const FOREIGN_ARCH_PATTERN = /^(?:mips|ppc|powerpc|s390x|riscv|loong|sparc)/;
const ARM32_PATTERN = /^arm(?:v[5-8][a-z]?|hf|el|eabi|32v\d*)?$/;
/** Tokens that may follow `…-linux-android` when it really is the end of a triple. */
const ANDROID_TRIPLE_TAIL =
  /^(?:tar|gz|tgz|xz|bz2|zst|zip|7z|appimage|apk|deb|rpm|msi|exe|dmg|pkg)$/;

const KNOWN_VIDEO_AUDIO = new Set([
  'mp4',
  'webm',
  'mov',
  'mkv',
  'avi',
  'mp3',
  'wav',
  'ogg',
  'flac',
]);
const KNOWN_IMAGES = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'icns',
  'bmp',
  'tif',
  'tiff',
  'heic',
  'avif',
]);
const KNOWN_DOCUMENTS = new Set(['pdf', 'md', 'txt', 'rst', 'html', 'htm']);
const KNOWN_CHECKSUM_EXTENSIONS = new Set(['sha1', 'sha256', 'sha512', 'md5', 'sum', 'b2']);
const KNOWN_SIGNATURE_EXTENSIONS = new Set([
  'sig',
  'asc',
  'minisig',
  'p7s',
  'pem',
  'crt',
  'cer',
  'sigstore',
]);
const KNOWN_DEBUG_EXTENSIONS = new Set(['pdb', 'dsym', 'dbg', 'debug']);
const KNOWN_UPDATE_EXTENSIONS = new Set([
  'yml',
  'yaml',
  'json',
  'jsonl',
  'xml',
  'blockmap',
  'zsync',
  'asar',
  'nupkg',
  'delta',
]);
const KNOWN_LIBRARY_EXTENSIONS = new Set([
  'whl',
  'gem',
  'crate',
  'nupkg',
  'jar',
  'vsix',
  'xpi',
  'crx',
  'aab',
]);
const KNOWN_DOCUMENT_MIME_TYPES = new Set(['application/pdf', 'text/markdown', 'text/html']);
const GENERIC_MIME_TYPES = new Set([
  'application/zip',
  'application/x-zip-compressed',
  'application/octet-stream',
  'application/gzip',
]);
const ANDROID_UNIVERSAL_PACKAGES = new Set(['apk', 'xapk', 'apks']);
const ARCHITECTURE_TOKENS = new Set([
  'x86x64',
  'x64',
  'amd64',
  'x86',
  'arm64',
  'arm64e',
  'arm64v8',
  'aarch64',
  'ia32',
  '386',
  '32bit',
  '64bit',
  'universal',
  'universal2',
  'multiarch',
  'fat',
  'allarch',
  'arm32v7',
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
const CHECKSUM_NAME_PATTERN =
  /(?:^|[^a-z0-9])(?:checksums?|sha\d*sums?|sha2-\d+sums|md5sums?)(?=$|[^a-z0-9])/;
const ARCHIVE_SIGNATURE_PATTERN = /\.(?:sig|asc|minisig|p7s)\.(?:zip|7z|tar\.gz|tgz)$/;
const ARCHIVE_DEBUG_PATTERN = /\.(?:pdb|dsym|dbg|debug)\.(?:zip|7z|tar\.gz|tgz)$/;
const ARCHIVE_UPDATE_PATTERN = /\.(?:blockmap|zsync|asar)\.(?:zip|7z|tar\.gz|tgz)$/;
const LATEST_YAML_PATTERN = /(?:^|[/\\])latest(?:-[a-z0-9]+)?\.ya?ml$/;
const SOURCE_NAME_PATTERN = /(?:^|[^a-z0-9])(?:source|src|sources)(?:[^a-z0-9]|$)/;
const ARCHIVE_WRAPPER_EXTENSIONS = new Set(['zip', '7z', 'tar.gz', 'tgz']);
const SOURCE_ARCHIVE_EXTENSIONS = new Set(['tar.gz', 'tgz', 'tar.xz', 'tar.bz2', 'zip']);
const NORMALIZE_PATTERN =
  /x86[-_]64|arm[-_]64|aarch[-_]64|arm[-_]32|apple[-_]?silicon|64[-_]?bit|32[-_]?bit/g;
const DISTRO_TOKEN_PATTERN = /^(?:fc\d+|el\d+)$/;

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

const PLATFORM_WINDOWS = 1 << 0;
const PLATFORM_MACOS = 1 << 1;
const PLATFORM_LINUX = 1 << 2;
const PLATFORM_ANDROID = 1 << 3;

const ARCH_X64 = 1 << 0;
const ARCH_ARM64 = 1 << 1;
const ARCH_X86 = 1 << 2;
const ARCH_ARM = 1 << 3;
const ARCH_UNIVERSAL = 1 << 4;

const BIT_COUNT_32 = new Uint8Array([
  0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4, 1, 2, 2, 3, 2, 3, 3, 4, 2, 3, 3, 4, 3, 4, 4, 5,
]);

const EMPTY_VARIANTS: readonly string[] = Object.freeze([]);

// Single-table token bitflags (bits 0..3 = platforms, bits 4..8 = architectures,
// bits 9..18 = variants, bits 19..30 = misc/special flags).
const TM_ARCH_SHIFT = 4;
const TM_ARCH_X64 = ARCH_X64 << TM_ARCH_SHIFT;
const TM_ARCH_ARM64 = ARCH_ARM64 << TM_ARCH_SHIFT;
const TM_ARCH_X86 = ARCH_X86 << TM_ARCH_SHIFT;
const TM_ARCH_ARM = ARCH_ARM << TM_ARCH_SHIFT;
const TM_ARCH_UNIVERSAL = ARCH_UNIVERSAL << TM_ARCH_SHIFT;

const TM_VAR_SERVER = 1 << 9;
const TM_VAR_CLI = 1 << 10;
const TM_VAR_PACKED = 1 << 11;
const TM_VAR_UNSIGNED = 1 << 12;
const TM_VAR_REDUCED = 1 << 13;
const TM_VAR_NO_UPDATE = 1 << 14;
const TM_VAR_DEBUG = 1 << 15;
const TM_VAR_STORE = 1 << 16;
const TM_VAR_MUSL = 1 << 17;
const TM_VAR_GNU_WIN = 1 << 18;
const TM_VAR_ALL_MASK = 0x3ff << 9;

const TM_FOREIGN_OS = 1 << 19;
const TM_WASM = 1 << 20;
const TM_JS = 1 << 21;
const TM_GNU = 1 << 22;
const TM_UNKNOWN = 1 << 23;
const TM_LINUX_TOK = 1 << 24;
const TM_WIN32 = 1 << 25;
const TM_WIN64 = 1 << 26;
const TM_64BIT = 1 << 27;
const TM_INTEL = 1 << 28;
const TM_M_CHIP = 1 << 29;
const TM_SPECIAL = 1 << 30;

const TOKEN_META: ReadonlyMap<string, number> = (() => {
  const map = new Map<string, number>();
  const add = (tokens: readonly string[], flag: number) => {
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      map.set(tok, (map.get(tok) ?? 0) | flag);
    }
  };
  add(
    ['macos', 'mac', 'osx', 'darwin', 'apple', 'macosx', 'osx64', 'darwin' + '64', 'applesilicon'],
    PLATFORM_MACOS,
  );
  add(['windows', 'win', 'win32', 'win64', 'mingw', 'msvc'], PLATFORM_WINDOWS);
  add(
    [
      'linux',
      'linux64',
      'linux32',
      'musllinux',
      'manylinux',
      'anylinux',
      'ubuntu',
      'debian',
      'fedora',
      'alpine',
      'musl',
      'el7',
      'el8',
      'el9',
      'appimage',
    ],
    PLATFORM_LINUX,
  );
  add(['android'], PLATFORM_ANDROID);

  add(
    [
      'freebsd',
      'openbsd',
      'netbsd',
      'dragonfly',
      'dragonflybsd',
      'solaris',
      'illumos',
      'sunos',
      'aix',
      'plan9',
      'haiku',
      'wasm',
      'wasi',
      'ios',
      'ipados',
      'iphone',
      'tvos',
      'watchos',
      'visionos',
    ],
    TM_FOREIGN_OS,
  );

  add(['win64', 'linux64', 'osx64', 'darwin' + '64', 'x86x64', 'amd64', 'x64'], TM_ARCH_X64);
  add(['arm64', 'aarch64', 'arm64e', 'arm64v8', 'applesilicon'], TM_ARCH_ARM64);
  add(['x86', 'i386', 'i486', 'i586', 'i686', 'ia32', '32bit'], TM_ARCH_X86);
  add(['arm', 'arm32v7', 'gnueabihf', 'musleabi', 'musleabihf'], TM_ARCH_ARM);
  add(['universal', 'universal2', 'multiarch', 'fat', 'allarch'], TM_ARCH_UNIVERSAL);

  add(['reh', 'server', 'headless', 'daemon', 'agent'], TM_VAR_SERVER);
  add(['minimal', 'minimalist', 'lite', 'slim'], TM_VAR_REDUCED);
  add(['cli'], TM_VAR_CLI);
  add(['upx'], TM_VAR_PACKED);
  add(['unsigned'], TM_VAR_UNSIGNED);
  add(['noupdate'], TM_VAR_NO_UPDATE);
  add(['debug', 'dbg'], TM_VAR_DEBUG);
  add(['play', 'fdroid'], TM_VAR_STORE);
  add(['musl', 'musllinux', 'alpine', 'musleabi', 'musleabihf'], TM_VAR_MUSL);
  add(['gnu', 'mingw'], TM_VAR_GNU_WIN);

  add(['wasm'], TM_WASM);
  add(['js'], TM_JS);
  add(['gnu'], TM_GNU);
  add(['unknown'], TM_UNKNOWN);
  add(['linux'], TM_LINUX_TOK);
  add(['win32'], TM_WIN32);
  add(['win64'], TM_WIN64);
  add(['64bit'], TM_64BIT);
  add(['intel'], TM_INTEL);
  add(['m1', 'm2', 'm3', 'm4'], TM_M_CHIP);

  add(
    [
      'updates',
      'disabled',
      'google',
      'dsym',
      'symbol',
      'symbols',
      'debuginfo',
      'dbgsym',
      'sbom',
      'spdx',
      'cyclonedx',
      'attestation',
      'provenance',
      'intoto',
    ],
    TM_SPECIAL,
  );
  return map;
})();

const PLATFORM_MISMATCH_DETAIL: Record<InstallablePlatform, Record<InstallablePlatform, string>> = {
  windows: {
    windows: '',
    macos: 'targets windows, this device is macos',
    linux: 'targets windows, this device is linux',
    android: 'targets windows, this device is android',
  },
  macos: {
    windows: 'targets macos, this device is windows',
    macos: '',
    linux: 'targets macos, this device is linux',
    android: 'targets macos, this device is android',
  },
  linux: {
    windows: 'targets linux, this device is windows',
    macos: 'targets linux, this device is macos',
    linux: '',
    android: 'targets linux, this device is android',
  },
  android: {
    windows: 'targets android, this device is windows',
    macos: 'targets android, this device is macos',
    linux: 'targets android, this device is linux',
    android: '',
  },
};

function platformToMask(platform: InstallablePlatform): number {
  if (platform === 'windows') return PLATFORM_WINDOWS;
  if (platform === 'macos') return PLATFORM_MACOS;
  if (platform === 'linux') return PLATFORM_LINUX;
  return PLATFORM_ANDROID;
}

function singlePlatformFromMask(mask: number): InstallablePlatform | null {
  if (mask === PLATFORM_WINDOWS) return 'windows';
  if (mask === PLATFORM_MACOS) return 'macos';
  if (mask === PLATFORM_LINUX) return 'linux';
  if (mask === PLATFORM_ANDROID) return 'android';
  return null;
}

function formatPlatformMask(mask: number): string {
  const parts: string[] = [];
  if ((mask & PLATFORM_WINDOWS) !== 0) parts.push('windows');
  if ((mask & PLATFORM_MACOS) !== 0) parts.push('macos');
  if ((mask & PLATFORM_LINUX) !== 0) parts.push('linux');
  if ((mask & PLATFORM_ANDROID) !== 0) parts.push('android');
  return parts.join(', ');
}

function archToMask(arch: InstallableArchitecture): number {
  if (arch === 'x64') return ARCH_X64;
  if (arch === 'arm64') return ARCH_ARM64;
  if (arch === 'x86') return ARCH_X86;
  if (arch === 'arm') return ARCH_ARM;
  return ARCH_UNIVERSAL;
}

function singleArchFromMask(mask: number): InstallableArchitecture | undefined {
  if (mask === ARCH_X64) return 'x64';
  if (mask === ARCH_ARM64) return 'arm64';
  if (mask === ARCH_X86) return 'x86';
  if (mask === ARCH_ARM) return 'arm';
  if (mask === ARCH_UNIVERSAL) return 'universal';
  return undefined;
}

interface ScannedName {
  lower: string;
  extension: string;
  packageInfo: PackageInfo | null;
  filenameNonInstallable: NonInstallableReason | null;
  normalized: string;
  declaredPlatformsMask: number;
  hasForeignOs: boolean;
  declaredArchitecturesMask: number;
  hasForeignArchitecture: boolean;
  hasWin32: boolean;
  hasWin64: boolean;
  has64Bit: boolean;
  hasIntel: boolean;
  hasMChip: boolean;
  hasPlatformName: boolean;
  androidTriple: boolean;
  ambiguousArchitecture: boolean;
  variants: readonly string[];
  variantScore: number;
  variantTie: number;
}

const SCAN_NAME_CACHE_GENERATION_LIMIT = 3500;
let scanNameCacheCurrent = new Map<string, ScannedName>();
let scanNameCachePrevious = new Map<string, ScannedName>();

function getCachedScanName(name: string): ScannedName | undefined {
  const hit = scanNameCacheCurrent.get(name);
  if (hit !== undefined) return hit;
  if (scanNameCachePrevious.size === 0) return undefined;
  const prevHit = scanNameCachePrevious.get(name);
  if (prevHit !== undefined) {
    setCachedScanName(name, prevHit);
    return prevHit;
  }
  return undefined;
}

function setCachedScanName(name: string, value: ScannedName): void {
  if (scanNameCacheCurrent.size >= SCAN_NAME_CACHE_GENERATION_LIMIT) {
    scanNameCachePrevious = scanNameCacheCurrent;
    scanNameCacheCurrent = new Map<string, ScannedName>();
  }
  scanNameCacheCurrent.set(name, value);
}

function fileExtensionFromLower(lower: string): string {
  const index = lower.lastIndexOf('.');
  if (index < 0) return '';
  const tail = lower.slice(index + 1);
  if (tail === 'gz') {
    if (lower.endsWith('.tar.gz')) return 'tar.gz';
  } else if (tail === 'zip') {
    if (lower.endsWith('.app.zip')) return 'app.zip';
  } else if (tail === 'xz') {
    if (lower.endsWith('.tar.xz')) return 'tar.xz';
  } else if (tail === 'bz2') {
    if (lower.endsWith('.tar.bz2')) return 'tar.bz2';
  } else if (tail === 'zst') {
    if (lower.endsWith('.tar.zst')) return 'tar.zst';
  }
  return tail;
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

function filenameNonInstallableReason(
  lower: string,
  extension: string,
  maybeChecksum: boolean,
  hasDebugNameToken: boolean,
  hasSbomNameToken: boolean,
): NonInstallableReason | null {
  if (KNOWN_IMAGES.has(extension) || KNOWN_VIDEO_AUDIO.has(extension)) {
    return 'media';
  }
  if (KNOWN_DOCUMENTS.has(extension)) {
    return 'document';
  }
  if (
    KNOWN_CHECKSUM_EXTENSIONS.has(extension) ||
    (maybeChecksum && CHECKSUM_NAME_PATTERN.test(lower)) ||
    (extension === 'txt' && lower.endsWith('.sha256.txt'))
  ) {
    return 'checksum';
  }
  const isArchiveWrapper = ARCHIVE_WRAPPER_EXTENSIONS.has(extension);
  if (
    KNOWN_SIGNATURE_EXTENSIONS.has(extension) ||
    (isArchiveWrapper && ARCHIVE_SIGNATURE_PATTERN.test(lower))
  ) {
    return 'signature';
  }
  if (
    KNOWN_DEBUG_EXTENSIONS.has(extension) ||
    (isArchiveWrapper && ARCHIVE_DEBUG_PATTERN.test(lower)) ||
    hasDebugNameToken
  ) {
    return 'debug-symbols';
  }
  if (hasSbomNameToken) {
    return 'sbom-attestation';
  }
  if (
    KNOWN_UPDATE_EXTENSIONS.has(extension) ||
    (extension === 'gz' && lower.endsWith('.asar.gz')) ||
    (isArchiveWrapper && ARCHIVE_UPDATE_PATTERN.test(lower)) ||
    lower === 'releases' ||
    lower === '_update_spec' ||
    ((extension === 'yml' || extension === 'yaml') && LATEST_YAML_PATTERN.test(lower)) ||
    (extension === 'xml' && lower.endsWith('.appcast.xml'))
  ) {
    return 'update-metadata';
  }
  if (sourceArchiveReason(lower, extension)) return 'source-archive';
  if (KNOWN_LIBRARY_EXTENSIONS.has(extension) || (extension === 'ts' && lower.endsWith('.d.ts'))) {
    return 'library-package';
  }
  return null;
}

function resolveNonInstallableReason(
  scan: ScannedName,
  contentType: string | undefined,
  isSourceCode: boolean,
): NonInstallableReason | null {
  if (isSourceCode) return 'source-archive';
  const fromName = scan.filenameNonInstallable;
  if (fromName === 'media') return 'media';
  if (contentType) {
    const type = contentType.toLowerCase();
    if (type.startsWith('image/') || type.startsWith('video/') || type.startsWith('audio/')) {
      return 'media';
    }
    if (fromName === 'document' || KNOWN_DOCUMENT_MIME_TYPES.has(type)) {
      return 'document';
    }
  }
  return fromName;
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

function scanName(name: string): ScannedName {
  const cached = getCachedScanName(name);
  if (cached) return cached;
  const lower = name.toLowerCase();
  const extension = fileExtensionFromLower(lower);
  const packageInfo = detectPackageInfo(lower, extension);
  const normalized = normalizeName(lower);
  let flags = 0;
  let hasForeignArchitecture = false;
  let hasUpdatesToken = false;
  let hasDisabledToken = false;
  let hasGoogleToken = false;
  let maybeChecksum = false;
  let hasDebugNameToken = false;
  let hasSbomNameToken = false;
  let androidTriple = false;
  // 0 = idle, 1 = prev token was 'linux', 2 = prev two tokens were 'linux', 'android*'
  let linuxAndroidState = 0;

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

    if (allDigits) {
      if (linuxAndroidState !== 0) linuxAndroidState = 0;
      if (
        i - start === 3 &&
        start > 0 &&
        normalized.charCodeAt(start) === 51 &&
        normalized.charCodeAt(start + 1) === 56 &&
        normalized.charCodeAt(start + 2) === 54
      ) {
        const sep = normalized.charCodeAt(start - 1);
        const singleSep = prevTokenEnd === -1 ? start === 1 : start - prevTokenEnd === 1;
        if (
          singleSep &&
          (sep === 45 || sep === 95) &&
          !(prevTokenEnd !== -1 && prevTokenAllDigits)
        ) {
          flags |= TM_ARCH_X86;
        }
      }
      prevTokenEnd = i;
      prevTokenAllDigits = true;
      continue;
    }

    const token = normalized.slice(start, i);
    const firstChar = token.charCodeAt(0);

    if (linuxAndroidState === 2) {
      if (ANDROID_TRIPLE_TAIL.test(token)) androidTriple = true;
      linuxAndroidState = 0;
    } else if (linuxAndroidState === 1) {
      if (firstChar === 97 && token.startsWith('android')) linuxAndroidState = 2;
      else linuxAndroidState = 0;
    }

    const meta = TOKEN_META.get(token);
    if (meta !== undefined) {
      flags |= meta;
      if ((meta & TM_LINUX_TOK) !== 0) linuxAndroidState = 1;
      if ((meta & TM_SPECIAL) !== 0) {
        if (token === 'updates') hasUpdatesToken = true;
        else if (token === 'disabled') hasDisabledToken = true;
        else if (token === 'google') hasGoogleToken = true;
        else if (
          token === 'dsym' ||
          token === 'symbol' ||
          token === 'symbols' ||
          token === 'debuginfo' ||
          token === 'dbgsym'
        ) {
          hasDebugNameToken = true;
        } else {
          hasSbomNameToken = true;
        }
      }
    } else {
      if (firstChar === 97) {
        if (token.startsWith('android')) flags |= PLATFORM_ANDROID;
        else if (ARM32_PATTERN.test(token)) flags |= TM_ARCH_ARM;
      } else if (firstChar === 102 || firstChar === 101) {
        if (DISTRO_TOKEN_PATTERN.test(token)) flags |= PLATFORM_LINUX;
      } else if (firstChar === 109) {
        if (token.startsWith('musleabi')) flags |= TM_VAR_MUSL;
        else if (token.startsWith('md5sum')) maybeChecksum = true;
        else if (FOREIGN_ARCH_PATTERN.test(token)) hasForeignArchitecture = true;
      } else if (firstChar === 115) {
        if (token.startsWith('sha')) maybeChecksum = true;
        else if (FOREIGN_ARCH_PATTERN.test(token)) hasForeignArchitecture = true;
      } else if (firstChar === 99) {
        if (token.startsWith('checksum')) maybeChecksum = true;
      } else if (firstChar === 112 || firstChar === 114 || firstChar === 108) {
        if (FOREIGN_ARCH_PATTERN.test(token)) hasForeignArchitecture = true;
      }
    }

    prevTokenEnd = i;
    prevTokenAllDigits = false;
  }

  if (linuxAndroidState === 2) androidTriple = true;

  if ((flags & (TM_WASM | TM_JS)) === (TM_WASM | TM_JS)) flags |= TM_FOREIGN_OS;
  if ((flags & TM_GNU) !== 0 && (flags & (TM_UNKNOWN | TM_LINUX_TOK)) !== 0) {
    flags |= PLATFORM_LINUX;
  }
  if (
    (flags & TM_VAR_NO_UPDATE) === 0 &&
    hasUpdatesToken &&
    hasDisabledToken &&
    normalized.includes('updates-disabled')
  ) {
    flags |= TM_VAR_NO_UPDATE;
  }
  if ((flags & TM_VAR_STORE) === 0 && hasGoogleToken && normalized.includes('google-play')) {
    flags |= TM_VAR_STORE;
  }

  const declaredPlatformsMask = flags & 0xf;
  const declaredArchitecturesMask = (flags >>> TM_ARCH_SHIFT) & 0x1f;
  const variantFlags = flags & TM_VAR_ALL_MASK;

  let variants: readonly string[] = EMPTY_VARIANTS;
  let variantScore = 0;
  let variantTie = 0;
  if (variantFlags !== 0) {
    const list: string[] = [];
    if ((variantFlags & TM_VAR_SERVER) !== 0) {
      list.push('server-component');
      variantScore += 1;
    }
    if ((variantFlags & TM_VAR_CLI) !== 0) {
      list.push('cli');
      variantScore += 1;
    }
    if ((variantFlags & TM_VAR_PACKED) !== 0) {
      list.push('packed');
      variantScore += 1;
    }
    // Unsigned remains a variant for explanation, but does not jump ahead of a
    // separate package form solely because of this flag.
    if ((variantFlags & TM_VAR_UNSIGNED) !== 0) {
      list.push('unsigned');
      variantTie += 1;
    }
    if ((variantFlags & TM_VAR_REDUCED) !== 0) {
      list.push('reduced');
      variantScore += 1;
    }
    if ((variantFlags & TM_VAR_NO_UPDATE) !== 0) {
      list.push('no-update');
      variantTie += 1;
    }
    if ((variantFlags & TM_VAR_DEBUG) !== 0) {
      list.push('debug-build');
      variantScore += 2;
    }
    if ((variantFlags & TM_VAR_STORE) !== 0) {
      list.push('store', 'google-play');
      variantScore += 1;
    }
    if ((variantFlags & TM_VAR_MUSL) !== 0) {
      list.push('musl');
      variantScore += 1;
    }
    if ((variantFlags & TM_VAR_GNU_WIN) !== 0) {
      list.push('gnu-windows');
      variantScore += 1;
    }
    variants = list;
  }

  const nonUniversalArchCount = BIT_COUNT_32[declaredArchitecturesMask & ~ARCH_UNIVERSAL];
  const hasPlatformName = declaredPlatformsMask !== 0 && PLATFORM_NAME_PATTERN.test(normalized);
  const filenameNonInstallable = filenameNonInstallableReason(
    lower,
    extension,
    maybeChecksum,
    hasDebugNameToken,
    hasSbomNameToken,
  );

  const result: ScannedName = {
    lower,
    extension,
    packageInfo,
    filenameNonInstallable,
    normalized,
    declaredPlatformsMask,
    hasForeignOs: (flags & TM_FOREIGN_OS) !== 0,
    declaredArchitecturesMask,
    hasForeignArchitecture,
    hasWin32: (flags & TM_WIN32) !== 0,
    hasWin64: (flags & TM_WIN64) !== 0,
    has64Bit: (flags & TM_64BIT) !== 0,
    hasIntel: (flags & TM_INTEL) !== 0,
    hasMChip: (flags & TM_M_CHIP) !== 0,
    hasPlatformName,
    androidTriple,
    ambiguousArchitecture: nonUniversalArchCount > 1,
    variants,
    variantScore,
    variantTie,
  };
  setCachedScanName(name, result);
  return result;
}

function platformFromContentType(
  contentType: string | undefined,
  extension: string,
): InstallablePlatform | null {
  const type = contentType ? contentType.toLowerCase() : '';
  if (!type || GENERIC_MIME_TYPES.has(type)) {
    return null;
  }
  if (/android\.package-archive/.test(type)) return 'android';
  if (/apple-diskimage/.test(type)) return 'macos';
  if (
    /x-msi|x-ms-installer/.test(type) ||
    (/x-msdownload/.test(type) && (!extension || extension === 'exe'))
  )
    return 'windows';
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
  sortPackageRank: number;
  sortArchRank: number;
  sortConfidenceRank: number;
}

function formatCompatibleDetail(
  platform: InstallablePlatform,
  packageType: string | undefined,
  architecture: InstallableArchitecture | undefined,
): string {
  const platformLabel =
    platform === 'macos' ? 'macOS' : platform[0].toUpperCase() + platform.slice(1);
  return `${platformLabel}; ${packageType ?? 'unknown package'}; ${architecture ?? 'architecture not declared'}`;
}

function applyPlatformArchitecture(entry: Classified, releaseHasWin64: boolean): void {
  if (!entry.platform || entry.nonInstallable || entry.incompatibleDetail) return;
  let declaredMask = entry.scan.declaredArchitecturesMask;
  const hasNonUniversal = (declaredMask & ~ARCH_UNIVERSAL) !== 0;
  if (
    (entry.platform === 'windows' || entry.platform === 'linux') &&
    !hasNonUniversal &&
    entry.scan.has64Bit
  ) {
    declaredMask |= ARCH_X64;
  }
  if (entry.platform === 'macos' && entry.scan.hasMChip) {
    declaredMask |= ARCH_ARM64;
  }

  const nonUniversalCount = BIT_COUNT_32[declaredMask & ~ARCH_UNIVERSAL];
  entry.ambiguousArchitecture = nonUniversalCount > 1;
  if (declaredMask !== 0) {
    entry.architecture =
      (declaredMask & ARCH_UNIVERSAL) !== 0
        ? 'universal'
        : BIT_COUNT_32[declaredMask] === 1
          ? singleArchFromMask(declaredMask)
          : 'universal';
    entry.archSource = 'declared';
  } else if (entry.scan.hasWin32 && releaseHasWin64 && entry.platform === 'windows') {
    entry.architecture = 'x86';
    entry.archSource = 'declared';
  } else if (entry.platform === 'macos' && entry.scan.hasIntel) {
    entry.architecture = 'x64';
    entry.archSource = 'declared';
  } else if (
    entry.platform === 'android' &&
    ANDROID_UNIVERSAL_PACKAGES.has(entry.packageInfo?.packageType ?? '')
  ) {
    entry.architecture = 'universal';
    entry.archSource = 'none';
  }

  if (entry.platform === 'macos' && entry.architecture === 'arm') entry.architecture = 'arm64';
  if (entry.platform === 'windows' && entry.architecture === 'arm') entry.architecture = 'arm64';

  const decisivePlatform = entry.packageInfo?.decisivePlatform ?? null;
  if (
    entry.platformSource === 'token' ||
    entry.platformSource === 'extension' ||
    entry.platformSource === 'content-type'
  ) {
    if (
      decisivePlatform &&
      entry.platform === decisivePlatform &&
      entry.architecture &&
      !entry.ambiguousArchitecture
    ) {
      entry.confidence = 'high';
    } else {
      entry.confidence = 'medium';
    }
  }
}

function classifyLink(
  link: AssetLinkInput,
  devicePlatform: InstallablePlatform | null,
  name: string,
  scan: ScannedName,
): Classified {
  const { lower, extension, packageInfo } = scan;
  const exclusion = resolveNonInstallableReason(scan, link.contentType, link.isSourceCode === true);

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
    sortPackageRank: 0,
    sortArchRank: 0,
    sortConfidenceRank: 0,
  };
  if (extension === 'ipa') {
    base.incompatibleDetail = 'targets iOS, an unsupported operating system';
    return base;
  }
  if (exclusion) {
    base.nonInstallable = exclusion;
    base.detail = exclusion;
    return base;
  }

  if (!packageInfo) {
    if (extension) {
      base.nonInstallable = 'unsupported-format';
      base.detail = `unsupported .${extension}`;
      return base;
    }
    if (
      scan.declaredPlatformsMask === 0 &&
      scan.declaredArchitecturesMask === 0 &&
      !scan.hasForeignArchitecture &&
      !platformFromContentType(link.contentType, extension)
    ) {
      return base;
    }
    base.packageInfo = RAW_BINARY_PACKAGE_INFO;
  }

  const decisivePlatform = base.packageInfo?.decisivePlatform ?? null;
  let declaredMask = scan.declaredPlatformsMask;
  // Android shares the Linux kernel, so `*-linux-android` triples are Android.
  // Otherwise keep both tokens: an Android-named product can still ship a
  // Linux build, and dropping Linux would hide it from Linux users.
  if (
    scan.androidTriple &&
    (declaredMask & (PLATFORM_ANDROID | PLATFORM_LINUX)) === (PLATFORM_ANDROID | PLATFORM_LINUX)
  ) {
    declaredMask &= ~PLATFORM_LINUX;
  }
  const declaredCount = BIT_COUNT_32[declaredMask];

  if (declaredCount === 0 && scan.hasForeignOs) {
    base.incompatibleDetail = 'targets an unsupported operating system';
    return base;
  }
  if (declaredCount === 1) {
    const tokenPlatform = singlePlatformFromMask(declaredMask)!;
    // Alpine Linux also ships .apk packages, so an explicit Linux token wins.
    const alpineApk =
      decisivePlatform === 'android' &&
      tokenPlatform === 'linux' &&
      base.packageInfo?.packageType === 'apk';
    if (decisivePlatform && decisivePlatform !== tokenPlatform && !alpineApk) {
      base.incompatibleDetail = `package extension targets ${decisivePlatform} but filename declares ${tokenPlatform}`;
      return base;
    }
    base.platform = tokenPlatform;
    base.platformSource = 'token';
  } else if (declaredCount > 1) {
    // The package format is stronger evidence than a stray product-name token
    // (`android-studio-…-linux.deb` is a Linux package).
    base.platform =
      decisivePlatform && (declaredMask & platformToMask(decisivePlatform)) !== 0
        ? decisivePlatform
        : null;
    if (base.platform) base.platformSource = 'extension';
  } else if (decisivePlatform) {
    // An unlabelled .apk is ambiguous on Linux (Alpine packages use .apk too),
    // so keep it as an unverified candidate instead of hiding it there.
    const ambiguousAlpineApk =
      decisivePlatform === 'android' &&
      base.packageInfo?.packageType === 'apk' &&
      devicePlatform === 'linux';
    base.platform = ambiguousAlpineApk ? null : decisivePlatform;
    base.ambiguousPlatform = ambiguousAlpineApk;
    if (!ambiguousAlpineApk) base.platformSource = 'extension';
  } else {
    const fromMime = platformFromContentType(link.contentType, extension);
    if (fromMime) {
      base.platform = fromMime;
      base.platformSource = 'content-type';
    } else if (scan.hasForeignOs) {
      base.incompatibleDetail = 'targets an unsupported operating system';
      return base;
    }
  }
  if (!base.platform && scan.hasForeignArchitecture) {
    base.incompatibleDetail = 'targets an unsupported architecture';
    return base;
  }

  if (!base.platform) {
    base.detail =
      declaredCount > 1
        ? `filename declares multiple platforms (${formatPlatformMask(declaredMask)})`
        : `Unknown platform; ${base.packageInfo?.packageType ?? 'unknown package'}; architecture not declared`;
  }
  return base;
}

const COMPAT_INCOMPATIBLE = 0;
const COMPAT_NATIVE = 1;
const COMPAT_EMULATED = 2;

function architectureCompatibility(
  platform: InstallablePlatform,
  architecture: InstallableArchitecture | undefined,
  devicePlatform: InstallablePlatform | null,
  deviceArchitecture: DeviceTarget['architecture'],
  hasForeignArchitecture: boolean,
  filterUnknownArchitecture: boolean,
): number {
  if (devicePlatform && platform !== devicePlatform) return COMPAT_INCOMPATIBLE;
  if (hasForeignArchitecture) return COMPAT_INCOMPATIBLE;
  if (!architecture || architecture === 'universal') return COMPAT_NATIVE;
  if (!devicePlatform && !deviceArchitecture) return COMPAT_NATIVE;

  if (!deviceArchitecture) {
    if (!filterUnknownArchitecture) return COMPAT_NATIVE;
    if (platform === 'macos' || platform === 'windows') {
      return architecture !== 'arm' ? COMPAT_NATIVE : COMPAT_INCOMPATIBLE;
    }
    if (platform === 'linux') {
      // Accepted: unknown Linux architecture hides arm32 and foreign binaries;
      // desktop browsers almost always expose architecture, and retaining them
      // would flood common x64 devices with unrelated builds.
      return architecture === 'x64' || architecture === 'arm64'
        ? COMPAT_NATIVE
        : COMPAT_INCOMPATIBLE;
    }
    return COMPAT_NATIVE;
  }

  if (architecture === deviceArchitecture) return COMPAT_NATIVE;
  if (platform === 'macos' && deviceArchitecture === 'arm64' && architecture === 'x64') {
    return COMPAT_EMULATED;
  }
  if (
    platform === 'windows' &&
    deviceArchitecture === 'arm64' &&
    (architecture === 'x64' || architecture === 'x86')
  ) {
    return COMPAT_EMULATED;
  }
  if (platform === 'windows' && deviceArchitecture === 'x64' && architecture === 'x86') {
    return COMPAT_EMULATED;
  }
  if (platform === 'android' && deviceArchitecture === 'arm64' && architecture === 'arm') {
    return COMPAT_EMULATED;
  }
  if (platform === 'android' && deviceArchitecture === 'x64' && architecture === 'x86') {
    return COMPAT_EMULATED;
  }
  return COMPAT_INCOMPATIBLE;
}

function repoPlatforms(
  hints: RepositoryHints | undefined,
): Array<{ platform: InstallablePlatform; source: 'repo-history' | 'repo-metadata' }> {
  if (!hints) return [];
  const weights = new Map<
    InstallablePlatform,
    { weight: number; source: 'repo-history' | 'repo-metadata' }
  >();
  const add = (platform: string, weight: number, source: 'repo-history' | 'repo-metadata') => {
    if (!(SUPPORTED_PLATFORMS as readonly string[]).includes(platform)) return;
    const typed = platform as InstallablePlatform;
    const current = weights.get(typed);
    if (!current || current.weight < weight) weights.set(typed, { weight, source });
    else current.weight += weight;
  };
  if (hints.otherReleases?.length) {
    for (const signal of inferPlatformsFromReleases(hints.otherReleases))
      add(signal.platform, signal.weight, 'repo-history');
  }
  if (hints.repository) {
    for (const signal of inferPlatformsFromRepositoryMetadata(hints.repository))
      add(signal.platform, signal.weight, 'repo-metadata');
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
    return WINDOWS_PACKAGE_RANK.get(packageType) ?? WINDOWS_PACKAGE_RANK.size + 3;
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
    return architecture === 'arm64'
      ? 0
      : architecture === 'arm'
        ? 1
        : architecture === 'x64'
          ? 2
          : 3;
  }
  return architecture === 'x64' ? 0 : 1;
}

function confidenceRank(confidence: 'high' | 'medium' | 'low'): number {
  return confidence === 'high' ? 0 : confidence === 'medium' ? 1 : 2;
}

function isArchitectureToken(token: string): boolean {
  return ARCHITECTURE_TOKENS.has(token) || /^i[3-6]86$/.test(token) || ARM32_PATTERN.test(token);
}

/** Product identity with architecture markers removed, so only same-product siblings vote. */
function productStem(normalized: string): string {
  let result = '';
  const len = normalized.length;
  let i = 0;
  while (i < len) {
    while (i < len && !isAlnumCharCode(normalized.charCodeAt(i))) i++;
    if (i >= len) break;
    const start = i;
    while (i < len && isAlnumCharCode(normalized.charCodeAt(i))) i++;
    const token = normalized.slice(start, i);
    if (!isArchitectureToken(token)) result += token;
  }
  return result;
}

export function evaluateCurrentSystem(
  links: AssetLinkInput[],
  device: DeviceTarget,
  hints?: RepositoryHints,
  options: EvaluationOptions = {},
): CurrentSystemEvaluation {
  const filterUnknownArchitecture = options.filterUnknownArchitecture !== false;
  const linkCount = links.length;
  const classified: Classified[] = new Array(linkCount);
  let releaseHasWin64 = false;
  let isSorted = true;
  let hasNonLibraryInstallable = false;
  let hasUnresolvedPlatform = false;
  let knownPlatformsMask = 0;

  for (let i = 0; i < linkCount; i++) {
    const link = links[i];
    if (i > 0 && links[i - 1].index > link.index) isSorted = false;
    const name = displayName(link);
    const scan = scanName(name);
    if (scan.hasWin64) releaseHasWin64 = true;
    const entry = classifyLink(link, device.platform, name, scan);
    classified[i] = entry;
    if (!entry.nonInstallable) {
      hasNonLibraryInstallable = true;
      if (!entry.incompatibleDetail) {
        if (entry.platform) {
          knownPlatformsMask |= platformToMask(entry.platform);
        } else if (!entry.ambiguousPlatform) {
          hasUnresolvedPlatform = true;
        }
      }
    }
  }
  if (!isSorted) {
    classified.sort((left, right) => left.index - right.index);
  }

  // .jar/.vsix/.xpi/.crx are normally library packages. If the release has no
  // other installable product, retain them as unconfirmed candidates.
  if (!hasNonLibraryInstallable) {
    for (let i = 0; i < linkCount; i++) {
      const entry = classified[i];
      if (
        entry.nonInstallable === 'library-package' &&
        /\.(?:jar|vsix|xpi|crx)$/.test(entry.lower) &&
        !/sources?/.test(entry.lower)
      ) {
        entry.nonInstallable = undefined;
        entry.detail = 'library package treated as an unconfirmed runnable artifact';
        if (!entry.incompatibleDetail && !entry.platform && !entry.ambiguousPlatform) {
          hasUnresolvedPlatform = true;
        }
      }
    }
  }

  if (hasUnresolvedPlatform) {
    const knownPlatformCount = BIT_COUNT_32[knownPlatformsMask];
    if (knownPlatformCount === 1) {
      const singleKnown = singlePlatformFromMask(knownPlatformsMask)!;
      for (let i = 0; i < linkCount; i++) {
        const entry = classified[i];
        if (
          entry.nonInstallable ||
          entry.incompatibleDetail ||
          entry.ambiguousPlatform ||
          entry.platform
        )
          continue;
        entry.platform = singleKnown;
        entry.platformSource = 'sibling';
        entry.confidence = 'medium';
      }
    } else if (knownPlatformCount >= 2) {
      const matchesDevice =
        !!device.platform && (knownPlatformsMask & platformToMask(device.platform)) !== 0;
      for (let i = 0; i < linkCount; i++) {
        const entry = classified[i];
        if (
          entry.nonInstallable ||
          entry.incompatibleDetail ||
          entry.ambiguousPlatform ||
          entry.platform
        )
          continue;
        if (!matchesDevice) entry.incompatibleDetail = 'release targets other platforms';
        else entry.suppressed = true;
      }
    } else {
      const repo = repoPlatforms(hints);
      if (repo.length > 0 && device.platform) {
        let repoMask = 0;
        for (let i = 0; i < repo.length; i++) {
          repoMask |= platformToMask(repo[i].platform);
        }
        const deviceMask = platformToMask(device.platform);
        const repoCount = BIT_COUNT_32[repoMask];
        const repoHasDevice = (repoMask & deviceMask) !== 0;
        for (let i = 0; i < linkCount; i++) {
          const entry = classified[i];
          if (
            entry.nonInstallable ||
            entry.incompatibleDetail ||
            entry.platform ||
            entry.ambiguousPlatform
          )
            continue;
          if (repoCount === 1 && repoHasDevice) {
            entry.platform = device.platform;
            entry.platformSource = repo[0].source;
            entry.confidence = 'low';
          } else if (!repoHasDevice) {
            entry.incompatibleDetail = 'repository targets other platforms';
          }
        }
      }
    }
  }

  let hasUnlabelledArchCandidate = false;
  for (let i = 0; i < linkCount; i++) {
    const entry = classified[i];
    if (entry.nonInstallable || entry.incompatibleDetail || !entry.platform) continue;
    if (device.platform && entry.platform !== device.platform) {
      entry.incompatibleDetail = PLATFORM_MISMATCH_DETAIL[entry.platform][device.platform];
      entry.emulated = false;
      continue;
    }
    applyPlatformArchitecture(entry, releaseHasWin64);
    if (!entry.architecture && entry.packageInfo) {
      hasUnlabelledArchCandidate = true;
    }
  }

  // Infer the unlabelled sibling's architecture within the same package family.
  if (hasUnlabelledArchCandidate) {
    const siblingArchIndex = new Map<string, number>();
    for (let i = 0; i < linkCount; i++) {
      const sibling = classified[i];
      if (
        sibling.nonInstallable ||
        sibling.incompatibleDetail ||
        !sibling.platform ||
        !sibling.packageInfo ||
        sibling.archSource !== 'declared' ||
        !sibling.architecture
      )
        continue;
      const key = `${sibling.platform}\0${sibling.packageInfo.packageType}\0${productStem(sibling.scan.normalized)}`;
      siblingArchIndex.set(
        key,
        (siblingArchIndex.get(key) ?? 0) | archToMask(sibling.architecture),
      );
    }

    for (let i = 0; i < linkCount; i++) {
      const entry = classified[i];
      if (
        entry.nonInstallable ||
        entry.incompatibleDetail ||
        !entry.platform ||
        entry.architecture ||
        !entry.packageInfo
      )
        continue;
      const key = `${entry.platform}\0${entry.packageInfo.packageType}\0${productStem(entry.scan.normalized)}`;
      const siblingArchMask = siblingArchIndex.get(key);
      if (!siblingArchMask) continue;
      let inferred: InstallableArchitecture | undefined;
      if (entry.platform === 'windows') {
        if ((siblingArchMask & ARCH_X64) !== 0) inferred = 'x86';
        else if (siblingArchMask === ARCH_ARM64) inferred = 'x64';
      } else if (
        (entry.platform === 'linux' || entry.platform === 'macos') &&
        (siblingArchMask & ARCH_ARM64) !== 0 &&
        (siblingArchMask & ARCH_X64) === 0
      ) {
        inferred = 'x64';
      }
      if (inferred) {
        entry.architecture = inferred;
        entry.archSource = 'sibling-implied';
        entry.confidence = 'medium';
      }
    }
  }

  let nativePlatformsMask = 0;
  for (let i = 0; i < linkCount; i++) {
    const entry = classified[i];
    if (entry.nonInstallable || entry.incompatibleDetail || !entry.platform) continue;
    const compat = architectureCompatibility(
      entry.platform,
      entry.architecture,
      device.platform,
      device.architecture,
      entry.hasForeignArchitecture,
      filterUnknownArchitecture,
    );
    if (compat === COMPAT_INCOMPATIBLE) {
      if (device.platform && entry.platform !== device.platform) {
        entry.incompatibleDetail = `targets ${entry.platform}, this device is ${device.platform}`;
      } else if (entry.hasForeignArchitecture) {
        entry.incompatibleDetail = `targets ${entry.architecture ?? 'an unsupported architecture'}`;
      } else {
        entry.incompatibleDetail = `targets ${entry.architecture ?? 'an unsupported architecture'}, this device is ${device.architecture ?? 'unknown'}`;
      }
      entry.emulated = false;
    } else {
      const emulated = compat === COMPAT_EMULATED;
      entry.emulated = emulated;
      if (
        entry.platformSource === 'extension' &&
        entry.archSource === 'declared' &&
        !entry.ambiguousArchitecture
      )
        entry.confidence = 'high';
      else if (entry.platformSource === 'sibling' || entry.archSource === 'sibling-implied') {
        entry.confidence = entry.confidence === 'low' ? 'low' : 'medium';
      }
      if (!emulated && entry.platform !== 'android') {
        nativePlatformsMask |= platformToMask(entry.platform);
      }
    }
  }

  // Prefer native builds when the same platform offers one. Emulated builds
  // remain available through "Show all", but are not part of the default list.
  const compatible: Classified[] = [];
  const unknowns: Classified[] = [];
  for (let i = 0; i < linkCount; i++) {
    const entry = classified[i];
    if (entry.nonInstallable || entry.incompatibleDetail) continue;
    if (
      entry.platform &&
      entry.emulated &&
      nativePlatformsMask !== 0 &&
      (nativePlatformsMask & platformToMask(entry.platform)) !== 0
    ) {
      entry.suppressed = true;
    }
    if (entry.suppressed) continue;
    if (entry.platform) compatible.push(entry);
    else unknowns.push(entry);
  }

  if (compatible.length > 1) {
    for (let i = 0; i < compatible.length; i++) {
      const entry = compatible[i];
      entry.sortPackageRank = packageRank(
        entry.platform!,
        entry.packageInfo?.packageType ?? '',
        entry.lower,
      );
      entry.sortArchRank = architectureRank(
        entry.architecture,
        device.architecture,
        entry.platform!,
      );
      entry.sortConfidenceRank = confidenceRank(entry.confidence);
    }
    compatible.sort(
      (left, right) =>
        (left.emulated ? 1 : 0) - (right.emulated ? 1 : 0) ||
        left.scan.variantScore - right.scan.variantScore ||
        left.sortPackageRank - right.sortPackageRank ||
        left.sortArchRank - right.sortArchRank ||
        left.scan.variantTie - right.scan.variantTie ||
        left.sortConfidenceRank - right.sortConfidenceRank ||
        (right.input.downloadCount ?? 0) - (left.input.downloadCount ?? 0) ||
        (left.scan.hasPlatformName ? 0 : 1) - (right.scan.hasPlatformName ? 0 : 1) ||
        left.index - right.index,
    );
  }

  const orderedIndexes: number[] = new Array(compatible.length + unknowns.length);
  const matchedLinkIndexes = new Set<number>();
  let orderedPos = 0;
  for (let i = 0; i < compatible.length; i++) {
    const idx = compatible[i].index;
    orderedIndexes[orderedPos++] = idx;
    matchedLinkIndexes.add(idx);
  }
  for (let i = 0; i < unknowns.length; i++) {
    const idx = unknowns[i].index;
    orderedIndexes[orderedPos++] = idx;
    matchedLinkIndexes.add(idx);
  }

  const badges = new Map<number, 'recommended' | 'emulated' | 'unverified'>();
  const first = compatible[0];
  if (
    first &&
    first.confidence === 'high' &&
    !first.emulated &&
    (first.archSource !== 'none' || first.architecture === 'universal')
  ) {
    badges.set(first.index, 'recommended');
  }
  for (let i = 0; i < unknowns.length; i++) {
    badges.set(unknowns[i].index, 'unverified');
  }

  const verdicts = new Map<number, AssetVerdict>();
  for (let i = 0; i < linkCount; i++) {
    const entry = classified[i];
    if (entry.nonInstallable) {
      verdicts.set(entry.index, {
        kind: 'non-installable',
        reason: entry.nonInstallable,
        detail: entry.detail,
      });
    } else if (entry.incompatibleDetail) {
      verdicts.set(entry.index, { kind: 'incompatible', detail: entry.incompatibleDetail });
    } else {
      if (entry.emulated) {
        badges.set(entry.index, 'emulated');
      }
      if (entry.platform && !entry.suppressed) {
        const detailArch = entry.archSource === 'sibling-implied' ? undefined : entry.architecture;
        verdicts.set(entry.index, {
          kind: 'compatible',
          platform: entry.platform,
          platformSource: entry.platformSource,
          architecture: entry.architecture,
          archSource: entry.archSource,
          emulated: entry.emulated === true,
          packageType: entry.packageInfo?.packageType ?? 'raw-binary',
          variants: entry.scan.variants.length > 0 ? entry.scan.variants.slice() : [],
          confidence: entry.confidence,
          detail: formatCompatibleDetail(
            entry.platform,
            entry.packageInfo?.packageType,
            detailArch,
          ),
        });
      } else if (entry.suppressed && entry.emulated) {
        verdicts.set(entry.index, {
          kind: 'incompatible',
          detail: 'emulated build hidden because a native build is available',
        });
      } else {
        verdicts.set(entry.index, {
          kind: 'unknown',
          detail: entry.suppressed
            ? 'suppressed by sibling platform evidence'
            : entry.detail || 'platform not declared',
        });
      }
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
