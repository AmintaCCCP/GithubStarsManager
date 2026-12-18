



import { useT } from '../i18n/useT';
import { ListChecks, Star } from 'lucide-react';
import React, { useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '../store/useAppStore';
import { useSearchActions } from '../features/repositories/hooks/useSearchActions';
import { Button } from './ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';

/**
 * 首次登录 / 切换同步范围时，选择同步范围并立即开始同步星标仓库。
 * 必须渲染在已认证的组件树内（例如 App 的已登录 shell），
 * 不能在 LoginScreen 里触发——因为 setUser 后 LoginScreen 会被卸载，弹窗无法显示。
 *
 * 支持按 Escape 或点击关闭按钮退出，默认使用仅同步星标仓库模式。
 */
export const SyncModeChoiceModal: React.FC = () => {
  const {
    syncMode,
    syncModeConfigured,
    setSyncMode,
    setSyncModeConfigured,
    isSyncingStars,
    githubToken,
  } = useAppStore(useShallow((state) => ({
    syncMode: state.syncMode,
    syncModeConfigured: state.syncModeConfigured,
    setSyncMode: state.setSyncMode,
    setSyncModeConfigured: state.setSyncModeConfigured,
    isSyncingStars: state.isSyncingStars,
    githubToken: state.githubToken,
  })));
  const { syncStars } = useSearchActions();

  const t = useT('app');
  const isOpen = !syncModeConfigured;
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const optionClassName = '!h-auto min-h-[68px] w-full items-start justify-start gap-3 whitespace-normal rounded-lg border-0 bg-raised p-3.5 text-left text-foreground shadow-elev-1 transition-[background-color] duration-micro ease-out-subtle hover:bg-fill-hover hover:text-foreground hover:duration-instant';

  const handleChooseSyncMode = (mode: 'stars' | 'stars-and-lists') => {
    setSyncMode(mode);
    setSyncModeConfigured(true);
    if (!isSyncingStars && githubToken) {
      void syncStars(mode === 'stars-and-lists' ? 'stars-and-lists' : 'stars-only');
    }
  };

  const handleDismiss = () => {
    setSyncMode(syncMode || 'stars');
    setSyncModeConfigured(true);
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          handleDismiss();
        }
      }}
    >
      <DialogContent
        showClose
        closeLabel={t('syncModeChoiceModal.close')}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          firstActionRef.current?.focus();
        }}
        className="max-w-md gap-4 rounded-xl border-0 bg-floating p-5 shadow-elev-3"
      >
        <DialogHeader>
          <DialogTitle>{t('syncModeChoiceModal.choose-sync-scope')}</DialogTitle>
          <DialogDescription>
            {t('syncModeChoiceModal.what-should-be-synced-you-can-change-this-anytim')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2.5">
          <Button
            ref={firstActionRef}
            type="button"
            variant="ghost"
            onClick={() => handleChooseSyncMode('stars')}
            className={optionClassName}
          >
            <Star className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden="true" />
            <span>
              <span className="block text-label font-medium text-foreground">{t('syncModeChoiceModal.starred-repos-only')}</span>
              <span className="mt-0.5 block text-label-sm font-normal text-secondary">
                {t('syncModeChoiceModal.sync-all-your-starred-repositories-default-same')}
              </span>
            </span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => handleChooseSyncMode('stars-and-lists')}
            className={optionClassName}
          >
            <ListChecks className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden="true" />
            <span>
              <span className="block text-label font-medium text-foreground">{t('syncModeChoiceModal.starred-repos-lists')}</span>
              <span className="mt-0.5 block text-label-sm font-normal text-secondary">
                {t('syncModeChoiceModal.also-fetch-your-lists-and-categorize-by-tags-unl')}
              </span>
            </span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default SyncModeChoiceModal;
