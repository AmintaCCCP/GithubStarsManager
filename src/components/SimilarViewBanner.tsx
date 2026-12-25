import { useT } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import type { SimilarViewStatus } from '../types';
import React from 'react';
import { LoaderCircle, RotateCcw, Search, TriangleAlert, X } from 'lucide-react';
import { Button } from './ui/button';

interface SimilarViewBannerProps {
  anchorRepoName: string;
  status?: SimilarViewStatus;
  onReset: () => void;
  onCancel?: () => void;
  language: AppLanguage;
}

const ANCHOR_SENTINEL = '\uE000';

const renderAnchoredSentence = (template: string, anchorRepoName: string) => {
  const parts = template.split(ANCHOR_SENTINEL);
  if (parts.length !== 2) {
    return template;
  }
  return (
    <>
      <span>{parts[0]}</span>
      <span className="font-medium text-foreground">{anchorRepoName}</span>
      <span>{parts[1]}</span>
    </>
  );
};

/**
 * 相似仓库视图顶部横幅：展示当前锚点仓库名与查找状态（加载中 / 结果就绪 / 失败），
 * 并提供"取消查找"或"重置"按钮回到查找相似之前的状态。
 */
export const SimilarViewBanner: React.FC<SimilarViewBannerProps> = ({
  anchorRepoName,
  status = 'ready',
  onReset,
  onCancel,
}) => {
  const t = useT('app');
  const isLoading = status === 'loading';
  const isError = status === 'error';

  return (
    <div
      data-similar-status={status}
      role={isLoading ? 'status' : undefined}
      aria-live={isLoading ? 'polite' : undefined}
      className={
        isError
          ? 'flex items-center justify-between gap-3 rounded-lg bg-destructive-tint px-3.5 py-2.5 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--destructive-solid)_28%,transparent)]'
          : 'flex items-center justify-between gap-3 rounded-lg bg-accent-tint px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--accent-tint-strong)]'
      }
    >
      <div className="flex min-w-0 items-center gap-2">
        {isLoading ? (
          <LoaderCircle
            className="size-3.5 shrink-0 animate-spin text-accent-text"
            aria-hidden="true"
          />
        ) : isError ? (
          <TriangleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
        ) : (
          <Search className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
        )}
        <p className="truncate text-label text-secondary">
          {isLoading ? (
            renderAnchoredSentence(
              t('similarViewBanner.finding-similar-repositories', { repo: ANCHOR_SENTINEL }),
              anchorRepoName,
            )
          ) : isError ? (
            renderAnchoredSentence(
              t('similarViewBanner.failed-similar-repositories', { repo: ANCHOR_SENTINEL }),
              anchorRepoName,
            )
          ) : (
            <>
              <span>{t('similarViewBanner.viewing-similar-repositories-of')}</span>
              <span className="font-medium text-foreground">{anchorRepoName}</span>
              <span>{t('similarViewBanner.text', { defaultValue: '' })}</span>
            </>
          )}
        </p>
      </div>
      {isLoading ? (
        <Button
          type="button"
          variant="outline"
          size="md"
          onClick={onCancel ?? onReset}
          className="h-control shrink-0 gap-1.5 rounded-md"
        >
          <X className="size-3.5" aria-hidden="true" />
          {t('similarViewBanner.cancel-search')}
        </Button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="md"
          onClick={onReset}
          className="h-control shrink-0 gap-1.5 rounded-md"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          {t('similarViewBanner.reset')}
        </Button>
      )}
    </div>
  );
};
