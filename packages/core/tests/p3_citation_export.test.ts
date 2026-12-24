import { describe, expect, it } from 'vitest';
import {
  exportPaperCitation,
  exportPaperNotesMarkdown,
  formatBibTeX,
  formatGBT7714,
  type PaperBundle,
  type PaperMeta,
} from '../src/index.js';

function createSampleMeta(overrides: Partial<PaperMeta> = {}): PaperMeta {
  const now = '2026-12-23T12:00:00.000Z';
  return {
    paper_id: 'paper_004',
    dir_name: 'paper_004_akerlof',
    preset_id: 4,
    title: "The Market for 'Lemons': Quality Uncertainty and the Market Mechanism",
    chinese_title: '柠檬市场：质量不确定性与市场机制',
    author: 'George A. Akerlof',
    year: 1970,
    journal: 'Quarterly Journal of Economics',
    nobel_laureate_work: true,
    nobel_year: 2001,
    is_jep_open_access: false,
    free_access_hint: '',
    tier: '',
    tier_code: 'micro_mechanism',
    math_level: '极低',
    math_level_score: 1,
    suggested_stage: '热身必读',
    suggested_order: 2,
    tags: ['信息不对称', '逆向选择'],
    reason: '信息经济学开山之作',
    source_rel_path: null,
    source_type: 'none',
    current_step: 5,
    created_at: now,
    updated_at: now,
    last_opened_at: now,
    ...overrides,
  };
}

describe('Plugin 3: Academic Citation (BibTeX / GB/T 7714) & Obsidian Markdown Export', () => {
  it('generates valid BibTeX and GB/T 7714 citations for both English and Chinese papers', () => {
    const enMeta = createSampleMeta();
    const enCite = exportPaperCitation(enMeta);
    expect(enCite.citeKey).toBe('akerlof1970market');
    expect(enCite.bibtex).toContain('@article{akerlof1970market,');
    expect(enCite.bibtex).toContain('author  = {George A. Akerlof}');
    expect(enCite.bibtex).toContain('year    = {1970}');
    expect(enCite.gbt7714).toBe(
      "George A. Akerlof. The Market for 'Lemons': Quality Uncertainty and the Market Mechanism[J]. Quarterly Journal of Economics, 1970."
    );

    const zhMeta = createSampleMeta({
      paper_id: 'paper_011',
      title: '“中国经济学”寻根',
      chinese_title: '“中国经济学”寻根',
      author: '叶坦',
      year: 1998,
      journal: '中国社会科学',
      tags: ['中国经济思想史', '学术史'],
    });
    expect(formatGBT7714(zhMeta)).toBe('叶坦. “中国经济学”寻根[J]. 中国社会科学, 1998.');
    expect(formatBibTeX(zhMeta)).toContain('journal = {中国社会科学}');
  });

  it('exports Obsidian-ready Markdown with YAML frontmatter, 7 columns, AI ref, ? tasks, and sessions', () => {
    const meta = createSampleMeta();
    const bundle: PaperBundle = {
      meta,
      notesUser: {
        basic_info: 'Akerlof (1970) 揭示二手车市场的信息不对称。',
        research_question: '信息不对称如何导致市场失灵？',
        marginal_contribution: '首次形式化逆向选择机制。',
        mechanism_or_identification: '买方只能按平均质量出价，导致好车退出。',
        key_findings: '市场可能完全萎缩，需要质保与声誉制度缓解。',
        critical_thinking: '电商平台评价机制能否彻底消除逆向选择？?',
        other_text: '',
        no_other_supplement: true,
        open_questions: [{ id: 'q1', text: '电商平台评价机制能否彻底消除逆向选择？', resolved: false }],
        first_completed_at: '2026-12-23T12:30:00.000Z',
        updated_at: '2026-12-23T12:30:00.000Z',
      },
      notesAiRef: {
        paper_id: meta.paper_id,
        model_label: 'Gemini (gemini-2.5-flash)',
        generated_at: '2026-12-23T12:31:00.000Z',
        columns: {
          basic_info: 'AI 参照概要',
          research_question: 'AI 研究问题',
          marginal_contribution: 'AI 边际贡献',
          mechanism_or_identification: 'AI 机制分析',
          key_findings: 'AI 核心结论',
          critical_thinking: 'AI 延伸批判',
        },
        unlocked_fields: {
          basic_info: true,
          research_question: true,
          marginal_contribution: true,
          mechanism_or_identification: true,
          key_findings: true,
          critical_thinking: true,
        },
      },
      sessions: {
        paper_id: meta.paper_id,
        step_durations_seconds: { 1: 300, 2: 900, 3: 0, 4: 0, 5: 600 },
        sessions: [
          {
            id: 's1',
            step: 1,
            start_iso: '2026-12-23T10:00:00.000Z',
            end_iso: '2026-12-23T10:30:00.000Z',
            duration_seconds: 1800,
            formatted: '10:00-10:30, 2026/12/23',
            entry_mode: 'auto',
          },
        ],
        updated_at: '2026-12-23T10:30:00.000Z',
      },
      extractedText: null,
    };

    const result = exportPaperNotesMarkdown(bundle, {
      obsidianFrontmatter: true,
      includeAiRef: true,
      includeSessions: true,
      includeOpenQuestions: true,
    });

    expect(result.suggestedFileName).toMatch(/^1970_.*_notes\.md$/);
    expect(result.markdown).toContain('---');
    expect(result.markdown).toContain('status: read');
    expect(result.markdown).toContain('completed_columns: 7/7');
    expect(result.markdown).toContain('## 我的七栏结构化笔记');
    expect(result.markdown).toContain('_（已勾选：无其他补充）_');
    expect(result.markdown).toContain('- [ ] 电商平台评价机制能否彻底消除逆向选择？');
    expect(result.markdown).toContain('## AI 独立参照笔记');
    expect(result.markdown).toContain('`10:00-10:30, 2026/12/23`');
    expect(result.markdown).toContain('```bibtex');
  });
});
