import React from 'react';

export interface DualRingGaugeProps {
  readCount: number;
  totalCount: number;
  weeklyMinutes: number;
  weeklyTargetMinutes: number;
  rollingPendingCount: number;
}

export const DualRingGauge: React.FC<DualRingGaugeProps> = ({
  readCount,
  totalCount,
  weeklyMinutes,
  weeklyTargetMinutes,
  rollingPendingCount,
}) => {
  const outerRatio = totalCount > 0 ? Math.min(1, readCount / totalCount) : 0;
  const innerTarget = weeklyTargetMinutes > 0 ? weeklyTargetMinutes : 150;
  const innerRatio = Math.min(1, Math.max(0, weeklyMinutes / innerTarget));

  const outerRadius = 58;
  const innerRadius = 43;
  const outerCirc = 2 * Math.PI * outerRadius;
  const innerCirc = 2 * Math.PI * innerRadius;

  const outerOffset = outerCirc * (1 - outerRatio);
  const innerOffset = innerCirc * (1 - innerRatio);
  const outerPct = Math.round(outerRatio * 100);
  const innerPct = Math.round(innerRatio * 100);

  return (
    <section className="paper-card" aria-label="双层阅读进度仪" data-testid="dual-ring-gauge">
      <div className="card-section-label">
        <span>双层精读进度仪</span>
        <span>{outerPct}% 完成</span>
      </div>

      <div className="dual-ring-card">
        <div className="dual-ring-svg-wrap">
          <svg viewBox="0 0 144 144" width="144" height="144" role="img" aria-label="已读占比与本周时长双层环形图">
            {/* 外环轨道：已读篇数占比 */}
            <circle
              cx="72"
              cy="72"
              r={outerRadius}
              fill="none"
              stroke="#EFEAE0"
              strokeWidth="10"
            />
            <circle
              cx="72"
              cy="72"
              r={outerRadius}
              fill="none"
              stroke="#2B4C7E"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={outerCirc}
              strokeDashoffset={outerOffset}
              transform="rotate(-90 72 72)"
            />
            {/* 内环轨道：本周时长目标占比 */}
            <circle
              cx="72"
              cy="72"
              r={innerRadius}
              fill="none"
              stroke="#EFEAE0"
              strokeWidth="9"
            />
            <circle
              cx="72"
              cy="72"
              r={innerRadius}
              fill="none"
              stroke="#2E7D5B"
              strokeWidth="9"
              strokeLinecap="round"
              strokeDasharray={innerCirc}
              strokeDashoffset={innerOffset}
              transform="rotate(-90 72 72)"
            />
          </svg>
          <div className="dual-ring-center">
            <strong>
              {readCount}/{totalCount}
            </strong>
            <span>已读篇数</span>
          </div>
        </div>

        <div className="dual-ring-legend">
          <div className="legend-item">
            <span className="legend-dot" style={{ background: '#2B4C7E' }} />
            <div>
              <div className="legend-text-main">
                外环 · 书目完读率 ({outerPct}%)
              </div>
              <div className="legend-text-sub">
                已读 {readCount} 篇 / 共 {totalCount} 篇
              </div>
            </div>
          </div>

          <div className="legend-item">
            <span className="legend-dot" style={{ background: '#2E7D5B' }} />
            <div>
              <div className="legend-text-main">
                内环 · 累计时长节奏 ({innerPct}%)
              </div>
              <div className="legend-text-sub">
                已投入 {weeklyMinutes} / {innerTarget} 分钟
              </div>
            </div>
          </div>

          <div className="legend-item">
            <span className="legend-dot" style={{ background: '#B4691E' }} />
            <div>
              <div className="legend-text-main">
                6 篇里程碑 ({Math.min(rollingPendingCount, 6)}/6)
              </div>
              <div className="legend-text-sub">
                {rollingPendingCount >= 6
                  ? '已达解锁阈值，可生成下期报告'
                  : `距下期分析还差 ${6 - rollingPendingCount} 篇`}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
