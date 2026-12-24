import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createEmptyAnnotationsFile,
  getNoteCompletionDetail,
  mergeReaderPreferences,
  selectContinueReadingPaper,
  type AiRefNotes,
  type AiSessionUsageSummary,
  type CoreNoteFieldKey,
  type PaperAnnotationItem,
  type PaperAnnotationsFile,
  type PaperBundle,
  type PaperMeta,
  type PaperSessionsFile,
  type ReaderPreferences,
  type ReadingStepNumber,
  type UserNotes,
} from '@anti-economic/core';
import { CitationExportModal } from '../components/CitationExportModal.js';
import { FiveStepTimerBar } from '../components/FiveStepTimerBar.js';
import { PaperReader, type ReaderViewSnapshot } from '../components/PaperReader.js';
import { QuestionBankDrawer } from '../components/QuestionBankDrawer.js';
import {
  SevenColumnNotes,
  type NoteAnnotationLinkRef,
} from '../components/SevenColumnNotes.js';
import { SplitPane } from '../components/SplitPane.js';
import { getDesktopApi } from '../services/desktop-api.js';
import '../styles/workbench.css';
import type { AppPageProps } from '../types/ipc.js';

export interface WorkbenchPageProps extends AppPageProps {
  isWorkbenchActive?: boolean;
  openTabPaperIds?: readonly string[];
  onCloseTab?: (paperId: string) => void;
}

interface TabMemoryCacheEntry {
  bundle: PaperBundle;
  sourceBytes: Uint8Array | null;
  annotations: PaperAnnotationsFile;
  lastUsedAt: number;
}

const MAX_HOT_LRU_TABS = 3;

