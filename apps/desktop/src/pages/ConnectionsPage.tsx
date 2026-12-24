import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  aggregateQuestionBank,
  buildKnowledgeTimeline,
  CORE_NOTE_FIELD_KEYS,
  extractAvailableTags,
  NOTE_FIELD_LABELS,
  summarizeQuestionBank,
  type KnowledgeClustersSnapshot,
  type PaperBundle,
  type PaperQuestionSource,
  type QuestionResolutionFilter,
  type TimelineSortBy,
  type TimelineSortOrder,
  type UserNotes,
} from '@anti-economic/core';
import { getDesktopApi, isOfflineBlockedError } from '../services/desktop-api.js';
import '../styles/m5-pages.css';
import type { AppPageProps } from '../types/ipc.js';

type ConnectionsTab = 'timeline' | 'clusters' | 'questions';

const ONE_TO_FIVE_KEYS = CORE_NOTE_FIELD_KEYS.filter((k) => k !== 'critical_thinking');

function truncateExcerpt(text: string, maxLen = 120): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

export const ConnectionsPage: React.FC<AppPageProps> = ({
  bootstrap,
  onOpenPaperInWorkbench,
  onRefreshState,
}) => {
  const api = getDesktopApi();

  const [activeTab, setActiveTab] = useState<ConnectionsTab>('timeline');
  const [bundles, setBundles] = useState<PaperBundle[]>([]);
  const [loadingBundles, setLoadingBundles] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Timeline filters & inline full-note view state
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [onlyRead, setOnlyRead] = useState(false);
  const [timelineSearch, setTimelineSearch] = useState('');
  const [sortBy, setSortBy] = useState<TimelineSortBy>('completed_at');
  const [sortOrder, setSortOrder] = useState<TimelineSortOrder>('desc');
  const [expandedPaperIds, setExpandedPaperIds] = useState<ReadonlySet<string>>(() => new Set());
  const [clusterPreviewById, setClusterPreviewById] = useState<Record<string, string | null>>({});

  const toggleTimelineExpand = useCallback((paperId: string) => {
    setExpandedPaperIds((prev) => {
      const next = new Set(prev);
      if (next.has(paperId)) {
        next.delete(paperId);
      } else {
        next.add(paperId);
      }
      return next;
    });
  }, []);

  // Clusters state
  const [clustersSnapshot, setClustersSnapshot] = useState<KnowledgeClustersSnapshot | null>(null);
  const [generatingClusters, setGeneratingClusters] = useState(false);
  const [clusterStatusMsg, setClusterStatusMsg] = useState<string | null>(null);
  const [clusterNeedsFallback, setClusterNeedsFallback] = useState(false);

  // Fallback modal state
  const [fallbackModalOpen, setFallbackModalOpen] = useState(false);
  const [fallbackPromptText, setFallbackPromptText] = useState('');
  const [fallbackPromptLoading, setFallbackPromptLoading] = useState(false);
  const [fallbackCopyDone, setFallbackCopyDone] = useState(false);
  const [fallbackResponseText, setFallbackResponseText] = useState('');
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [fallbackParsing, setFallbackParsing] = useState(false);

  // Question bank state
  const [questionStatusFilter, setQuestionStatusFilter] = useState<QuestionResolutionFilter>('all');
  const [questionSearch, setQuestionSearch] = useState('');
  const [savingPaperIds, setSavingPaperIds] = useState<ReadonlySet<string>>(() => new Set());
  const loadSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoadingBundles(true);
    setLoadError(null);
    try {
      const [loadedBundles, loadedClusters] = await Promise.all([
        api.listAllPaperBundles(),
        api.readKnowledgeClusters(),
      ]);
      if (loadSeqRef.current !== seq) return;
      setBundles(loadedBundles);
      setClustersSnapshot(loadedClusters);
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      if (loadSeqRef.current === seq) {
        setLoadingBundles(false);
      }
    }
  }, [api]);

  const paperIdsKey = useMemo(
    () => bootstrap.papers.map((p) => p.paper_id).join(','),
    [bootstrap.papers]
  );

  useEffect(() => {
    void loadData();
  }, [loadData, paperIdsKey]);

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

  const bundleMap = useMemo(() => {
    const map = new Map<string, PaperBundle>();
    for (const b of bundles) {
      map.set(b.meta.paper_id, b);
    }
    return map;
  }, [bundles]);

  const paperIndexMap = useMemo(() => {
    const map = new Map(bootstrap.papers.map((p) => [p.paper_id, p]));
    return map;
  }, [bootstrap.papers]);

  const availableTags = useMemo(
    () => extractAvailableTags(bootstrap.papers),
    [bootstrap.papers]
  );

  const timelineEntries = useMemo(
    () =>
      buildKnowledgeTimeline(bootstrap.papers, {
        tags: selectedTags,
        onlyRead,
        searchQuery: timelineSearch,
        sortBy,
        sortOrder,
      }),
    [bootstrap.papers, selectedTags, onlyRead, timelineSearch, sortBy, sortOrder]
  );

  const questionSources = useMemo<PaperQuestionSource[]>(() => {
    return bundles.map((b) => ({
      paper_id: b.meta.paper_id,
      title: b.meta.title,
      chinese_title: b.meta.chinese_title,
      author: b.meta.author,
      year: b.meta.year,
      tags: b.meta.tags,
      open_questions: b.notesUser.open_questions,
    }));
  }, [bundles]);

  const questionSummary = useMemo(
    () => summarizeQuestionBank(questionSources),
    [questionSources]
  );

  const aggregatedQuestions = useMemo(
    () =>
      aggregateQuestionBank(questionSources, {
        status: questionStatusFilter,
        searchQuery: questionSearch,
      }),
    [questionSources, questionStatusFilter, questionSearch]
  );

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleGenerateClusters = async () => {
    setGeneratingClusters(true);
    setClusterStatusMsg(null);
    setClusterNeedsFallback(false);
    try {
      const snapshot = await api.generateKnowledgeClusters();
      setClustersSnapshot(snapshot);
      setClusterStatusMsg(`已生成 ${snapshot.clusters.length} 个细粒度主题簇（${snapshot.model_label}）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setClusterStatusMsg(msg);
      if (
        isOfflineBlockedError(err) ||
        msg.includes('尚未配置 AI 模型') ||
        msg.includes('API')
      ) {
        setClusterNeedsFallback(true);
      }
    } finally {
      setGeneratingClusters(false);
    }
  };

  const handleOpenFallbackModal = async () => {
    setFallbackModalOpen(true);
    setFallbackPromptLoading(true);
    setFallbackCopyDone(false);
    setFallbackError(null);
    setFallbackResponseText('');
    try {
      const prompt = await api.buildFallbackPrompt({ kind: 'knowledge_clusters' });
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

  const handleParseFallbackClusters = async () => {
    if (!fallbackResponseText.trim()) {
      setFallbackError('请先粘贴外部大模型返回的 JSON 结果。');
      return;
    }
    setFallbackParsing(true);
    setFallbackError(null);
    try {
      const res = await api.parseFallbackResponse(
        { kind: 'knowledge_clusters' },
        fallbackResponseText
      );
      if (res.kind === 'knowledge_clusters') {
        setClustersSnapshot(res.snapshot);
        setClusterStatusMsg(`已通过离线回填生成 ${res.snapshot.clusters.length} 个主题簇。`);
        setClusterNeedsFallback(false);
        setFallbackModalOpen(false);
      }
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setFallbackParsing(false);
    }
  };

  const handleToggleQuestionResolved = async (paperId: string, questionId: string) => {
    if (savingPaperIds.has(paperId)) return;
    const targetBundle = bundleMap.get(paperId);
    if (!targetBundle) return;
    setSavingPaperIds((prev) => new Set(prev).add(paperId));
    try {
      const nextNotes: UserNotes = {
        ...targetBundle.notesUser,
        open_questions: targetBundle.notesUser.open_questions.map((q) =>
          q.id === questionId ? { ...q, resolved: !q.resolved } : q
        ),
      };
      const saved = await api.saveUserNotes(paperId, nextNotes);
      setBundles((prev) =>
        prev.map((b) => (b.meta.paper_id === paperId ? { ...b, notesUser: saved.notes } : b))
      );
      await onRefreshState();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPaperIds((prev) => {
        const next = new Set(prev);
        next.delete(paperId);
        return next;
      });
    }
  };

  const resolvePaperTitle = (paperId: string): string => {
    const b = bundleMap.get(paperId);
    if (b) return b.meta.chinese_title || b.meta.title;
    const item = paperIndexMap.get(paperId);
    if (item) return item.chinese_title || item.title;
    return paperId;
  };

  return (
    <div className="m5-page" data-testid="connections-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">知识连线（笔记脉络与主题聚合）</h1>
          <p className="page-subtitle">
            按阅读时间轴回顾 7 栏精华，或由 AI 按子领域与识别方法聚合对比共同点与分歧。
          </p>
        </div>

        <div className="filter-tabs" role="tablist" aria-label="知识连线视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'timeline'}
            className={`filter-tab-btn ${activeTab === 'timeline' ? 'active' : ''}`}
            data-testid="connections-tab-timeline"
            onClick={() => setActiveTab('timeline')}
          >
            时间轴
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'clusters'}
            className={`filter-tab-btn ${activeTab === 'clusters' ? 'active' : ''}`}
            data-testid="connections-tab-clusters"
            onClick={() => setActiveTab('clusters')}
          >
            AI 细粒度主题簇
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'questions'}
            className={`filter-tab-btn ${activeTab === 'questions' ? 'active' : ''}`}
            data-testid="connections-tab-questions"
            onClick={() => setActiveTab('questions')}
          >
            ? 待攻克疑问 ({questionSummary.unresolvedCount})
          </button>
        </div>
      </div>

      {loadError && <div className="m5-alert error">{loadError}</div>}

      {activeTab === 'timeline' && (
        <>
          <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="m5-toolbar-row">
              <div className="m5-filter-row" style={{ flex: 1 }}>
                <input
                  type="text"
                  className="input-control"
                  style={{ minWidth: 220, flex: '1 1 220px', maxWidth: 340 }}
                  placeholder="检索标题、作者、期刊或标签..."
                  aria-label="检索时间轴文献"
                  data-testid="timeline-search-input"
                  value={timelineSearch}
                  onChange={(e) => setTimelineSearch(e.target.value)}
                />

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={onlyRead}
                    data-testid="timeline-only-read-checkbox"
                    onChange={(e) => setOnlyRead(e.target.checked)}
                  />
                  仅看已读（{bootstrap.papers.filter((p) => p.is_read).length}）
                </label>
              </div>

              <div className="m5-filter-row">
                <select
                  aria-label="时间轴排序字段"
                  className="input-control"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as TimelineSortBy)}
                >
                  <option value="completed_at">按完成阅读时间</option>
                  <option value="opened_at">按最近打开时间</option>
                  <option value="year">按发表年份</option>
                </select>
                <select
                  aria-label="时间轴排序方向"
                  className="input-control"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as TimelineSortOrder)}
                >
                  <option value="desc">由近及远</option>
                  <option value="asc">由远及近</option>
                </select>
              </div>
            </div>

            {availableTags.length > 0 && (
              <div className="m5-filter-row" data-testid="timeline-tag-filters">
                <button
                  type="button"
                  className={`m5-tag-filter-chip ${selectedTags.length === 0 ? 'active' : ''}`}
                  data-testid="timeline-tag-all"
                  onClick={() => setSelectedTags([])}
                >
                  全部标签
                </button>
                {availableTags.map((t) => {
                  const active = selectedTags.includes(t.tag);
                  return (
                    <button
                      key={t.tag}
                      type="button"
                      className={`m5-tag-filter-chip ${active ? 'active' : ''}`}
                      data-testid={`timeline-tag-${t.tag}`}
                      onClick={() => toggleTag(t.tag)}
                    >
                      {t.tag} ({t.count})
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {loadingBundles && bundles.length === 0 ? (
            <div className="paper-card" style={{ color: 'var(--text-secondary)' }}>
              正在加载论文笔记时间轴...
            </div>
          ) : timelineEntries.length === 0 ? (
            <div className="paper-card" data-testid="timeline-empty-state" style={{ color: 'var(--text-secondary)' }}>
              没有符合当前筛选条件的文献记录。可取消标签筛选或前往精读工作台完成笔记。
            </div>
          ) : (
            <div className="timeline-list" data-testid="connections-timeline-list">
              {timelineEntries.map((entry) => {
                const bundle = bundleMap.get(entry.paper_id);
                const notes = bundle?.notesUser;
                const aiRef = bundle?.notesAiRef;
                const isExpanded = expandedPaperIds.has(entry.paper_id);
                const filledOneToFive = notes
                  ? ONE_TO_FIVE_KEYS.filter((k) => notes[k].trim().length > 0)
                  : [];
                const criticalText = notes?.critical_thinking.trim() ?? '';

                return (
                  <article
                    key={entry.paper_id}
                    className={`paper-card timeline-item-card ${isExpanded ? 'expanded' : ''}`}
                    data-testid={`timeline-item-${entry.paper_id}`}
                  >
                    <span className={`timeline-node-dot ${entry.is_read ? 'read' : ''}`} />
                    <div className="m5-toolbar-row">
                      <div
                        className="timeline-clickable-header"
                        onClick={() => toggleTimelineExpand(entry.paper_id)}
                        title="点击原地展开或收起完整七栏笔记"
                      >
                        <h3 className="paper-card-title">
                          {entry.chinese_title || entry.title}
                        </h3>
                        <div className="paper-card-sub">
                          {entry.author} · {entry.year}
                          {entry.journal ? ` · ${entry.journal}` : ''}
                          {entry.first_completed_at
                            ? ` · 完成于 ${entry.first_completed_at.slice(0, 10)}`
                            : entry.last_opened_at
                              ? ` · 最近打开 ${entry.last_opened_at.slice(0, 10)}`
                              : ''}
                        </div>
                      </div>

                      <div className="m5-filter-row">
                        <span className={`status-pill ${entry.is_read ? 'sage' : 'amber'}`}>
                          {entry.is_read ? '已读' : '在读'}
                        </span>
                        <span className="status-pill indigo">{entry.total_minutes} 分钟</span>
                        {entry.unresolved_questions_count > 0 && (
                          <span className="status-pill amber">
                            ? {entry.unresolved_questions_count} 条待攻克
                          </span>
                        )}
                        <button
                          type="button"
                          className={`btn btn-sm ${isExpanded ? 'btn-primary' : ''}`}
                          data-testid={`timeline-expand-${entry.paper_id}`}
                          aria-expanded={isExpanded}
                          onClick={() => toggleTimelineExpand(entry.paper_id)}
                        >
                          {isExpanded ? '收起笔记 ▴' : '展开详情 ▾'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          data-testid={`timeline-open-${entry.paper_id}`}
                          onClick={() => void onOpenPaperInWorkbench(entry.paper_id)}
                        >
                          直达工作台 →
                        </button>
                      </div>
                    </div>

                    {entry.tags.length > 0 && (
                      <div className="tag-row">
                        {entry.tags.map((tag) => (
                          <span key={tag} className="tag-chip">
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {!isExpanded ? (
                      <div
                        className="timeline-excerpts-grid timeline-clickable-summary"
                        onClick={() => toggleTimelineExpand(entry.paper_id)}
                        title="点击原地查看全部七栏笔记详细内容"
                      >
                        <div className="timeline-excerpt-box">
                          <div className="timeline-excerpt-label">1–5 栏核心笔记概要（点击卡片直接查看全文）</div>
                          {filledOneToFive.length > 0 && notes ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {filledOneToFive.slice(0, 3).map((k) => (
                                <div key={k}>
                                  <strong>{NOTE_FIELD_LABELS[k]}：</strong>
                                  {truncateExcerpt(notes[k], 90)}
                                </div>
                              ))}
                              {filledOneToFive.length > 3 && (
                                <div style={{ color: 'var(--color-indigo)', fontSize: 11.5, fontWeight: 600 }}>
                                  另有 {filledOneToFive.length - 3} 栏已记录内容 · 点击展开全部 ▾
                                </div>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>
                              {bundle?.meta.reason
                                ? `导读：${truncateExcerpt(bundle.meta.reason, 110)}`
                                : '暂未填写 1–5 栏核心笔记。'}
                            </span>
                          )}
                        </div>

                        <div className="timeline-excerpt-box critical">
                          <div className="timeline-excerpt-label">第 6 栏 · 我的批判与疑问</div>
                          {criticalText ? (
                            <div>{truncateExcerpt(criticalText, 140)}</div>
                          ) : (
                            <span style={{ color: 'var(--text-muted)' }}>
                              尚无批判思考记录，可在精读第 5 步补充质疑。
                            </span>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div
                        className="timeline-full-notes-panel"
                        data-testid={`timeline-full-notes-${entry.paper_id}`}
                      >
                        <div className="timeline-full-notes-grid">
                          {CORE_NOTE_FIELD_KEYS.map((key) => {
                            const userVal = notes?.[key]?.trim() ?? '';
                            const unlockedAi =
                              aiRef && aiRef.unlocked_fields?.[key]
                                ? aiRef.columns?.[key]?.trim()
                                : '';
                            return (
                              <div
                                key={key}
                                className={`timeline-note-col-card ${key === 'critical_thinking' ? 'critical' : ''}`}
                              >
                                <div className="timeline-excerpt-label">
                                  {NOTE_FIELD_LABELS[key]}
                                </div>
                                <div className="timeline-note-col-body">
                                  {userVal || (
                                    <span style={{ color: 'var(--text-muted)' }}>（暂未填写）</span>
                                  )}
                                </div>
                                {unlockedAi && (
                                  <div className="timeline-note-ai-ref">
                                    <div style={{ fontWeight: 600, fontSize: 11, marginBottom: 2 }}>
                                      已解锁 AI 参照（{aiRef?.model_label}）
                                    </div>
                                    <div>{unlockedAi}</div>
                                  </div>
                                )}
                              </div>
                            );
                          })}

                          <div className="timeline-note-col-card full-span">
                            <div className="timeline-excerpt-label">
                              第 7 栏 · 其他补充
                            </div>
                            <div className="timeline-note-col-body">
                              {notes?.other_text?.trim() ? (
                                notes.other_text.trim()
                              ) : notes?.no_other_supplement ? (
                                <span style={{ color: 'var(--text-muted)' }}>
                                  已勾选「无其他补充」
                                </span>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>（暂未填写）</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {notes && notes.open_questions.length > 0 && (
                          <div className="timeline-note-questions-box">
                            <div className="timeline-excerpt-label">
                              ? 疑问清单（{notes.open_questions.length} 条）
                            </div>
                            <ul className="timeline-note-questions-list">
                              {notes.open_questions.map((q) => (
                                <li key={q.id} className={q.resolved ? 'resolved' : undefined}>
                                  <span>{q.resolved ? '✅' : '❓'}</span> {q.text}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {activeTab === 'clusters' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="paper-card m5-toolbar-row">
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>AI 细粒度主题与方法聚类</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                按子领域或识别策略（如 DID、信息不对称、工具变量、经济史考据）聚合多篇论文，显式对比共同点与分歧。
              </div>
            </div>
            <div className="m5-filter-row">
              <button
                type="button"
                className="btn"
                data-testid="open-clusters-fallback-btn"
                onClick={() => void handleOpenFallbackModal()}
              >
                提示词复制 / JSON 回填
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="generate-clusters-btn"
                disabled={generatingClusters}
                onClick={() => void handleGenerateClusters()}
              >
                {generatingClusters ? '聚类分析中...' : clustersSnapshot ? '刷新 AI 主题簇' : '生成 AI 主题簇'}
              </button>
            </div>
          </div>

          {clusterStatusMsg && (
            <div
              className={`m5-alert ${clusterNeedsFallback ? 'warning' : 'info'}`}
              data-testid="clusters-status-banner"
            >
              <div>{clusterStatusMsg}</div>
              {clusterNeedsFallback && (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  style={{ marginTop: 8 }}
                  data-testid="clusters-fallback-shortcut-btn"
                  onClick={() => void handleOpenFallbackModal()}
                >
                  打开离线提示词复制 / 回填弹窗
                </button>
              )}
            </div>
          )}

          {clustersSnapshot && clustersSnapshot.clusters.length > 0 ? (
            <>
              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                最近生成：{clustersSnapshot.generated_at.slice(0, 19).replace('T', ' ')} · 模型：
                {clustersSnapshot.model_label}
              </div>
              <div className="clusters-grid" data-testid="clusters-grid">
                {clustersSnapshot.clusters.map((cluster) => (
                  <article
                    key={cluster.cluster_id}
                    className="paper-card cluster-card"
                    data-testid={`cluster-card-${cluster.cluster_id}`}
                  >
                    <div className="m5-toolbar-row">
                      <h3 className="paper-card-title">{cluster.name}</h3>
                      <span className="status-pill indigo">{cluster.methodology_or_subfield}</span>
                    </div>

                    <div className="tag-row">
                      {cluster.paper_ids.map((pid) => {
                        const previewActive = clusterPreviewById[cluster.cluster_id] === pid;
                        return (
                          <span
                            key={pid}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                          >
                            <button
                              type="button"
                              className={`btn btn-sm ${previewActive ? 'btn-primary' : ''}`}
                              data-testid={`cluster-preview-note-${pid}`}
                              onClick={() =>
                                setClusterPreviewById((prev) => ({
                                  ...prev,
                                  [cluster.cluster_id]: prev[cluster.cluster_id] === pid ? null : pid,
                                }))
                              }
                              title="原地速览该论文完整笔记"
                            >
                              {previewActive ? '收起笔记' : '看笔记'}
                            </button>
                            <button
                              type="button"
                              className="cluster-paper-link-btn"
                              data-testid={`cluster-paper-link-${pid}`}
                              onClick={() => void onOpenPaperInWorkbench(pid)}
                            >
                              {resolvePaperTitle(pid)} →
                            </button>
                          </span>
                        );
                      })}
                    </div>

                    {clusterPreviewById[cluster.cluster_id] && (() => {
                      const previewPid = clusterPreviewById[cluster.cluster_id]!;
                      const previewBundle = bundleMap.get(previewPid);
                      if (!previewBundle) return null;
                      return (
                        <div
                          className="cluster-inline-preview-panel"
                          data-testid={`cluster-inline-preview-${previewPid}`}
                        >
                          <div className="m5-toolbar-row" style={{ marginBottom: 8 }}>
                            <strong style={{ fontSize: 13 }}>
                              原地速览：{previewBundle.meta.chinese_title || previewBundle.meta.title}
                            </strong>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                setClusterPreviewById((prev) => ({
                                  ...prev,
                                  [cluster.cluster_id]: null,
                                }))
                              }
                            >
                              关闭速览
                            </button>
                          </div>
                          <div className="timeline-full-notes-grid">
                            {CORE_NOTE_FIELD_KEYS.map((key) => (
                              <div key={key} className="timeline-note-col-card">
                                <div className="timeline-excerpt-label">{NOTE_FIELD_LABELS[key]}</div>
                                <div className="timeline-note-col-body">
                                  {previewBundle.notesUser[key]?.trim() || (
                                    <span style={{ color: 'var(--text-muted)' }}>（暂未填写）</span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="cluster-compare-grid">
                      <div className="cluster-compare-box commonalities">
                        <div className="timeline-excerpt-label" style={{ color: 'var(--color-sage)' }}>
                          共同点
                        </div>
                        <ul>
                          {cluster.commonalities.map((c, idx) => (
                            <li key={idx}>{c}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="cluster-compare-box divergences">
                        <div className="timeline-excerpt-label" style={{ color: 'var(--color-amber)' }}>
                          关键分歧
                        </div>
                        <ul>
                          {cluster.divergences.map((d, idx) => (
                            <li key={idx}>{d}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    <div className="timeline-excerpt-box">
                      <div className="timeline-excerpt-label">综合洞见</div>
                      <div>{cluster.synthesis}</div>
                    </div>
                  </article>
                ))}
              </div>
            </>
          ) : (
            <div className="paper-card" data-testid="clusters-empty-state" style={{ color: 'var(--text-secondary)' }}>
              尚未生成 AI 细粒度主题簇。点击右上角「生成 AI 主题簇」，或使用「提示词复制 / JSON 回填」在离线状态下导入聚类结果。
            </div>
          )}
        </section>
      )}

      {activeTab === 'questions' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }} data-testid="connections-question-bank">
          <div className="paper-card m5-toolbar-row">
            <div>
              <div style={{ fontWeight: 700, fontSize: 15 }}>全库 ? 盲区待攻克疑问清单</div>
              <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                汇总各篇第 6 栏含 ? / ？ 的疑问，共 {questionSummary.totalCount} 条 · 待攻克{' '}
                {questionSummary.unresolvedCount} 条 · 已解决 {questionSummary.resolvedCount} 条
              </div>
            </div>

            <div className="m5-filter-row">
              <input
                type="text"
                className="input-control"
                placeholder="搜索疑问或论文..."
                aria-label="搜索全库疑问"
                value={questionSearch}
                onChange={(e) => setQuestionSearch(e.target.value)}
              />
              <select
                aria-label="筛选疑问状态"
                className="input-control"
                value={questionStatusFilter}
                onChange={(e) => setQuestionStatusFilter(e.target.value as QuestionResolutionFilter)}
              >
                <option value="all">全部状态</option>
                <option value="unresolved">仅待攻克</option>
                <option value="resolved">已解决</option>
              </select>
            </div>
          </div>

          {aggregatedQuestions.length === 0 ? (
            <div className="paper-card" style={{ color: 'var(--text-secondary)' }}>
              暂无符合条件的疑问。在工作台第 6 栏输入以 <code>?</code> 或 <code>？</code> 标注的问题后将自动归集到此处。
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {aggregatedQuestions.map((entry) => (
                <div
                  key={`${entry.paper_id}:${entry.question.id}`}
                  className="paper-card m5-toolbar-row"
                  data-testid={`connections-question-item-${entry.question.id}`}
                >
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flex: 1, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={entry.question.resolved}
                      disabled={savingPaperIds.has(entry.paper_id)}
                      onChange={() =>
                        void handleToggleQuestionResolved(entry.paper_id, entry.question.id)
                      }
                      style={{ marginTop: 4 }}
                    />
                    <div>
                      <div
                        style={{
                          fontWeight: 600,
                          textDecoration: entry.question.resolved ? 'line-through' : 'none',
                          color: entry.question.resolved ? 'var(--text-muted)' : 'var(--text-primary)',
                        }}
                      >
                        {entry.question.text}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {entry.paper_chinese_title || entry.paper_title} · {entry.author} ({entry.year})
                      </div>
                    </div>
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void onOpenPaperInWorkbench(entry.paper_id)}
                  >
                    回看原文 →
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {fallbackModalOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="知识连线主题簇离线提示词兜底"
          data-testid="clusters-fallback-modal"
        >
          <div className="m5-modal-card">
            <div className="m5-toolbar-row">
              <h3 style={{ margin: 0, fontSize: 16 }}>离线提示词复制 / JSON 回填（主题簇）</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFallbackModalOpen(false)}
              >
                关闭
              </button>
            </div>
            <div className="form-field">
              <label htmlFor="clusters-fallback-prompt">待复制完整提示词</label>
              <textarea
                id="clusters-fallback-prompt"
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
              <label htmlFor="clusters-fallback-response">粘贴外部模型返回的 JSON</label>
              <textarea
                id="clusters-fallback-response"
                data-testid="clusters-fallback-response-textarea"
                className="input-control"
                style={{ height: 140, padding: 10, resize: 'vertical' }}
                placeholder='{"clusters": [...]}'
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
                data-testid="clusters-parse-fallback-btn"
                disabled={fallbackParsing}
                onClick={() => void handleParseFallbackClusters()}
              >
                {fallbackParsing ? '解析保存中...' : '解析并保存主题簇'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
