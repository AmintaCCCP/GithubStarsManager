import { useT } from '../../../i18n/useT';
import { useCallback, useEffect, useState } from 'react';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { fetchWeeklyIssueBody } from '../../../services/weeklyIssuesService';
import type { WeeklyStoredIssue } from '../../../services/weeklyIssuesStorage';
import { useAppStore } from '../../../store/useAppStore';
import { toUserFacingError } from '../../../utils/userFacingError';

/**
 * "查看原贴"弹窗的正文加载：优先本地同步缓存，缺失时实时拉取兜底。
 * 业务服务调用收敛在 feature hook 层，视图组件不得直接依赖 services。
 */
export const useWeeklyIssueBody = (issueNumber: number, enabled: boolean) => {
  const githubToken = useAppStore((state) => state.githubToken);
  const language = useAppStore((state) => state.language);
  const t = useT('discovery');
  const [issueData, setIssueData] = useState<WeeklyStoredIssue | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const retry = useCallback(() => {
    setRetryTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    if (!enabled || !issueNumber) return;
    let cancelled = false;
    setIssueData(null);
    setError(null);
    setLoading(true);
    const load = async () => {
      // 缓存命中无需 token（logout 不清周刊缓存）；仅在缓存未命中且有 token 时才建 API 回源
      try {
        const api = githubToken ? createGitHubApiService(githubToken) : null;
        const result = await fetchWeeklyIssueBody(api, issueNumber);
        if (!cancelled) {
          setIssueData(result);
          if (!result?.body) {
            setError(
              githubToken
                ? t('useWeeklyIssueBody.no-content-available')
                : t('useWeeklyIssueBody.github-token-not-found'),
            );
          }
        }
      } catch (err) {
        console.error('Failed to load weekly issue body:', err);
        if (!cancelled) {
          setError(
            toUserFacingError(err, language, {
              fallback: t('useWeeklyIssueBody.failed-to-load-content-please-check-your-network'),
            }),
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, issueNumber, githubToken, language, retryTick, t]);

  return { issueData, loading, error, retry };
};
