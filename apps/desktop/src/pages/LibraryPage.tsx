import React, { useDeferredValue, useMemo, useRef, useState } from 'react';
import {
  computeThreeCircleCounts,
  extractAvailableTags,
  filterLibraryItems,
  formatMissingColumnsSummary,
  type NoteFieldKey,
} from '@anti-economic/core';
import {
  ImportPaperModal,
  inferMetadataFromFileName,
  inferSourceTypeFromName,
  type PendingImportDraft,
} from '../components/ImportPaperModal.js';
import { getDesktopApi } from '../services/desktop-api.js';
import type { AppPageProps, DesktopImportPaperInput, LibraryFilterMode } from '../types/ipc.js';

export const LibraryPage: React.FC<AppPageProps> = ({
  bootstrap,
  libraryFilter,
  onNavigate,
  onOpenPaperInWorkbench,
  onRefreshState,
}) => {
  const { papers } = bootstrap;
  const api = getDesktopApi();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTier, setSelectedTier] = useState<string>('all');
  const [selectedTag, setSelectedTag] = useState<string>('all');
  const [rebuilding, setRebuilding] = useState(false);

  const [importDraft, setImportDraft] = useState<PendingImportDraft | null>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  const counts = useMemo(() => computeThreeCircleCounts(papers), [papers]);
  const availableTags = useMemo(() => extractAvailableTags(papers), [papers]);
  const tierOptions = useMemo(() => {
    const known: Array<{ value: string; label: string }> = [
      { value: 'intuition', label: '一、零数学门槛（经济学直觉）' },
      { value: 'micro_mechanism', label: '二、微观机制突破' },
      { value: 'empirical', label: '三、现代实证与因果推断' },
      { value: 'macro_dev', label: '四、宏观、发展与中国视角' },
      { value: 'custom', label: '自定义导入文献' },
    ];
    const knownSet = new Set(known.map((k) => k.value));
    const extras = Array.from(
      new Set(
        papers
          .map((p) => p.tier_code)
          .filter((code) => Boolean(code) && !knownSet.has(code))
      )
    ).map((code) => ({ value: code, label: code }));
    return [...known, ...extras];
  }, [papers]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredPapers = useMemo(() => {
    const base = filterLibraryItems(papers, libraryFilter, deferredSearchQuery);
    return base.filter((p) => {
      if (selectedTier !== 'all' && p.tier_code !== selectedTier) return false;
      if (selectedTag !== 'all' && !p.tags.includes(selectedTag)) return false;
      return true;
    });
  }, [papers, libraryFilter, deferredSearchQuery, selectedTier, selectedTag]);

  const handleFilterChange = (nextFilter: LibraryFilterMode) => {
    onNavigate('library', { libraryFilter: nextFilter });
  };

  const handleRebuildIndex = async () => {
    setRebuilding(true);
    setImportError(null);
    try {
      await api.rebuildLibraryIndex();
      await onRefreshState();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setRebuilding(false);
    }
  };

  const handlePickImport = async () => {
    setImportError(null);
    try {
      const picked = await api.pickPaperFile();
      if (!picked.canceled && picked.filePath && picked.fileName && picked.sourceType) {
        const guess = inferMetadataFromFileName(picked.fileName);
        setImportDraft({
          fileName: picked.fileName,
          sourceType: picked.sourceType,
          sourcePath: picked.filePath,
          suggestedTitle: guess.title,
          suggestedAuthor: guess.author,
          suggestedYear: guess.year,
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

  return (
    <div className="library-page" data-testid="library-page">
      <div className="page-header-row">
        <div>
          <h1 className="page-title">文献库与书目目录</h1>
          <p className="page-subtitle">
            一文一独立文件夹 · 共 {counts.total} 篇（已读 {counts.read} / 未读 {counts.unread}）
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className="btn"
            onClick={() => void handleRebuildIndex()}
            disabled={rebuilding}
          >
            {rebuilding ? '扫描重建中...' : '重建目录索引'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="library-import-btn"
            onClick={() => void handlePickImport()}
          >
            + 导入本地文献
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.md,.markdown,.txt,.docx,.epub"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) {
                const nativePath = api.getPathForFile(f);
                const guess = inferMetadataFromFileName(f.name);
                const bytes = nativePath ? undefined : new Uint8Array(await f.arrayBuffer());
                setImportDraft({
                  fileName: f.name,
                  sourceType: inferSourceTypeFromName(f.name),
                  sourcePath: nativePath || undefined,
                  bytes,
                  suggestedTitle: guess.title,
                  suggestedAuthor: guess.author,
                  suggestedYear: guess.year,
                });
              }
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <div className="paper-card library-toolbar">
        <div className="filter-tabs" role="tablist" aria-label="已读状态筛选">
          <button
            type="button"
            role="tab"
            aria-selected={libraryFilter === 'all'}
            data-testid="library-tab-all"
            className={`filter-tab-btn ${libraryFilter === 'all' ? 'active' : ''}`}
            onClick={() => handleFilterChange('all')}
          >
            全部 ({counts.total})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={libraryFilter === 'read'}
            data-testid="library-tab-read"
            className={`filter-tab-btn ${libraryFilter === 'read' ? 'active' : ''}`}
            onClick={() => handleFilterChange('read')}
          >
            已读 ({counts.read})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={libraryFilter === 'unread'}
            data-testid="library-tab-unread"
            className={`filter-tab-btn ${libraryFilter === 'unread' ? 'active' : ''}`}
            onClick={() => handleFilterChange('unread')}
          >
            未读 ({counts.unread})
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            type="search"
            className="input-control"
            style={{ width: 220 }}
            placeholder="搜索标题、作者、年份、标签..."
            data-testid="library-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <select
            className="input-control"
            aria-label="按梯度分层筛选"
            value={selectedTier}
            onChange={(e) => setSelectedTier(e.target.value)}
          >
            <option value="all">全部难度分层</option>
            {tierOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <select
            className="input-control"
            aria-label="按标签筛选"
            value={selectedTag}
            onChange={(e) => setSelectedTag(e.target.value)}
          >
            <option value="all">全部主题标签</option>
            {availableTags.map((t) => (
              <option key={t.tag} value={t.tag}>
                {t.tag} ({t.count})
              </option>
            ))}
          </select>
        </div>
      </div>

      {filteredPapers.length === 0 ? (
        <div className="paper-card" style={{ textAlign: 'center', padding: 36, color: 'var(--text-muted)' }}>
          当前筛选条件下暂无匹配文献。可切换「全部 / 已读 / 未读」或清空搜索词。
        </div>
      ) : (
        <div className="library-grid" data-testid="library-paper-grid">
          {filteredPapers.map((item) => {
            const summary = formatMissingColumnsSummary({
              completedCount: item.completed_count,
              totalCount: 7,
              isRead: item.is_read,
              missingKeys: item.missing_keys as NoteFieldKey[],
              missingLabels: item.missing_labels,
            });
            return (
              <article
                key={item.paper_id}
                className="paper-card paper-item-card"
                data-testid={`library-card-${item.paper_id}`}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <span className={`status-pill ${item.is_read ? 'sage' : 'amber'}`}>
                      {item.is_read ? `✓ 已读 (${item.completed_count}/7)` : `未读 (${item.completed_count}/7)`}
                    </span>
                    <span className="tag-chip">
                      {item.has_source ? `${item.source_type.toUpperCase()} 原文已导入` : '预置待补原文'}
                    </span>
                  </div>
                  <h3 className="paper-card-title">{item.chinese_title || item.title}</h3>
                  {item.chinese_title && item.title !== item.chinese_title && (
                    <div className="paper-card-sub">{item.title}</div>
                  )}
                  <div className="paper-card-sub">
                    {item.author} ({item.year}) {item.journal ? `· ${item.journal}` : ''}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 5 }}>
                    {summary}
                  </div>
                  <div className="progress-track">
                    <div
                      className={`progress-fill ${item.is_read ? 'sage' : 'amber'}`}
                      style={{ width: `${Math.round((item.completed_count / 7) * 100)}%` }}
                    />
                  </div>
                </div>

                {item.tags.length > 0 && (
                  <div className="tag-row">
                    {item.tags.slice(0, 5).map((tag) => (
                      <span key={tag} className="tag-chip">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderTop: '1px solid var(--border-hairline)',
                    paddingTop: 10,
                    fontSize: 12,
                    color: 'var(--text-secondary)',
                  }}
                >
                  <span>
                    累计 {item.total_minutes} 分钟 · 待攻克 {item.unresolved_questions_count} 问
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid={`open-paper-btn-${item.paper_id}`}
                    onClick={() => void onOpenPaperInWorkbench(item.paper_id)}
                  >
                    精读工作台 →
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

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
