import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RepoReleaseRule } from '../../../types/releaseMonitor';
import {
  formatLocalAppUpdateError,
  listLocalAppUpdateErrorCodes,
  resolveAssetLocalUpdateCapability,
} from './localAppUpdaterErrors';

const mockT = (key: string, params?: Record<string, string | number>) => {
  if (params) {
    return `${key}:${JSON.stringify(params)}`;
  }
  return key;
};

function makeRule(local_target: RepoReleaseRule['local_target']): RepoReleaseRule {
  return {
    prerelease_mode: 'inherit',
    version_include_regex: '',
    version_exclude_regex: '',
    local_target,
  };
}

describe('resolveAssetLocalUpdateCapability', () => {
  it('returns open_file for source code or non-installer unbound files, and open_installer for unbound installers', () => {
    expect(resolveAssetLocalUpdateCapability({ fileName: 'App-1.0.dmg' })).toBe('open_file');
    expect(resolveAssetLocalUpdateCapability({ fileName: 'App-1.0.pkg' })).toBe('open_installer');
    expect(
      resolveAssetLocalUpdateCapability({ fileName: 'source-code.tar.gz', isSourceCode: true }),
    ).toBe('open_file');
  });

  it('classifies installers (.pkg, .exe, .msi, .deb, .rpm) as open_installer for macos_app targets', () => {
    const macRule = makeRule({ type: 'macos_app', install_path: '/Applications/Demo.app' });

    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.pkg', repoRule: macRule })).toBe(
      'open_installer',
    );
    expect(
      resolveAssetLocalUpdateCapability({ fileName: 'Demo-Setup-2.0.exe', repoRule: macRule }),
    ).toBe('open_installer');
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.msi', repoRule: macRule })).toBe(
      'open_installer',
    );
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.deb', repoRule: macRule })).toBe(
      'open_installer',
    );
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.rpm', repoRule: macRule })).toBe(
      'open_installer',
    );
  });

  it('classifies macOS .dmg/.zip as replace_local_app for macos_app targets and other files as open_file', () => {
    const macRule = makeRule({ type: 'macos_app', install_path: '/Applications/Demo.app' });
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.dmg', repoRule: macRule })).toBe(
      'replace_local_app',
    );
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.zip', repoRule: macRule })).toBe(
      'replace_local_app',
    );
    expect(resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.txt', repoRule: macRule })).toBe(
      'open_file',
    );
  });

  it('classifies ready-to-run binaries as replace_local_app for executable targets', () => {
    const exeRule = makeRule({ type: 'executable', install_path: '/usr/local/bin/demo' });
    for (const fileName of [
      'demo-darwin-arm64',
      'demo-linux-amd64',
      'demo-windows-amd64.exe',
      'Demo-2.0.AppImage',
      'demo-cli.jar',
    ]) {
      expect(resolveAssetLocalUpdateCapability({ fileName, repoRule: exeRule }), fileName).toBe(
        'replace_local_app',
      );
    }
  });

  it('never offers to copy installer packages or archives over an executable target', () => {
    const exeRule = makeRule({ type: 'executable', install_path: '/usr/local/bin/demo' });
    for (const fileName of [
      'Demo-2.0.pkg',
      'Demo-2.0.msi',
      'Demo-2.0.deb',
      'Demo-2.0.rpm',
      'Demo-2.0.zip',
      'Demo-2.0.dmg',
      'demo-linux-amd64.tar.gz',
      'demo-linux-amd64.tgz',
      'demo-linux-amd64.gz',
      'demo-src.tar.xz',
      'Demo-2.0.7z',
      'repo-abc123.zip',
      'checksums.txt',
      'release-notes.md',
      'metadata.json',
      'checksums.sha256',
      'checksums.sha512sum',
      'Demo-2.0.zip.sig',
      'Demo-2.0.zip.asc',
      'Demo-2.0.zip.minisig',
    ]) {
      expect(resolveAssetLocalUpdateCapability({ fileName, repoRule: exeRule }), fileName).toBe(
        'open_file',
      );
    }
    // The main process keeps the same blocklist so a direct IPC caller cannot
    // turn an "open" action into a portable replacement.
    const mainSource = readFileSync(resolve(process.cwd(), 'electron/localAppUpdater.js'), 'utf8');
    const blockStart = mainSource.indexOf('const NON_PORTABLE_REPLACE_EXTENSIONS = new Set([');
    const blockEnd = mainSource.indexOf(']);', blockStart);
    expect(blockStart).toBeGreaterThan(-1);
    expect(blockEnd).toBeGreaterThan(blockStart);
    const mainExtensions = new Set(
      [...mainSource.slice(blockStart, blockEnd).matchAll(/'(\.[a-z0-9]+)'/g)].map((m) => m[1]),
    );
    for (const ext of [
      '.pkg',
      '.msi',
      '.deb',
      '.rpm',
      '.zip',
      '.dmg',
      '.tar',
      '.tgz',
      '.gz',
      '.bz2',
      '.xz',
      '.7z',
      '.rar',
      '.iso',
      '.txt',
      '.md',
      '.json',
      '.yml',
      '.yaml',
      '.xml',
      '.sig',
      '.minisig',
      '.asc',
      '.sha256',
      '.sha256sum',
      '.sum',
    ]) {
      expect(mainExtensions.has(ext), ext).toBe(true);
      expect(
        resolveAssetLocalUpdateCapability({ fileName: `asset${ext}`, repoRule: exeRule }),
      ).toBe('open_file');
    }
    expect(
      resolveAssetLocalUpdateCapability({
        fileName: 'repo-abc123.tar.gz',
        isSourceCode: true,
        repoRule: exeRule,
      }),
    ).toBe('open_file');
    expect(
      resolveAssetLocalUpdateCapability({
        fileName: 'Demo-2.0.zip',
        isSourceCode: true,
        repoRule: makeRule({ type: 'macos_app', install_path: '/Applications/Demo.app' }),
      }),
    ).toBe('open_file');
  });

  it('returns open_file for manual targets on non-installers', () => {
    const manualRule = makeRule({ type: 'manual', install_path: '' });
    expect(
      resolveAssetLocalUpdateCapability({ fileName: 'Demo-2.0.dmg', repoRule: manualRule }),
    ).toBe('open_file');
  });
});

