import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectArchivedPaperIds,
  getRollingMilestoneProgress,
  type PeriodReport,
  type PeriodStatsSummary,
  type ReportPeriodType,
} from '@anti-economic/core';
import { GrowthCharts } from '../components/GrowthCharts.js';
import { getDesktopApi, isOfflineBlockedError } from '../services/desktop-api.js';
import '../styles/m5-pages.css';
import type { AppPageProps } from '../types/ipc.js';
import { renderSafeMarkdown } from './DiscoverPage.js';

const PERIOD_LABELS: Record<ReportPeriodType, string> = {
  weekly: '周报',
  monthly: '月报',
  yearly: '年报',
};

export const ReportsPage: React.FC<AppPageProps> = ({ bootstrap, onNavigate }) => {
  const api = getDesktopApi();
  const { papers, rollingReports, plan } = bootstrap;

  const [periodType, setPeriodType] = useState<ReportPeriodType>('weekly');
  const [stats, setStats] = useState<PeriodStatsSummary | null>(null);
  const [periodReports, setPeriodReports] = useState<PeriodReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [generatingReview, setGeneratingReview] = useState(false);
  const [reviewBanner, setReviewBanner] = useState<string | null>(null);
  const [reviewNeedsFallback, setReviewNeedsFallback] = useState(false);

  // Fallback modal state
  const [fallbackModalOpen, setFallbackModalOpen] = useState(false);
  const [fallbackPromptText, setFallbackPromptText] = useState('');
  const [fallbackPromptLoading, setFallbackPromptLoading] = useState(false);
  const [fallbackCopyDone, setFallbackCopyDone] = useState(false);
  const [fallbackResponseText, setFallbackResponseText] = useState('');
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [fallbackParsing, setFallbackParsing] = useState(false);

  const [notifyFeedback, setNotifyFeedback] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadStatsAndReports = useCallback(
    async (targetPeriod: ReportPeriodType) => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setErrorMsg(null);
      try {
        const [computedStats, reports] = await Promise.all([
          api.computePeriodStats(targetPeriod),
          api.listPeriodReports(),
        ]);
        if (loadSeqRef.current !== seq) return;
        setStats(computedStats);
        setPeriodReports(reports);
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        if (loadSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [api]
  );

  useEffect(() => {
    if (!fallbackModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFallbackModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [fallbackModalOpen]);

  useEffect(() => {
    void loadStatsAndReports(periodType);
  }, [periodType, loadStatsAndReports, papers]);

  const archivedIds = useMemo(
    () => new Set(collectArchivedPaperIds(rollingReports)),
    [rollingReports]
  );
  const milestone = useMemo(
    () => getRollingMilestoneProgress(papers, archivedIds),
    [papers, archivedIds]
  );

  const activePeriodReport = useMemo(() => {
    if (!stats) return null;
    return (
      periodReports.find(
        (r) => r.period_type === stats.periodType && r.period_key === stats.periodKey
      ) ?? null
    );
  }, [periodReports, stats]);

  const renderedCommentaryHtml = useMemo(() => {
    if (!activePeriodReport) return '';
    return renderSafeMarkdown(activePeriodReport.markdown_commentary);
  }, [activePeriodReport]);

  const handleGenerateReview = async () => {
    setGeneratingReview(true);
    setReviewBanner(null);
    setReviewNeedsFallback(false);
    try {
      const report = await api.generatePeriodReview(periodType);
      setPeriodReports((prev) => [
        report,
        ...prev.filter(
          (r) => !(r.period_type === report.period_type && r.period_key === report.period_key)
        ),
      ]);
      setReviewBanner(`已生成 ${report.period_key} ${PERIOD_LABELS[report.period_type]} AI 客观进步点评（${report.model_label}）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setReviewBanner(msg);
      if (
        isOfflineBlockedError(err) ||
        msg.includes('尚未配置 AI 模型') ||
        msg.includes('API')
      ) {
        setReviewNeedsFallback(true);
      }
    } finally {
      setGeneratingReview(false);
    }
  };

  const handleOpenFallbackModal = async () => {
    setFallbackModalOpen(true);
    setFallbackPromptLoading(true);
    setFallbackCopyDone(false);
    setFallbackError(null);
    setFallbackResponseText('');
    try {
      const prompt = await api.buildFallbackPrompt({
        kind: 'period_review',
        periodType,
      });
      setFallbackPromptText(prompt.combinedPrompt);
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : String(err));
      setFallbackPromptText('');
    } finally {
      setFallbackPromptLoading(false);
    }
  };

  const handleCopyFallbackPrompt = async () => {
    if (!fallbackPromptText) return;
    await api.writeClipboardText(fallbackPromptText);
    setFallbackCopyDone(true);
  };

  const handleParseFallbackReview = async () => {
    if (!fallbackResponseText.trim()) {
      setFallbackError('请先粘贴外部模型返回的 JSON 结果。');
      return;
    }
    setFallbackParsing(true);
    setFallbackError(null);
    try {
      const res = await api.parseFallbackResponse(
        { kind: 'period_review', periodType },
        fallbackResponseText
      );
      if (res.kind === 'period_review') {
        const report = res.report;
        setPeriodReports((prev) => [
          report,
          ...prev.filter(
            (r) => !(r.period_type === report.period_type && r.period_key === report.period_key)
          ),
        ]);
        setReviewBanner(`已通过离线回填保存 ${report.period_key} AI 客观点评。`);
        setReviewNeedsFallback(false);
        setFallbackModalOpen(false);
      }
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setFallbackParsing(false);
    }
  };

  const handleTestNotification = async () => {
    const title = 'Anti-economic 成长报告提醒';
    const body =
      milestone.nextMilestoneBatchIndex !== null
        ? `第 ${milestone.nextMilestoneBatchIndex} 期 6 篇滚动分析已解锁，前往「发现推荐」一键生成！`
        : `当前${PERIOD_LABELS[periodType]}累计精读 ${stats?.totalMinutes ?? 0} 分钟，继续保持节奏。`;
    await api.showNotification(title, body);
    setNotifyFeedback(`已触发桌面通知：${body}`);
  };

  return (
    <div className="m5-page" data-testid="reports-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">成长报告（学习曲线、习惯分析与通知）</h1>
          <p className="page-subtitle">
            {stats
              ? `统计区间：${stats.periodKey}（${stats.startDateStr} – ${stats.endDateStr}）· 每周目标 ${plan.weeklyTargetMinutes} 分钟`
              : '统计周期阅读投入、时段分布与主题偏好。'}
          </p>
        </div>

        <div className="m5-filter-row">
          <div className="filter-tabs" role="tablist" aria-label="报告周期切换">
            {(['weekly', 'monthly', 'yearly'] as ReportPeriodType[]).map((pt) => (
              <button
                key={pt}
                type="button"
                role="tab"
                aria-selected={periodType === pt}
                className={`filter-tab-btn ${periodType === pt ? 'active' : ''}`}
                data-testid={`reports-tab-${pt}`}
                onClick={() => setPeriodType(pt)}
              >
                {PERIOD_LABELS[pt]}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="btn btn-sm"
            data-testid="reports-test-notification-btn"
            onClick={() => void handleTestNotification()}
          >
            测试桌面通知
          </button>
        </div>
      </div>

      {notifyFeedback && (
        <div className="m5-alert info" data-testid="reports-notification-feedback">
          {notifyFeedback}
        </div>
      )}

      {milestone.nextMilestoneBatchIndex !== null && (
        <div className="m5-alert success m5-toolbar-row" data-testid="reports-milestone-notice">
          <span>
            🔔 <strong>新里程碑通知：</strong>您已完成第 {milestone.nextMilestoneBatchIndex} 期 6 篇“已读”文献，可前往生成滚动演进与定制推荐报告！
          </span>
          <button
            type="button"
            className="btn btn-sm btn-sage"
            onClick={() => onNavigate('discover')}
          >
            前往发现推荐 →
          </button>
        </div>
      )}

      {errorMsg && <div className="m5-alert error">{errorMsg}</div>}

      {loading && !stats ? (
        <div className="paper-card" style={{ color: 'var(--text-secondary)' }}>
          正在统计阅读时长与成长曲线...
        </div>
      ) : (
        stats && (
          <>
            <div className="reports-kpi-grid" data-testid="reports-kpi-grid">
              <div className="reports-kpi-card">
                <div className="reports-kpi-label">{PERIOD_LABELS[periodType]}总投入时长</div>
                <div className="reports-kpi-value" data-testid="reports-kpi-minutes">
                  {stats.totalMinutes} 分钟
                </div>
              </div>
              <div className="reports-kpi-card">
                <div className="reports-kpi-label">完读（已读达成）篇数</div>
                <div className="reports-kpi-value" data-testid="reports-kpi-completed">
                  {stats.completedPapersCount} 篇
                </div>
              </div>
              <div className="reports-kpi-card">
                <div className="reports-kpi-label">活跃精读篇数 / 次</div>
                <div className="reports-kpi-value">
                  {stats.activePaperIds.length} 篇 · {stats.sessionsCount} 次
                </div>
              </div>
              <div className="reports-kpi-card">
                <div className="reports-kpi-label">完读篇均耗时</div>
                <div className="reports-kpi-value">
                  {stats.averageMinutesPerCompletedPaper} 分钟
                </div>
              </div>
              <div className="reports-kpi-card">
                <div className="reports-kpi-label">最专注阅读时段</div>
                <div className="reports-kpi-value" style={{ fontSize: 15 }}>
                  {stats.preferredTimeSlot ? stats.preferredTimeSlot.label.split(' ')[0] : '尚无记录'}
                </div>
              </div>
            </div>

            <GrowthCharts stats={stats} />
          </>
        )
      )}

      {/* AI 客观进步点评 */}
      <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="m5-toolbar-row">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>AI 客观进步点评（{PERIOD_LABELS[periodType]}）</h2>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              基于真实投入时长、偏好时段与标签分布给出实事求是的进度评估与短板建议。
            </div>
          </div>

          <div className="m5-filter-row">
            <button
              type="button"
              className="btn"
              data-testid="open-period-fallback-btn"
              onClick={() => void handleOpenFallbackModal()}
            >
              离线提示词 / 回填
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="generate-period-review-btn"
              disabled={generatingReview}
              onClick={() => void handleGenerateReview()}
            >
              {generatingReview
                ? '正在生成点评...'
                : activePeriodReport
                  ? '刷新 AI 客观点评'
                  : '生成 AI 客观进步点评'}
            </button>
          </div>
        </div>

        {reviewBanner && (
          <div
            className={`m5-alert ${reviewNeedsFallback ? 'warning' : 'info'}`}
            data-testid="reports-review-banner"
          >
            <div>{reviewBanner}</div>
            {reviewNeedsFallback && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                style={{ marginTop: 8 }}
                data-testid="reports-fallback-shortcut-btn"
                onClick={() => void handleOpenFallbackModal()}
              >
                打开离线提示词复制 / 回填弹窗
              </button>
            )}
          </div>
        )}

        {activePeriodReport ? (
          <div data-testid="active-period-review">
            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
              周期：{activePeriodReport.period_key} · 模型：{activePeriodReport.model_label} · 生成于{' '}
              {activePeriodReport.generated_at.slice(0, 19).replace('T', ' ')}
            </div>
            <article
              className="m5-markdown-prose"
              data-testid="period-review-markdown"
              dangerouslySetInnerHTML={{ __html: renderedCommentaryHtml }}
            />
          </div>
        ) : (
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }} data-testid="period-review-empty">
            当前周期（{stats?.periodKey ?? PERIOD_LABELS[periodType]}）尚未生成 AI 客观点评。点击右上角「生成 AI 客观进步点评」，或使用离线提示词回填导入。
          </div>
        )}
      </section>

      {fallbackModalOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="成长报告离线提示词兜底"
          data-testid="period-fallback-modal"
        >
          <div className="m5-modal-card">
            <div className="m5-toolbar-row">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {PERIOD_LABELS[periodType]}成长点评 · 离线提示词复制 / 回填
              </h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFallbackModalOpen(false)}
              >
                关闭
              </button>
            </div>
            <div className="form-field">
              <label htmlFor="period-fallback-prompt">待复制完整提示词</label>
              <textarea
                id="period-fallback-prompt"
                className="input-control"
                style={{ height: 140, padding: 10, resize: 'vertical' }}
                readOnly
                value={fallbackPromptLoading ? '正在构造提示词...' : fallbackPromptText}
              />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleCopyFallbackPrompt()}
                disabled={!fallbackPromptText}
              >
                {fallbackCopyDone ? '已复制到剪贴板' : '复制提示词'}
              </button>
            </div>
            <div className="form-field">
              <label htmlFor="period-fallback-response">粘贴外部模型返回的 JSON</label>
              <textarea
                id="period-fallback-response"
                data-testid="period-fallback-response-textarea"
                className="input-control"
                style={{ height: 140, padding: 10, resize: 'vertical' }}
                placeholder='{"markdown_commentary": "..."}'
                value={fallbackResponseText}
                onChange={(e) => setFallbackResponseText(e.target.value)}
              />
            </div>
            {fallbackError && <div className="m5-alert error">{fallbackError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn"
                onClick={() => setFallbackModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="period-parse-fallback-btn"
                disabled={fallbackParsing}
                onClick={() => void handleParseFallbackReview()}
              >
                {fallbackParsing ? '解析保存中...' : '解析并保存点评'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
