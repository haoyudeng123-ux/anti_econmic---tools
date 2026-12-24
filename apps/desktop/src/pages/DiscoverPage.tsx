import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collectArchivedPaperIds,
  getRollingMilestoneProgress,
  type RollingBatchReport,
  type RollingRecommendationItem,
} from '@anti-economic/core';
import { marked } from 'marked';
import { getDesktopApi, isOfflineBlockedError } from '../services/desktop-api.js';
import '../styles/m5-pages.css';
import type { AppPageProps } from '../types/ipc.js';

const DANGEROUS_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'style',
  'link',
  'meta',
  'base',
  'form',
  'template',
]);

function isSafeM5Url(raw: string): boolean {
  const cleaned = raw.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith('#') || cleaned.startsWith('/')) return true;
  return (
    cleaned.startsWith('http://') ||
    cleaned.startsWith('https://') ||
    cleaned.startsWith('mailto:')
  );
}

export function sanitizeM5Html(rawHtml: string): string {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
    for (const el of Array.from(doc.body.querySelectorAll('*'))) {
      const tag = el.tagName.toLowerCase();
      if (DANGEROUS_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'formaction') {
          el.removeAttribute(attr.name);
        } else if (
          (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action') &&
          !isSafeM5Url(attr.value)
        ) {
          el.removeAttribute(attr.name);
        }
      }
    }
    return doc.body.innerHTML;
  }

  return rawHtml
    .replace(/<\s*(script|iframe|object|embed|style|template)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

export function renderSafeMarkdown(markdownText: string): string {
  const parsed = marked.parse(markdownText, {
    async: false,
    gfm: true,
    breaks: true,
  });
  return sanitizeM5Html(typeof parsed === 'string' ? parsed : String(parsed));
}

export function buildOfficialSearchUrl(baseUrl: string, keyword: string): string {
  const q = keyword.trim();
  if (!q) return baseUrl;
  const encoded = encodeURIComponent(q);
  const lower = baseUrl.toLowerCase();

  if (lower.includes('aeaweb.org')) {
    return `https://www.aeaweb.org/search?q=${encoded}`;
  }
  if (lower.includes('nber.org')) {
    return `https://www.nber.org/search?q=${encoded}`;
  }
  if (lower.includes('ssrn.com')) {
    return `https://papers.ssrn.com/sol3/results.cfm?txtWords=${encoded}`;
  }
  if (lower.includes('ideas.repec.org')) {
    return `https://ideas.repec.org/cgi-bin/htsearch?q=${encoded}`;
  }
  if (lower.includes('cepr.org/voxeu')) {
    return `https://cepr.org/search?search_api_fulltext=${encoded}`;
  }
  if (lower.includes('ncpssd.cn')) {
    return `https://www.ncpssd.cn/Literature/articlelist?searchKey=${encoded}`;
  }
  if (lower.includes('cnki.net')) {
    return `https://kns.cnki.net/kns8s/search?kw=${encoded}`;
  }
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}q=${encoded}`;
}

export const DiscoverPage: React.FC<AppPageProps> = ({
  bootstrap,
  onOpenPaperInWorkbench,
  onRefreshState,
}) => {
  const api = getDesktopApi();
  const { papers, rollingReports, paperSources, config } = bootstrap;

  const sortedReports = useMemo(
    () => [...rollingReports].sort((a, b) => a.batch_index - b.batch_index),
    [rollingReports]
  );

  const archivedIds = useMemo(
    () => new Set(collectArchivedPaperIds(sortedReports)),
    [sortedReports]
  );

  const milestone = useMemo(
    () => getRollingMilestoneProgress(papers, archivedIds),
    [papers, archivedIds]
  );

  const [selectedBatchIndex, setSelectedBatchIndex] = useState<number | null>(() =>
    sortedReports.length > 0 ? sortedReports[sortedReports.length - 1]!.batch_index : null
  );

  useEffect(() => {
    void onRefreshState();
  }, [onRefreshState]);

  useEffect(() => {
    if (sortedReports.length === 0) {
      setSelectedBatchIndex(null);
      return;
    }
    if (
      selectedBatchIndex === null ||
      !sortedReports.some((r) => r.batch_index === selectedBatchIndex)
    ) {
      setSelectedBatchIndex(sortedReports[sortedReports.length - 1]!.batch_index);
    }
  }, [sortedReports, selectedBatchIndex]);

  const activeReport: RollingBatchReport | null = useMemo(() => {
    if (sortedReports.length === 0) return null;
    return (
      sortedReports.find((r) => r.batch_index === selectedBatchIndex) ??
      sortedReports[sortedReports.length - 1]!
    );
  }, [sortedReports, selectedBatchIndex]);

  const [generating, setGenerating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [needsFallback, setNeedsFallback] = useState(false);

  // Fallback modal state
  const [fallbackModalOpen, setFallbackModalOpen] = useState(false);
  const [fallbackPromptText, setFallbackPromptText] = useState('');
  const [fallbackPromptLoading, setFallbackPromptLoading] = useState(false);
  const [fallbackCopyDone, setFallbackCopyDone] = useState(false);
  const [fallbackResponseText, setFallbackResponseText] = useState('');
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [fallbackParsing, setFallbackParsing] = useState(false);

  // Official site search state
  const [searchKeyword, setSearchKeyword] = useState('');
  const [offlineLinkWarning, setOfflineLinkWarning] = useState<{
    name: string;
    url: string;
  } | null>(null);

  // Adding recommendation to reading list
  const [addingTitle, setAddingTitle] = useState<string | null>(null);
  const [addFeedback, setAddFeedback] = useState<string | null>(null);

  const autoTriggeredBatchRef = useRef<number | null>(null);

  const handleGenerateRollingReport = useCallback(async () => {
    setGenerating(true);
    setStatusMessage(null);
    setNeedsFallback(false);
    try {
      const report = await api.generateRollingBatchReport();
      await onRefreshState();
      setSelectedBatchIndex(report.batch_index);
      setStatusMessage(
        `已成功生成第 ${report.batch_index} 期（第 ${report.paper_range[0]}–${report.paper_range[1]} 篇）滚动分析与定制推荐报告！`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(msg);
      if (
        isOfflineBlockedError(err) ||
        msg.includes('尚未配置 AI 模型') ||
        msg.includes('API')
      ) {
        setNeedsFallback(true);
      }
    } finally {
      setGenerating(false);
    }
  }, [api, onRefreshState]);

  useEffect(() => {
    if (
      config.auto_trigger_rolling_report &&
      !config.offline_mode &&
      config.selected_ai_config_id &&
      milestone.nextMilestoneBatchIndex !== null &&
      autoTriggeredBatchRef.current !== milestone.nextMilestoneBatchIndex
    ) {
      autoTriggeredBatchRef.current = milestone.nextMilestoneBatchIndex;
      void handleGenerateRollingReport();
    }
  }, [
    config.auto_trigger_rolling_report,
    config.offline_mode,
    config.selected_ai_config_id,
    milestone.nextMilestoneBatchIndex,
    handleGenerateRollingReport,
  ]);

  const handleToggleAutoTrigger = async (checked: boolean) => {
    await api.updateAppConfig({ auto_trigger_rolling_report: checked });
    await onRefreshState();
  };

  const handleOpenFallbackModal = async () => {
    setFallbackModalOpen(true);
    setFallbackPromptLoading(true);
    setFallbackCopyDone(false);
    setFallbackError(null);
    setFallbackResponseText('');
    try {
      const prompt = await api.buildFallbackPrompt({ kind: 'rolling_batch' });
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

  const handleParseFallbackRolling = async () => {
    if (!fallbackResponseText.trim()) {
      setFallbackError('请先粘贴外部模型返回的 JSON 结果。');
      return;
    }
    setFallbackParsing(true);
    setFallbackError(null);
    try {
      const res = await api.parseFallbackResponse(
        { kind: 'rolling_batch' },
        fallbackResponseText
      );
      if (res.kind === 'rolling_batch') {
        await onRefreshState();
        setSelectedBatchIndex(res.report.batch_index);
        setStatusMessage(`已通过离线回填保存第 ${res.report.batch_index} 期滚动报告。`);
        setNeedsFallback(false);
        setFallbackModalOpen(false);
      }
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setFallbackParsing(false);
    }
  };

  const handleOpenOfficialUrl = async (siteName: string, url: string) => {
    if (config.offline_mode) {
      setOfflineLinkWarning({ name: siteName, url });
      return;
    }
    setOfflineLinkWarning(null);
    await api.openSafeExternal(url);
  };

  const findExistingPaperByTitle = (title: string) => {
    const target = title.trim().toLowerCase();
    return papers.find(
      (p) =>
        p.title.trim().toLowerCase() === target ||
        p.chinese_title.trim().toLowerCase() === target
    );
  };

  const handleAddRecommendationToReadingList = async (rec: RollingRecommendationItem) => {
    const existing = findExistingPaperByTitle(rec.title);
    if (existing) {
      await onOpenPaperInWorkbench(existing.paper_id);
      return;
    }
    setAddingTitle(rec.title);
    setAddFeedback(null);
    try {
      const created = await api.importPaper({
        title: rec.title,
        chinese_title: /[\u4e00-\u9fff]/.test(rec.title) ? rec.title : undefined,
        author: rec.author || '待补充作者',
        year: rec.year || new Date().getFullYear(),
        tags: rec.tags ?? [],
        reason: rec.reason,
        free_access_hint: `推荐检索渠道：${rec.suggested_source_name} (${rec.search_url})`,
      });
      await onRefreshState();
      setAddFeedback(`已将《${created.meta.chinese_title || created.meta.title}》加入待读文献库并创建独立目录。`);
    } catch (err) {
      setAddFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setAddingTitle(null);
    }
  };

  const renderedReportHtml = useMemo(() => {
    if (!activeReport) return '';
    return renderSafeMarkdown(activeReport.markdown_report);
  }, [activeReport]);

  const nextBatchNumber =
    milestone.nextMilestoneBatchIndex ?? sortedReports.length + 1;

  return (
    <div className="m5-page" data-testid="discover-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">发现推荐（6 篇滚动迭代分析 & 官方文献直达）</h1>
          <p className="page-subtitle">
            每读完 6 篇自动解锁新一期增量演进报告；第 2 期起仅携带上一期紧凑摘要与最新 6 篇，杜绝重复与上下文膨胀。
          </p>
        </div>

        <label
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 12.5,
            background: 'var(--bg-card)',
            border: '1px solid var(--border-hairline)',
            borderRadius: 'var(--radius-sm)',
            padding: '6px 10px',
          }}
        >
          <input
            type="checkbox"
            checked={config.auto_trigger_rolling_report}
            data-testid="discover-auto-trigger-checkbox"
            onChange={(e) => void handleToggleAutoTrigger(e.target.checked)}
          />
          达成 6 篇里程碑自动触发 AI 报告
        </label>
      </div>

      {/* 每 6 篇滚动里程碑进度与生成区 */}
      <section
        className={`paper-card discover-hero-banner ${milestone.nextMilestoneBatchIndex !== null ? 'unlocked' : ''}`}
        data-testid="discover-milestone-banner"
      >
        <div className="m5-toolbar-row">
          <div>
            <div className="card-section-label" style={{ marginBottom: 4 }}>
              <span>每 6 篇滚动分析里程碑</span>
            </div>
            <div style={{ fontSize: 15, fontWeight: 700 }} data-testid="discover-milestone-status-text">
              {milestone.nextMilestoneBatchIndex !== null
                ? `🎉 第 ${milestone.nextMilestoneBatchIndex} 期已解锁（未归档已读 ${milestone.pendingCount} 篇，累计已读 ${milestone.readCount} 篇）`
                : `当前未归档已读 ${milestone.pendingCount} / 6 篇 · 距离第 ${nextBatchNumber} 期还差 ${milestone.papersNeededForNextBatch} 篇`}
            </div>
          </div>

          <div className="m5-filter-row">
            <div className="milestone-dots" aria-label="6 篇里程碑圆点">
              {[0, 1, 2, 3, 4, 5].map((idx) => (
                <span
                  key={idx}
                  className={`milestone-dot ${idx < Math.min(6, milestone.pendingCount) ? 'filled' : ''}`}
                />
              ))}
            </div>

            {milestone.nextMilestoneBatchIndex !== null && (
              <>
                <button
                  type="button"
                  className="btn"
                  data-testid="open-rolling-fallback-btn"
                  onClick={() => void handleOpenFallbackModal()}
                >
                  离线提示词 / 回填
                </button>
                <button
                  type="button"
                  className="btn btn-sage"
                  data-testid="generate-rolling-report-btn"
                  disabled={generating}
                  onClick={() => void handleGenerateRollingReport()}
                >
                  {generating
                    ? '正在生成滚动报告...'
                    : `一键生成第 ${milestone.nextMilestoneBatchIndex} 期分析与定制推荐报告`}
                </button>
              </>
            )}
          </div>
        </div>

        {statusMessage && (
          <div
            className={`m5-alert ${needsFallback ? 'warning' : 'success'}`}
            data-testid="discover-status-banner"
          >
            <div>{statusMessage}</div>
            {needsFallback && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                style={{ marginTop: 8 }}
                data-testid="discover-fallback-shortcut-btn"
                onClick={() => void handleOpenFallbackModal()}
              >
                打开离线提示词复制 / 回填弹窗
              </button>
            )}
          </div>
        )}
      </section>

      {/* 期次切换与滚动报告渲染 */}
      <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="m5-toolbar-row">
          <div style={{ fontWeight: 700, fontSize: 15 }}>滚动迭代分析与定制书单报告</div>
          {sortedReports.length > 0 && (
            <div className="filter-tabs" role="tablist" aria-label="报告期次切换" data-testid="rolling-batch-tabs">
              {sortedReports.map((r) => (
                <button
                  key={r.batch_index}
                  type="button"
                  role="tab"
                  aria-selected={activeReport?.batch_index === r.batch_index}
                  className={`filter-tab-btn ${activeReport?.batch_index === r.batch_index ? 'active' : ''}`}
                  data-testid={`rolling-batch-tab-${r.batch_index}`}
                  onClick={() => setSelectedBatchIndex(r.batch_index)}
                >
                  第 {r.batch_index} 期{r.batch_index >= 2 ? ' · 演进对比' : ''} ({r.paper_range[0]}–{r.paper_range[1]})
                </button>
              ))}
            </div>
          )}
        </div>

        {addFeedback && (
          <div className="m5-alert info" data-testid="rec-add-feedback">
            {addFeedback}
          </div>
        )}

        {activeReport ? (
          <div data-testid="active-rolling-report">
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                alignItems: 'center',
                marginBottom: 12,
                fontSize: 12,
                color: 'var(--text-secondary)',
              }}
            >
              <span className="status-pill indigo">
                涵盖篇目：{activeReport.included_paper_ids.join(', ')}
              </span>
              <span className="status-pill sage">
                累计归档：{activeReport.carry_over_summary.cumulative_read_count} 篇
              </span>
              <span>生成时间：{activeReport.created_at.slice(0, 19).replace('T', ' ')}</span>
            </div>

            {activeReport.carry_over_summary.evolution_narrative && (
              <div className="m5-alert info" style={{ marginBottom: 12 }}>
                <strong>演进脉络摘要：</strong>
                {activeReport.carry_over_summary.evolution_narrative}
              </div>
            )}

            <article
              className="m5-markdown-prose"
              data-testid="rolling-report-markdown"
              dangerouslySetInnerHTML={{ __html: renderedReportHtml }}
            />

            <div style={{ marginTop: 18 }}>
              <div className="card-section-label">
                <span>本期定制后续精读推荐（{activeReport.recommendations.length} 篇）</span>
              </div>
              <div className="recommendations-grid" data-testid="recommendations-grid">
                {activeReport.recommendations.map((rec, idx) => {
                  const existing = findExistingPaperByTitle(rec.title);
                  return (
                    <div
                      key={`${rec.title}-${idx}`}
                      className="rec-card"
                      data-testid={`recommendation-card-${idx}`}
                    >
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ fontWeight: 700, fontSize: 14.5 }}>{rec.title}</div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                          {rec.author ? `${rec.author}` : '经济学推荐文献'}
                          {rec.year ? ` · ${rec.year}` : ''} · 建议来源：{rec.suggested_source_name}
                        </div>
                        {rec.tags && rec.tags.length > 0 && (
                          <div className="tag-row">
                            {rec.tags.map((t) => (
                              <span key={t} className="tag-chip">
                                {t}
                              </span>
                            ))}
                          </div>
                        )}
                        <div style={{ fontSize: 12.5, color: 'var(--text-primary)', lineHeight: 1.55 }}>
                          {rec.reason}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`rec-search-btn-${idx}`}
                          onClick={() =>
                            void handleOpenOfficialUrl(rec.suggested_source_name, rec.search_url)
                          }
                        >
                          检索直达 ↗
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${existing ? '' : 'btn-primary'}`}
                          data-testid={`rec-add-btn-${idx}`}
                          disabled={addingTitle === rec.title}
                          onClick={() => void handleAddRecommendationToReadingList(rec)}
                        >
                          {existing
                            ? '已在书库 · 去工作台'
                            : addingTitle === rec.title
                              ? '加入中...'
                              : '+ 一键加入待读'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }} data-testid="rolling-report-empty">
            暂无已生成的滚动分析报告。当完成第 6、12、18... 篇（累计 ≥ 4 栏且第 4/5/6 核心栏至少完成 2 项）后，即可在此解锁生成定制分析与推荐书单。
          </div>
        )}
      </section>

      {/* 官方文献检索与免费下载网站直达清单 */}
      <section className="paper-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="m5-toolbar-row">
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>官方经济学文献检索与免费获取站</h2>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}>
              输入检索关键词后，点击下方任意官方数据库即可一键构造检索地址并安全跳转（仅允许 HTTP/HTTPS 协议）。
            </div>
          </div>

          <div className="m5-filter-row">
            <input
              type="text"
              className="input-control"
              style={{ minWidth: 240 }}
              placeholder="输入论文标题、作者或关键词（如 DID / Akerlof）..."
              aria-label="官方文献检索关键词"
              data-testid="official-search-keyword-input"
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
            />
            {searchKeyword && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSearchKeyword('')}
              >
                清空
              </button>
            )}
          </div>
        </div>

        {offlineLinkWarning && (
          <div className="m5-alert warning" data-testid="discover-offline-search-warning">
            <div>
              当前处于<strong>离线模式</strong>，需要联网才能访问「{offlineLinkWarning.name}」。您可前往「设置」关闭离线模式，或复制下方已构造的官方检索 URL：
            </div>
            <div style={{ marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ fontSize: 11.5, wordBreak: 'break-all' }}>{offlineLinkWarning.url}</code>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void api.writeClipboardText(offlineLinkWarning.url)}
              >
                复制检索链接
              </button>
            </div>
          </div>
        )}

        <div>
          <div className="card-section-label">
            <span>国际免费与预印本权威库</span>
          </div>
          <div className="sources-grid" data-testid="international-sources-grid">
            {paperSources.international_free.map((src) => {
              const targetUrl = buildOfficialSearchUrl(src.url, searchKeyword);
              return (
                <div key={src.url} className="source-site-card">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong style={{ fontSize: 14 }}>{src.name}</strong>
                      {src.freshman_friendly && <span className="status-pill sage">新手友好</span>}
                    </div>
                    <div style={{ fontSize: 11.5, color: 'var(--color-indigo-deep)' }}>{src.access}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {src.highlights}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`official-source-btn-${src.name}`}
                    onClick={() => void handleOpenOfficialUrl(src.name, targetUrl)}
                  >
                    {searchKeyword.trim() ? `检索“${searchKeyword.trim()}” ↗` : '访问官网 ↗'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <div className="card-section-label">
            <span>中文官方与核心期刊门户</span>
          </div>
          <div className="sources-grid" data-testid="chinese-sources-grid">
            {paperSources.chinese_official.map((src) => {
              const targetUrl = buildOfficialSearchUrl(src.url, searchKeyword);
              return (
                <div key={src.url} className="source-site-card">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <strong style={{ fontSize: 14 }}>{src.name}</strong>
                    <div style={{ fontSize: 11.5, color: 'var(--color-indigo-deep)' }}>{src.access}</div>
                    <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      {src.highlights}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid={`official-source-btn-${src.name}`}
                    onClick={() => void handleOpenOfficialUrl(src.name, targetUrl)}
                  >
                    {searchKeyword.trim() ? `检索“${searchKeyword.trim()}” ↗` : '访问官网 ↗'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="timeline-excerpts-grid">
          <div className="timeline-excerpt-box">
            <div className="timeline-excerpt-label">高校图书馆常用数据库</div>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {paperSources.university_library_databases.map((db) => (
                <li key={db.name} style={{ marginBottom: 4 }}>
                  <strong>{db.name}：</strong>
                  {db.description}
                </li>
              ))}
            </ul>
          </div>

          <div className="timeline-excerpt-box">
            <div className="timeline-excerpt-label">中文权威推荐期刊 & 实操小贴士</div>
            <div style={{ marginBottom: 6 }}>
              <strong>中文核心期刊：</strong>
              {paperSources.recommended_chinese_journals.join(' · ')}
            </div>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {paperSources.practical_tips.map((tip, i) => (
                <li key={i} style={{ marginBottom: 4 }}>
                  {tip}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {fallbackModalOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="滚动 6 篇分析离线提示词兜底"
          data-testid="rolling-fallback-modal"
        >
          <div className="m5-modal-card">
            <div className="m5-toolbar-row">
              <h3 style={{ margin: 0, fontSize: 16 }}>滚动 6 篇报告 · 离线提示词复制 / 回填</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFallbackModalOpen(false)}
              >
                关闭
              </button>
            </div>
            <div className="form-field">
              <label htmlFor="rolling-fallback-prompt">待复制完整提示词</label>
              <textarea
                id="rolling-fallback-prompt"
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
              <label htmlFor="rolling-fallback-response">粘贴外部模型返回的 JSON</label>
              <textarea
                id="rolling-fallback-response"
                data-testid="rolling-fallback-response-textarea"
                className="input-control"
                style={{ height: 140, padding: 10, resize: 'vertical' }}
                placeholder='{"markdown_report": "...", "recommendations": [...], "carry_over_summary": {...}}'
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
                data-testid="rolling-parse-fallback-btn"
                disabled={fallbackParsing}
                onClick={() => void handleParseFallbackRolling()}
              >
                {fallbackParsing ? '解析保存中...' : '解析并保存本期报告'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
