import { useT } from '../../../i18n/useT';
import { probeXTweetSource } from '../../../services/xTweetService';
import { useAppStore } from '../../../store/useAppStore';
import { useDiscoveryChannelProbe } from './useDiscoveryChannelProbe';

/**
 * X 推文频道"测试连接"的编排 hook：真实抓取一位博主主页并解析，
 * 返回可展示的结果（推文数/仓库链接数或错误）。View 不直接触达服务。
 */
export const useXTweetProbe = () => {
  const t = useT('discovery');

  return useDiscoveryChannelProbe({
    runProbe: async (handle) => {
      const auth = useAppStore.getState().xTweetAuth;
      const result = await probeXTweetSource(handle, undefined, auth);
      return {
        ok: result.ok,
        itemCount: result.tweetCount,
        repoCount: result.repoCount,
        error: result.error,
      };
    },
    formatSuccess: (tweetCount, repoCount) =>
      t('useXTweetProbe.connected-parsed-tweetcount-tweets-with-repocoun', {
        tweetCount: String(tweetCount),
        repoCount: String(repoCount),
      }),
    formatFailure: (error) => t('useXTweetProbe.failed-error', { error }),
  });
};
