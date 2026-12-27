import React, { useEffect, useState } from 'react';
import {
  Check,
  CircleAlert,
  CircleCheck,
  Copy,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import type { DesktopDownloadTask } from '../hooks/useReleaseArtifactActions';
import { formatFileSize } from '../utils/formatBytes';
import { Button } from './ui/button';

function formatShortSha256(hash: string): string {
  return hash.length > 8 ? `${hash.slice(0, 8)}…` : hash;
}

export interface DesktopAssetChecksumBadgeProps {
  task?: DesktopDownloadTask;
  /** 未下载前即可同步获知的期望 SHA-256（例如 GitHub 原生 digest 或正文内联哈希） */
  knownExpectedSha256?: string | null;
  /** 是否在未提供校验源且尚未下载完成时也展示「无校验源」提示 */
  showUnverifiedWhenIdle?: boolean;
}

export const DesktopAssetChecksumBadge: React.FC<DesktopAssetChecksumBadgeProps> = ({
  task,
  knownExpectedSha256,
  showUnverifiedWhenIdle = false,
}) => {
  const t = useT('releases');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = (e: React.MouseEvent<HTMLButtonElement>, value: string) => {
    e.stopPropagation();
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard
        .writeText(value)
        .then(() => setCopied(true))
        .catch(() => {});
    }
  };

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
          <button
            type="button"
            onClick={(e) => handleCopy(e, hash)}
            className="inline-flex items-center rounded-xs p-0.5 text-tertiary hover:bg-fill-hover hover:text-foreground"
            title={
              copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')
            }
            aria-label={
              copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')
            }
          >
            {copied ? (
              <Check className="size-3 text-success" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
          </button>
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
            <button
              type="button"
              onClick={(e) => handleCopy(e, hash)}
              className="inline-flex items-center rounded-xs p-0.5 text-tertiary hover:bg-fill-hover hover:text-foreground"
              title={
                copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')
              }
              aria-label={
                copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')
              }
            >
              {copied ? (
                <Check className="size-3 text-success" aria-hidden="true" />
              ) : (
                <Copy className="size-3" aria-hidden="true" />
              )}
            </button>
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
        <button
          type="button"
          onClick={(e) => handleCopy(e, knownExpectedSha256)}
          className="inline-flex items-center rounded-xs p-0.5 text-tertiary hover:bg-fill-hover hover:text-foreground"
          title={copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')}
          aria-label={
            copied ? t('desktopDownloads.checksum-copied') : t('desktopDownloads.copy-sha256')
          }
        >
          {copied ? (
            <Check className="size-3 text-success" aria-hidden="true" />
          ) : (
            <Copy className="size-3" aria-hidden="true" />
          )}
        </button>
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
  /** 紧凑模式（用于表格列或备选列表行，按钮更紧凑） */
  compact?: boolean;
  /** 是否在下载中展示速率（宽行如 ReleaseCard / 首选推荐开启） */
  showSpeed?: boolean;
  /** 是否在完成态展示「已完成」文字前缀 */
  showCompletedLabel?: boolean;
  /** 失败态是否展示行内错误原因（默认 true） */
  showInlineError?: boolean;
  onCancel?: (taskId: string) => void;
  onRetry?: (taskId: string) => void;
  onReveal?: (taskId: string) => void;
  onRedownload?: () => void;
  /** 未处于桌面任务（idle / canceled）时渲染的默认下载按钮 */
  idleSlot: React.ReactNode;
}

export const DesktopAssetDownloadControl: React.FC<DesktopAssetDownloadControlProps> = ({
  task,
  compact = false,
  showSpeed = false,
  showCompletedLabel = false,
  showInlineError = true,
  onCancel,
  onRetry,
  onReveal,
  onRedownload,
  idleSlot,
}) => {
  const t = useT('releases');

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
    return (
      <div
        className="inline-flex items-center justify-end gap-1"
        data-testid="desktop-download-completed-group"
        onClick={(e) => e.stopPropagation()}
      >
        {showCompletedLabel && (
          <span className="mr-1 text-label-sm text-success">{t('desktopDownloads.completed')}</span>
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
        {onRedownload && (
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
              onRedownload();
            }}
            title={t('desktopDownloads.redownload')}
            aria-label={t('desktopDownloads.redownload')}
            data-testid="desktop-download-redownload-btn"
          >
            <Download className="size-3.5" aria-hidden="true" />
          </Button>
        )}
      </div>
    );
  }

  if (task?.status === 'failed') {
    const errorLabel =
      task.checksumStatus === 'mismatch'
        ? t('desktopDownloads.checksum-mismatch')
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
            title={task.error || errorLabel}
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
