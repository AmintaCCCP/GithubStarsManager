import type { RepoReleaseRule } from '../../../types/releaseMonitor';

export type LocalAppUpdateActionMode = 'replace_local_app' | 'open_installer' | 'open_file';

export interface LocalAppErrorMeta {
  expectedBundleId?: string;
  actualBundleId?: string;
  expectedTeamId?: string;
  actualTeamId?: string;
  installedVersion?: string;
  targetVersion?: string;
}

export interface FormattedLocalAppUpdateError {
  title: string;
  hint: string;
  summary: string;
  rawDetail?: string;
}

type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

const INSTALLER_EXT_RE = /\.(pkg|exe|msi|deb|rpm)$/i;
const MACOS_ARCHIVE_EXT_RE = /\.(zip|dmg)$/i;
/**
 * Files that must never be copied over a bound executable: installer packages
 * other than a Windows portable `.exe`, archives that would need extracting
 * before they could run, and non-executable sidecars (checksums, signatures,
 * release notes, metadata) that commonly accompany CLI release assets.
 */
const NON_PORTABLE_BINARY_EXT_RE =
  /\.(pkg|msi|deb|rpm|zip|dmg|tar|tgz|gz|bz2|xz|7z|rar|iso|txt|text|md|markdown|rst|json|ya?ml|xml|toml|csv|tsv|log|html?|pdf|png|jpe?g|gif|webp|svg|ico|bmp|sig|minisig|asc|pem|crt|cer|der|pub|sha(?:1|256|512)(?:sum)?|md5(?:sum)?|b3|sum|sbom|spdx|plist|mod|info|lock|whl|gem|nupkg|vsix|crate|apk|ipa)$/i;

/**
 * Classifies how a downloaded release asset can be applied locally so the UI
 * only renders a primary "Update Local App" action when automatic replacement
 * is genuinely supported for the bound target.
 *
 * `open_installer` / `open_file` must never hand the bound local target to the
 * main process: callers should only pass the repo rule along for
 * `replace_local_app`, otherwise the main process would copy the downloaded
 * file over the bound executable.
 */
export function resolveAssetLocalUpdateCapability({
  fileName,
  isSourceCode = false,
  repoRule,
}: {
  fileName: string;
  isSourceCode?: boolean;
  repoRule?: RepoReleaseRule;
}): LocalAppUpdateActionMode {
  if (isSourceCode) {
    return 'open_file';
  }
  const normalizedName = String(fileName || '').trim();
  const target = repoRule?.local_target;
  const isInstaller = INSTALLER_EXT_RE.test(normalizedName);

  if (target?.type === 'executable' && target.install_path) {
    return NON_PORTABLE_BINARY_EXT_RE.test(normalizedName) ? 'open_file' : 'replace_local_app';
  }
  if (
    target?.type === 'macos_app' &&
    target.install_path &&
    MACOS_ARCHIVE_EXT_RE.test(normalizedName)
  ) {
    return 'replace_local_app';
  }
  if (isInstaller && target?.type !== 'executable') {
    return 'open_installer';
  }
  return 'open_file';
}

interface ErrorCopyKeys {
  titleKey: string;
  hintKey: string;
}

