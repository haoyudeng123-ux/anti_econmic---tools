import React from 'react';
import type { PeriodStatsSummary } from '@anti-economic/core';

export interface GrowthChartsProps {
  stats: PeriodStatsSummary;
}

function shortHabitLabel(fullLabel: string): string {
  const idx = fullLabel.indexOf('(');
  const name = idx > 0 ? fullLabel.slice(0, idx).trim() : fullLabel;
  const range = idx >= 0 ? fullLabel.slice(idx) : '';
  return `${name} ${range}`.trim();
}

export const GrowthCharts: React.FC<GrowthChartsProps> = ({ stats }) => {
  const buckets = stats.trendBuckets;
  const maxTrendMinutes = Math.max(10, ...buckets.map((b) => b.minutes));

  // Chart 1 geometry: Trend Bar + Polyline
  const trendW = 680;
  const trendH = 220;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = trendW - padL - padR;
  const plotH = trendH - padT - padB;
  const stepX = buckets.length > 0 ? plotW / buckets.length : plotW;
  const barW = Math.max(6, Math.min(28, stepX * 0.58));

  const trendPoints = buckets.map((b, idx) => {
    const cx = padL + idx * stepX + stepX / 2;
    const ratio = b.minutes / maxTrendMinutes;
    const h = Math.max(b.minutes > 0 ? 4 : 0, ratio * plotH);
    const y = padT + plotH - h;
    return { ...b, cx, x: cx - barW / 2, y, h, idx };
  });

  const polylinePoints = trendPoints.map((p) => `${p.cx.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

  // Chart 2 geometry: Time-of-day Habits
  const habits = stats.timeOfDayHabits;
  const maxHabitPct = Math.max(25, ...habits.map((h) => h.percentage));
  const habitW = 420;
  const habitH = 220;
  const habitRowH = 34;

  // Chart 3 geometry: Tag Distribution
  const topTags = stats.tagDistribution.slice(0, 8);
  const maxTagMinutes = Math.max(10, ...topTags.map((t) => t.minutes), ...topTags.map((t) => t.paperCount * 10));
  const tagW = 680;
  const tagRowH = 30;
  const tagH = Math.max(90, 24 + topTags.length * tagRowH);

  return (
    <div className="charts-grid" data-testid="growth-charts-container">
      {/* 1. 学习时长趋势柱状/折线图 */}
      <section className="paper-card">
        <div className="card-section-label">
          <span>
            {stats.periodType === 'weekly'
              ? '本周每日学习时长趋势'
              : stats.periodType === 'monthly'
                ? '本月每日学习时长趋势'
                : '本年每月学习时长趋势'}
          </span>
          <span style={{ color: 'var(--color-indigo-deep)' }}>
            总计 {stats.totalMinutes} 分钟
          </span>
        </div>

        <div className="svg-chart-wrap">
          <svg
            viewBox={`0 0 ${trendW} ${trendH}`}
            className="svg-chart-el"
            role="img"
            aria-label="学习时长趋势柱状与折线图"
            data-testid="growth-chart-trend"
          >
            {/* Horizontal grid lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
              const y = padT + plotH * (1 - tick);
              const val = Math.round(maxTrendMinutes * tick);
              return (
                <g key={tick}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={trendW - padR}
                    y2={y}
                    stroke="#E5E0D5"
                    strokeDasharray={tick === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={padL - 6}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="10"
                    fill="#7C8492"
                  >
                    {val}m
                  </text>
                </g>
              );
            })}

            {/* Bars */}
            {trendPoints.map((pt) => {
              const showLabel =
                buckets.length <= 12 ||
                pt.idx === 0 ||
                pt.idx === buckets.length - 1 ||
                (pt.idx + 1) % 5 === 0;
              return (
                <g key={pt.key}>
                  <rect
                    x={pt.x}
                    y={pt.y}
                    width={barW}
                    height={pt.h}
                    rx={3}
                    fill={pt.minutes > 0 ? '#2B4C7E' : '#EFEAE0'}
                    opacity={pt.minutes > 0 ? 0.84 : 0.7}
                  >
                    <title>
                      {`${pt.label}: ${pt.minutes} 分钟 (${pt.sessionsCount} 次精读)`}
                    </title>
                  </rect>
                  {pt.minutes > 0 && buckets.length <= 12 && (
                    <text
                      x={pt.cx}
                      y={Math.max(11, pt.y - 5)}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="600"
                      fill="#1E40AF"
                    >
                      {pt.minutes}
                    </text>
                  )}
                  {showLabel && (
                    <text
                      x={pt.cx}
                      y={trendH - 10}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#525B69"
                    >
                      {pt.label.split(' ')[0]}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Trend line overlay */}
            {trendPoints.length > 1 && (
              <polyline
                fill="none"
                stroke="#2E7D5B"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
                points={polylinePoints}
              />
            )}
            {trendPoints.map(
              (pt) =>
                pt.minutes > 0 && (
                  <circle
                    key={`dot-${pt.key}`}
                    cx={pt.cx}
                    cy={pt.y}
                    r={3.2}
                    fill="#2E7D5B"
                    stroke="#FFFFFF"
                    strokeWidth="1.2"
                  />
                )
            )}
          </svg>
        </div>
      </section>

      {/* 2. 阅读时段习惯分布图 */}
      <section className="paper-card">
        <div className="card-section-label">
          <span>阅读时段习惯分布</span>
          {stats.preferredTimeSlot && (
            <span className="status-pill sage">
              偏好：{stats.preferredTimeSlot.label.split(' ')[0]}
            </span>
          )}
        </div>

        <div className="svg-chart-wrap">
          <svg
            viewBox={`0 0 ${habitW} ${habitH}`}
            className="svg-chart-el"
            role="img"
            aria-label="阅读时段习惯分布图"
            data-testid="growth-chart-habits"
          >
            {habits.map((h, idx) => {
              const y = 18 + idx * (habitRowH + 6);
              const isPreferred =
                stats.preferredTimeSlot?.slot === h.slot && h.seconds > 0;
              const barMaxW = 190;
              const fillW = h.percentage > 0 ? Math.max(4, (h.percentage / maxHabitPct) * barMaxW) : 0;
              return (
                <g key={h.slot}>
                  <text
                    x={4}
                    y={y + 15}
                    fontSize="11.5"
                    fontWeight={isPreferred ? '700' : '500'}
                    fill={isPreferred ? '#2E7D5B' : '#1F242D'}
                  >
                    {shortHabitLabel(h.label)}
                  </text>
                  <rect
                    x={142}
                    y={y + 3}
                    width={barMaxW}
                    height={16}
                    rx={8}
                    fill="#F3EFE7"
                    stroke="#E5E0D5"
                  />
                  {fillW > 0 && (
                    <rect
                      x={142}
                      y={y + 3}
                      width={fillW}
                      height={16}
                      rx={8}
                      fill={isPreferred ? '#2E7D5B' : '#2B4C7E'}
                    >
                      <title>{`${h.label}: ${h.minutes} 分钟 (${h.percentage}%)`}</title>
                    </rect>
                  )}
                  <text
                    x={340}
                    y={y + 15}
                    fontSize="11"
                    fill="#525B69"
                  >
                    {`${h.minutes}m (${h.percentage}%)`}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      {/* 3. 主题/标签分布横向条形图 */}
      <section className="paper-card chart-card-full">
        <div className="card-section-label">
          <span>主题 / 标签投入分布</span>
          <span style={{ color: 'var(--text-secondary)' }}>
            共涉及 {stats.tagDistribution.length} 个主题标签
          </span>
        </div>

        {topTags.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '8px 0' }}>
            当前周期暂无带标签的计时或完读记录，完成精读或补录时段后将在此呈现主题偏好分布。
          </div>
        ) : (
          <div className="svg-chart-wrap">
            <svg
              viewBox={`0 0 ${tagW} ${tagH}`}
              className="svg-chart-el"
              role="img"
              aria-label="主题标签分布横向条形图"
              data-testid="growth-chart-tags"
            >
              {topTags.map((item, idx) => {
                const y = 12 + idx * tagRowH;
                const barAreaX = 164;
                const barMaxW = 390;
                const metric = item.minutes > 0 ? item.minutes : item.paperCount * 10;
                const barWidth = Math.max(8, (metric / maxTagMinutes) * barMaxW);
                return (
                  <g key={item.tag}>
                    <text
                      x={barAreaX - 10}
                      y={y + 15}
                      textAnchor="end"
                      fontSize="12"
                      fontWeight="600"
                      fill="#1F242D"
                    >
                      {item.tag.length > 14 ? `${item.tag.slice(0, 14)}…` : item.tag}
                    </text>
                    <rect
                      x={barAreaX}
                      y={y + 3}
                      width={barMaxW}
                      height={16}
                      rx={6}
                      fill="#F3EFE7"
                    />
                    <rect
                      x={barAreaX}
                      y={y + 3}
                      width={barWidth}
                      height={16}
                      rx={6}
                      fill="#B4691E"
                      opacity="0.82"
                    >
                      <title>{`${item.tag}: ${item.minutes} 分钟 · ${item.paperCount} 篇`}</title>
                    </rect>
                    <text
                      x={barAreaX + barMaxW + 10}
                      y={y + 15}
                      fontSize="11.5"
                      fill="#525B69"
                    >
                      {`${item.minutes} 分钟 · ${item.paperCount} 篇`}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </section>
    </div>
  );
};