export const WorkbenchPage: React.FC<WorkbenchPageProps> = ({
  bootstrap,
  selectedPaperId,
  onNavigate,
  onOpenPaperInWorkbench,
  onRefreshState,
  onPaperIndexUpdated,
  isWorkbenchActive = true,
  openTabPaperIds,
  onCloseTab,
}) => {
  const api = getDesktopApi();

  const fallbackPaper = useMemo(
    () => selectContinueReadingPaper(bootstrap.papers),
    [bootstrap.papers]
  );

  const effectivePaperId = useMemo(() => {
    if (selectedPaperId && bootstrap.papers.some((p) => p.paper_id === selectedPaperId)) {
      return selectedPaperId;
    }
    return fallbackPaper?.paper_id ?? null;
  }, [selectedPaperId, bootstrap.papers, fallbackPaper]);

  const activeIndexItem = useMemo(
    () => bootstrap.papers.find((p) => p.paper_id === effectivePaperId) ?? null,
    [bootstrap.papers, effectivePaperId]
  );

  const [bundle, setBundle] = useState<PaperBundle | null>(null);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [annotationsFile, setAnnotationsFile] = useState<PaperAnnotationsFile | null>(null);
  const [readerPreferences, setReaderPreferences] = useState<ReaderPreferences>(() =>
    mergeReaderPreferences(bootstrap.config?.reader_preferences)
  );
  const [highlightedFieldKey, setHighlightedFieldKey] = useState<
    CoreNoteFieldKey | 'other_text' | null
  >(null);
  const [jumpToAnnotationRequest, setJumpToAnnotationRequest] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const highlightClearTimerRef = useRef<number | null>(null);
  const prefsSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const prefsSeqRef = useRef<number>(0);
  const prefsInFlightRef = useRef<number>(0);
  const flushNotesRef = useRef<(() => Promise<UserNotes | null>) | null>(null);

  useEffect(() => {
    if (!bootstrap.config?.reader_preferences || prefsInFlightRef.current > 0) return;
    const merged = mergeReaderPreferences(bootstrap.config.reader_preferences);
    setReaderPreferences((prev) =>
      prev.theme === merged.theme &&
      prev.fontFamily === merged.fontFamily &&
      prev.fontSizePx === merged.fontSizePx &&
      prev.lineHeight === merged.lineHeight &&
      prev.highlightColor === merged.highlightColor &&
      prev.showAnnotations === merged.showAnnotations
        ? prev
        : merged
    );
  }, [bootstrap.config?.reader_preferences]);

  useEffect(() => {
    return () => {
      if (highlightClearTimerRef.current !== null) {
        window.clearTimeout(highlightClearTimerRef.current);
      }
    };
  }, []);

  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [blindfoldActive, setBlindfoldActive] = useState(false);
  const [focusReadingMode, setFocusReadingMode] = useState(false);
  const [usageSummary, setUsageSummary] = useState<AiSessionUsageSummary | null>(null);
  const [questionDrawerOpen, setQuestionDrawerOpen] = useState(false);
  const [tabPickerOpen, setTabPickerOpen] = useState(false);

  // Multi-tab LRU hot cache (max 3 papers keep heavy sourceBytes hot in memory) & per-tab reading snapshots
  const tabLruCacheRef = useRef<Map<string, TabMemoryCacheEntry>>(new Map());
  const tabReadingSnapshotsRef = useRef<Map<string, ReaderViewSnapshot>>(new Map());

  const handleReadingSnapshotChange = useCallback((paperId: string, snap: ReaderViewSnapshot) => {
    tabReadingSnapshotsRef.current.set(paperId, snap);
  }, []);

  const effectiveOpenTabs = useMemo(() => {
    const validIds = new Set(bootstrap.papers.map((p) => p.paper_id));
    const list = (openTabPaperIds ?? []).filter((id) => validIds.has(id));
    if (effectivePaperId && !list.includes(effectivePaperId)) {
      return [...list, effectivePaperId];
    }
    return list;
  }, [openTabPaperIds, bootstrap.papers, effectivePaperId]);

  const unopenedPapers = useMemo(() => {
    const openSet = new Set(effectiveOpenTabs);
    return bootstrap.papers.filter((p) => !openSet.has(p.paper_id));
  }, [bootstrap.papers, effectiveOpenTabs]);

  // Flush pending notes whenever Workbench becomes inactive via AppShell keep-alive
  const prevWorkbenchActiveRef = useRef<boolean>(isWorkbenchActive);
  useEffect(() => {
    if (prevWorkbenchActiveRef.current && !isWorkbenchActive) {
      void flushNotesRef.current?.();
      setTabPickerOpen(false);
    }
    prevWorkbenchActiveRef.current = isWorkbenchActive;
  }, [isWorkbenchActive]);

  const refreshUsageSummary = useCallback(async () => {
    if (typeof api.getAiUsageSummary !== 'function') return;
    try {
      const summary = await api.getAiUsageSummary();
      setUsageSummary(summary);
    } catch {
      // ignore usage polling errors
    }
  }, [api]);

  useEffect(() => {
    void refreshUsageSummary();
  }, [refreshUsageSummary, effectivePaperId]);

  useEffect(() => {
    if (!focusReadingMode) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFocusReadingMode(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [focusReadingMode]);
  const [citationExportOpen, setCitationExportOpen] = useState(false);
  const [notesCollapsed, setNotesCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('antiecon.workbench.notesCollapsed');
      if (saved === 'false') return false;
    } catch {
      // Ignore storage access errors
    }
    return true;
  });
  const [savedSplitRatio, setSavedSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem('antiecon.workbench.splitRatio'));
      if (Number.isFinite(saved) && saved >= 25 && saved <= 75) return saved;
    } catch {
      // Ignore storage access errors
    }
    return 58;
  });

  const toggleNotesCollapsed = useCallback(() => {
    setNotesCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('antiecon.workbench.notesCollapsed', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const handleSplitRatioChange = useCallback((nextRatio: number) => {
    setSavedSplitRatio(nextRatio);
    try {
      window.localStorage.setItem('antiecon.workbench.splitRatio', String(nextRatio));
    } catch {
      // Ignore storage errors
    }
  }, []);

  // Ctrl+\ or Cmd+\ shortcut to toggle collapsible notes drawer
  useEffect(() => {
    if (!isWorkbenchActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        toggleNotesCollapsed();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isWorkbenchActive, toggleNotesCollapsed]);

  const requestSeqRef = useRef(0);

  const pruneTabLruCache = useCallback(() => {
    const cache = tabLruCacheRef.current;
    if (cache.size <= MAX_HOT_LRU_TABS) return;
    const ordered = Array.from(cache.entries()).sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    while (cache.size > MAX_HOT_LRU_TABS && ordered.length > 0) {
      const oldest = ordered.shift();
      if (oldest) cache.delete(oldest[0]);
    }
  }, []);

  const loadPaperData = useCallback(
    async (paperId: string) => {
      const seq = ++requestSeqRef.current;
      const hot = tabLruCacheRef.current.get(paperId);
      if (hot) {
        hot.lastUsedAt = Date.now();
        setBundle(hot.bundle);
        setSourceBytes(hot.sourceBytes);
        setAnnotationsFile(hot.annotations);
        setHighlightedFieldKey(null);
        setJumpToAnnotationRequest(null);
        setBlindfoldActive(hot.bundle.meta.current_step === 5);
        setLoading(false);
        setLoadError(null);
        return;
      }

      setLoading(true);
      setLoadError(null);
      try {
        const [loadedBundle, loadedBytes, loadedAnnotations] = await Promise.all([
          api.getPaperBundle(paperId),
          api.readPaperSourceBytes(paperId),
          typeof api.getPaperAnnotations === 'function'
            ? api.getPaperAnnotations(paperId).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (requestSeqRef.current !== seq) return;
        const resolvedAnnotations =
          loadedAnnotations ?? loadedBundle.annotations ?? createEmptyAnnotationsFile(paperId);
        tabLruCacheRef.current.set(paperId, {
          bundle: loadedBundle,
          sourceBytes: loadedBytes,
          annotations: resolvedAnnotations,
          lastUsedAt: Date.now(),
        });
        pruneTabLruCache();
        setBundle(loadedBundle);
        setSourceBytes(loadedBytes);
        setAnnotationsFile(resolvedAnnotations);
        setHighlightedFieldKey(null);
        setJumpToAnnotationRequest(null);
        setBlindfoldActive(loadedBundle.meta.current_step === 5);
      } catch (err) {
        if (requestSeqRef.current !== seq) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (requestSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [api, pruneTabLruCache]
  );

  // Evict closed tabs from LRU cache to free PDF byte buffers immediately
  useEffect(() => {
    const openSet = new Set(effectiveOpenTabs);
    for (const key of Array.from(tabLruCacheRef.current.keys())) {
      if (!openSet.has(key)) {
        tabLruCacheRef.current.delete(key);
        tabReadingSnapshotsRef.current.delete(key);
      }
    }
  }, [effectiveOpenTabs]);

  useEffect(() => {
    if (!effectivePaperId) {
      setBundle(null);
      setSourceBytes(null);
      setAnnotationsFile(null);
      return;
    }
    void loadPaperData(effectivePaperId);
  }, [effectivePaperId, loadPaperData]);

  const handleSourceAttached = useCallback(
    async (updatedBundle: PaperBundle) => {
      const seq = requestSeqRef.current;
      setBundle(updatedBundle);
      try {
        const bytes = await api.readPaperSourceBytes(updatedBundle.meta.paper_id);
        if (requestSeqRef.current === seq) {
          setSourceBytes(bytes);
          const cached = tabLruCacheRef.current.get(updatedBundle.meta.paper_id);
          if (cached) {
            cached.bundle = updatedBundle;
            cached.sourceBytes = bytes;
            cached.lastUsedAt = Date.now();
          }
        }
      } catch {
        // Keep bundle even if byte reload fails
      }
    },
    [api]
  );

  const handleMetaUpdated = useCallback((nextMeta: PaperMeta) => {
    setBundle((prev) => {
      const next = prev ? { ...prev, meta: nextMeta } : prev;
      if (next) {
        const cached = tabLruCacheRef.current.get(next.meta.paper_id);
        if (cached) cached.bundle = next;
      }
      return next;
    });
  }, []);

  const handleSessionsUpdated = useCallback((nextSessions: PaperSessionsFile) => {
    setBundle((prev) => {
      const next = prev ? { ...prev, sessions: nextSessions } : prev;
      if (next) {
        const cached = tabLruCacheRef.current.get(next.meta.paper_id);
        if (cached) cached.bundle = next;
      }
      return next;
    });
  }, []);

  const handleNotesUpdated = useCallback((nextNotes: UserNotes) => {
    setBundle((prev) => {
      const next = prev ? { ...prev, notesUser: nextNotes } : prev;
      if (next) {
        const cached = tabLruCacheRef.current.get(next.meta.paper_id);
        if (cached) cached.bundle = next;
      }
      return next;
    });
  }, []);

  const handleAiRefUpdated = useCallback((nextAiRef: AiRefNotes) => {
    setBundle((prev) => {
      const next = prev ? { ...prev, notesAiRef: nextAiRef } : prev;
      if (next) {
        const cached = tabLruCacheRef.current.get(next.meta.paper_id);
        if (cached) cached.bundle = next;
      }
      return next;
    });
  }, []);

  const handleStepSelected = useCallback((step: ReadingStepNumber) => {
    if (step === 5) {
      setBlindfoldActive(true);
      setNotesCollapsed(false);
    } else {
      setBlindfoldActive(false);
    }
  }, []);

  const handleInsertNoteSnippet = useCallback(
    async (targetField: CoreNoteFieldKey | 'other_text', snippet: string) => {
      if (!bundle) return;
      const targetPaperId = bundle.meta.paper_id;
      const flushedNotes = flushNotesRef.current ? await flushNotesRef.current() : null;
      const baseNotes = flushedNotes ?? bundle.notesUser;
      const existingVal = baseNotes[targetField] ?? '';
      const nextVal = existingVal.trim() ? `${existingVal.trim()}\n\n${snippet}` : snippet;
      const nextNotes: UserNotes = {
        ...baseNotes,
        [targetField]: nextVal,
        updated_at: new Date().toISOString(),
      };
      const saved = await api.saveUserNotes(targetPaperId, nextNotes);
      setBundle((prev) =>
        prev && prev.meta.paper_id === targetPaperId ? { ...prev, notesUser: saved.notes } : prev
      );
      setNotesCollapsed(false);
      if (onPaperIndexUpdated && saved.indexItem) {
        onPaperIndexUpdated(saved.indexItem);
      } else {
        await onRefreshState();
      }
    },
    [api, bundle, onPaperIndexUpdated, onRefreshState]
  );

  const handleOpenQuestionDrawerFromHeader = useCallback(async () => {
    if (flushNotesRef.current) {
      await flushNotesRef.current();
    }
    setQuestionDrawerOpen(true);
  }, []);

  const handleQuickSwitchAiProvider = useCallback(
    async (providerId: string) => {
      if (!providerId) return;
      await api.updateAppConfig({ selected_ai_config_id: providerId });
      await onRefreshState();
    },
    [api, onRefreshState]
  );

  const handleReaderPreferencesChange = useCallback(
    (next: ReaderPreferences) => {
      const seq = ++prefsSeqRef.current;
      prefsInFlightRef.current += 1;
      setReaderPreferences(next);
      if (typeof api.updateAppConfig === 'function') {
        prefsSaveQueueRef.current = prefsSaveQueueRef.current
          .then(async () => {
            await api.updateAppConfig({ reader_preferences: next });
            if (prefsSeqRef.current === seq) {
              void onRefreshState().catch(() => undefined);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            prefsInFlightRef.current = Math.max(0, prefsInFlightRef.current - 1);
          });
      } else {
        prefsInFlightRef.current = Math.max(0, prefsInFlightRef.current - 1);
      }
    },
    [api, onRefreshState]
  );

  const handleAnnotationsChange = useCallback((next: PaperAnnotationsFile) => {
    setAnnotationsFile(next);
    setBundle((prev) => {
      const updated = prev ? { ...prev, annotations: next } : prev;
      if (updated) {
        const cached = tabLruCacheRef.current.get(updated.meta.paper_id);
        if (cached) {
          cached.bundle = updated;
          cached.annotations = next;
        }
      }
      return updated;
    });
  }, []);

  const handleSwitchTab = useCallback(
    async (targetPaperId: string) => {
      if (targetPaperId === effectivePaperId) return;
      await flushNotesRef.current?.();
      setTabPickerOpen(false);
      await onOpenPaperInWorkbench(targetPaperId);
    },
    [effectivePaperId, onOpenPaperInWorkbench]
  );

  const handleJumpToAnnotation = useCallback((annotationId: string) => {
    setJumpToAnnotationRequest((prev) => ({
      id: annotationId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, []);

  const handleAnnotationLinkedClick = useCallback(
    (fieldKey: CoreNoteFieldKey | 'other_text') => {
      setNotesCollapsed(false);
      setHighlightedFieldKey(fieldKey);
      if (highlightClearTimerRef.current !== null) {
        window.clearTimeout(highlightClearTimerRef.current);
      }
      highlightClearTimerRef.current = window.setTimeout(() => {
        setHighlightedFieldKey(null);
      }, 2400);
    },
    []
  );

  const annotationLinks = useMemo<NoteAnnotationLinkRef[]>(() => {
    if (!annotationsFile) return [];
    return annotationsFile.items
      .filter(
        (
          item
        ): item is PaperAnnotationItem & {
          linkedNoteField: CoreNoteFieldKey | 'other_text';
        } => Boolean(item.linkedNoteField)
      )
      .map((item) => ({
        id: item.id,
        fieldKey: item.linkedNoteField,
        quote: item.quote,
        color: item.color,
      }));
  }, [annotationsFile]);

  if (!effectivePaperId || !activeIndexItem) {
    return (
      <div className="workbench-page" data-testid="workbench-page">
        <div className="paper-card slot-placeholder-card">
          <h2 style={{ margin: 0, fontSize: 18 }}>精读工作台</h2>
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            当前书库暂无可选文献，请先返回概览看板或文献库导入论文。
          </p>
          <div>
            <button type="button" className="btn btn-primary" onClick={() => onNavigate('overview')}>
              ← 返回概览看板
            </button>
          </div>
        </div>
      </div>
    );
  }

  const displayTitle =
    bundle?.meta.chinese_title ||
    bundle?.meta.title ||
    activeIndexItem.chinese_title ||
    activeIndexItem.title;

  const noteCompletionBadge = bundle
    ? `${getNoteCompletionDetail(bundle.notesUser).completedCount}/7`
    : undefined;

  return (
    <div
      className={`workbench-page ${focusReadingMode ? 'workbench-focus-mode' : ''}`}
      data-testid={isWorkbenchActive ? 'workbench-page' : 'workbench-page-cached'}
    >
      {focusReadingMode && (
        <div className="focus-exit-floating-bar" data-testid="focus-reading-floating-bar">
          <span style={{ fontSize: 12, fontWeight: 600 }}>{displayTitle}</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="exit-focus-reading-btn"
            onClick={() => setFocusReadingMode(false)}
          >
            退出专注阅读 (Esc)
          </button>
        </div>
      )}
      {/* 浏览器风格多项目并行标签条 */}
      {effectiveOpenTabs.length > 0 && (
        <div
          className="workbench-tab-bar"
          data-testid="workbench-tab-bar"
          role="tablist"
          aria-label="已打开的精读文献标签页"
        >
          <div className="workbench-tabs-scroll">
            {effectiveOpenTabs.map((pid) => {
              const pInfo = bootstrap.papers.find((p) => p.paper_id === pid);
              if (!pInfo) return null;
              const isTabActive = pid === effectivePaperId;
              const label = pInfo.chinese_title || pInfo.title;
              return (
                <div
                  key={pid}
                  role="tab"
                  aria-selected={isTabActive}
                  className={`workbench-tab-item ${isTabActive ? 'active' : ''}`}
                  data-testid={`workbench-tab-${pid}`}
                  onClick={() => void handleSwitchTab(pid)}
                  onMouseDown={(e) => {
                    if (e.button === 1 && onCloseTab && effectiveOpenTabs.length > 1) {
                      e.preventDefault();
                      onCloseTab(pid);
                    }
                  }}
                  title={`${label} (${pInfo.year})`}
                >
                  <span className="workbench-tab-label">{label}</span>
                  {onCloseTab && effectiveOpenTabs.length > 1 && (
                    <button
                      type="button"
                      className="workbench-tab-close-btn"
                      data-testid={`workbench-tab-close-${pid}`}
                      aria-label={`关闭标签 ${label}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onCloseTab(pid);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {unopenedPapers.length > 0 && (
            <div className="workbench-tab-add-wrap">
              <button
                type="button"
                className="workbench-tab-add-btn"
                data-testid="workbench-tab-add-btn"
                onClick={() => setTabPickerOpen((v) => !v)}
                title="在新标签页打开其他文献并行精读"
                aria-label="新开文献标签页"
              >
                +
              </button>
              {tabPickerOpen && (
                <div
                  className="workbench-tab-picker-popover"
                  data-testid="workbench-tab-picker-popover"
                >
                  <div className="workbench-tab-picker-title">并行打开其他文献</div>
                  {unopenedPapers.slice(0, 14).map((p) => (
                    <button
                      key={p.paper_id}
                      type="button"
                      className="workbench-tab-picker-option"
                      data-testid={`workbench-tab-pick-${p.paper_id}`}
                      onClick={() => void handleSwitchTab(p.paper_id)}
                    >
                      <span>{p.chinese_title || p.title}</span>
                      <span style={{ opacity: 0.65, fontSize: 11 }}>{p.year}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <header className="workbench-header">
        <div className="workbench-header-left">
          <button
            type="button"
            className="btn btn-sm"
            data-testid="workbench-back-overview-btn"
            onClick={() => onNavigate('overview')}
          >
            ← 概览
          </button>
          <h1 className="workbench-paper-title" data-testid="workbench-paper-title" title={displayTitle}>
            {displayTitle}
          </h1>
          <span className="workbench-paper-subtitle">
            {bundle?.meta.author ?? activeIndexItem.author} ·{' '}
            {bundle?.meta.year ?? activeIndexItem.year}
          </span>
        </div>

        <div className="workbench-header-actions">
          <select
            aria-label="切换精读文献"
            className="input-control workbench-paper-select"
            data-testid="workbench-paper-select"
            value={effectivePaperId}
            onChange={(e) => void onOpenPaperInWorkbench(e.target.value)}
          >
            {bootstrap.papers.map((p) => (
              <option key={p.paper_id} value={p.paper_id}>
                {p.chinese_title || p.title} ({p.year})
              </option>
            ))}
          </select>

          {bootstrap.config.ai_providers.length > 0 && (
            <select
              aria-label="快速切换 AI 模型"
              className="input-control workbench-model-select"
              data-testid="workbench-ai-provider-select"
              value={
                bootstrap.config.selected_ai_config_id ??
                bootstrap.config.ai_providers[0]?.id ??
                ''
              }
              onChange={(e) => void handleQuickSwitchAiProvider(e.target.value)}
              title="快速切换当前生效的 AI 模型配置"
            >
              {bootstrap.config.ai_providers.map((p) => (
                <option key={p.id} value={p.id}>
                  AI: {p.model || p.label}
                </option>
              ))}
            </select>
          )}

          {usageSummary && usageSummary.totalTokens > 0 && (
            <span
              className="status-pill sage"
              data-testid="workbench-token-usage-badge"
              title={`本次会话累计 AI 请求 ${usageSummary.requestCount} 次：输入 ${usageSummary.promptTokens} / 输出 ${usageSummary.completionTokens} / 缓存命中 ${usageSummary.cacheHitTokens}`}
            >
              Token {usageSummary.totalTokens >= 1000 ? `${(usageSummary.totalTokens / 1000).toFixed(1)}k` : usageSummary.totalTokens}
            </span>
          )}

          {bundle && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="workbench-citation-export-btn"
                onClick={() => setCitationExportOpen(true)}
              >
                引用 / 导出
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="header-question-drawer-btn"
                onClick={() => void handleOpenQuestionDrawerFromHeader()}
              >
                ? 疑问 ({bundle.notesUser.open_questions.filter((q) => !q.resolved).length})
              </button>
              <button
                type="button"
                className={`btn btn-sm ${!notesCollapsed ? 'btn-primary' : ''}`}
                data-testid="header-toggle-notes-btn"
                onClick={toggleNotesCollapsed}
                title="展开或收起右侧七栏笔记（快捷键 Ctrl+\）"
              >
                {notesCollapsed ? `◀ 笔记 (${noteCompletionBadge})` : `▶ 收起笔记`}
              </button>
            </>
          )}
        </div>
      </header>

      {loading && !bundle && (
        <div className="paper-card" style={{ padding: 24, color: 'var(--text-secondary)' }}>
          正在加载文献原文、计时记录与七栏笔记...
        </div>
      )}

      {loadError && (
        <div className="paper-card" style={{ padding: 18, color: 'var(--color-crimson)' }}>
          加载工作台文献失败：{loadError}
        </div>
      )}

      {bundle && (
        <>
          <FiveStepTimerBar
            meta={bundle.meta}
            sessionsFile={bundle.sessions}
            readingWorkflow={bootstrap.readingWorkflow}
            onMetaUpdated={handleMetaUpdated}
            onSessionsUpdated={handleSessionsUpdated}
            onStepSelected={handleStepSelected}
            onRefreshState={onRefreshState}
            extraBeforeQuitFlushRef={flushNotesRef}
            isActive={isWorkbenchActive}
          />

          <SplitPane
            initialRatio={savedSplitRatio}
            minRatio={25}
            maxRatio={75}
            rightCollapsed={notesCollapsed}
            rightToggleBadge={noteCompletionBadge}
            onToggleRightCollapsed={toggleNotesCollapsed}
            onRatioChange={handleSplitRatioChange}
            left={
              <PaperReader
                bundle={bundle}
                sourceBytes={sourceBytes}
                paperSources={bootstrap.paperSources}
                currentStep={bundle.meta.current_step}
                blindfoldActive={blindfoldActive}
                onToggleBlindfold={setBlindfoldActive}
                onSourceAttached={handleSourceAttached}
                onRefreshState={async () => {
                  await onRefreshState();
                  await refreshUsageSummary();
                }}
                onInsertNoteSnippet={handleInsertNoteSnippet}
                readerPreferences={readerPreferences}
                onReaderPreferencesChange={handleReaderPreferencesChange}
                annotations={annotationsFile ?? undefined}
                onAnnotationsChange={handleAnnotationsChange}
                jumpToAnnotationRequest={jumpToAnnotationRequest}
                onAnnotationLinkedClick={handleAnnotationLinkedClick}
                focusReadingMode={focusReadingMode}
                onToggleFocusReadingMode={() => setFocusReadingMode((v) => !v)}
                isActive={isWorkbenchActive}
                initialReadingSnapshot={tabReadingSnapshotsRef.current.get(bundle.meta.paper_id) ?? null}
                onReadingSnapshotChange={handleReadingSnapshotChange}
              />
            }
            right={
              <SevenColumnNotes
                paperId={bundle.meta.paper_id}
                initialNotes={bundle.notesUser}
                aiRef={bundle.notesAiRef}
                noteTemplate={bootstrap.noteTemplate}
                onNotesUpdated={handleNotesUpdated}
                onAiRefUpdated={handleAiRefUpdated}
                onOpenQuestionDrawer={() => setQuestionDrawerOpen(true)}
                onRefreshState={onRefreshState}
                onPaperIndexUpdated={onPaperIndexUpdated}
                flushPendingNotesRef={flushNotesRef}
                annotationLinks={annotationLinks}
                highlightedFieldKey={highlightedFieldKey}
                onJumpToAnnotation={handleJumpToAnnotation}
              />
            }
          />

          <QuestionBankDrawer
            open={questionDrawerOpen}
            currentPaperId={bundle.meta.paper_id}
            currentPaperTitle={displayTitle}
            currentPaperNotes={bundle.notesUser}
            onClose={() => setQuestionDrawerOpen(false)}
            onCurrentPaperNotesUpdated={handleNotesUpdated}
            onRefreshState={onRefreshState}
          />

          <CitationExportModal
            open={citationExportOpen}
            bundle={bundle}
            onClose={() => setCitationExportOpen(false)}
          />
        </>
      )}
    </div>
  );
};
