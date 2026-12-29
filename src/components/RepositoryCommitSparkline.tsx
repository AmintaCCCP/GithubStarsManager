import React, { useMemo, useState } from 'react';
import type { CommitActivity52wStatus } from '../types/health';
import type { AppLanguage } from '../i18n/languages';
import { formatDate, formatNumber } from '../i18n/format';
import { useT } from '../i18n/useT';

export interface RepositoryCommitSparklineProps {
  weeks?: number[] | null;
  status?: CommitActivity52wStatus;
  language: AppLanguage;
  isLoading?: boolean;
}

const SVG_WIDTH = 364;
const SVG_HEIGHT = 64;
const PAD_X = 4;
const PAD_Y = 6;

const getWeekStart = (date: Date): Date => {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - start.getDay());
  return start;
};

export const RepositoryCommitSparkline: React.FC<RepositoryCommitSparklineProps> = ({
  weeks,
  status,
  language,
  isLoading = false,
}) => {
  const t = useT('repositories');
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const metrics = useMemo(() => {
    if (!Array.isArray(weeks) || weeks.length === 0) return null;
    const total52w = weeks.reduce((sum, count) => sum + count, 0);
    const peakCount = Math.max(0, ...weeks);
    const maxCount = Math.max(1, peakCount);
    const innerW = SVG_WIDTH - PAD_X * 2;
    const innerH = SVG_HEIGHT - PAD_Y * 2;
    const stepX = weeks.length > 1 ? innerW / (weeks.length - 1) : innerW;
    const latestWeekStart = getWeekStart(new Date());

    const points = weeks.map((count, index) => {
      const x = PAD_X + index * stepX;
      const y = PAD_Y + innerH - (count / maxCount) * innerH;
      const weekStart = new Date(latestWeekStart);
      weekStart.setDate(weekStart.getDate() - (weeks.length - 1 - index) * 7);
      return { x, y, count, index, weekStart };
    });

    const linePath = points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(PAD_Y + innerH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(PAD_Y + innerH).toFixed(1)} Z`;

    return { total52w, peakCount, maxCount, points, linePath, areaPath };
  }, [weeks]);

  const hoveredPoint =
    hoveredIndex !== null && metrics && metrics.points[hoveredIndex]
      ? metrics.points[hoveredIndex]
      : null;

  return (
    <div
      className="mt-3 rounded-md border border-subtle bg-sunken/40 p-2.5"
      data-testid="repository-commit-sparkline"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-caption">
        <span className="font-medium text-secondary">
          {t('repositoryHealthPanel.commit-activity-52w')}
        </span>
        {metrics ? (
          <span className="text-tertiary tabular-nums">
            {hoveredPoint
              ? t('repositoryHealthPanel.commit-week-tooltip', {
                  date: formatDate(hoveredPoint.weekStart, language),
                  count: hoveredPoint.count,
                })
              : t('repositoryHealthPanel.commit-activity-summary', {
                  total: formatNumber(metrics.total52w, language),
                  peak: formatNumber(metrics.peakCount, language),
                })}
          </span>
        ) : null}
      </div>

      {status === 'computing' ? (
        <p
          className="py-3 text-center text-caption text-tertiary"
          data-testid="commit-sparkline-computing"
        >
          {t('repositoryHealthPanel.commit-activity-computing')}
        </p>
      ) : !metrics ? (
        <p
          className="py-3 text-center text-caption text-tertiary"
          data-testid="commit-sparkline-empty"
        >
          {isLoading
            ? t('repositoryHealthPanel.enrichment-loading')
            : t('repositoryHealthPanel.commit-activity-unavailable')}
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="h-16 w-full overflow-visible"
          role="img"
          aria-label={t('repositoryHealthPanel.commit-activity-aria', {
            total: formatNumber(metrics.total52w, language),
          })}
          onMouseLeave={() => setHoveredIndex(null)}
        >
          <path d={metrics.areaPath} className="fill-accent-solid/15" />
          <path
            d={metrics.linePath}
            fill="none"
            className="stroke-accent-solid"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {hoveredPoint && (
            <>
              <line
                x1={hoveredPoint.x}
                y1={PAD_Y}
                x2={hoveredPoint.x}
                y2={SVG_HEIGHT - PAD_Y}
                className="stroke-accent-solid/40"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
              <circle
                cx={hoveredPoint.x}
                cy={hoveredPoint.y}
                r={3}
                className="fill-accent-solid stroke-raised"
                strokeWidth={1.5}
              />
            </>
          )}
          {metrics.points.map((pt) => {
            const sliceW =
              metrics.points.length > 1
                ? (SVG_WIDTH - PAD_X * 2) / (metrics.points.length - 1)
                : SVG_WIDTH;
            return (
              <rect
                key={pt.index}
                x={Math.max(0, pt.x - sliceW / 2)}
                y={0}
                width={Math.max(4, sliceW)}
                height={SVG_HEIGHT}
                fill="transparent"
                onMouseEnter={() => setHoveredIndex(pt.index)}
              />
            );
          })}
        </svg>
      )}
    </div>
  );
};

export default RepositoryCommitSparkline;
