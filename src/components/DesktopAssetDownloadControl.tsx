import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  MoreHorizontal,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import {
  formatDesktopDownloadError,
  type DesktopDownloadTask,
} from '../hooks/useReleaseArtifactActions';
import {
  formatLocalAppUpdateError,
  type LocalAppUpdateActionMode,
} from '../features/releases/application/localAppUpdaterErrors';
import type { LocalAppUpdateLog } from '../features/releases/hooks/useLocalAppUpdater';
import { formatFileSize } from '../utils/formatBytes';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { LiveStatusRegion } from './ui/live-status-region';

function formatShortSha256(hash: string): string {
  return hash.length > 8 ? `${hash.slice(0, 8)}…` : hash;
}

type CopyState = 'idle' | 'copied' | 'error';

const ChecksumCopyButton: React.FC<{ value: string }> = ({ value }) => {
  const t = useT('releases');
  const [copyState, setCopyState] = useState<CopyState>('idle');

  useEffect(() => {
    if (copyState === 'idle') return;
    const delay = copyState === 'error' ? 2000 : 1500;
    const timer = window.setTimeout(() => setCopyState('idle'), delay);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const handleCopy = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopyState('error');
      return;
    }
    void navigator.clipboard
      .writeText(value)
      .then(() => setCopyState('copied'))
      .catch(() => setCopyState('error'));
  };

  const label =
    copyState === 'copied'
      ? t('desktopDownloads.checksum-copied')
      : copyState === 'error'
        ? t('desktopDownloads.checksum-copy-failed')
        : t('desktopDownloads.copy-sha256');

  return (
    <>
      <button
        type="button"
        onClick={handleCopy}
        className="inline-flex items-center rounded-xs p-0.5 text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        title={label}
        aria-label={label}
        data-testid="checksum-copy-btn"
      >
        {copyState === 'copied' ? (
          <Check className="size-3 text-success" aria-hidden="true" />
        ) : copyState === 'error' ? (
          <CircleAlert className="size-3 text-destructive" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
      </button>
      <LiveStatusRegion
        message={
          copyState === 'copied'
            ? t('desktopDownloads.checksum-copied')
            : copyState === 'error'
              ? t('desktopDownloads.checksum-copy-failed')
              : ''
        }
      />
    </>
  );
};

export interface DesktopAssetChecksumBadgeProps {
  task?: DesktopDownloadTask;
  /** 未下载前即可同步获知的期望 SHA-256（例如 GitHub 原生 digest 或正文内联哈希） */
  knownExpectedSha256?: string | null;
  /** 是否在未提供校验源且尚未下载完成时也展示「无校验源」提示 */
  showUnverifiedWhenIdle?: boolean;
  /** 当完成态处于 fetch_failed 时触发原地重新校验 */
  onReverify?: (taskId: string) => void;
  /** 是否正在原地重新校验 */
  isReverifying?: boolean;
}

export const DesktopAssetChecksumBadge: React.FC<DesktopAssetChecksumBadgeProps> = ({
  task,
  knownExpectedSha256,
  showUnverifiedWhenIdle = false,
  onReverify,
  isReverifying = false,
}) => {
  const t = useT('releases');

  if (task?.status === 'completed') {
    const status = task.checksumStatus ?? 'unverified';
    const hash = task.sha256;
    const matchesExpected = !task.expectedSha256 || task.expectedSha256 === hash;
    if (status === 'verified' && hash && matchesExpected) {
      return (
        <div
          className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
          data-testid="checksum-badge-verified"
        >
          <span className="inline-flex items-center gap-1 rounded-xs bg-success-tint px-1.5 py-0.5 font-medium text-success">
            <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
            <span>{t('desktopDownloads.checksum-verified')}</span>
          </span>
          <span className="font-mono text-tertiary tabular-nums" title={`SHA-256: ${hash}`}>
            {formatShortSha256(hash)}
          </span>
          <ChecksumCopyButton value={hash} />
        </div>
      );
    }

    if (status === 'fetch_failed') {
      return (
        <div
          className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
          data-testid="checksum-badge-fetch-failed"
        >
          <span className="inline-flex items-center gap-1 rounded-xs bg-warning-tint px-1.5 py-0.5 font-medium text-warning">
            <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
            <span>{t('desktopDownloads.checksum-fetch-failed')}</span>
          </span>
          {onReverify && (
            <button
              type="button"
              disabled={isReverifying}
              onClick={(e) => {
                e.stopPropagation();
                onReverify(task.id);
              }}
              className="inline-flex items-center gap-1 rounded-xs px-1.5 py-0.5 font-medium text-accent-text hover:bg-fill-hover disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-testid="checksum-reverify-btn"
            >
              <RefreshCw
                className={`size-3 shrink-0 ${isReverifying ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {isReverifying
                  ? t('desktopDownloads.reverifying-checksum')
                  : t('desktopDownloads.reverify-checksum')}
              </span>
            </button>
          )}
          {hash && (
            <>
              <span className="font-mono text-tertiary tabular-nums" title={`SHA-256: ${hash}`}>
                {formatShortSha256(hash)}
              </span>
              <ChecksumCopyButton value={hash} />
            </>
          )}
        </div>
      );
    }

    return (
      <div
        className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
        data-testid="checksum-badge-unverified"
      >
        <span className="inline-flex items-center gap-1 rounded-xs bg-sunken px-1.5 py-0.5 text-tertiary">
          <span>{t('desktopDownloads.checksum-unverified')}</span>
        </span>
        {hash && (
          <>
            <span className="font-mono text-tertiary tabular-nums" title={`SHA-256: ${hash}`}>
              {formatShortSha256(hash)}
            </span>
            <ChecksumCopyButton value={hash} />
          </>
        )}
      </div>
    );
  }

  if (task?.status === 'failed' && task.checksumStatus === 'mismatch') {
    const expected = task.expectedSha256 ?? knownExpectedSha256 ?? '';
    const actual = task.sha256 ?? '';
    return (
      <div
        className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
        data-testid="checksum-badge-mismatch"
      >
        <span className="inline-flex items-center gap-1 rounded-xs bg-destructive-tint px-1.5 py-0.5 font-medium text-destructive">
          <CircleAlert className="size-3 shrink-0" aria-hidden="true" />
          <span>{t('desktopDownloads.checksum-mismatch')}</span>
        </span>
        {expected && actual && (
          <span
            className="font-mono text-destructive tabular-nums"
            title={`${t('desktopDownloads.checksum-expected')}: ${expected}\n${t('desktopDownloads.checksum-actual')}: ${actual}`}
          >
            {t('desktopDownloads.checksum-diff', {
              expected: formatShortSha256(expected),
              actual: formatShortSha256(actual),
            })}
          </span>
        )}
      </div>
    );
  }

  if (knownExpectedSha256) {
    return (
      <div
        className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
        data-testid="checksum-badge-known"
      >
        <span
          className="inline-flex items-center gap-1 rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-tertiary tabular-nums"
          title={`SHA-256: ${knownExpectedSha256}`}
        >
          <span>SHA-256 {formatShortSha256(knownExpectedSha256)}</span>
        </span>
        <ChecksumCopyButton value={knownExpectedSha256} />
      </div>
    );
  }

  if (showUnverifiedWhenIdle) {
    return (
      <div
        className="mt-1 flex flex-wrap items-center gap-1.5 text-caption"
        data-testid="checksum-badge-idle-unverified"
      >
        <span className="inline-flex items-center rounded-xs bg-sunken px-1.5 py-0.5 text-tertiary">
          {t('desktopDownloads.checksum-unverified')}
        </span>
      </div>
    );
  }

  return null;
};

export interface DesktopAssetDownloadControlProps {
  task?: DesktopDownloadTask;
  /** 启动下载前的校验元数据准备阶段（如拉取 .sha256 / SHA256SUMS） */
  isPreparing?: boolean;
  /** 紧凑模式（用于表格列或备选列表行，按钮更紧凑） */
  compact?: boolean;
  /** 是否在下载中展示速率（宽行如 ReleaseCard / 首选推荐开启） */
  showSpeed?: boolean;
  /** 是否在完成态展示「已完成」文字前缀 */
  showCompletedLabel?: boolean;
  /** 失败态是否展示行内错误原因（默认 true） */
  showInlineError?: boolean;
  onCancel?: (taskId: string) => void;
  onCancelPreparing?: () => void;
  onSkipChecksum?: () => void;
  onRetry?: (taskId: string) => void;
  onReveal?: (taskId: string) => void;
  onRedownload?: () => void;
  /** 未处于桌面任务（idle / canceled）时渲染的默认下载按钮 */
  idleSlot: React.ReactNode;
  /** 校验通过后：更新本机应用 / 打开安装器 / 打开文件（仅桌面端） */
  onInstallUpdate?: () => void;
  isInstallingUpdate?: boolean;
  installButtonLabel?: string;
  installActionMode?: LocalAppUpdateActionMode;
  /** 目标 Release 低于本机已装版本时禁止自动替换覆盖 */
  isDowngradeBlocked?: boolean;
  /** 可选下载后命令钩子（仅桌面端） */
  onRunHook?: () => void;
  isRunningHook?: boolean;
  /** 回滚上一版本（仅桌面端有备份时） */
  onRollback?: () => void;
  isRollingBack?: boolean;
  latestRollbackVersion?: string;
  /** 手动标记为已安装 */
  onMarkInstalled?: () => void;
  /** 最近一次安装、回滚或命令钩子执行结果 */
  updateLog?: LocalAppUpdateLog | null;
}

export const DesktopAssetDownloadControl: React.FC<DesktopAssetDownloadControlProps> = ({
  task,
  isPreparing = false,
  compact = false,
  showSpeed = false,
  showCompletedLabel = false,
  showInlineError = true,
  onCancel,
  onCancelPreparing,
  onSkipChecksum,
  onRetry,
  onReveal,
  onRedownload,
  idleSlot,
  onInstallUpdate,
  isInstallingUpdate = false,
  installButtonLabel,
  installActionMode = 'replace_local_app',
  isDowngradeBlocked = false,
  onRunHook,
  isRunningHook = false,
  onRollback,
  isRollingBack = false,
  latestRollbackVersion,
  onMarkInstalled,
  updateLog,
}) => {
  const t = useT('releases');
  const [showLogDetails, setShowLogDetails] = useState(false);

  useEffect(() => {
    setShowLogDetails(false);
  }, [updateLog]);

  if (isPreparing && task?.status !== 'downloading') {
    return (
      <div
        className="inline-flex items-center justify-end gap-1.5"
        data-testid="desktop-download-preparing-group"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="inline-flex items-center gap-1 text-label-sm text-secondary select-none">
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin text-accent-text"
            aria-hidden="true"
          />
          <span>{t('desktopDownloads.preparing')}</span>
        </span>
        {onSkipChecksum && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={
              compact
                ? 'h-control-sm rounded-sm px-1.5 text-label-sm text-accent-text hover:bg-fill-hover'
                : 'h-6 px-2 text-label-sm text-accent-text hover:bg-fill-hover'
            }
            onClick={(e) => {
              e.stopPropagation();
              onSkipChecksum();
            }}
            title={t('desktopDownloads.skip-checksum')}
            aria-label={t('desktopDownloads.skip-checksum')}
            data-testid="desktop-download-skip-checksum-btn"
          >
            <span>{t('desktopDownloads.skip-checksum')}</span>
          </Button>
        )}
        {onCancelPreparing && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={
              compact
                ? 'h-control-sm rounded-sm px-1.5 text-label-sm text-secondary hover:text-destructive'
                : 'h-6 px-2 text-label-sm text-secondary hover:text-destructive'
            }
            onClick={(e) => {
              e.stopPropagation();
              onCancelPreparing();
            }}
            title={t('desktopDownloads.cancel')}
            aria-label={t('desktopDownloads.cancel')}
            data-testid="desktop-download-cancel-preparing-btn"
          >
            <X className="size-3.5" aria-hidden="true" />
            {!compact && <span>{t('desktopDownloads.cancel')}</span>}
          </Button>
        )}
      </div>
    );
  }

  if (task?.status === 'downloading') {
    const progressPct =
      task.totalBytes > 0
        ? Math.min(100, Math.round((task.receivedBytes / task.totalBytes) * 100))
        : null;
    const progressText =
      progressPct !== null ? `${progressPct}%` : formatFileSize(task.receivedBytes);
    const progressLabel =
      progressText +
      (showSpeed && task.speedBytesPerSec > 0
        ? ` · ${formatFileSize(task.speedBytesPerSec)}/s`
        : '');

    return (
      <div
        className="inline-flex items-center justify-end gap-1.5"
        data-testid="desktop-download-progress-group"
        onClick={(e) => e.stopPropagation()}
      >
        <span
          role="progressbar"
          aria-label={task.fileName}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct ?? undefined}
          aria-valuetext={progressLabel}
          className="inline-flex items-center gap-1 text-label-sm text-secondary tabular-nums select-none"
          data-testid="desktop-download-progress-text"
        >
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin text-accent-text"
            aria-hidden="true"
          />
          <span>{progressLabel}</span>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={
            compact
              ? 'h-control-sm rounded-sm px-1.5 text-label-sm text-secondary hover:text-destructive'
              : 'h-6 px-2 text-label-sm text-secondary hover:text-destructive'
          }
          onClick={(e) => {
            e.stopPropagation();
            onCancel?.(task.id);
          }}
          title={t('desktopDownloads.cancel')}
          aria-label={t('desktopDownloads.cancel')}
          data-testid="desktop-download-cancel-btn"
        >
          <X className="size-3.5" aria-hidden="true" />
          {!compact && <span>{t('desktopDownloads.cancel')}</span>}
        </Button>
      </div>
    );
  }

  if (task?.status === 'completed') {
    const isChecksumMismatch = task.checksumStatus === 'mismatch';
    const isDowngradeProtected = Boolean(
      isDowngradeBlocked && installActionMode === 'replace_local_app',
    );
    const canInstall = !isChecksumMismatch && !isDowngradeProtected && Boolean(onInstallUpdate);
    const canRunHook = !isChecksumMismatch && Boolean(onRunHook);
    const canMarkInstalled = Boolean(onMarkInstalled);
    const canRollback = Boolean(onRollback);
    const canRedownload = Boolean(onRedownload);
    const useMoreMenu =
      canRunHook || canMarkInstalled || canRollback || (canRedownload && canInstall);
    const hasMenuItemsBeforeRollback = canRunHook || canMarkInstalled || canRedownload;

    const installVariant =
      installActionMode === 'replace_local_app'
        ? 'primary'
        : installActionMode === 'open_installer'
          ? 'secondary'
          : 'outline';
    const resolvedInstallLabel =
      installButtonLabel ||
      (installActionMode === 'open_installer'
        ? t('localUpdater.open-installer')
        : installActionMode === 'open_file'
          ? t('localUpdater.open-file')
          : t('localUpdater.update-local-app'));
    const rollbackMenuLabel = latestRollbackVersion
      ? t('localUpdater.rollback-previous-version', { version: latestRollbackVersion })
      : t('localUpdater.rollback-previous');

    const renderUpdateLogCard = () => {
      if (!updateLog) return null;

      if (updateLog.kind === 'installer_launched') {
        return (
          <div
            className="w-full max-w-md rounded-md border border-warning/30 bg-warning-tint/50 px-2.5 py-1.5 text-left text-caption text-warning-text"
            data-testid="desktop-download-update-log"
          >
            <div className="font-medium">{t('localUpdater.installer-launched-notice')}</div>
          </div>
        );
      }

      if (updateLog.kind === 'file_opened') {
        return (
          <div
            className="w-full max-w-md rounded-md border border-subtle bg-sunken/80 px-2.5 py-1.5 text-left text-caption text-secondary"
            data-testid="desktop-download-update-log"
          >
            <div className="font-medium">{t('localUpdater.file-opened-notice')}</div>
          </div>
        );
      }

      if (updateLog.kind === 'rollback' && updateLog.status === 'success') {
        return (
          <div
            className="w-full max-w-md rounded-md border border-success/30 bg-success-tint/50 px-2.5 py-1.5 text-left text-caption text-success"
            data-testid="desktop-download-update-log"
          >
            <div className="font-medium">
              {updateLog.restoredVersion
                ? t('localUpdater.rollback-success', { version: updateLog.restoredVersion })
                : t('localUpdater.rollback-success-generic')}
            </div>
          </div>
        );
      }

      const isStructuredError = Boolean(updateLog.errorCode) || updateLog.status === 'error';
      if (isStructuredError) {
        const formatted = formatLocalAppUpdateError(
          updateLog.errorCode,
          updateLog.errorMeta,
          updateLog.rawDetail || updateLog.stderr || updateLog.message,
          t,
        );
        const techDetails = [formatted.rawDetail, updateLog.stdout, updateLog.stderr]
          .filter((part, idx, arr) => Boolean(part) && arr.indexOf(part) === idx)
          .join('\n')
          .trim();

        return (
          <div
            className={`w-full max-w-md rounded-md border px-2.5 py-2 text-left text-caption ${
              updateLog.status === 'warning'
                ? 'border-warning/30 bg-warning-tint/50 text-warning-text'
                : 'border-destructive/30 bg-destructive-tint/50 text-destructive'
            }`}
            data-testid="desktop-download-update-log"
          >
            <div className="flex items-start gap-1.5">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{formatted.title}</div>
                {formatted.hint && <div className="mt-0.5 opacity-90">{formatted.hint}</div>}
                {techDetails && (
                  <div className="mt-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowLogDetails((prev) => !prev);
                      }}
                      className="inline-flex items-center gap-0.5 text-caption font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-expanded={showLogDetails}
                      data-testid="desktop-download-log-details-toggle"
                    >
                      {showLogDetails ? (
                        <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        {showLogDetails
                          ? t('localUpdater.hide-technical-details')
                          : t('localUpdater.show-technical-details')}
                      </span>
                    </button>
                    {showLogDetails && (
                      <pre
                        className="mt-1.5 max-h-28 overflow-auto rounded-xs bg-foreground/90 p-1.5 font-mono text-[11px] whitespace-pre-wrap break-all text-background"
                        data-testid="desktop-download-log-details"
                      >
                        {techDetails}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      }

      const hookOutput = [updateLog.stdout, updateLog.stderr].filter(Boolean).join('\n').trim();
      const summaryMessage =
        updateLog.kind === 'install' && updateLog.message
          ? t('localUpdater.update-success-version', { version: updateLog.message })
          : updateLog.message;

      return (
        <div
          className={`w-full max-w-md rounded-md border px-2.5 py-1.5 text-left text-caption ${
            updateLog.status === 'success'
              ? 'border-success/30 bg-success-tint/50 text-success'
              : 'border-warning/30 bg-warning-tint/50 text-warning-text'
          }`}
          data-testid="desktop-download-update-log"
        >
          <div className="font-medium">{summaryMessage}</div>
          {hookOutput && (
            <div className="mt-1">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowLogDetails((prev) => !prev);
                }}
                className="inline-flex items-center gap-0.5 text-caption font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-expanded={showLogDetails}
                data-testid="desktop-download-log-details-toggle"
              >
                {showLogDetails ? (
                  <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
                )}
                <span>
                  {showLogDetails
                    ? t('localUpdater.hide-technical-details')
                    : t('localUpdater.show-technical-details')}
                </span>
              </button>
              {showLogDetails && (
                <pre
                  className="mt-1 max-h-24 overflow-auto rounded-xs bg-foreground/90 p-1.5 font-mono text-[11px] text-background"
                  data-testid="desktop-download-log-details"
                >
                  {hookOutput}
                </pre>
              )}
            </div>
          )}
        </div>
      );
    };

    return (
      <div
        className="flex flex-col items-end gap-1.5"
        data-testid="desktop-download-completed-group"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inline-flex flex-wrap items-center justify-end gap-1">
          {showCompletedLabel && !isChecksumMismatch && (
            <span className="mr-1 text-label-sm text-success">
              {t('desktopDownloads.completed')}
            </span>
          )}
          {isChecksumMismatch && (
            <span
              className="mr-1 inline-flex items-center gap-1 rounded-xs bg-destructive-tint px-1.5 py-0.5 text-caption font-medium text-destructive"
              data-testid="desktop-download-install-blocked"
            >
              <ShieldAlert className="size-3 shrink-0" aria-hidden="true" />
              <span>{t('localUpdater.install-blocked-checksum')}</span>
            </span>
          )}
          {!isChecksumMismatch && isDowngradeProtected && (
            <span
              className="mr-1 inline-flex items-center gap-1 rounded-xs border border-subtle bg-sunken px-2 py-0.5 text-caption font-medium text-secondary"
              data-testid="desktop-download-downgrade-blocked"
            >
              <Shield className="size-3 shrink-0" aria-hidden="true" />
              <span>{t('localUpdater.install-blocked-downgrade')}</span>
            </span>
          )}
          {canInstall && (
            <Button
              type="button"
              variant={installVariant}
              size="sm"
              disabled={isInstallingUpdate}
              className={
                compact ? 'h-control-sm rounded-sm px-2 text-label-sm' : 'h-6 px-2 text-label-sm'
              }
              onClick={(e) => {
                e.stopPropagation();
                onInstallUpdate?.();
              }}
              data-testid="desktop-download-install-btn"
              data-action-mode={installActionMode}
            >
              {isInstallingUpdate ? (
                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
              ) : installActionMode === 'replace_local_app' ? (
                <PackageCheck className="size-3" aria-hidden="true" />
              ) : (
                <ExternalLink className="size-3" aria-hidden="true" />
              )}
              <span>{resolvedInstallLabel}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={
              compact ? 'h-control-sm rounded-sm px-2 text-label-sm' : 'h-6 px-2 text-label-sm'
            }
            onClick={(e) => {
              e.stopPropagation();
              onReveal?.(task.id);
            }}
            data-testid="desktop-download-reveal-btn"
          >
            {compact ? (
              <CircleCheck className="mr-1 size-3.5 text-status-green" aria-hidden="true" />
            ) : (
              <FolderOpen className="size-3" aria-hidden="true" />
            )}
            <span>{t('desktopDownloads.reveal-in-folder')}</span>
          </Button>
          {useMoreMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={
                    compact
                      ? 'h-control-sm rounded-sm px-1.5 text-label-sm text-secondary hover:text-foreground'
                      : 'h-6 px-1.5 text-label-sm text-secondary hover:text-foreground'
                  }
                  onClick={(e) => e.stopPropagation()}
                  title={t('localUpdater.more-actions')}
                  aria-label={t('localUpdater.more-actions')}
                  data-testid="desktop-download-more-btn"
                >
                  <MoreHorizontal className="size-3.5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="min-w-[11rem]"
                onClick={(e) => e.stopPropagation()}
              >
                {canRunHook && (
                  <DropdownMenuItem
                    disabled={isRunningHook}
                    onSelect={() => onRunHook?.()}
                    data-testid="desktop-download-run-hook-btn"
                  >
                    {isRunningHook ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Terminal className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('localUpdater.run-update-command')}</span>
                  </DropdownMenuItem>
                )}
                {canMarkInstalled && (
                  <DropdownMenuItem
                    onSelect={() => onMarkInstalled?.()}
                    data-testid="desktop-download-mark-installed-btn"
                  >
                    <Check className="size-3.5" aria-hidden="true" />
                    <span>{t('localUpdater.mark-as-installed')}</span>
                  </DropdownMenuItem>
                )}
                {canRedownload && (
                  <DropdownMenuItem
                    onSelect={() => onRedownload?.()}
                    data-testid="desktop-download-redownload-btn"
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                    <span>{t('desktopDownloads.redownload')}</span>
                  </DropdownMenuItem>
                )}
                {canRollback && (
                  <>
                    {hasMenuItemsBeforeRollback && <DropdownMenuSeparator />}
                    <DropdownMenuItem
                      disabled={isRollingBack}
                      onSelect={() => onRollback?.()}
                      className="text-destructive focus:text-destructive [&>svg]:text-destructive"
                      data-testid="desktop-download-rollback-btn"
                    >
                      <RotateCcw className="size-3.5" aria-hidden="true" />
                      <span>{rollbackMenuLabel}</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            canRedownload && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={
                  compact
                    ? 'h-control-sm rounded-sm px-1.5 text-label-sm text-secondary hover:text-foreground'
                    : 'h-6 px-1.5 text-label-sm text-secondary hover:text-foreground'
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onRedownload?.();
                }}
                title={t('desktopDownloads.redownload')}
                aria-label={t('desktopDownloads.redownload')}
                data-testid="desktop-download-redownload-btn"
              >
                <Download className="size-3.5" aria-hidden="true" />
              </Button>
            )
          )}
        </div>
        {renderUpdateLogCard()}
      </div>
    );
  }

  if (task?.status === 'failed') {
    const errorLabel =
      task.checksumStatus === 'mismatch'
        ? t('desktopDownloads.checksum-mismatch')
        : task.errorCode
          ? formatDesktopDownloadError(task.errorCode, task.errorMeta, task.error, t)
          : task.error || t('desktopDownloads.failed');

    return (
      <div
        className="inline-flex items-center justify-end gap-1.5"
        data-testid="desktop-download-failed-group"
        onClick={(e) => e.stopPropagation()}
      >
        {showInlineError && (
          <span
            className={`${compact ? 'max-w-[110px]' : 'max-w-[160px]'} truncate text-label-sm text-destructive`}
            title={errorLabel}
            data-testid="desktop-download-error-text"
          >
            {errorLabel}
          </span>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={
            compact ? 'h-control-sm rounded-sm px-2 text-label-sm' : 'h-6 px-2 text-label-sm'
          }
          onClick={(e) => {
            e.stopPropagation();
            onRetry?.(task.id);
          }}
          data-testid="desktop-download-retry-btn"
        >
          <RefreshCw className="mr-1 size-3" aria-hidden="true" />
          <span>{t('desktopDownloads.retry')}</span>
        </Button>
      </div>
    );
  }

  return <>{idleSlot}</>;
};

export default DesktopAssetDownloadControl;
