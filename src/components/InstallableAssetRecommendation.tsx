import { useT } from '../i18n/useT';
import React, { useMemo } from 'react';
import { CircleCheck, Download, Info, ShieldQuestionMark } from 'lucide-react';
import type { Release } from '../types';
import type { InstallableArchitecture } from '../types/installableAsset';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { getPlatformDisplayName, getPlatformIcon } from './platformMeta';
import { buildReleaseDownloadLinks, type ReleaseDownloadLink } from '../utils/releaseDownloadLinks';
import { detectInstallableAssets } from '../utils/installableAssets';
import { formatFileSize } from '../utils/formatBytes';
import {
  computeRpcDownloadKey,
  getSyncExpectedSha256ForAsset,
  type DesktopDownloadTask,
} from '../hooks/useReleaseArtifactActions';
import { useDeviceTarget } from '../hooks/useDeviceTarget';
import {
  DesktopAssetChecksumBadge,
  DesktopAssetDownloadControl,
} from './DesktopAssetDownloadControl';

/**
 * 「这台设备能装哪个资产」的内置推荐块。
 *
 * 与插件提供的 `ReleasePluginRecommendations` 的关系：那个是插件能力（需要用户点击分析、
 * 结果由插件负责），这里是 Core 的确定性识别，无需插件、不联网、每次渲染即得。
 * 两者互不替代，可以同时出现——插件可以基于 Health/资产事实给出自己的主观推荐。
 *
 * 明确不做的事（roadmap §5.3）：
 * - 不自动下载、不自动运行安装程序；必须用户点击。
 * - 不声称安装包安全——只说明「按文件名识别为适配当前设备」。
 * - 不隐藏其他资产：识别不出来或平台不匹配的资产仍在下方资产表中可手动下载。
 */
interface InstallableAssetRecommendationProps {
  release: Release;
  downloadStates?: Record<string, 'idle' | 'sending' | 'sent'>;
  /** 复用 Release 资产表同一条下载链路（RPC / 认证下载 / 后端代理 / 桌面内置下载）。 */
  onDownload: (link: ReleaseDownloadLink) => void;
  desktopTasksByKey?: Map<string, DesktopDownloadTask>;
  preparingKeys?: ReadonlySet<string>;
  onCancelDesktopDownload?: (taskId: string) => void;
  onCancelPreparingDesktopDownload?: (key: string) => void;
  onSkipChecksumDesktopDownload?: (link: ReleaseDownloadLink) => void;
  onReverifyDesktopChecksum?: (taskId: string) => void;
  reverifyingTaskIds?: ReadonlySet<string>;
  onRetryDesktopDownload?: (taskId: string) => void;
  onRevealDesktopDownload?: (taskId: string) => void;
}

const ARCHITECTURE_LABELS: Record<InstallableArchitecture, string> = {
  x64: 'x64',
  arm64: 'arm64',
  x86: 'x86',
  arm: 'ARM',
  universal: 'Universal',
};

