import React, { useId, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ArrowDownRight, ArrowUpRight, ChevronRight, Sparkles, TrendingUp } from 'lucide-react';
import type { TrendingTimeRange } from '../../../types';
import { useT } from '../../../i18n/useT';
import { getDateFnsLocale } from '../../../i18n/format';
import { useAppStore } from '../../../store/useAppStore';
import { buildTrendingHistory, pickTrendingHighlights } from '../../../utils/trendingSnapshots';
import { formatDistanceToNow } from 'date-fns';

interface TrendingHistoryPanelProps {
  period: TrendingTimeRange;
  platform: string;
}

/**
 * 榜单历史面板（开发守则 §7）。
 *
 * 数据全部来自本地快照：排名变化对比的是**上一天**的记录（同一天刷新多次不算变化），
 * "新增 stars"是我们自己两次记录之间的差值，不是 GitHub 的"本周期新增"——文案里说清楚，
 * 免得用户以为是官方口径。
 *
 * 只有一份快照时（第一天）不渲染：那时所有条目都会被算成"新上榜"，没有信息量。
 */
export const TrendingHistoryPanel: React.FC<TrendingHistoryPanelProps> = ({ period, platform }) => {
  const t = useT('discovery');
  const [isExpanded, setIsExpanded] = useState(false);
  const contentId = useId();
  const { snapshots, appLanguage } = useAppStore(
    useShallow((state) => ({
      snapshots: state.trendingSnapshots,
      appLanguage: state.language,
    })),
  );

  const bucketSize = useMemo(
    () =>
      snapshots.filter((snapshot) => snapshot.period === period && snapshot.platform === platform)
        .length,
    [snapshots, period, platform],
  );

  const rows = useMemo(
    () => buildTrendingHistory(snapshots, period, platform),
    [snapshots, period, platform],
  );
  const highlights = useMemo(() => pickTrendingHighlights(rows, 2), [rows]);

  if (bucketSize < 2 || highlights.length === 0) return null;

  const iconFor = (kind: 'new-entry' | 'rising' | 'falling') => {
    if (kind === 'rising')
      return <ArrowUpRight className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />;
    if (kind === 'falling')
      return <ArrowDownRight className="h-3.5 w-3.5 text-rose-500" aria-hidden="true" />;
    return <Sparkles className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />;
  };

  const labelFor = (kind: 'new-entry' | 'rising' | 'falling') =>
    kind === 'rising'
      ? t('trendingHistoryPanel.rising')
      : kind === 'falling'
        ? t('trendingHistoryPanel.falling')
        : t('trendingHistoryPanel.new-entry');

  return (
    <section
      className="ui-toolbar p-3"
      aria-label={t('trendingHistoryPanel.title')}
      data-testid="trending-history"
    >
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-controls={contentId}
        onClick={() => setIsExpanded((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-solid"
      >
        <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ChevronRight
            className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
              isExpanded ? 'rotate-90' : ''
            }`}
            aria-hidden="true"
          />
          <TrendingUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('trendingHistoryPanel.title')}</span>
          <span className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-[11px] font-normal tabular-nums text-muted-foreground">
            {t('trendingHistoryPanel.summary', { count: highlights.length })}
          </span>
        </span>
        <span className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span>{t('trendingHistoryPanel.hint')}</span>
          <span className="font-medium text-secondary">
            {isExpanded ? t('trendingHistoryPanel.collapse') : t('trendingHistoryPanel.expand')}
          </span>
        </span>
      </button>

      {isExpanded && (
        <div id={contentId} className="mt-2">
          <ul className="grid gap-2 sm:grid-cols-2">
            {highlights.map((highlight) => {
              const row = rows.find(
                (candidate) => candidate.repositoryFullName === highlight.repositoryFullName,
              );
              return (
                <li
                  key={`${highlight.kind}-${highlight.repositoryFullName}`}
                  className="flex items-center gap-2 rounded-md border border-border bg-background/60 px-2 py-1.5"
                  data-testid={`trending-highlight-${highlight.kind}`}
                >
                  {iconFor(highlight.kind)}
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-xs font-medium text-foreground"
                      title={highlight.repositoryFullName}
                    >
                      {highlight.repositoryFullName}
                    </span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {labelFor(highlight.kind)}
                      {highlight.rankChange !== null ? ` ${Math.abs(highlight.rankChange)}` : ''}
                      {row
                        ? ` · ${t('trendingHistoryPanel.streak-days', { v1: row.streakDays })}`
                        : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    #{highlight.rank}
                  </span>
                </li>
              );
            })}
          </ul>

          {rows[0] && (
            <p className="mt-2 text-[11px] text-muted-foreground">
              {t('trendingHistoryPanel.first-seen', {
                v1: formatDistanceToNow(new Date(rows[0].firstSeenAt), {
                  addSuffix: true,
                  locale: getDateFnsLocale(appLanguage),
                }),
              })}
              {rows[0].starsGained !== null
                ? ` · ${t('trendingHistoryPanel.stars-gained', { v1: rows[0].starsGained })}`
                : ''}
            </p>
          )}
        </div>
      )}
    </section>
  );
};

export default TrendingHistoryPanel;
