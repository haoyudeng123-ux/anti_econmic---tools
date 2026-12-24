import React, { useMemo, useRef, useState } from 'react';
import {
  collectArchivedPaperIds,
  computeThreeCircleCounts,
  formatMissingColumnsSummary,
  getRollingMilestoneProgress,
  selectContinueReadingPaper,
  selectCurrentUnreadMissingPaper,
  type NoteFieldKey,
  type ReadingPlan,
} from '@anti-economic/core';
import { DualRingGauge } from '../components/DualRingGauge.js';
import {
  ImportPaperModal,
  inferMetadataFromFileName,
  inferSourceTypeFromName,
  type PendingImportDraft,
} from '../components/ImportPaperModal.js';
import { ThreeCircleCards } from '../components/ThreeCircleCards.js';
import { getDesktopApi } from '../services/desktop-api.js';
import type { AppPageProps, DesktopImportPaperInput } from '../types/ipc.js';

function computePlanMetrics(plan: ReadingPlan) {
  const startMs = Date.parse(plan.startDate);
  const endMs = Date.parse(plan.endDate);
  const nowMs = Date.now();
  const dayMs = 86_400_000;

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { totalDays: 90, elapsedPct: 0, remainingDays: 90 };
  }

  const totalDays = Math.max(1, Math.ceil((endMs - startMs) / dayMs));
  const elapsedDays = Math.max(0, Math.min(totalDays, Math.floor((nowMs - startMs) / dayMs)));
  const remainingDays = Math.max(0, Math.ceil((endMs - nowMs) / dayMs));
  const elapsedPct = Math.round((elapsedDays / totalDays) * 100);
  return { totalDays, elapsedPct, remainingDays };
}

