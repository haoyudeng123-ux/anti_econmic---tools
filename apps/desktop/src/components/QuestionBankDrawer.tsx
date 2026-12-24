import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  aggregateQuestionBank,
  summarizeQuestionBank,
  type PaperBundle,
  type PaperQuestionSource,
  type QuestionResolutionFilter,
  type UserNotes,
} from '@anti-economic/core';
import { getDesktopApi } from '../services/desktop-api.js';

export interface QuestionBankDrawerProps {
  open: boolean;
  currentPaperId: string;
  currentPaperTitle: string;
  currentPaperNotes: UserNotes;
  onClose: () => void;
  onCurrentPaperNotesUpdated: (notes: UserNotes) => void;
  onRefreshState: () => Promise<void>;
}

export const QuestionBankDrawer: React.FC<QuestionBankDrawerProps> = ({
  open,
  currentPaperId,
  currentPaperTitle,
  currentPaperNotes,
  onClose,
  onCurrentPaperNotesUpdated,
  onRefreshState,
}) => {
  const api = getDesktopApi();
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [statusFilter, setStatusFilter] = useState<QuestionResolutionFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [allBundles, setAllBundles] = useState<PaperBundle[]>([]);
  const [loadingAll, setLoadingAll] = useState(false);
  const [savingPaperIds, setSavingPaperIds] = useState<ReadonlySet<string>>(() => new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadAllBundles = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoadingAll(true);
    setErrorMsg(null);
    try {
      const bundles = await api.listAllPaperBundles();
      if (loadSeqRef.current === seq) {
        setAllBundles(bundles);
      }
    } catch (err) {
      if (loadSeqRef.current === seq) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (loadSeqRef.current === seq) {
        setLoadingAll(false);
      }
    }
  }, [api]);

  useEffect(() => {
    if (open && scope === 'all') {
      void loadAllBundles();
    }
  }, [open, scope, loadAllBundles]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const questionSources = useMemo<PaperQuestionSource[]>(() => {
    if (scope === 'current') {
      return [
        {
          paper_id: currentPaperId,
          title: currentPaperTitle,
          chinese_title: currentPaperTitle,
          author: '',
          year: 0,
          tags: [],
          open_questions: currentPaperNotes.open_questions,
        },
      ];
    }
    return allBundles.map((b) => ({
      paper_id: b.meta.paper_id,
      title: b.meta.title,
      chinese_title: b.meta.chinese_title,
      author: b.meta.author,
      year: b.meta.year,
      tags: b.meta.tags,
      open_questions:
        b.meta.paper_id === currentPaperId
          ? currentPaperNotes.open_questions
          : b.notesUser.open_questions,
    }));
  }, [scope, currentPaperId, currentPaperTitle, currentPaperNotes.open_questions, allBundles]);

  const summary = useMemo(() => summarizeQuestionBank(questionSources), [questionSources]);

  const entries = useMemo(
    () =>
      aggregateQuestionBank(questionSources, {
        status: statusFilter,
        searchQuery,
      }),
    [questionSources, statusFilter, searchQuery]
  );

  if (!open) return null;

  const handleToggleResolved = async (paperId: string, questionId: string) => {
    if (savingPaperIds.has(paperId)) return;
    setSavingPaperIds((prev) => new Set(prev).add(paperId));
    setErrorMsg(null);
    try {
      if (paperId === currentPaperId) {
        const nextQuestions = currentPaperNotes.open_questions.map((q) =>
          q.id === questionId ? { ...q, resolved: !q.resolved } : q
        );
        const nextNotes: UserNotes = {
          ...currentPaperNotes,
          open_questions: nextQuestions,
        };
        const res = await api.saveUserNotes(currentPaperId, nextNotes);
        onCurrentPaperNotesUpdated(res.notes);
        await onRefreshState();
      } else {
        const targetBundle =
          allBundles.find((b) => b.meta.paper_id === paperId) ??
          (await api.getPaperBundle(paperId));
        const nextQuestions = targetBundle.notesUser.open_questions.map((q) =>
          q.id === questionId ? { ...q, resolved: !q.resolved } : q
        );
        const nextNotes: UserNotes = {
          ...targetBundle.notesUser,
          open_questions: nextQuestions,
        };
        const res = await api.saveUserNotes(paperId, nextNotes);
        setAllBundles((prev) =>
          prev.map((b) => (b.meta.paper_id === paperId ? { ...b, notesUser: res.notes } : b))
        );
        await onRefreshState();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPaperIds((prev) => {
        const next = new Set(prev);
        next.delete(paperId);
        return next;
      });
    }
  };

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="待攻克疑问清单"
      data-testid="question-bank-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>? 盲区与待攻克疑问清单</h3>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              共 {summary.totalCount} 条 · 待攻克 {summary.unresolvedCount} 条 · 已解决 {summary.resolvedCount} 条
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="close-question-drawer-btn"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="filter-tabs" role="tablist" aria-label="疑问范围">
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'current'}
              className={`filter-tab-btn ${scope === 'current' ? 'active' : ''}`}
              data-testid="drawer-scope-current"
              onClick={() => setScope('current')}
            >
              当前论文
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'all'}
              className={`filter-tab-btn ${scope === 'all' ? 'active' : ''}`}
              data-testid="drawer-scope-all"
              onClick={() => setScope('all')}
            >
              全库汇总
            </button>
          </div>

          <select
            aria-label="疑问解决状态筛选"
            className="input-control"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as QuestionResolutionFilter)}
          >
            <option value="all">全部状态</option>
            <option value="unresolved">待攻克</option>
            <option value="resolved">已解决</option>
          </select>
        </div>

        <input
          className="input-control"
          placeholder="搜索疑问关键词..."
          aria-label="搜索疑问关键词"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />

        {errorMsg && (
          <div style={{ fontSize: 12, color: 'var(--color-crimson)' }}>{errorMsg}</div>
        )}

        <div className="drawer-list" data-testid="question-drawer-list">
          {loadingAll && scope === 'all' ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>正在汇总全库疑问...</div>
          ) : entries.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)', padding: '12px 4px' }}>
              暂无符合条件的疑问。可在第 6 栏（我的批判与疑问）输入含 <code>?</code> 或 <code>？</code> 的句子，系统将自动提取至此。
            </div>
          ) : (
            entries.map((entry) => (
              <label
                key={`${entry.paper_id}:${entry.question.id}`}
                className={`question-item-card ${entry.question.resolved ? 'resolved' : ''}`}
                data-testid={`drawer-question-item-${entry.question.id}`}
              >
                <input
                  type="checkbox"
                  checked={entry.question.resolved}
                  disabled={savingPaperIds.has(entry.paper_id)}
                  data-testid={`drawer-question-checkbox-${entry.question.id}`}
                  onChange={() => void handleToggleResolved(entry.paper_id, entry.question.id)}
                  style={{ marginTop: 3 }}
                />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
                  <div className="question-item-text">{entry.question.text}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {entry.paper_chinese_title || entry.paper_title} ·{' '}
                    {entry.question.resolved ? '已解决' : '待攻克'}
                  </div>
                </div>
              </label>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
