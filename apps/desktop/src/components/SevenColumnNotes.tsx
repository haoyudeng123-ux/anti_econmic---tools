import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  canUnlockAiColumn,
  formatMissingColumnsSummary,
  getNoteCompletionDetail,
  KEY_CORE_NOTE_FIELD_KEYS,
  reconcileAiUnlockState,
  SEVENTH_NOTE_FIELD_META,
  syncOpenQuestionsFromCriticalThinking,
  type AiRefNotes,
  type CoreNoteFieldKey,
  type LibraryIndexItem,
  type NoteTemplate,
  type UserNotes,
} from '@anti-economic/core';
import { getDesktopApi, isOfflineBlockedError } from '../services/desktop-api.js';

export type NoteAnnotationLinkColor = 'butter' | 'mint' | 'sky' | 'peach' | 'lavender' | string;

export interface NoteAnnotationLinkRef {
  id: string;
  fieldKey: CoreNoteFieldKey | 'other_text';
  quote: string;
  color: NoteAnnotationLinkColor;
}

const KEY_CORE_FIELD_SET = new Set<CoreNoteFieldKey>(KEY_CORE_NOTE_FIELD_KEYS);

const ANNOTATION_DOT_COLORS: Record<string, string> = {
  butter: '#eab308',
  mint: '#22c55e',
  sky: '#0ea5e9',
  peach: '#f97316',
  lavender: '#a855f7',
};

export interface SevenColumnNotesProps {
  paperId: string;
  initialNotes: UserNotes;
  aiRef: AiRefNotes | null;
  noteTemplate: NoteTemplate;
  onNotesUpdated: (notes: UserNotes) => void;
  onAiRefUpdated: (aiRef: AiRefNotes) => void;
  onOpenQuestionDrawer: () => void;
  onRefreshState: () => Promise<void>;
  onPaperIndexUpdated?: (item: LibraryIndexItem) => void;
  flushPendingNotesRef?: React.MutableRefObject<(() => Promise<UserNotes | null>) | null>;
  annotationLinks?: NoteAnnotationLinkRef[];
  highlightedFieldKey?: CoreNoteFieldKey | 'other_text' | null;
  onJumpToAnnotation?: (annotationId: string) => void;
}

type SaveStatus = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