export const OverviewPage: React.FC<AppPageProps> = ({
  bootstrap,
  onNavigate,
  onOpenPaperInWorkbench,
  onRefreshState,
}) => {
  const { papers, plan, rollingReports } = bootstrap;
  const api = getDesktopApi();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [importDraft, setImportDraft] = useState<PendingImportDraft | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const [editingPlan, setEditingPlan] = useState(false);
  const [planForm, setPlanForm] = useState<ReadingPlan>(plan);
  const [savingPlan, setSavingPlan] = useState(false);

  React.useEffect(() => {
    setPlanForm(plan);
  }, [plan]);

  const counts = useMemo(() => computeThreeCircleCounts(papers), [papers]);
  const continuePaper = useMemo(() => selectContinueReadingPaper(papers), [papers]);
  const missingPaper = useMemo(() => selectCurrentUnreadMissingPaper(papers), [papers]);

  const archivedIds = useMemo(
    () => new Set(collectArchivedPaperIds(rollingReports)),
    [rollingReports]
  );
  const milestone = useMemo(
    () => getRollingMilestoneProgress(papers, archivedIds),
    [papers, archivedIds]
  );

  const totalMinutes = useMemo(
    () => papers.reduce((sum, p) => sum + (p.total_minutes || 0), 0),
    [papers]
  );

  const missingPaperSummary = useMemo(() => {
    if (!missingPaper) return '';
    return formatMissingColumnsSummary({
      completedCount: missingPaper.completed_count,
      totalCount: 7,
      isRead: missingPaper.is_read,
      missingKeys: missingPaper.missing_keys as NoteFieldKey[],
      missingLabels: missingPaper.missing_labels,
    });
  }, [missingPaper]);

  const nextUnreadSuggestion = useMemo(() => {
    const unread = papers.filter((p) => !p.is_read && p.paper_id !== missingPaper?.paper_id);
    if (unread.length > 0) {
      return [...unread].sort(
        (a, b) =>
          (a.suggested_order ?? Number.MAX_SAFE_INTEGER) -
          (b.suggested_order ?? Number.MAX_SAFE_INTEGER)
      )[0]!;
    }
    return missingPaper;
  }, [papers, missingPaper]);

  const planMetrics = useMemo(() => computePlanMetrics(plan), [plan]);

  const openDraftFromFile = async (file: File) => {
    setImportError(null);
    const nativePath = api.getPathForFile(file);
    const sourceType = inferSourceTypeFromName(file.name);
    const metaGuess = inferMetadataFromFileName(file.name);

    let bytes: Uint8Array | undefined;
    if (!nativePath) {
      const buf = await file.arrayBuffer();
      bytes = new Uint8Array(buf);
    }

    setImportDraft({
      fileName: file.name,
      sourceType,
      sourcePath: nativePath || undefined,
      bytes,
      suggestedTitle: metaGuess.title,
      suggestedAuthor: metaGuess.author,
      suggestedYear: metaGuess.year,
    });
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    await openDraftFromFile(file);
  };

  const handlePickFileClick = async () => {
    setImportError(null);
    try {
      const picked = await api.pickPaperFile();
      if (!picked.canceled && picked.filePath && picked.fileName && picked.sourceType) {
        const metaGuess = inferMetadataFromFileName(picked.fileName);
        setImportDraft({
          fileName: picked.fileName,
          sourceType: picked.sourceType,
          sourcePath: picked.filePath,
          suggestedTitle: metaGuess.title,
          suggestedAuthor: metaGuess.author,
          suggestedYear: metaGuess.year,
        });
      }
    } catch {
      fileInputRef.current?.click();
    }
  };

  const handleConfirmImport = async (input: DesktopImportPaperInput) => {
    setImporting(true);
    setImportError(null);
    try {
      const bundle = await api.importPaper(input);
      setImportDraft(null);
      await onRefreshState();
      await onOpenPaperInWorkbench(bundle.meta.paper_id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPlan(true);
    try {
      await api.updateReadingPlan({
        ...planForm,
        targetPapers: Math.max(1, Number(planForm.targetPapers) || 10),
        weeklyTargetMinutes: Math.max(15, Number(planForm.weeklyTargetMinutes) || 150),
      });
      setEditingPlan(false);
      await onRefreshState();
    } finally {
      setSavingPlan(false);
    }
  };

  // 周节奏柱状估算（周一..周日）
  const weekdayLabels = ['一', '二', '三', '四', '五', '六', '日'];
  const dailyAvgTarget = Math.max(1, Math.round(plan.weeklyTargetMinutes / 7));
  const perDayFillRatio = Math.min(1, totalMinutes / Math.max(1, plan.weeklyTargetMinutes));

  return (
    <div className="overview-page" data-testid="overview-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">学术精读概览看板</h1>
          <p className="page-subtitle">
            累计 ≥ 4 栏且第 4/5/6 栏至少完成 2 项计为已读 · 数据存储：{bootstrap.dataRoot}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => onNavigate('library', { libraryFilter: 'all' })}
          >
            浏览全部文献
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => continuePaper && void onOpenPaperInWorkbench(continuePaper.paper_id)}
            disabled={!continuePaper}
          >
            开始 / 继续精读
          </button>
        </div>
      </div>

      {/* 严格 2:3 上下比例主区 */}
      <div className="overview-grid-2-3" data-testid="overview-grid-2-3">
        {/* 上区（2/5）：双层环形仪 + 对称三圆 + 继续精读与拖拽导入 */}
        <div className="overview-upper-zone" data-testid="overview-upper-zone">
          <DualRingGauge
            readCount={counts.read}
            totalCount={counts.total}
            weeklyMinutes={totalMinutes}
            weeklyTargetMinutes={plan.weeklyTargetMinutes}
            rollingPendingCount={milestone.pendingCount}
          />

          <ThreeCircleCards
            total={counts.total}
            read={counts.read}
            unread={counts.unread}
            onSelectFilter={(filter) => onNavigate('library', { libraryFilter: filter })}
          />

          <div className="continue-and-drop-col">
            <section className="paper-card continue-card" data-testid="continue-reading-card">
              <div className="card-section-label">
                <span>继续上次精读</span>
                {continuePaper && (
                  <span className={`status-pill ${continuePaper.is_read ? 'sage' : 'indigo'}`}>
                    {continuePaper.last_opened_at ? '最近打开' : '推荐首篇'}
                  </span>
                )}
              </div>

              {continuePaper ? (
                <>
                  <div>
                    <h3 className="continue-title" data-testid="continue-reading-title">
                      {continuePaper.chinese_title || continuePaper.title}
                    </h3>
                    <div className="continue-meta">
                      {continuePaper.author} ({continuePaper.year}) · {continuePaper.journal || '经典导读'}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      步骤 {continuePaper.current_step || 1}/5 · 笔记 {continuePaper.completed_count}/7 栏
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      data-testid="continue-reading-btn"
                      onClick={() => void onOpenPaperInWorkbench(continuePaper.paper_id)}
                    >
                      进入工作台 →
                    </button>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  暂无文献，请从下方拖入 PDF / Markdown / TXT 导入第一篇论文。
                </div>
              )}
            </section>

            <div
              className={`dropzone-card ${isDragging ? 'dragging' : ''}`}
              data-testid="import-dropzone"
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => void handleDrop(e)}
            >
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>一键拖入 / 导入本地文献</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  支持 PDF / MD / TXT，自动建立独立目录
                </div>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pick-import-file-btn"
                onClick={() => void handlePickFileClick()}
              >
                选择文件
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.md,.markdown,.txt,.docx,.epub"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void openDraftFromFile(f);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </div>

        {/* 下区（3/5）：个人阅读计划时间轴 + 当前在读缺失栏目 + 滚动报告解锁建议 */}
        <div className="overview-lower-zone" data-testid="overview-lower-zone">
          <section className="paper-card plan-timeline-card" data-testid="reading-plan-card">
            <div className="card-section-label">
              <span>个人阅读计划时间轴 · {plan.title}</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setEditingPlan((prev) => !prev)}
              >
                {editingPlan ? '收起编辑' : '调整计划'}
              </button>
            </div>

            {editingPlan ? (
              <form onSubmit={handleSavePlan} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="form-field">
                  <label htmlFor="plan-title">计划名称</label>
                  <input
                    id="plan-title"
                    className="input-control"
                    value={planForm.title}
                    onChange={(e) => setPlanForm({ ...planForm, title: e.target.value })}
                  />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="form-field">
                    <label htmlFor="plan-start">开始日期</label>
                    <input
                      id="plan-start"
                      type="date"
                      className="input-control"
                      value={planForm.startDate}
                      onChange={(e) => setPlanForm({ ...planForm, startDate: e.target.value })}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="plan-end">截止日期</label>
                    <input
                      id="plan-end"
                      type="date"
                      className="input-control"
                      value={planForm.endDate}
                      onChange={(e) => setPlanForm({ ...planForm, endDate: e.target.value })}
                    />
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="form-field">
                    <label htmlFor="plan-papers">目标精读篇数</label>
                    <input
                      id="plan-papers"
                      type="number"
                      min={1}
                      className="input-control"
                      value={planForm.targetPapers}
                      onChange={(e) =>
                        setPlanForm({ ...planForm, targetPapers: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="plan-weekly-min">每周目标时长（分钟）</label>
                    <input
                      id="plan-weekly-min"
                      type="number"
                      min={15}
                      className="input-control"
                      value={planForm.weeklyTargetMinutes}
                      onChange={(e) =>
                        setPlanForm({ ...planForm, weeklyTargetMinutes: Number(e.target.value) })
                      }
                    />
                  </div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={savingPlan}>
                    {savingPlan ? '保存中...' : '保存计划'}
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="plan-metrics-grid">
                  <div className="plan-metric-box">
                    <div className="label">计划剩余天数</div>
                    <div className="value">{planMetrics.remainingDays} 天</div>
                  </div>
                  <div className="plan-metric-box">
                    <div className="label">篇数目标进度</div>
                    <div className="value">
                      {counts.read} / {plan.targetPapers} 篇
                    </div>
                  </div>
                  <div className="plan-metric-box">
                    <div className="label">每周节奏目标</div>
                    <div className="value">{plan.weeklyTargetMinutes} 分钟</div>
                  </div>
                </div>

                <div className="plan-timeline-bar-wrap">
                  <div className="plan-dates-row">
                    <span>起：{plan.startDate}</span>
                    <span>已推进 {planMetrics.elapsedPct}%</span>
                    <span>止：{plan.endDate}</span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.max(4, planMetrics.elapsedPct)}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--text-secondary)' }}>
                    <span>本周投入节奏参考（日均建议 {dailyAvgTarget} 分钟）</span>
                    <span>累计已读 {totalMinutes} 分钟</span>
                  </div>
                  <div className="weekly-rhythm-bars" aria-label="周节奏条">
                    {weekdayLabels.map((lbl, idx) => {
                      const ratio = Math.max(0.15, Math.min(1, perDayFillRatio * (1 - idx * 0.06)));
                      const active = totalMinutes > 0 && idx === 0;
                      return (
                        <div key={lbl} className="rhythm-day-col">
                          <div
                            className={`rhythm-bar ${active ? 'active' : ''}`}
                            style={{ height: `${Math.round(ratio * 34)}px` }}
                            title={`周${lbl}`}
                          />
                          <span className="rhythm-day-label">周{lbl}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </section>

          <div className="overview-lower-right-stack">
            <section
              className="paper-card missing-columns-card"
              data-testid="missing-columns-card"
              onClick={() => missingPaper && void onOpenPaperInWorkbench(missingPaper.paper_id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && missingPaper) {
                  e.preventDefault();
                  void onOpenPaperInWorkbench(missingPaper.paper_id);
                }
              }}
            >
              <div className="card-section-label">
                <span>当前在读论文 · 缺失栏目追踪</span>
                <span style={{ color: 'var(--color-indigo-deep)' }}>点击直达分屏 →</span>
              </div>

              {missingPaper ? (
                <>
                  <div style={{ fontWeight: 700, fontSize: 15 }} data-testid="missing-paper-title">
                    {missingPaper.chinese_title || missingPaper.title}
                  </div>
                  <div
                    style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}
                    data-testid="missing-columns-summary"
                  >
                    {missingPaperSummary}
                  </div>
                  <div className="progress-track" style={{ marginTop: 10 }}>
                    <div
                      className="progress-fill amber"
                      style={{ width: `${Math.round((missingPaper.completed_count / 7) * 100)}%` }}
                    />
                  </div>
                  <div className="missing-chips">
                    {missingPaper.missing_labels.map((lbl) => (
                      <span key={lbl} className="missing-chip">
                        待补：{lbl}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 13, color: 'var(--color-sage)', fontWeight: 600 }}>
                  当前书库全部论文均已达到“已读”标准（≥4 栏且含核心 4/5/6 栏 ≥ 2 项）！可拖入新论文或查看成长报告。
                </div>
              )}
            </section>

            <section
              className={`milestone-banner ${milestone.nextMilestoneBatchIndex !== null ? 'unlocked' : ''}`}
              data-testid="rolling-milestone-card"
            >
              <div className="card-section-label" style={{ marginBottom: 2 }}>
                <span>每 6 篇滚动迭代分析 & 下一步建议</span>
                <span className={`status-pill ${milestone.nextMilestoneBatchIndex ? 'sage' : 'indigo'}`}>
                  {milestone.nextMilestoneBatchIndex
                    ? `第 ${milestone.nextMilestoneBatchIndex} 期已解锁`
                    : `进度 ${milestone.pendingCount}/6`}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div className="milestone-dots" aria-label="6篇批次进度点">
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <span
                      key={idx}
                      className={`milestone-dot ${idx < milestone.pendingCount ? 'filled' : ''}`}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${milestone.nextMilestoneBatchIndex ? 'btn-sage' : ''}`}
                  onClick={() => onNavigate('discover')}
                >
                  {milestone.nextMilestoneBatchIndex ? '前往生成第 ' + milestone.nextMilestoneBatchIndex + ' 期报告' : '查看发现推荐'}
                </button>
              </div>

              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                {milestone.nextMilestoneBatchIndex
                  ? `已新完成 6 篇“已读”文献，系统将基于上一期摘要与本期 6 篇笔记生成滚动演进分析与定制推荐。`
                  : `再完成 ${milestone.papersNeededForNextBatch} 篇“已读”论文即可解锁下一期 AI 滚动增量分析报告。`}
                {nextUnreadSuggestion && (
                  <div style={{ marginTop: 6, color: 'var(--text-primary)' }}>
                    下一步建议精读：
                    <strong>{nextUnreadSuggestion.chinese_title || nextUnreadSuggestion.title}</strong>
                    （{nextUnreadSuggestion.author}, {nextUnreadSuggestion.year}）
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>

      <ImportPaperModal
        draft={importDraft}
        submitting={importing}
        errorMsg={importError}
        onCancel={() => setImportDraft(null)}
        onSubmit={handleConfirmImport}
      />
    </div>
  );
};