export const InstallableAssetRecommendation: React.FC<InstallableAssetRecommendationProps> = ({
  release,
  downloadStates = {},
  onDownload,
  desktopTasksByKey,
  preparingKeys,
  onCancelDesktopDownload,
  onCancelPreparingDesktopDownload,
  onSkipChecksumDesktopDownload,
  onReverifyDesktopChecksum,
  reverifyingTaskIds,
  onRetryDesktopDownload,
  onRevealDesktopDownload,
}) => {
  const t = useT('app');

  const { platform, architecture, architectureSettled } = useDeviceTarget();

  // 架构拿不到时不传 architecture —— 跳过架构过滤，并列展示候选而不是猜一个。
  const detection = useMemo(
    () =>
      detectInstallableAssets(release.assets, {
        platform: platform ?? undefined,
        architecture,
      }),
    [release.assets, platform, architecture],
  );

  // 识别结果只带 assetId，下载仍走既有 link 模型，避免第二套下载逻辑。
  const linksByAssetId = useMemo(() => {
    const map = new Map<number, ReleaseDownloadLink>();
    for (const link of buildReleaseDownloadLinks(release)) {
      if (link.assetId !== undefined) map.set(link.assetId, link);
    }
    return map;
  }, [release]);

  if (detection.matches.length === 0) return null;

  const [best, ...alternatives] = detection.matches;
  const bestLink = linksByAssetId.get(best.assetId);
  const bestKey = bestLink ? computeRpcDownloadKey(bestLink) : null;
  const bestDownloadState = bestKey ? (downloadStates[bestKey] ?? 'idle') : 'idle';
  const bestDesktopTask = bestKey ? desktopTasksByKey?.get(bestKey) : undefined;
  const bestProgressPct =
    bestDesktopTask && bestDesktopTask.totalBytes > 0
      ? Math.min(
          100,
          Math.round((bestDesktopTask.receivedBytes / bestDesktopTask.totalBytes) * 100),
        )
      : null;
  const PlatformIcon = getPlatformIcon(best.platform);
  // 平台未知时不要声称「适配当前设备」：此时候选是并列的全部平台，不是设备匹配结果。
  const platformKnown = platform !== null;
  // 架构探测结束前禁用下载：否则可能在探测完成前下到错误架构的包。
  const downloadEnabled = architectureSettled;

  const describe = (match: typeof best) => {
    // 平台显示名复用 platformMeta，避免再维护一份平台名表。
    const parts = [getPlatformDisplayName(match.platform)];
    if (match.architecture) parts.push(ARCHITECTURE_LABELS[match.architecture]);
    parts.push(match.packageType);
    return parts.join(' · ');
  };

  let deviceSummary: string;
  if (!platformKnown) {
    deviceSummary = t('installableAssetRecommendation.platform-not-detected');
  } else if (!architectureSettled) {
    deviceSummary = t('installableAssetRecommendation.detecting-architecture');
  } else {
    deviceSummary = `${getPlatformDisplayName(platform)}${architecture ? ` · ${ARCHITECTURE_LABELS[architecture]}` : ''}`;
  }

  return (
    <section
      className="mb-3 rounded-lg border border-default bg-raised px-3.5 py-3"
      data-testid="installable-asset-recommendation"
      aria-label={
        platformKnown
          ? t('installableAssetRecommendation.assets-for-this-device')
          : t('installableAssetRecommendation.installable-candidates')
      }
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-label font-semibold text-foreground">
          {platformKnown
            ? t('installableAssetRecommendation.matches-this-device')
            : t('installableAssetRecommendation.installable-candidates')}
        </h3>
        <span className="text-label-sm text-tertiary tabular-nums">{deviceSummary}</span>
        <Badge
          variant="secondary"
          className="h-5 rounded-xs border-0 px-1.5 text-caption font-medium"
        >
          {t(`installableAssetRecommendation.confidence-${best.confidence}`)}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <PlatformIcon className="size-4 shrink-0 text-secondary" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-label font-medium text-foreground" title={best.fileName}>
              {best.fileName}
            </p>
            <p className="truncate text-label-sm text-secondary tabular-nums">
              {describe(best)} · {formatFileSize(best.size)}
            </p>
          </div>
        </div>
        <DesktopAssetDownloadControl
          task={bestDesktopTask}
          isPreparing={bestKey ? preparingKeys?.has(bestKey) : false}
          showSpeed
          showInlineError={false}
          onCancelPreparing={() => {
            if (bestKey) onCancelPreparingDesktopDownload?.(bestKey);
          }}
          onSkipChecksum={() => {
            if (bestLink) onSkipChecksumDesktopDownload?.(bestLink);
          }}
          onCancel={onCancelDesktopDownload}
          onRetry={onRetryDesktopDownload}
          onReveal={onRevealDesktopDownload}
          onRedownload={bestLink && downloadEnabled ? () => onDownload(bestLink) : undefined}
          idleSlot={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!bestLink || !downloadEnabled || bestDownloadState !== 'idle'}
              onClick={() => bestLink && onDownload(bestLink)}
            >
              <Download className="size-3.5" aria-hidden="true" />
              {t('installableAssetRecommendation.download-this-build')}
            </Button>
          }
        />
      </div>

      <DesktopAssetChecksumBadge
        task={bestDesktopTask}
        knownExpectedSha256={
          bestLink
            ? getSyncExpectedSha256ForAsset(release, {
                name: bestLink.name,
                assetId: bestLink.assetId,
                digest: bestLink.digest,
              })
            : null
        }
        onReverify={onReverifyDesktopChecksum}
        isReverifying={Boolean(bestDesktopTask && reverifyingTaskIds?.has(bestDesktopTask.id))}
      />

      {bestDesktopTask?.status === 'downloading' && (
        <div className="mt-2 space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
            <div
              className="h-full rounded-full bg-accent-solid transition-[width] duration-150"
              style={{ width: `${bestProgressPct ?? 15}%` }}
            />
          </div>
        </div>
      )}
      {bestDesktopTask?.status === 'failed' && bestDesktopTask.error && (
        <p className="mt-1.5 text-caption text-destructive">{bestDesktopTask.error}</p>
      )}
      {bestDesktopTask?.status === 'completed' && (
        <p className="mt-1.5 flex items-center gap-1 text-caption text-success">
          <CircleCheck className="size-3.5" aria-hidden="true" />
          <span>{t('releases:desktopDownloads.completed')}</span>
        </p>
      )}

      {alternatives.length > 0 && (
        <div className="mt-2.5 border-t border-subtle pt-2.5">
          <p className="mb-1.5 text-label-sm text-tertiary tabular-nums">
            {t('installableAssetRecommendation.other-candidates-v1', { v1: alternatives.length })}
          </p>
          <ul className="space-y-1.5">
            {alternatives.map((match) => {
              const link = linksByAssetId.get(match.assetId);
              const altKey = link ? computeRpcDownloadKey(link) : null;
              const downloadState = altKey ? (downloadStates[altKey] ?? 'idle') : 'idle';
              const altDesktopTask = altKey ? desktopTasksByKey?.get(altKey) : undefined;
              const altProgressPct =
                altDesktopTask && altDesktopTask.totalBytes > 0
                  ? Math.min(
                      100,
                      Math.round((altDesktopTask.receivedBytes / altDesktopTask.totalBytes) * 100),
                    )
                  : null;
              return (
                <li key={match.assetId} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="min-w-0 truncate text-label-sm text-foreground"
                      title={match.fileName}
                    >
                      {match.fileName}
                      <span className="ml-1.5 text-tertiary tabular-nums">
                        {describe(match)} · {formatFileSize(match.size)}
                      </span>
                    </span>
                    <DesktopAssetDownloadControl
                      task={altDesktopTask}
                      isPreparing={altKey ? preparingKeys?.has(altKey) : false}
                      compact
                      showSpeed
                      onCancelPreparing={() => {
                        if (altKey) onCancelPreparingDesktopDownload?.(altKey);
                      }}
                      onSkipChecksum={() => {
                        if (link) onSkipChecksumDesktopDownload?.(link);
                      }}
                      onCancel={onCancelDesktopDownload}
                      onRetry={onRetryDesktopDownload}
                      onReveal={onRevealDesktopDownload}
                      onRedownload={link && downloadEnabled ? () => onDownload(link) : undefined}
                      idleSlot={
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={!link || !downloadEnabled || downloadState !== 'idle'}
                          onClick={() => link && onDownload(link)}
                        >
                          {t('installableAssetRecommendation.download')}
                        </Button>
                      }
                    />
                  </div>
                  <DesktopAssetChecksumBadge
                    task={altDesktopTask}
                    knownExpectedSha256={
                      link
                        ? getSyncExpectedSha256ForAsset(release, {
                            name: link.name,
                            assetId: link.assetId,
                            digest: link.digest,
                          })
                        : null
                    }
                    onReverify={onReverifyDesktopChecksum}
                    isReverifying={Boolean(
                      altDesktopTask && reverifyingTaskIds?.has(altDesktopTask.id),
                    )}
                  />
                  {altDesktopTask?.status === 'downloading' && (
                    <div className="h-1 w-full overflow-hidden rounded-full bg-sunken">
                      <div
                        className="h-full rounded-full bg-accent-solid transition-[width] duration-150"
                        style={{ width: `${altProgressPct ?? 15}%` }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p className="mt-2.5 flex items-start gap-1.5 text-label-sm text-tertiary">
        <ShieldQuestionMark className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span>
          {t('installableAssetRecommendation.detected-from-filenames-and-release-metadata-no')}
        </span>
      </p>

      {detection.excluded.length > 0 && (
        <p className="mt-1 flex items-start gap-1.5 text-label-sm text-tertiary tabular-nums">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {t('installableAssetRecommendation.excluded-v1-asset-s-that-do-not-apply-to-this-de', {
              v1: detection.excluded.length,
            })}
          </span>
        </p>
      )}
    </section>
  );
};

export default InstallableAssetRecommendation;
