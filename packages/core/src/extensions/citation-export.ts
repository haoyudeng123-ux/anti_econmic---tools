import { computeTotalMinutesFromSessions, getNoteCompletionDetail } from '../domain/index.js';
import type { PaperBundle } from '../storage/adapter.js';
import {
  CORE_NOTE_FIELD_KEYS,
  NOTE_FIELD_LABELS,
  type PaperMeta,
} from '../types/index.js';

export interface CitationExportResult {
  bibtex: string;
  gbt7714: string;
  citeKey: string;
}

export interface NoteMarkdownExportOptions {
  obsidianFrontmatter?: boolean;
  includeAiRef?: boolean;
  includeSessions?: boolean;
  includeOpenQuestions?: boolean;
}

export interface NoteMarkdownExportResult {
  markdown: string;
  suggestedFileName: string;
}

function escapeBibTexValue(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([{}%&#_$])/g, '\\$1');
}

function buildBibTexCiteKey(meta: PaperMeta): string {
  const firstAuthor = (meta.author || 'unknown').split(/[,&;，、]|\band\b/i)[0]!.trim();
  const asciiParts = firstAuthor.match(/[A-Za-z]+/g);
  const authorSlug = asciiParts && asciiParts.length > 0
    ? asciiParts[asciiParts.length - 1]!.toLowerCase()
    : 'author';
  const yearPart = meta.year && Number.isFinite(meta.year) ? String(meta.year) : 'nd';
  const titleWords = (meta.title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'with', 'from', 'into'].includes(w));
  const titleSlug = titleWords[0] || meta.paper_id.replace(/[^a-zA-Z0-9]/g, '');
  return `${authorSlug}${yearPart}${titleSlug}`;
}

export function formatBibTeX(meta: PaperMeta): string {
  const citeKey = buildBibTexCiteKey(meta);
  const title = escapeBibTexValue(meta.title || meta.chinese_title || 'Untitled');
  const author = escapeBibTexValue(meta.author || 'Unknown');
  const journal = escapeBibTexValue(meta.journal || 'Working Paper');
  const year = meta.year && Number.isFinite(meta.year) ? String(meta.year) : '';

  const lines = [
    `@article{${citeKey},`,
    `  author  = {${author}},`,
    `  title   = {{${title}}},`,
    `  journal = {${journal}},`,
  ];
  if (year) {
    lines.push(`  year    = {${year}},`);
  }
  if (meta.chinese_title && meta.chinese_title.trim() && meta.chinese_title.trim() !== meta.title.trim()) {
    lines.push(`  note    = {中文译名：${escapeBibTexValue(meta.chinese_title)}},`);
  }
  if (meta.tags && meta.tags.length > 0) {
    lines.push(`  keywords = {${escapeBibTexValue(meta.tags.join(', '))}},`);
  }
  // Remove trailing comma on last field
  const lastIdx = lines.length - 1;
  lines[lastIdx] = lines[lastIdx]!.replace(/,$/, '');
  lines.push('}');
  return lines.join('\n');
}

export function formatGBT7714(meta: PaperMeta): string {
  const author = (meta.author || '佚名').trim().replace(/\s*&\s*/g, ', ');
  const isChinesePrimary =
    /[\u4e00-\u9fa5]/.test(meta.title || '') && !/[A-Za-z]{4,}/.test(meta.title || '');
  const title = (isChinesePrimary ? meta.title : meta.title || meta.chinese_title || '无题').trim();
  const journal = (meta.journal || '').trim();
  const year = meta.year && Number.isFinite(meta.year) ? String(meta.year) : '';

  const tailParts: string[] = [];
  if (journal) tailParts.push(journal);
  if (year) tailParts.push(year);
  const tail = tailParts.length > 0 ? ` ${tailParts.join(', ')}.` : '';

  return `${author}. ${title}[J].${tail}`.replace(/\.\.$/, '.');
}

export function exportPaperCitation(meta: PaperMeta): CitationExportResult {
  return {
    citeKey: buildBibTexCiteKey(meta),
    bibtex: formatBibTeX(meta),
    gbt7714: formatGBT7714(meta),
  };
}

function escapeYamlString(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')}"`;
}

function sanitizeExportFileName(raw: string): string {
  const cleaned = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return (cleaned || 'paper_notes').slice(0, 72);
}

export function exportPaperNotesMarkdown(
  bundle: PaperBundle,
  options: NoteMarkdownExportOptions = {}
): NoteMarkdownExportResult {
  const {
    obsidianFrontmatter = true,
    includeAiRef = true,
    includeSessions = true,
    includeOpenQuestions = true,
  } = options;

  const { meta, notesUser, notesAiRef, sessions } = bundle;
  const completion = getNoteCompletionDetail(notesUser);
  const totalMinutes = computeTotalMinutesFromSessions(sessions);
  const displayTitle = meta.chinese_title || meta.title || '未命名论文';

  const lines: string[] = [];

  if (obsidianFrontmatter) {
    lines.push('---');
    lines.push(`title: ${escapeYamlString(displayTitle)}`);
    if (meta.title && meta.title !== displayTitle) {
      lines.push(`original_title: ${escapeYamlString(meta.title)}`);
      lines.push('aliases:');
      lines.push(`  - ${escapeYamlString(meta.title)}`);
    }
    lines.push(`author: ${escapeYamlString(meta.author)}`);
    lines.push(`year: ${meta.year}`);
    if (meta.journal) {
      lines.push(`journal: ${escapeYamlString(meta.journal)}`);
    }
    lines.push(`status: ${completion.isRead ? 'read' : 'unread'}`);
    lines.push(`completed_columns: ${completion.completedCount}/7`);
    lines.push(`reading_minutes: ${totalMinutes}`);
    if (meta.tags.length > 0) {
      lines.push('tags:');
      for (const tag of meta.tags) {
        lines.push(`  - ${escapeYamlString(tag)}`);
      }
    }
    lines.push(`created: ${meta.created_at}`);
    lines.push(`updated: ${notesUser.updated_at}`);
    lines.push('---');
    lines.push('');
  }

  lines.push(`# ${displayTitle}`);
  if (meta.title && meta.title !== displayTitle) {
    lines.push(`> *${meta.title}*`);
  }
  lines.push('');
  lines.push(
    `- **作者 / 年份 / 期刊**：${meta.author} (${meta.year})${meta.journal ? ` · ${meta.journal}` : ''}`
  );
  lines.push(
    `- **阅读状态**：${completion.isRead ? '✅ 已读' : `📖 在读（${completion.completedCount}/7 栏）`} · 累计精读 **${totalMinutes} 分钟**`
  );
  lines.push(`- **GB/T 7714 引用**：${formatGBT7714(meta)}`);
  lines.push('');

  lines.push('## 我的七栏结构化笔记');
  lines.push('');
  for (const key of CORE_NOTE_FIELD_KEYS) {
    const label = NOTE_FIELD_LABELS[key];
    const val = (notesUser[key] || '').trim();
    lines.push(`### ${label}`);
    lines.push(val || '_（尚未填写）_');
    lines.push('');
  }

  lines.push(`### ${NOTE_FIELD_LABELS.other}`);
  if (notesUser.other_text.trim()) {
    lines.push(notesUser.other_text.trim());
  } else if (notesUser.no_other_supplement) {
    lines.push('_（已勾选：无其他补充）_');
  } else {
    lines.push('_（尚未填写）_');
  }
  lines.push('');

  if (includeOpenQuestions && notesUser.open_questions.length > 0) {
    lines.push('## ? 待攻克疑问清单');
    lines.push('');
    for (const q of notesUser.open_questions) {
      lines.push(`- [${q.resolved ? 'x' : ' '}] ${q.text}`);
    }
    lines.push('');
  }

  if (includeAiRef && notesAiRef) {
    lines.push('## AI 独立参照笔记（与个人笔记严格区分）');
    lines.push(
      `> 生成模型：${notesAiRef.model_label || '应用内 AI 模型'} · 时间：${notesAiRef.generated_at}`
    );
    lines.push('');
    for (const key of CORE_NOTE_FIELD_KEYS) {
      const label = NOTE_FIELD_LABELS[key];
      const val = (notesAiRef.columns[key] || '').trim();
      if (val) {
        lines.push(`### [AI 参照] ${label}`);
        lines.push(val);
        lines.push('');
      }
    }
  }

  if (includeSessions && sessions.sessions.length > 0) {
    lines.push('## 阅读时段记录');
    lines.push('');
    for (const s of sessions.sessions) {
      const mins = Math.max(1, Math.round(s.duration_seconds / 60));
      const modeLabel = s.entry_mode === 'manual' ? '手动补录' : '自动计时';
      lines.push(`- \`${s.formatted}\`（第 ${s.step} 步 · ${mins} 分钟 · ${modeLabel}）`);
    }
    lines.push('');
  }

  lines.push('## BibTeX 引用');
  lines.push('```bibtex');
  lines.push(formatBibTeX(meta));
  lines.push('```');
  lines.push('');

  const suggestedFileName = `${sanitizeExportFileName(`${meta.year}_${displayTitle}`)}_notes.md`;
  return {
    markdown: lines.join('\n'),
    suggestedFileName,
  };
}
