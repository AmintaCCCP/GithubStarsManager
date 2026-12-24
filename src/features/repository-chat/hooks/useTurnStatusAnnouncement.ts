import type { AppLanguage } from '../../../i18n/languages';
import { makeT } from '../../../i18n/useT';
import { useEffect, useRef, useState } from 'react';
import type { RepositoryChatMessage } from '../../../types/repositoryChat';

export type TurnAnnouncementStatus = '' | RepositoryChatMessage['status'];

/**
 * 仅在回答由流式进入终态时产出一次性的屏幕阅读器通报文本。
 * 进入流式状态时先清空旧通报，保证连续两轮回答完成时同一文案也能再次播报。
 */
export const useTurnStatusAnnouncement = (
  lastAssistantStatus: TurnAnnouncementStatus,
  language: AppLanguage,
): string => {
  const [announcement, setAnnouncement] = useState('');
  const previousStatusRef = useRef<TurnAnnouncementStatus>('');

  useEffect(() => {
    const previous = previousStatusRef.current;
    previousStatusRef.current = lastAssistantStatus;
    if (lastAssistantStatus === 'streaming') {
      setAnnouncement('');
      return;
    }
    if (previous !== 'streaming') return;
    const t = makeT(language, 'chat');
    if (lastAssistantStatus === 'complete')
      setAnnouncement(t('useTurnStatusAnnouncement.answer-complete'));
    else if (lastAssistantStatus === 'error')
      setAnnouncement(t('useTurnStatusAnnouncement.answer-generation-failed'));
    else if (lastAssistantStatus === 'aborted')
      setAnnouncement(t('useTurnStatusAnnouncement.generation-stopped'));
  }, [lastAssistantStatus, language]);

  return announcement;
};
