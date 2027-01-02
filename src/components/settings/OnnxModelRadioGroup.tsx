import React from 'react';
import {
  AlertTriangle,
  CircleCheckBig,
  Download,
  LoaderCircle,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import type { TranslateFn } from '../../i18n/useT';
import type {
  ElectronOnnxDownloadProgress,
  ElectronOnnxModelStatus,
} from '../../types/electron-desktop-extensions';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { ProgressBar } from '../ui/progress-bar';
import { SettingsNotice } from './SettingsPrimitives';

export interface OnnxModelPresetItem {
  id: string;
  displayName: string;
  dimensions?: number;
  sizeMB: number;
  recommended?: boolean;
  languagesKey: string;
  descriptionKey: string;
}

export interface OnnxModelRadioGroupProps {
  presets: readonly OnnxModelPresetItem[];
  selectedModelId: string;
  onSelect: (modelId: string) => void;
  radioGroupName: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  onnxModels: ElectronOnnxModelStatus[];
  onnxDownloadProgress: Record<string, ElectronOnnxDownloadProgress>;
  busyModelId: string | null;
  onnxAvailable: boolean;
  onDownload: (modelId: string) => void;
  onCancelDownload: (modelId: string) => void;
  onDelete: (modelId: string) => void;
  formatDiskBytes: (bytes: number | undefined) => string;
  t: TranslateFn;
}

const RADIO_NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);

export const OnnxModelRadioGroup: React.FC<OnnxModelRadioGroupProps> = ({
  presets,
  selectedModelId,
  onSelect,
  radioGroupName,
  ariaLabel,
  ariaLabelledBy,
  onnxModels,
  onnxDownloadProgress,
  busyModelId,
  onnxAvailable,
  onDownload,
  onCancelDownload,
  onDelete,
  formatDiskBytes,
  t,
}) => {
  const onnxModelById = React.useMemo(
    () => new Map(onnxModels.map((item) => [item.id, item])),
    [onnxModels],
  );

  const selectedIndex = presets.findIndex((preset) => preset.id === selectedModelId);
  const focusableIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const handleGroupKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!RADIO_NAV_KEYS.has(event.key)) return;
      const buttons = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="radio"][data-onnx-model-id]',
        ),
      );
      if (buttons.length === 0) return;

      const currentIndex = buttons.findIndex((button) => button === document.activeElement);
      let nextIndex: number;
      if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = buttons.length - 1;
      } else {
        const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
        const baseIndex = currentIndex === -1 ? focusableIndex : currentIndex;
        nextIndex = (baseIndex + (forward ? 1 : -1) + buttons.length) % buttons.length;
      }

      const nextButton = buttons[nextIndex];
      const nextModelId = nextButton?.dataset.onnxModelId;
      if (nextModelId) {
        onSelect(nextModelId);
      }
      event.preventDefault();
      nextButton?.focus();
    },
    [focusableIndex, onSelect],
  );

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onKeyDown={handleGroupKeyDown}
      className="space-y-2"
    >
      {presets.map((preset, index) => {
        const isSelected = selectedModelId === preset.id;
        const status = onnxModelById.get(preset.id);
        const downloaded = Boolean(status?.downloaded);
        const progress = onnxDownloadProgress[preset.id];
        const isDownloading = Boolean(
          progress && (progress.status === 'downloading' || progress.status === 'verifying'),
        );
        const hasDownloadError = progress?.status === 'error';
        const isBusy = busyModelId === preset.id;

        return (
          <div
            key={preset.id}
            className={`rounded-md p-3 transition-[background-color,box-shadow] duration-micro ease-out-subtle ${
              isSelected
                ? 'bg-fill-selected shadow-elev-0 ring-1 ring-primary/40'
                : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover/60'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <button
                type="button"
                role="radio"
                aria-checked={isSelected}
                tabIndex={index === focusableIndex ? 0 : -1}
                data-onnx-model-id={preset.id}
                name={radioGroupName}
                onClick={() => onSelect(preset.id)}
                className="flex min-w-0 flex-1 flex-col items-start rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-label font-medium text-foreground">
                    {preset.displayName}
                  </span>
                  {preset.recommended && (
                    <Badge variant="secondary">{t('vectorSearchSettings.recommended')}</Badge>
                  )}
                  {preset.dimensions ? (
                    <Badge variant="outline" className="tabular-nums">
                      {preset.dimensions}d
                    </Badge>
                  ) : null}
                  <Badge variant="outline" className="tabular-nums">
                    ~{preset.sizeMB} MB
                  </Badge>
                  {downloaded ? (
                    <Badge variant="secondary" className="text-status-green">
                      <CircleCheckBig className="mr-1 size-3" aria-hidden="true" />
                      {t('vectorSearchSettings.model-downloaded')}
                    </Badge>
                  ) : (
                    <Badge variant="outline">
                      {t('vectorSearchSettings.model-not-downloaded')}
                    </Badge>
                  )}
                </div>
                <p className="mt-1 text-label-sm text-secondary">
                  {t(`vectorSearchSettings.${preset.languagesKey}`)} ·{' '}
                  {t(`vectorSearchSettings.${preset.descriptionKey}`)}
                </p>
              </button>

              <div className="flex shrink-0 items-center gap-1.5">
                {isDownloading ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onCancelDownload(preset.id)}
                  >
                    <Square className="size-3.5" aria-hidden="true" />
                    <span>{t('vectorSearchSettings.cancel-download')}</span>
                  </Button>
                ) : downloaded ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isBusy || !onnxAvailable}
                    aria-busy={isBusy}
                    onClick={() => onDelete(preset.id)}
                  >
                    {isBusy ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('vectorSearchSettings.delete-model')}</span>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isBusy || !onnxAvailable}
                    aria-busy={isBusy}
                    onClick={() => onDownload(preset.id)}
                  >
                    {isBusy ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="size-3.5" aria-hidden="true" />
                    )}
                    <span>{t('vectorSearchSettings.download-model')}</span>
                  </Button>
                )}
              </div>
            </div>

            {isDownloading && progress && (
              <div className="mt-2.5 space-y-1">
                <div className="flex items-center justify-between text-label-sm text-secondary">
                  <span className="truncate">
                    {progress.status === 'verifying'
                      ? t('vectorSearchSettings.verifying-model-checksum')
                      : `${progress.file} (${progress.fileIndex}/${progress.totalFiles})`}
                  </span>
                  <span className="tabular-nums text-tertiary">{progress.percent}%</span>
                </div>
                <ProgressBar
                  value={progress.percent}
                  max={100}
                  mode="scale"
                  ariaLabel={preset.displayName}
                  ariaValueText={`${preset.displayName} ${progress.percent}%`}
                />
              </div>
            )}

            {hasDownloadError && (
              <SettingsNotice
                tone="destructive"
                className="mt-2.5"
                icon={<AlertTriangle className="size-4" aria-hidden="true" />}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isBusy || !onnxAvailable}
                    onClick={() => onDownload(preset.id)}
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    <span>{t('vectorSearchSettings.retry-download')}</span>
                  </Button>
                }
              >
                <span>{progress.error || t('vectorSearchSettings.model-download-failed')}</span>
              </SettingsNotice>
            )}

            {downloaded && status && status.diskBytes > 0 && (
              <p className="mt-1.5 text-label-sm text-tertiary tabular-nums">
                {t('vectorSearchSettings.model-disk-usage', {
                  size: formatDiskBytes(status.diskBytes),
                })}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
};