const ERROR_CODE_KEYS: Record<string, ErrorCopyKeys> = {
  NO_DOWNLOAD_FILE: {
    titleKey: 'localUpdater.error-no-download-file',
    hintKey: 'localUpdater.error-no-download-file-hint',
  },
  CHECKSUM_MISMATCH: {
    titleKey: 'localUpdater.error-checksum-mismatch',
    hintKey: 'localUpdater.error-checksum-mismatch-hint',
  },
  DOWNGRADE_BLOCKED: {
    titleKey: 'localUpdater.error-downgrade-blocked',
    hintKey: 'localUpdater.error-downgrade-blocked-hint',
  },
  FILE_NOT_FOUND: {
    titleKey: 'localUpdater.error-file-not-found',
    hintKey: 'localUpdater.error-file-not-found-hint',
  },
  INSTALLER_LAUNCH_FAILED: {
    titleKey: 'localUpdater.error-installer-launch-failed',
    hintKey: 'localUpdater.error-installer-launch-failed-hint',
  },
  INSTALLER_UNAVAILABLE: {
    titleKey: 'localUpdater.error-installer-unavailable',
    hintKey: 'localUpdater.error-installer-unavailable-hint',
  },
  NO_APP_IN_ARCHIVE: {
    titleKey: 'localUpdater.error-no-app-in-archive',
    hintKey: 'localUpdater.error-no-app-in-archive-hint',
  },
  INVALID_APP: {
    titleKey: 'localUpdater.error-invalid-app',
    hintKey: 'localUpdater.error-invalid-app-hint',
  },
  BUNDLE_ID_MISMATCH: {
    titleKey: 'localUpdater.error-bundle-id-mismatch',
    hintKey: 'localUpdater.error-bundle-id-mismatch-hint',
  },
  SIGNATURE_CONFIRMATION_REQUIRED: {
    titleKey: 'localUpdater.error-signature-confirmation-required',
    hintKey: 'localUpdater.error-signature-confirmation-required-hint',
  },
  APP_RUNNING: {
    titleKey: 'localUpdater.error-app-running',
    hintKey: 'localUpdater.error-app-running-hint',
  },
  PORTABLE_REPLACE_FAILED: {
    titleKey: 'localUpdater.error-portable-replace-failed',
    hintKey: 'localUpdater.error-portable-replace-failed-hint',
  },
  OPEN_FAILED: {
    titleKey: 'localUpdater.error-open-failed',
    hintKey: 'localUpdater.error-open-failed-hint',
  },
  NO_LOCAL_TARGET: {
    titleKey: 'localUpdater.error-no-local-target',
    hintKey: 'localUpdater.error-no-local-target-hint',
  },
  NO_BACKUP_FOUND: {
    titleKey: 'localUpdater.error-no-backup-found',
    hintKey: 'localUpdater.error-no-backup-found-hint',
  },
  BACKUP_REPO_MISMATCH: {
    titleKey: 'localUpdater.error-backup-repo-mismatch',
    hintKey: 'localUpdater.error-backup-repo-mismatch-hint',
  },
  BACKUP_MISSING: {
    titleKey: 'localUpdater.error-backup-missing',
    hintKey: 'localUpdater.error-backup-missing-hint',
  },
  ROLLBACK_FAILED: {
    titleKey: 'localUpdater.error-rollback-failed',
    hintKey: 'localUpdater.error-rollback-failed-hint',
  },
  IPC_ERROR: {
    titleKey: 'localUpdater.error-ipc-error',
    hintKey: 'localUpdater.error-ipc-error-hint',
  },
  DESKTOP_ONLY: {
    titleKey: 'localUpdater.error-desktop-only',
    hintKey: 'localUpdater.error-desktop-only-hint',
  },
  APPLY_FAILED: {
    titleKey: 'localUpdater.error-apply-failed',
    hintKey: 'localUpdater.error-apply-failed-hint',
  },
  OPERATION_IN_PROGRESS: {
    titleKey: 'localUpdater.error-operation-in-progress',
    hintKey: 'localUpdater.error-operation-in-progress-hint',
  },
  HOOK_DISABLED: {
    titleKey: 'localUpdater.error-hook-disabled',
    hintKey: 'localUpdater.error-hook-disabled-hint',
  },
  HOOK_TIMEOUT: {
    titleKey: 'localUpdater.error-hook-timeout',
    hintKey: 'localUpdater.error-hook-timeout-hint',
  },
  HOOK_SPAWN_ERROR: {
    titleKey: 'localUpdater.error-hook-spawn-error',
    hintKey: 'localUpdater.error-hook-spawn-error-hint',
  },
};

/** Every main-process / renderer error code that has dedicated localized copy. */
export function listLocalAppUpdateErrorCodes(): string[] {
  return Object.keys(ERROR_CODE_KEYS);
}

function buildStructuredDetail(
  errorCode: string | undefined,
  meta: LocalAppErrorMeta | undefined,
  rawError: string | undefined,
): string | undefined {
  const parts: string[] = [];
  if (errorCode) {
    parts.push(`code=${errorCode}`);
  }
  if (meta?.expectedBundleId) {
    parts.push(`expectedBundleId=${meta.expectedBundleId}`);
  }
  if (meta?.actualBundleId) {
    parts.push(`actualBundleId=${meta.actualBundleId}`);
  }
  if (meta?.expectedTeamId) {
    parts.push(`expectedTeamId=${meta.expectedTeamId}`);
  }
  if (meta?.actualTeamId) {
    parts.push(`actualTeamId=${meta.actualTeamId}`);
  }
  if (meta?.installedVersion) {
    parts.push(`installedVersion=${meta.installedVersion}`);
  }
  if (meta?.targetVersion) {
    parts.push(`targetVersion=${meta.targetVersion}`);
  }
  const trimmedRaw = typeof rawError === 'string' ? rawError.trim() : '';
  if (trimmedRaw) {
    parts.push(trimmedRaw);
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * Formats structured Electron localAppUpdater error codes into localized user-facing
 * titles, remediation hints, and collapsible technical details.
 */
export function formatLocalAppUpdateError(
  errorCode: string | undefined,
  meta: LocalAppErrorMeta | undefined,
  rawError: string | undefined,
  t: TranslateFn,
): FormattedLocalAppUpdateError {
  const normalizedCode = typeof errorCode === 'string' ? errorCode.trim().toUpperCase() : '';
  const entry = normalizedCode ? ERROR_CODE_KEYS[normalizedCode] : undefined;
  const title = entry ? t(entry.titleKey) : t('localUpdater.error-unknown');
  const hint = entry ? t(entry.hintKey) : t('localUpdater.error-unknown-hint');
  const rawDetail = buildStructuredDetail(normalizedCode || undefined, meta, rawError);
  const summary = hint ? `${title} — ${hint}` : title;
  return {
    title,
    hint,
    summary,
    rawDetail,
  };
}