export const SevenColumnNotes: React.FC<SevenColumnNotesProps> = React.memo(({
  paperId,
  initialNotes,
  aiRef,
  noteTemplate,
  onNotesUpdated,
  onAiRefUpdated,
  onOpenQuestionDrawer,
  onRefreshState,
  onPaperIndexUpdated,
  flushPendingNotesRef,
  annotationLinks,
  highlightedFieldKey,
  onJumpToAnnotation,
}) => {
  const api = getDesktopApi();

  const [notes, setNotes] = useState<UserNotes>(initialNotes);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  // AI generation & fallback modal states
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiNeedsFallbackHint, setAiNeedsFallbackHint] = useState(false);
  const [fallbackModalOpen, setFallbackModalOpen] = useState(false);
  const [fallbackPromptText, setFallbackPromptText] = useState('');
  const [fallbackPromptLoading, setFallbackPromptLoading] = useState(false);
  const [fallbackCopyDone, setFallbackCopyDone] = useState(false);
  const [fallbackResponseText, setFallbackResponseText] = useState('');
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [fallbackParsing, setFallbackParsing] = useState(false);

  const debounceTimerRef = useRef<number | null>(null);
  const latestNotesRef = useRef<UserNotes>(initialNotes);
  const latestPaperIdRef = useRef<string>(paperId);
  const latestAiRef = useRef<AiRefNotes | null>(aiRef);
  const lastSavedTimestampRef = useRef<string>(initialNotes.updated_at);
  const dirtyRef = useRef<boolean>(false);
  const editRevisionRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const fieldCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const onPaperIndexUpdatedRef = useRef(onPaperIndexUpdated);
  onPaperIndexUpdatedRef.current = onPaperIndexUpdated;

  latestAiRef.current = aiRef;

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
    if (!highlightedFieldKey) return;
    const cardEl = fieldCardRefs.current[highlightedFieldKey];
    if (cardEl && typeof cardEl.scrollIntoView === 'function') {
      cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [highlightedFieldKey]);

  const persistNotes = useCallback(
    async (targetPaperId: string, candidateNotes: UserNotes) => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const sentRevision = editRevisionRef.current;
      const syncedQuestions = syncOpenQuestionsFromCriticalThinking(
        candidateNotes.critical_thinking,
        candidateNotes.open_questions
      );
      const payload: UserNotes = {
        ...candidateNotes,
        open_questions: syncedQuestions,
      };

      dirtyRef.current = false;
      if (mountedRef.current && latestPaperIdRef.current === targetPaperId) {
        setSaveStatus('saving');
        setSaveError(null);
      }

      const prevSave = saveQueueRef.current;
      const shouldWaitPrev = inFlightSaveRef.current !== null;
      let run: Promise<void> | null = null;
      run = (async () => {
        if (shouldWaitPrev) {
          await prevSave.catch(() => undefined);
        }
        try {
          const result = await api.saveUserNotes(targetPaperId, payload);

          if (latestPaperIdRef.current === targetPaperId) {
            lastSavedTimestampRef.current = result.notes.updated_at;
            if (editRevisionRef.current === sentRevision) {
              latestNotesRef.current = result.notes;
              if (mountedRef.current) {
                setNotes(result.notes);
                setSaveStatus('saved');
              }
              onNotesUpdated(result.notes);

              if (latestAiRef.current) {
                const reconciled = reconcileAiUnlockState(result.notes, latestAiRef.current);
                onAiRefUpdated(reconciled);
              }
            } else {
              // Concurrent edits happened while this save was in-flight: preserve latest text & dirty state
              if (result.notes.first_completed_at && !latestNotesRef.current.first_completed_at) {
                const mergedMeta: UserNotes = {
                  ...latestNotesRef.current,
                  first_completed_at: result.notes.first_completed_at,
                };
                latestNotesRef.current = mergedMeta;
                if (mountedRef.current) {
                  setNotes(mergedMeta);
                }
              }
              dirtyRef.current = true;
              if (mountedRef.current) {
                setSaveStatus('dirty');
              }
            }
          }

          if (onPaperIndexUpdatedRef.current && result.indexItem) {
            onPaperIndexUpdatedRef.current(result.indexItem);
          } else {
            await onRefreshState();
          }
        } catch (err) {
          if (latestPaperIdRef.current === targetPaperId) {
            dirtyRef.current = true;
            if (mountedRef.current && editRevisionRef.current === sentRevision) {
              setSaveStatus('error');
              setSaveError(err instanceof Error ? err.message : String(err));
            }
          }
        } finally {
          if (inFlightSaveRef.current === run) {
            inFlightSaveRef.current = null;
          }
        }
      })();

      saveQueueRef.current = run;
      inFlightSaveRef.current = run;
      await run;
    },
    [api, onNotesUpdated, onAiRefUpdated, onRefreshState]
  );

  // Expose imperative flush for parent actions (snippet insert, header ? drawer button)
  useEffect(() => {
    if (!flushPendingNotesRef) return;
    flushPendingNotesRef.current = async () => {
      if (dirtyRef.current) {
        await persistNotes(latestPaperIdRef.current, latestNotesRef.current);
      } else if (inFlightSaveRef.current) {
        await inFlightSaveRef.current;
      }
      return latestNotesRef.current;
    };
    return () => {
      flushPendingNotesRef.current = null;
    };
  }, [flushPendingNotesRef, persistNotes]);

  // Reset when switching papers, flushing any pending dirty notes for previous paper first
  useEffect(() => {
    if (latestPaperIdRef.current !== paperId) {
      if (dirtyRef.current) {
        void persistNotes(latestPaperIdRef.current, latestNotesRef.current);
      }
      latestPaperIdRef.current = paperId;
      latestNotesRef.current = initialNotes;
      lastSavedTimestampRef.current = initialNotes.updated_at;
      dirtyRef.current = false;
      editRevisionRef.current = 0;
      setNotes(initialNotes);
      setSaveStatus('idle');
      setSaveError(null);
      setAiMessage(null);
      setAiNeedsFallbackHint(false);
    }
  }, [paperId, initialNotes, persistNotes]);

  // Sync external note changes (e.g. QuestionBankDrawer toggles or PaperReader translation snippet inserts)
  useEffect(() => {
    if (
      latestPaperIdRef.current === paperId &&
      initialNotes.updated_at !== lastSavedTimestampRef.current
    ) {
      lastSavedTimestampRef.current = initialNotes.updated_at;
      const merged: UserNotes = dirtyRef.current
        ? {
            ...latestNotesRef.current,
            open_questions: initialNotes.open_questions,
          }
        : initialNotes;
      latestNotesRef.current = merged;
      setNotes(merged);
    }
  }, [paperId, initialNotes]);

  // Flush pending debounced save on Electron before-quit (when standalone) & unmount
  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe =
      !flushPendingNotesRef && typeof api.onBeforeQuitFlush === 'function'
        ? api.onBeforeQuitFlush(async () => {
            if (debounceTimerRef.current !== null) {
              window.clearTimeout(debounceTimerRef.current);
              debounceTimerRef.current = null;
            }
            if (dirtyRef.current) {
              await persistNotes(latestPaperIdRef.current, latestNotesRef.current);
            } else if (inFlightSaveRef.current) {
              await inFlightSaveRef.current;
            }
          })
        : () => undefined;
    return () => {
      mountedRef.current = false;
      unsubscribe();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (dirtyRef.current) {
        void persistNotes(latestPaperIdRef.current, latestNotesRef.current);
      }
    };
  }, [api, persistNotes, flushPendingNotesRef]);

  const scheduleDebouncedSave = useCallback(
    (nextNotes: UserNotes, immediate = false) => {
      editRevisionRef.current += 1;
      latestNotesRef.current = nextNotes;
      dirtyRef.current = true;
      setNotes(nextNotes);
      setSaveStatus('dirty');

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      if (immediate) {
        void persistNotes(paperId, nextNotes);
        return;
      }

      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void persistNotes(paperId, latestNotesRef.current);
      }, 400);
    },
    [paperId, persistNotes]
  );

  const handleCoreFieldChange = (key: CoreNoteFieldKey, value: string) => {
    const next: UserNotes = {
      ...latestNotesRef.current,
      [key]: value,
    };
    if (key === 'critical_thinking') {
      next.open_questions = syncOpenQuestionsFromCriticalThinking(
        value,
        latestNotesRef.current.open_questions
      );
    }
    if (aiRef && value.trim().length === 0 && aiRef.unlocked_fields[key]) {
      onAiRefUpdated(reconcileAiUnlockState(next, aiRef));
    }
    scheduleDebouncedSave(next, false);
  };

  const handleOtherTextChange = (value: string) => {
    scheduleDebouncedSave(
      {
        ...latestNotesRef.current,
        other_text: value,
      },
      false
    );
  };

  const handleToggleNoOtherSupplement = (checked: boolean) => {
    scheduleDebouncedSave(
      {
        ...latestNotesRef.current,
        no_other_supplement: checked,
      },
      true
    );
  };

  const handleBlurFlush = () => {
    if (dirtyRef.current) {
      void persistNotes(paperId, latestNotesRef.current);
    }
  };

  const handleOpenQuestionDrawerClick = async () => {
    if (dirtyRef.current) {
      await persistNotes(paperId, latestNotesRef.current);
    } else if (inFlightSaveRef.current) {
      await inFlightSaveRef.current;
    }
    onOpenQuestionDrawer();
  };

  const handleInsertQuestionMark = () => {
    const current = latestNotesRef.current.critical_thinking;
    const addition = current.trim().length > 0 ? '\n? 待攻克盲区：' : '? 待攻克盲区：';
    const nextText = `${current}${addition}`;
    const nextNotes: UserNotes = {
      ...latestNotesRef.current,
      critical_thinking: nextText,
      open_questions: syncOpenQuestionsFromCriticalThinking(
        nextText,
        latestNotesRef.current.open_questions
      ),
    };
    scheduleDebouncedSave(nextNotes, true);
  };

  const handleGenerateAiFeedback = async () => {
    const reqPaperId = paperId;
    setAiGenerating(true);
    setAiMessage(null);
    setAiNeedsFallbackHint(false);
    try {
      const generated = await api.generateSinglePaperFeedback(reqPaperId);
      if (latestPaperIdRef.current !== reqPaperId) return;
      const reconciled = reconcileAiUnlockState(latestNotesRef.current, generated);
      onAiRefUpdated(reconciled);
      setAiMessage(`已生成 AI 6 栏参照反馈（${reconciled.model_label || 'AI 模型'}），填写对应栏目后即可逐栏解锁对照。`);
    } catch (err) {
      if (latestPaperIdRef.current !== reqPaperId) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (isOfflineBlockedError(err) || msg.includes('尚未配置 AI 模型')) {
        setAiNeedsFallbackHint(true);
        setAiMessage(msg);
      } else {
        setAiNeedsFallbackHint(true);
        setAiMessage(`AI 请求失败：${msg}`);
      }
    } finally {
      if (latestPaperIdRef.current === reqPaperId) {
        setAiGenerating(false);
      }
    }
  };

  const handleOpenFallbackModal = async () => {
    setFallbackModalOpen(true);
    setFallbackError(null);
    setFallbackCopyDone(false);
    setFallbackPromptLoading(true);
    try {
      const prompt = await api.buildFallbackPrompt({
        kind: 'single_paper_feedback',
        paperId,
      });
      setFallbackPromptText(prompt.combinedPrompt);
    } catch (err) {
      setFallbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setFallbackPromptLoading(false);
    }
  };

  const handleCopyFallbackPrompt = async () => {
    if (!fallbackPromptText) return;
    await api.writeClipboardText(fallbackPromptText);
    setFallbackCopyDone(true);
  };

  const handleParseFallbackResponse = async () => {
    if (!fallbackResponseText.trim()) {
      setFallbackError('请先粘贴外部 AI 返回的 JSON 文本。');
      return;
    }
    const reqPaperId = paperId;
    setFallbackParsing(true);
    setFallbackError(null);
    try {
      const parsed = await api.parseFallbackResponse(
        { kind: 'single_paper_feedback', paperId: reqPaperId },
        fallbackResponseText
      );
      if (latestPaperIdRef.current !== reqPaperId) return;
      if (parsed.kind === 'single_paper_feedback') {
        const reconciled = reconcileAiUnlockState(latestNotesRef.current, parsed.aiRef);
        onAiRefUpdated(reconciled);
        setFallbackModalOpen(false);
        setFallbackResponseText('');
        setAiNeedsFallbackHint(false);
        setAiMessage('已导入 AI 参照反馈，填写对应栏目后可逐栏解锁查看。');
      }
    } catch (err) {
      if (latestPaperIdRef.current === reqPaperId) {
        setFallbackError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (latestPaperIdRef.current === reqPaperId) {
        setFallbackParsing(false);
      }
    }
  };

  const handleToggleAiUnlock = async (colKey: CoreNoteFieldKey, nextUnlocked: boolean) => {
    if (!aiRef) return;
    if (nextUnlocked && notes[colKey].trim().length === 0) {
      return;
    }
    const reqPaperId = paperId;
    const nextAiRef: AiRefNotes = reconcileAiUnlockState(notes, {
      ...aiRef,
      unlocked_fields: {
        ...aiRef.unlocked_fields,
        [colKey]: nextUnlocked,
      },
    });
    const saved = await api.saveAiRefNotes(reqPaperId, nextAiRef);
    if (latestPaperIdRef.current === reqPaperId) {
      onAiRefUpdated(saved);
    }
  };

  const completion = useMemo(() => getNoteCompletionDetail(notes), [notes]);
  const completionSummaryText = useMemo(() => formatMissingColumnsSummary(completion), [completion]);
  const unresolvedCount = useMemo(
    () => notes.open_questions.filter((q) => !q.resolved).length,
    [notes.open_questions]
  );
  const linksByField = useMemo(() => {
    const map = new Map<CoreNoteFieldKey | 'other_text', NoteAnnotationLinkRef[]>();
    if (!annotationLinks || annotationLinks.length === 0) return map;
    for (const link of annotationLinks) {
      const list = map.get(link.fieldKey) ?? [];
      list.push(link);
      map.set(link.fieldKey, list);
    }
    return map;
  }, [annotationLinks]);

  return (
    <section className="notes-pane-shell" data-testid="seven-column-notes" aria-label="七栏结构化笔记">
      <div className="notes-pane-header">
        <div className="notes-header-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 14 }}>{noteTemplate.name}</strong>
            {completion.isRead ? (
              <span className="status-pill sage" data-testid="paper-read-badge">
                ✓ 已读达成
              </span>
            ) : (
              <span className="status-pill amber" data-testid="paper-unread-badge">
                未读 · {completion.completedCount}/7
              </span>
            )}
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }} data-testid="notes-save-status">
              {saveStatus === 'saving'
                ? '正在保存...'
                : saveStatus === 'dirty'
                ? '等待自动保存...'
                : saveStatus === 'saved'
                ? '已自动保存'
                : saveStatus === 'error'
                ? `保存失败：${saveError}`
                : '自动保存已就绪'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="open-question-drawer-btn"
              onClick={() => void handleOpenQuestionDrawerClick()}
            >
              ? 盲区清单 ({unresolvedCount}/{notes.open_questions.length})
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="generate-ai-feedback-btn"
              disabled={aiGenerating}
              onClick={() => void handleGenerateAiFeedback()}
            >
              {aiGenerating ? '生成 AI 参照中...' : '应用内生成 AI 参照反馈'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="open-ai-fallback-btn"
              onClick={() => void handleOpenFallbackModal()}
            >
              复制/回填兜底
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div className="progress-track" style={{ flex: 1, minWidth: 100 }}>
            <div
              className={`progress-fill ${completion.isRead ? 'sage' : ''}`}
              style={{ width: `${Math.min(100, Math.round((completion.completedCount / 7) * 100))}%` }}
            />
          </div>
          <span
            style={{ fontSize: 11.5, color: 'var(--color-indigo-deep)', fontWeight: 600 }}
            data-testid="note-dual-progress"
          >
            已完成 {completion.completedCount}/7（核心 4/5/6 栏 {completion.keyCoreCompletedCount ?? 0}/3）
          </span>
          <span style={{ fontSize: 12, color: 'var(--text-secondary)' }} data-testid="note-completion-summary">
            {completionSummaryText}
          </span>
        </div>

        {aiMessage && (
          <div
            data-testid="ai-feedback-banner"
            style={{
              fontSize: 12,
              padding: '6px 10px',
              borderRadius: 'var(--radius-sm)',
              background: aiNeedsFallbackHint ? 'var(--color-amber-soft)' : 'var(--color-indigo-soft)',
              color: aiNeedsFallbackHint ? 'var(--color-amber)' : 'var(--color-indigo-deep)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <span>{aiMessage}</span>
            {aiNeedsFallbackHint && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleOpenFallbackModal()}
              >
                打开复制/回填兜底弹窗
              </button>
            )}
          </div>
        )}
      </div>

      <div className="notes-scroll-body">
        {noteTemplate.fields.map((field) => {
          const val = notes[field.key];
          const isFilled = val.trim().length > 0;
          const aiUnlocked = canUnlockAiColumn(notes, aiRef, field.key);
          const isKeyCore = KEY_CORE_FIELD_SET.has(field.key);
          const isHighlighted = highlightedFieldKey === field.key;
          const fieldLinks = linksByField.get(field.key) ?? [];

          return (
            <div
              key={field.key}
              ref={(el) => {
                fieldCardRefs.current[field.key] = el;
              }}
              className={`note-column-card ${isFilled ? 'filled' : ''}`}
              data-testid={`note-column-${field.key}`}
              data-highlighted={isHighlighted ? 'true' : undefined}
              style={
                isHighlighted
                  ? {
                      borderColor: 'var(--color-indigo)',
                      boxShadow: '0 0 0 2px rgba(43, 76, 126, 0.22)',
                    }
                  : undefined
              }
            >
              <div className="note-column-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <label htmlFor={`note-input-${field.key}`} className="note-column-label">
                    {field.label}
                  </label>
                  {isKeyCore && (
                    <span
                      className="status-pill indigo"
                      data-testid={`key-core-badge-${field.key}`}
                      style={{ fontSize: 10.5, padding: '1px 6px' }}
                    >
                      关键
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {field.key === 'critical_thinking' && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="insert-question-mark-btn"
                      onClick={handleInsertQuestionMark}
                    >
                      + 插入 ? 盲区标记
                    </button>
                  )}
                  <span className={`status-pill ${isFilled ? 'sage' : 'amber'}`}>
                    {isFilled ? '已填写' : '待填写'}
                  </span>
                </div>
              </div>

              <div className="note-column-prompt">{field.prompt}</div>

              <textarea
                id={`note-input-${field.key}`}
                className="note-textarea"
                data-testid={`note-textarea-${field.key}`}
                value={val}
                placeholder={field.placeholder}
                onChange={(e) => handleCoreFieldChange(field.key, e.target.value)}
                onBlur={handleBlurFlush}
              />

              {fieldLinks.length > 0 && (
                <div
                  className="note-annotation-links"
                  data-testid={`note-annotation-links-${field.key}`}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                >
                  {fieldLinks.map((link) => (
                    <button
                      key={link.id}
                      type="button"
                      className="btn btn-sm"
                      data-testid={`note-annotation-chip-${link.id}`}
                      title={link.quote}
                      onClick={() => onJumpToAnnotation?.(link.id)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11.5,
                        padding: '2px 8px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: ANNOTATION_DOT_COLORS[link.color] ?? '#eab308',
                          flexShrink: 0,
                        }}
                      />
                      <span>
                        [批注] {link.quote.length > 24 ? `${link.quote.slice(0, 24)}…` : link.quote}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {aiRef && (
                <div
                  className={`ai-compare-box ${aiUnlocked ? 'unlocked' : 'locked'}`}
                  data-testid={`ai-compare-box-${field.key}`}
                >
                  {aiUnlocked ? (
                    <>
                      <div className="ai-compare-header">
                        <span>AI 参照对照（{aiRef.model_label || 'AI'}）</span>
                        <button
                          type="button"
                          className="btn btn-sm"
                          data-testid={`relock-ai-btn-${field.key}`}
                          onClick={() => void handleToggleAiUnlock(field.key, false)}
                        >
                          收起锁定
                        </button>
                      </div>
                      <div data-testid={`ai-ref-content-${field.key}`}>
                        {aiRef.columns[field.key] || '（AI 暂未输出该栏内容）'}
                      </div>
                    </>
                  ) : (
                    <>
                      <span>
                        {isFilled
                          ? '🔒 AI 参照已就绪，点击解锁对比你的理解'
                          : '🔒 防剧透锁定：请先在本栏写下你的理解，才可解锁查看 AI 参照'}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid={`unlock-ai-btn-${field.key}`}
                        disabled={!isFilled}
                        onClick={() => void handleToggleAiUnlock(field.key, true)}
                      >
                        解锁查看 AI 参照
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* 第 7 栏：其他 + 无其他补充开关 */}
        {(() => {
          const isOtherHighlighted = highlightedFieldKey === 'other_text';
          const otherLinks = linksByField.get('other_text') ?? [];
          return (
            <div
              ref={(el) => {
                fieldCardRefs.current.other_text = el;
              }}
              className={`note-column-card ${
                notes.other_text.trim().length > 0 || notes.no_other_supplement ? 'filled' : ''
              }`}
              data-testid="note-column-other"
              data-highlighted={isOtherHighlighted ? 'true' : undefined}
              style={
                isOtherHighlighted
                  ? {
                      borderColor: 'var(--color-indigo)',
                      boxShadow: '0 0 0 2px rgba(43, 76, 126, 0.22)',
                    }
                  : undefined
              }
            >
              <div className="note-column-header">
                <label htmlFor="note-input-other" className="note-column-label">
                  {SEVENTH_NOTE_FIELD_META.label}
                </label>
                <label className="no-supplement-toggle">
                  <input
                    type="checkbox"
                    data-testid="no-other-supplement-checkbox"
                    checked={notes.no_other_supplement}
                    onChange={(e) => handleToggleNoOtherSupplement(e.target.checked)}
                  />
                  <span>{SEVENTH_NOTE_FIELD_META.noSupplementLabel}</span>
                </label>
              </div>

              <div className="note-column-prompt">{SEVENTH_NOTE_FIELD_META.prompt}</div>

              <textarea
                id="note-input-other"
                className="note-textarea"
                data-testid="note-textarea-other"
                value={notes.other_text}
                placeholder={SEVENTH_NOTE_FIELD_META.placeholder}
                onChange={(e) => handleOtherTextChange(e.target.value)}
                onBlur={handleBlurFlush}
              />

              {otherLinks.length > 0 && (
                <div
                  className="note-annotation-links"
                  data-testid="note-annotation-links-other_text"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                >
                  {otherLinks.map((link) => (
                    <button
                      key={link.id}
                      type="button"
                      className="btn btn-sm"
                      data-testid={`note-annotation-chip-${link.id}`}
                      title={link.quote}
                      onClick={() => onJumpToAnnotation?.(link.id)}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11.5,
                        padding: '2px 8px',
                      }}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          backgroundColor: ANNOTATION_DOT_COLORS[link.color] ?? '#eab308',
                          flexShrink: 0,
                        }}
                      />
                      <span>
                        [批注] {link.quote.length > 24 ? `${link.quote.slice(0, 24)}…` : link.quote}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {fallbackModalOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="离线 / 手动 AI 参照提示词兜底"
          data-testid="ai-fallback-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setFallbackModalOpen(false);
          }}
        >
          <div className="modal-card" style={{ maxWidth: 620 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>复制提示词 / 回填 AI 参照 JSON（兜底模式）</h3>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setFallbackModalOpen(false)}
              >
                关闭
              </button>
            </div>

            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              1. 复制下方完整提示词到外部 AI 对话工具；2. 将返回的 JSON（含 6 栏字段）粘贴至下方输入框解析保存。
            </div>

            <div className="form-field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <label htmlFor="fallback-prompt-box">待复制提示词</label>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="copy-fallback-prompt-btn"
                  disabled={fallbackPromptLoading || !fallbackPromptText}
                  onClick={() => void handleCopyFallbackPrompt()}
                >
                  {fallbackCopyDone ? '已复制提示词' : '复制提示词'}
                </button>
              </div>
              <textarea
                id="fallback-prompt-box"
                className="note-textarea"
                style={{ minHeight: 110, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                readOnly
                value={fallbackPromptLoading ? '正在生成提示词...' : fallbackPromptText}
              />
            </div>

            <div className="form-field">
              <label htmlFor="fallback-response-box">粘贴外部 AI 返回的 JSON</label>
              <textarea
                id="fallback-response-box"
                className="note-textarea"
                data-testid="fallback-response-textarea"
                style={{ minHeight: 110, fontFamily: 'var(--font-mono)', fontSize: 12 }}
                placeholder='{"basic_info":"...","research_question":"...","marginal_contribution":"...","mechanism_or_identification":"...","key_findings":"...","critical_thinking":"..."}'
                value={fallbackResponseText}
                onChange={(e) => setFallbackResponseText(e.target.value)}
              />
            </div>

            {fallbackError && (
              <div style={{ fontSize: 12, color: 'var(--color-crimson)' }} data-testid="fallback-modal-error">
                {fallbackError}
              </div>
            )}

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
                data-testid="parse-fallback-response-btn"
                disabled={fallbackParsing}
                onClick={() => void handleParseFallbackResponse()}
              >
                {fallbackParsing ? '解析保存中...' : '解析并保存 AI 参照'}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
});