describe('formatLocalAppUpdateError', () => {
  it('maps known structured error codes to localized title and hint', () => {
    const knownCodes = [
      'NO_DOWNLOAD_FILE',
      'CHECKSUM_MISMATCH',
      'DOWNGRADE_BLOCKED',
      'FILE_NOT_FOUND',
      'INSTALLER_LAUNCH_FAILED',
      'INSTALLER_UNAVAILABLE',
      'NO_APP_IN_ARCHIVE',
      'INVALID_APP',
      'BUNDLE_ID_MISMATCH',
      'SIGNATURE_CONFIRMATION_REQUIRED',
      'APP_RUNNING',
      'PORTABLE_REPLACE_FAILED',
      'OPEN_FAILED',
      'NO_LOCAL_TARGET',
      'NO_BACKUP_FOUND',
      'BACKUP_REPO_MISMATCH',
      'BACKUP_MISSING',
      'ROLLBACK_FAILED',
      'IPC_ERROR',
      'DESKTOP_ONLY',
      'APPLY_FAILED',
      'OPERATION_IN_PROGRESS',
      'HOOK_DISABLED',
      'HOOK_TIMEOUT',
      'HOOK_SPAWN_ERROR',
    ];

    for (const code of knownCodes) {
      const formatted = formatLocalAppUpdateError(code, undefined, `raw-${code}`, mockT);
      expect(formatted.title).toContain('localUpdater.error-');
      expect(formatted.hint).toContain('localUpdater.error-');
      expect(formatted.rawDetail).toContain(`code=${code}`);
      expect(formatted.rawDetail).toContain(`raw-${code}`);
    }
  });

  it('has dedicated copy for every errorCode the local-app updater can emit', () => {
    const read = (relativePath: string) =>
      readFileSync(resolve(process.cwd(), relativePath), 'utf8');
    const updaterSource = read('electron/localAppUpdater.js');
    const mainSource = read('electron/main.js');
    // Only the localApps IPC handlers of main.js belong to this domain.
    const localAppsStart = mainSource.indexOf("handleTrustedIpc('localApps:scan'");
    const localAppsEnd = mainSource.indexOf("handleTrustedIpc('skills:scanLocal'");
    expect(localAppsStart).toBeGreaterThan(-1);
    expect(localAppsEnd).toBeGreaterThan(localAppsStart);
    const localAppsHandlers = mainSource.slice(localAppsStart, localAppsEnd);
    const hookSource = read('src/features/releases/hooks/useLocalAppUpdater.ts');

    const emitted = new Set<string>();
    for (const source of [updaterSource, localAppsHandlers, hookSource]) {
      for (const match of source.matchAll(/errorCode:\s*'([A-Z][A-Z0-9_]+)'/g)) {
        emitted.add(match[1]!);
      }
    }
    // Sanity: the scan really found the updater's codes.
    for (const code of ['APP_RUNNING', 'CHECKSUM_MISMATCH', 'ROLLBACK_FAILED', 'HOOK_TIMEOUT']) {
      expect(emitted.has(code), code).toBe(true);
    }

    const known = new Set(listLocalAppUpdateErrorCodes());
    expect([...emitted].filter((code) => !known.has(code))).toEqual([]);
  });

  it('resolves non-empty title and hint copy for every mapped code in all 11 locales', () => {
    const locales = ['en', 'zh', 'zh-TW', 'de', 'fr', 'es', 'ja', 'ko', 'pt-BR', 'ru', 'ar'];
    for (const locale of locales) {
      const messages = JSON.parse(
        readFileSync(resolve(process.cwd(), 'src', 'locales', locale, 'releases.json'), 'utf8'),
      ) as { localUpdater: Record<string, string> };
      // Keys in this module are `<section>.<name>` inside the `releases` namespace,
      // which is how `useT('releases')` consumes them.
      const t = (key: string) => {
        const dot = key.indexOf('.');
        const section = key.slice(0, dot);
        const name = key.slice(dot + 1);
        return (
          (messages as unknown as Record<string, Record<string, string>>)[section]?.[name] ?? ''
        );
      };
      for (const code of listLocalAppUpdateErrorCodes()) {
        const formatted = formatLocalAppUpdateError(code, undefined, 'raw', t);
        expect(formatted.title, `${locale}:${code}`).not.toBe('');
        expect(formatted.hint, `${locale}:${code}`).not.toBe('');
        expect(formatted.title, `${locale}:${code}`).not.toContain('localUpdater.');
      }
      for (const key of ['error-unknown', 'error-unknown-hint']) {
        expect(messages.localUpdater[key], `${locale}:${key}`).toBeTruthy();
      }
    }
  });

  it('falls back to unknown error keys when errorCode is missing or unrecognized', () => {
    const formatted = formatLocalAppUpdateError(
      'SOME_FUTURE_CODE',
      undefined,
      'unexpected stderr',
      mockT,
    );
    expect(formatted.title).toBe('localUpdater.error-unknown');
    expect(formatted.hint).toBe('localUpdater.error-unknown-hint');
    expect(formatted.rawDetail).toContain('unexpected stderr');
  });

  it('includes bundle id metadata in detail for BUNDLE_ID_MISMATCH', () => {
    const formatted = formatLocalAppUpdateError(
      'BUNDLE_ID_MISMATCH',
      {
        expectedBundleId: 'com.example.expected',
        actualBundleId: 'com.example.actual',
      },
      'Bundle ID mismatch',
      mockT,
    );
    expect(formatted.rawDetail).toContain('expectedBundleId=com.example.expected');
    expect(formatted.rawDetail).toContain('actualBundleId=com.example.actual');
    expect(formatted.rawDetail).toContain('Bundle ID mismatch');
  });
});
