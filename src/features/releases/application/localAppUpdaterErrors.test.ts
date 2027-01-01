import { describe, expect, it } from 'vitest';
import type { RepoReleaseRule } from '../../../types/releaseMonitor';
import {
  formatLocalAppUpdateError,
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
    ]) {
      expect(resolveAssetLocalUpdateCapability({ fileName, repoRule: exeRule }), fileName).toBe(
        'open_file',
      );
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
    ];

    for (const code of knownCodes) {
      const formatted = formatLocalAppUpdateError(code, undefined, `raw-${code}`, mockT);
      expect(formatted.title).toContain('localUpdater.error-');
      expect(formatted.hint).toContain('localUpdater.error-');
      expect(formatted.rawDetail).toContain(`code=${code}`);
      expect(formatted.rawDetail).toContain(`raw-${code}`);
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
