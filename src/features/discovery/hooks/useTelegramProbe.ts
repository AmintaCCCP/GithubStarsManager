import { useT } from '../../../i18n/useT';
import { probeTelegramSource } from '../../../services/telegramService';
import { useDiscoveryChannelProbe } from './useDiscoveryChannelProbe';

/**
 * Telegram 频道"测试连接"的编排 hook：真实抓取一个频道最新页并解析，
 * 返回可展示的结果（消息数/仓库链接数或错误）。View 不直接触达服务。
 */
export const useTelegramProbe = () => {
  const t = useT('discovery');

  return useDiscoveryChannelProbe({
    runProbe: async (channel) => {
      const result = await probeTelegramSource(channel);
      return {
        ok: result.ok,
        itemCount: result.messageCount,
        repoCount: result.repoCount,
        error: result.error,
      };
    },
    formatSuccess: (messageCount, repoCount) =>
      t('useTelegramProbe.connected-parsed-messagecount-channel-messages-w', {
        messageCount: String(messageCount),
        repoCount: String(repoCount),
      }),
    formatFailure: (error) => t('useTelegramProbe.failed-error', { error }),
  });
};
