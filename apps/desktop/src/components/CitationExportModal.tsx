import React, { useEffect, useMemo, useState } from 'react';
import {
  exportPaperCitation,
  exportPaperNotesMarkdown,
  type PaperBundle,
} from '@anti-economic/core';
import { getDesktopApi } from '../services/desktop-api.js';

export interface CitationExportModalProps {
  open: boolean;
  bundle: PaperBundle;
  onClose: () => void;
}

export const CitationExportModal: React.FC<CitationExportModalProps> = ({
  open,
  bundle,
  onClose,
}) => {
  const api = getDesktopApi();
  const [activeTab, setActiveTab] = useState<'citation' | 'markdown'>('citation');
  const [obsidianFrontmatter, setObsidianFrontmatter] = useState(true);
  const [includeAiRef, setIncludeAiRef] = useState(true);
  const [includeSessions, setIncludeSessions] = useState(true);
  const [includeOpenQuestions, setIncludeOpenQuestions] = useState(true);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFeedbackMsg(null);
    setErrorMsg(null);
  }, [open, bundle.meta.paper_id]);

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

  const citation = useMemo(
    () => (open ? exportPaperCitation(bundle.meta) : null),
    [open, bundle.meta]
  );
  const mdExport = useMemo(
    () =>
      open
        ? exportPaperNotesMarkdown(bundle, {
            obsidianFrontmatter,
            includeAiRef,
            includeSessions,
            includeOpenQuestions,
          })
        : null,
    [open, bundle, obsidianFrontmatter, includeAiRef, includeSessions, includeOpenQuestions]
  );

  if (!open || !citation || !mdExport) return null;

  const handleCopy = async (text: string, label: string) => {
    setErrorMsg(null);
    try {
      await api.writeClipboardText(text);
      setFeedbackMsg(`已复制 ${label} 到剪贴板`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveFile = async (
    suggestedFileName: string,
    content: string,
    format: 'md' | 'bib'
  ) => {
    setErrorMsg(null);
    try {
      if (typeof api.saveTextExportFile !== 'function') {
        await handleCopy(content, suggestedFileName);
        return;
      }
      const res = await api.saveTextExportFile(suggestedFileName, content, format);
      if (!res.canceled && res.filePath) {
        setFeedbackMsg(`已成功导出保存至：${res.filePath}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="学术引用与笔记导出插件"
      data-testid="citation-export-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card" style={{ maxWidth: 680, width: '92vw' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>学术引用与笔记导出插件</h3>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
              {bundle.meta.chinese_title || bundle.meta.title} ({bundle.meta.year})
            </div>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            type="button"
            className={`btn btn-sm ${activeTab === 'citation' ? 'btn-primary' : ''}`}
            data-testid="export-tab-citation"
            onClick={() => {
              setActiveTab('citation');
              setFeedbackMsg(null);
            }}
          >
            学术引用（GB/T 7714 & BibTeX）
          </button>
          <button
            type="button"
            className={`btn btn-sm ${activeTab === 'markdown' ? 'btn-primary' : ''}`}
            data-testid="export-tab-markdown"
            onClick={() => {
              setActiveTab('markdown');
              setFeedbackMsg(null);
            }}
          >
            导出 Markdown / Obsidian 笔记卡
          </button>
        </div>

        {activeTab === 'citation' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="note-column-card">
              <div className="note-column-header">
                <span className="note-column-label">GB/T 7714-2015 中文论文规范引用</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="copy-gbt7714-btn"
                  onClick={() => void handleCopy(citation.gbt7714, 'GB/T 7714 引用')}
                >
                  复制 GB/T 7714
                </button>
              </div>
              <pre
                data-testid="gbt7714-preview"
                style={{
                  margin: 0,
                  padding: 10,
                  background: 'var(--bg-card)',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'var(--font-serif)',
                  fontSize: 13.5,
                }}
              >
                {citation.gbt7714}
              </pre>
            </div>

            <div className="note-column-card">
              <div className="note-column-header">
                <span className="note-column-label">BibTeX（LaTeX / Zotero 通用）</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="save-bibtex-btn"
                    onClick={() =>
                      void handleSaveFile(`${citation.citeKey}.bib`, citation.bibtex, 'bib')
                    }
                  >
                    保存 .bib
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    data-testid="copy-bibtex-btn"
                    onClick={() => void handleCopy(citation.bibtex, 'BibTeX 引用')}
                  >
                    复制 BibTeX
                  </button>
                </div>
              </div>
              <pre
                data-testid="bibtex-preview"
                style={{
                  margin: 0,
                  padding: 10,
                  background: 'var(--bg-card)',
                  borderRadius: 'var(--radius-sm)',
                  border: '1px solid var(--border-hairline)',
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 12,
                }}
              >
                {citation.bibtex}
              </pre>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 12.5 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={obsidianFrontmatter}
                  onChange={(e) => setObsidianFrontmatter(e.target.checked)}
                />
                Obsidian YAML 属性头
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeAiRef}
                  onChange={(e) => setIncludeAiRef(e.target.checked)}
                />
                附带 AI 参照对照
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeOpenQuestions}
                  onChange={(e) => setIncludeOpenQuestions(e.target.checked)}
                />
                附带 ? 疑问清单
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeSessions}
                  onChange={(e) => setIncludeSessions(e.target.checked)}
                />
                附带阅读时段日志
              </label>
            </div>

            <textarea
              readOnly
              className="note-textarea"
              data-testid="markdown-export-preview"
              style={{ minHeight: 240, fontFamily: 'var(--font-mono)', fontSize: 12 }}
              value={mdExport.markdown}
            />

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="copy-markdown-export-btn"
                onClick={() => void handleCopy(mdExport.markdown, 'Markdown 笔记卡')}
              >
                一键复制 Markdown
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="save-markdown-export-btn"
                onClick={() =>
                  void handleSaveFile(mdExport.suggestedFileName, mdExport.markdown, 'md')
                }
              >
                保存为 .md 文件
              </button>
            </div>
          </div>
        )}

        {feedbackMsg && (
          <div
            data-testid="citation-export-feedback"
            style={{ fontSize: 12.5, color: 'var(--color-sage)', fontWeight: 600 }}
          >
            ✓ {feedbackMsg}
          </div>
        )}
        {errorMsg && (
          <div style={{ fontSize: 12.5, color: 'var(--color-crimson)', fontWeight: 600 }}>
            导出失败：{errorMsg}
          </div>
        )}
      </div>
    </div>
  );
};
