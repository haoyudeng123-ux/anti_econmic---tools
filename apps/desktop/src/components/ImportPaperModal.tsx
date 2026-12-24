import React, { useState } from 'react';
import type { PaperSourceType } from '@anti-economic/core';
import type { DesktopImportPaperInput } from '../types/ipc.js';

export interface PendingImportDraft {
  fileName: string;
  sourceType: Exclude<PaperSourceType, 'none'>;
  sourcePath?: string;
  bytes?: Uint8Array;
  suggestedTitle: string;
  suggestedAuthor: string;
  suggestedYear: number;
}

export function inferMetadataFromFileName(fileName: string): {
  title: string;
  author: string;
  year: number;
} {
  const base = fileName.replace(/\.[^.]+$/, '').trim();
  const yearMatch = /(19\d{2}|20\d{2})/.exec(base);
  const year = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();

  const cleaned = base.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    title: cleaned || '未命名文献',
    author: '待补充作者',
    year,
  };
}

export function inferSourceTypeFromName(fileName: string): Exclude<PaperSourceType, 'none'> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.epub')) return 'epub';
  return 'txt';
}

export interface ImportPaperModalProps {
  draft: PendingImportDraft | null;
  submitting: boolean;
  errorMsg: string | null;
  onCancel: () => void;
  onSubmit: (input: DesktopImportPaperInput) => Promise<void>;
}

export const ImportPaperModal: React.FC<ImportPaperModalProps> = ({
  draft,
  submitting,
  errorMsg,
  onCancel,
  onSubmit,
}) => {
  const [title, setTitle] = useState(draft?.suggestedTitle ?? '');
  const [chineseTitle, setChineseTitle] = useState('');
  const [author, setAuthor] = useState(draft?.suggestedAuthor ?? '待补充作者');
  const [year, setYear] = useState(String(draft?.suggestedYear ?? new Date().getFullYear()));
  const [journal, setJournal] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');

  React.useEffect(() => {
    if (draft) {
      setTitle(draft.suggestedTitle);
      setChineseTitle('');
      setAuthor(draft.suggestedAuthor);
      setYear(String(draft.suggestedYear));
      setJournal('');
      setTagsRaw('');
    }
  }, [draft]);

  React.useEffect(() => {
    if (!draft) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft, submitting, onCancel]);

  if (!draft) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedYear = Number(year);
    const tags = tagsRaw
      .split(/[,，、]/)
      .map((t) => t.trim())
      .filter(Boolean);

    await onSubmit({
      title: title.trim() || draft.suggestedTitle,
      chinese_title: chineseTitle.trim(),
      author: author.trim() || '未知作者',
      year: Number.isFinite(parsedYear) && parsedYear > 0 ? parsedYear : new Date().getFullYear(),
      journal: journal.trim(),
      tags,
      sourceFile: {
        fileName: draft.fileName,
        sourceType: draft.sourceType,
        sourcePath: draft.sourcePath,
        bytes: draft.bytes,
      },
    });
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="导入本地文献"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <form className="modal-card" onSubmit={handleSubmit}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 16 }}>导入本地文献（一文一目录）</h3>
          <span className="status-pill indigo">{draft.sourceType.toUpperCase()}</span>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
          源文件：<strong>{draft.fileName}</strong>
        </div>

        <div className="form-field">
          <label htmlFor="import-title">论文标题 *</label>
          <input
            id="import-title"
            className="input-control"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>

        <div className="form-field">
          <label htmlFor="import-zh-title">中文译名 / 副标题（可选）</label>
          <input
            id="import-zh-title"
            className="input-control"
            value={chineseTitle}
            onChange={(e) => setChineseTitle(e.target.value)}
            placeholder="例如：《“中国经济学”寻根》"
          />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
          <div className="form-field">
            <label htmlFor="import-author">作者 *</label>
            <input
              id="import-author"
              className="input-control"
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              required
            />
          </div>
          <div className="form-field">
            <label htmlFor="import-year">年份 *</label>
            <input
              id="import-year"
              type="number"
              className="input-control"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              required
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div className="form-field">
            <label htmlFor="import-journal">期刊 / 来源（可选）</label>
            <input
              id="import-journal"
              className="input-control"
              value={journal}
              onChange={(e) => setJournal(e.target.value)}
              placeholder="如：中国社会科学 / AER"
            />
          </div>
          <div className="form-field">
            <label htmlFor="import-tags">标签（逗号分隔）</label>
            <input
              id="import-tags"
              className="input-control"
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="制度经济学, 经济史"
            />
          </div>
        </div>

        {errorMsg && (
          <div style={{ fontSize: 12, color: 'var(--color-crimson)' }}>{errorMsg}</div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="button" className="btn" onClick={onCancel} disabled={submitting}>
            取消
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            data-testid="confirm-import-paper-btn"
            disabled={submitting}
          >
            {submitting ? '正在建立独立目录...' : '确认导入并打开工作台'}
          </button>
        </div>
      </form>
    </div>
  );
};
