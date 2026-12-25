import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import React, { useEffect, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { Modal } from './Modal';
import { SocialFollowListCard } from './SocialFollowListCard';
import { useTelegramProbe } from '../features/discovery/hooks/useTelegramProbe';
import { normalizeTelegramChannelInput } from '../utils/telegramFollows';

interface TelegramSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Telegram 频道的配置弹窗：关注频道列表（可增删）与真实"测试连接"。
 * 数据由应用内置抓取器直连 t.me 公开预览获取（桌面版走主进程、网页端走
 * 服务端），无需用户配置任何第三方实例。
 */
export const TelegramSettingsModal: React.FC<TelegramSettingsModalProps> = ({
  isOpen,
  onClose,
}) => {
  const telegramFollows = useAppStore((state) => state.telegramFollows);
  const addTelegramFollow = useAppStore((state) => state.addTelegramFollow);
  const removeTelegramFollow = useAppStore((state) => state.removeTelegramFollow);
  const probeState = useTelegramProbe();

  const t = useT('plugins');
  const [hasFollowDraft, setHasFollowDraft] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setHasFollowDraft(false);
    }
  }, [isOpen]);

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('telegramSettingsModal.telegram-channels-settings')}
      maxWidth="max-w-2xl"
      hasUnsavedChanges={hasFollowDraft}
      scrollable
      footer={({ requestClose }) => (
        <div className="flex justify-end">
          <Button type="button" variant="secondary" onClick={requestClose}>
            {t('telegramSettingsModal.done')}
          </Button>
        </div>
      )}
    >
      <div className="space-y-4">
        <div className="rounded-md border border-subtle bg-sunken px-3.5 py-2.5 text-label text-secondary">
          {t('telegramSettingsModal.refreshing-incrementally-pulls-the-latest-messag')}
        </div>

        <SocialFollowListCard
          items={telegramFollows.map((follow) => follow.channel)}
          normalizeInput={normalizeTelegramChannelInput}
          onAdd={addTelegramFollow}
          onRemove={removeTelegramFollow}
          profileUrlPrefix="https://t.me/"
          placeholder="https://t.me/geekhub23 / @geekhub23 / geekhub23"
          probeState={probeState}
          onDirtyChange={setHasFollowDraft}
          labels={{
            title: t('telegramSettingsModal.follow-list'),
            description: t(
              'telegramSettingsModal.accepts-a-t-me-channel-url-name-or-a-bare-channe',
            ),
            invalidAdd: t('telegramSettingsModal.enter-a-valid-channel-name-e-g-https-t-me-geekhu'),
            duplicate: t('telegramSettingsModal.this-channel-is-already-in-the-list'),
            added: t('telegramSettingsModal.channel-added-to-the-follow-list'),
            unfollowed: (channel) => t('telegramSettingsModal.unfollowed-v1', { v1: channel }),
            invalidProbe: t('telegramSettingsModal.enter-a-valid-channel-name'),
            emptyProbe: t('telegramSettingsModal.fill-in-or-add-a-channel-to-test-first'),
            probeTitle: t('telegramSettingsModal.fetch-a-channel-preview-once-to-verify-the-pipel'),
            probing: t('telegramSettingsModal.testing'),
            testConnection: t('telegramSettingsModal.test-connection'),
            inputAriaLabel: t('telegramSettingsModal.channel-name'),
            addButton: t('telegramSettingsModal.add'),
            emptyState: t('telegramSettingsModal.no-followed-channels-yet'),
            unfollowTitle: t('telegramSettingsModal.unfollow'),
            unfollowAriaLabel: (channel) => t('telegramSettingsModal.unfollow-v1', { v1: channel }),
          }}
        />
      </div>
    </Modal>
  );
};
