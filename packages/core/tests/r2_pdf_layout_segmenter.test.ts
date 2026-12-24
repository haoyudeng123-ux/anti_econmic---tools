import { describe, expect, it } from 'vitest';
import {
  dehyphenateJoin,
  extractStructuredPdfPage,
  reorderPdfPageTextItems,
  segmentPdfPagesToParagraphs,
  segmentPlainTextToParagraphs,
  type PdfTextItem,
} from '@anti-economic/core';
import {
  stripPromptEcho,
  validateJsonStructure,
  wrapSourceTextForPrompt,
} from '../src/ai/output-guard.js';

describe('R2: PDF Layout, Superscript, Footnotes & Paragraph Segmentation', () => {
  it('does not falsely split single-column pages with inline italic/short right-half fragments (NBER w36039 p5 pattern)', () => {
    const page5Items: PdfTextItem[] = [
      { str: 'ings formed between 2004 and 2017 across 35 thousand portfolio companies, and we follow these', x: 61.9, y: 685, width: 488.2, height: 12 },
      { str: 'startups through 2022. We then link the startups to USPTO patent grants, Revelio Labs worker profiles,', x: 61.9, y: 663.3, width: 488.2, height: 12 },
      { str: 'and Lightcast job postings, and link their metros to BEA local income and wage data.', x: 61.9, y: 641.7, width: 424.1, height: 12 },
      { str: 'We classify', x: 493.7, y: 641.7, width: 56.4, height: 12 },
      { str: 'all 382 U.S. metropolitan areas (Core Based Statistical Areas, CBSAs) by their VC activity in the pre-', x: 61.9, y: 620, width: 488.2, height: 12 },
      { str: 'The 233 metros with no VC-backed investment of any kind in those years form the', x: 61.9, y: 576.7, width: 443.2, height: 12 },
      { str: 'No Prior', x: 507.8, y: 576.7, width: 42.3, height: 12, isItalic: true },
      { str: 'VC', x: 61.9, y: 555, width: 14.7, height: 12, isItalic: true },
      { str: 'tier; the other 149 are split by tertile into', x: 80.4, y: 555, width: 197.8, height: 12 },
      { str: 'Low Prior VC', x: 281.7, y: 555, width: 68, height: 12, isItalic: true },
      { str: '(56 metros),', x: 353.4, y: 555, width: 58.9, height: 12 },
      { str: 'Medium Prior VC', x: 415.9, y: 555, width: 86.7, height: 12, isItalic: true },
      { str: '(44), and', x: 506.3, y: 555, width: 43.7, height: 12 },
      { str: 'Established Hubs', x: 61.9, y: 533.3, width: 83.9, height: 12, isItalic: true },
      { str: '(49). The raw counts are suggestive of a large expansion.', x: 148.9, y: 533.3, width: 320, height: 12 },
      { str: 'Our stricter specification also absorbs regional trends with Census-division', x: 61.9, y: 295, width: 460.4, height: 12 },
      { str: '×', x: 522.3, y: 295, width: 7.6, height: 12 },
      { str: 'year', x: 529.9, y: 295, width: 20.2, height: 12 },
      { str: 'fixed effects.', x: 61.9, y: 273.3, width: 61.4, height: 12 },
      { str: '4', x: 123.3, y: 277.6, width: 4.4, height: 8.8 },
      { str: 'A second threat is that some post-2009 force raised entry.', x: 135, y: 273.3, width: 350, height: 12 },
    ];

    const reordered = reorderPdfPageTextItems(page5Items, 612);
    const lines = reordered.split('\n');
    expect(lines[2]).toContain('BEA local income and wage data. We classify');
    expect(lines[4]).toContain('form the No Prior');
    expect(lines[5]).toContain('VC tier; the other 149 are split by tertile into Low Prior VC (56 metros), Medium Prior VC (44), and');
    expect(lines[8]).toContain('fixed effects.4 A second threat is that some post-2009 force raised entry.');

    const structured = extractStructuredPdfPage({
      pageNumber: 5,
      pageWidth: 612,
      pageHeight: 792,
      items: page5Items,
    });
    expect(structured.isTwoColumn).toBe(false);
    expect(structured.bodyLines[2].text).toContain('We classify');
  });

  it('still splits genuine two-column pages left-before-right', () => {
    const twoColItems: PdfTextItem[] = [
      { str: 'Journal Header', x: 150, y: 745, width: 300, height: 14 },
      { str: 'Left col line 1', x: 60, y: 680, width: 180, height: 11 },
      { str: 'Right col line 1', x: 340, y: 680, width: 180, height: 11 },
      { str: 'Left col line 2', x: 60, y: 660, width: 180, height: 11 },
      { str: 'Right col line 2', x: 340, y: 660, width: 180, height: 11 },
      { str: 'Left col line 3', x: 60, y: 640, width: 180, height: 11 },
      { str: 'Right col line 3', x: 340, y: 640, width: 180, height: 11 },
    ];

    const structured = extractStructuredPdfPage({
      pageNumber: 1,
      pageWidth: 612,
      pageHeight: 792,
      items: twoColItems,
    });
    expect(structured.isTwoColumn).toBe(true);
    expect(structured.bodyLines.map((l) => l.text)).toEqual([
      'Journal Header',
      'Left col line 1',
      'Left col line 2',
      'Left col line 3',
      'Right col line 1',
      'Right col line 2',
      'Right col line 3',
    ]);
  });

  it('attaches superscripts, isolates page numbers, and separates rule-delimited and no-rule footnotes', () => {
    const page3Items: PdfTextItem[] = [
      { str: '1', x: 61.9, y: 685, width: 8.6, height: 17.2, isBold: true },
      { str: 'Introduction', x: 87.7, y: 685, width: 93.5, height: 17.2, isBold: true },
      { str: 'both?', x: 61.9, y: 174.2, width: 26.6, height: 12 },
      { str: '1', x: 88.5, y: 178.6, width: 4.4, height: 8.8 },
      { str: 'Second, in markets that VC already served, did investment tilt?', x: 97.3, y: 174.2, width: 452.8, height: 12 },
      // Footnote zone below rule y=120.335
      { str: '1', x: 75.7, y: 112.6, width: 3.6, height: 7.3 },
      { str: 'VC funds are financial intermediaries: general partners invest capital', x: 79.9, y: 109, width: 470.2, height: 10 },
      { str: 'raised from limited partners.', x: 61.9, y: 97.1, width: 140, height: 10 },
      // Isolated page number at bottom
      { str: '1', x: 303, y: 42.1, width: 6, height: 12 },
    ];

    const withRule = extractStructuredPdfPage({
      pageNumber: 3,
      pageWidth: 612,
      pageHeight: 792,
      items: page3Items,
      horizontalRules: [{ x1: 61.92, x2: 257.18, y: 120.335 }],
    });

    expect(withRule.pageNumberLabel).toBe('1');
    expect(withRule.hasFootnoteRule).toBe(true);
    expect(withRule.footnotes).toEqual([
      {
        indexLabel: '1',
        text: 'VC funds are financial intermediaries: general partners invest capital raised from limited partners.',
        pageNumber: 3,
      },
    ]);
    expect(withRule.bodyLines.map((l) => l.text)).toEqual([
      '1 Introduction',
      'both?1 Second, in markets that VC already served, did investment tilt?',
    ]);

    // Also test no-rule fallback when footnotes start with small superscripts at bottom
    const noRuleItems: PdfTextItem[] = [
      { str: 'Main paragraph line at bottom of body.', x: 61.9, y: 150, width: 480, height: 12 },
      { str: '2', x: 75.7, y: 103.3, width: 3.6, height: 7.3 },
      { str: 'Most states exempt qualifying gains from state tax.', x: 79.9, y: 99.7, width: 470, height: 10 },
      { str: '3', x: 75.7, y: 91.2, width: 3.6, height: 7.3 },
      { str: 'Metros in the bottom decile receive less VC.', x: 79.9, y: 87.6, width: 470, height: 10 },
      { str: '2', x: 303, y: 42.1, width: 6, height: 12 },
    ];

    const withoutRule = extractStructuredPdfPage({
      pageNumber: 4,
      pageWidth: 612,
      pageHeight: 792,
      items: noRuleItems,
      horizontalRules: [],
    });
    expect(withoutRule.pageNumberLabel).toBe('2');
    expect(withoutRule.hasFootnoteRule).toBe(false);
    expect(withoutRule.footnotes).toEqual([
      { indexLabel: '2', text: 'Most states exempt qualifying gains from state tax.', pageNumber: 4 },
      { indexLabel: '3', text: 'Metros in the bottom decile receive less VC.', pageNumber: 4 },
    ]);
    expect(withoutRule.bodyLines.map((l) => l.text)).toEqual([
      'Main paragraph line at bottom of body.',
    ]);
  });

  it('reconstructs paragraphs across pages and distinguishes de-hyphenation vs compound prefixes', () => {
    expect(dehyphenateJoin('investor–firm pair-', 'ings formed')).toBe('investor–firm pairings formed');
    expect(dehyphenateJoin('the pro-', 'gram subsidizes')).toBe('the program subsidizes');
    expect(dehyphenateJoin('We or-', 'ganize our study')).toBe('We organize our study');
    expect(dehyphenateJoin(dehyphenateJoin('un-', 'der-'), 'served markets')).toBe('underserved markets');
    expect(dehyphenateJoin('self-', 'employed founders')).toBe('self-employed founders');
    expect(dehyphenateJoin('short-', 'term capital')).toBe('short-term capital');
    expect(dehyphenateJoin('pre-', 'reform years')).toBe('pre-reform years');
    expect(dehyphenateJoin('post-', '2009 entry')).toBe('post-2009 entry');
    expect(dehyphenateJoin('non-', 'qualifying firms')).toBe('non-qualifying firms');
    expect(dehyphenateJoin('VC-', 'backed startups')).toBe('VC-backed startups');
    expect(dehyphenateJoin('eligible-', 'sector firms')).toBe('eligible-sector firms');

    const p3 = extractStructuredPdfPage({
      pageNumber: 3,
      pageWidth: 612,
      pageHeight: 792,
      items: [
        { str: '1', x: 61.9, y: 685, width: 8.6, height: 17.2, isBold: true },
        { str: 'Introduction', x: 87.7, y: 685, width: 93.5, height: 17.2, isBold: true },
        { str: 'Venture capital (VC) plays a formidable role in the U.S. economy. We or-', x: 61.9, y: 651, width: 488.2, height: 12 },
        { str: 'ganize our study around three questions in un-', x: 61.9, y: 629.3, width: 488.2, height: 12 },
        { str: 'der-', x: 61.9, y: 607.6, width: 488.2, height: 12 },
        { str: 'served markets.', x: 61.9, y: 586, width: 120, height: 12 },
        { str: 'Over the years, governments tried to steer investment toward self-', x: 97.9, y: 564.3, width: 452.2, height: 12 },
        { str: 'employed founders in the pre-', x: 61.9, y: 542.6, width: 488.2, height: 12 },
        { str: 'reform period.', x: 61.9, y: 520.9, width: 100, height: 12 },
        { str: '1', x: 303, y: 42.1, width: 6, height: 12 },
      ],
    });

    const p4 = extractStructuredPdfPage({
      pageNumber: 4,
      pageWidth: 612,
      pageHeight: 792,
      items: [
        { str: 'We assemble investment-level data from PitchBook covering 158 thousand investor–firm pair-', x: 97.9, y: 121.6, width: 452.2, height: 12 },
        { str: '2', x: 75.7, y: 103.3, width: 3.6, height: 7.3 },
        { str: 'Most states exempt qualifying gains from state tax.', x: 79.9, y: 99.7, width: 470, height: 10 },
        { str: '2', x: 303, y: 42.1, width: 6, height: 12 },
      ],
      horizontalRules: [{ x1: 61.92, x2: 257.18, y: 111.04 }],
    });

    const p5 = extractStructuredPdfPage({
      pageNumber: 5,
      pageWidth: 612,
      pageHeight: 792,
      items: [
        { str: 'ings formed between 2004 and 2017 across 35 thousand portfolio companies.', x: 61.9, y: 685, width: 488.2, height: 12 },
        { str: 'On the first question, the reform opened new markets.', x: 97.9, y: 663.3, width: 452.2, height: 12 },
        { str: '3', x: 75.7, y: 103.3, width: 3.6, height: 7.3 },
        { str: 'Metros in the bottom decile receive less VC.', x: 79.9, y: 99.7, width: 470, height: 10 },
        { str: '3', x: 303, y: 42.1, width: 6, height: 12 },
      ],
      horizontalRules: [{ x1: 61.92, x2: 257.18, y: 111.04 }],
    });

    const segmented = segmentPdfPagesToParagraphs([p3, p4, p5]);
    expect(segmented.paragraphs.map((p) => ({
      index: p.index,
      pageStart: p.pageStart,
      pageEnd: p.pageEnd,
      blockType: p.blockType,
    }))).toEqual([
      { index: 1, pageStart: 3, pageEnd: 3, blockType: 'heading' },
      { index: 2, pageStart: 3, pageEnd: 3, blockType: 'body' },
      { index: 3, pageStart: 3, pageEnd: 3, blockType: 'body' },
      { index: 4, pageStart: 4, pageEnd: 5, blockType: 'body' },
      { index: 5, pageStart: 5, pageEnd: 5, blockType: 'body' },
    ]);

    expect(segmented.paragraphs[1].text).toContain('We organize our study around three questions in underserved markets.');
    expect(segmented.paragraphs[2].text).toContain('self-employed founders in the pre-reform period.');
    expect(segmented.paragraphs[3].text).toBe(
      'We assemble investment-level data from PitchBook covering 158 thousand investor–firm pairings formed between 2004 and 2017 across 35 thousand portfolio companies.'
    );

    // Cross-page blocks share paragraphIndex 4
    const p4LastBlock = segmented.pages[1].blocks[segmented.pages[1].blocks.length - 1];
    const p5FirstBlock = segmented.pages[2].blocks[0];
    expect(p4LastBlock.paragraphIndex).toBe(4);
    expect(p5FirstBlock.paragraphIndex).toBe(4);
    expect(segmented.pages[1].footnotes).toHaveLength(1);
    expect(segmented.pages[2].footnotes).toHaveLength(1);

    const plainParas = segmentPlainTextToParagraphs(
      '# 1 Introduction\n\nFirst paragraph.\n\nTable 1: Summary Statistics'
    );
    expect(plainParas.map((p) => p.blockType)).toEqual(['heading', 'body', 'caption']);
  });

  it('wraps source text safely, strips prompt metadata echoes, and validates JSON output', () => {
    const wrapped = wrapSourceTextForPrompt('Capital gains are exempt.', {
      title: 'Democratizing Venture Capital',
      targetLang: 'zh-CN',
      segmentLabel: '第 1 / 5 段',
      glossaryLine: '[术语表] QSBS=合格小企业股票',
    });
    expect(wrapped.systemGuard).toContain('仅输出翻译结果正文');
    expect(wrapped.metaBlock).toContain('<meta>');
    expect(wrapped.wrappedSource).toContain('<source_text>');
    expect(wrapped.userPrompt).toContain('[术语表] QSBS=合格小企业股票');

    const echoed = [
      '```markdown',
      '<meta>',
      'title: Democratizing Venture Capital',
      '</meta>',
      '论文：Democratizing Venture Capital',
      '目标语言：简体中文（第 1 / 5 段）',
      '当前翻译：第 3 页',
      'Democratizing Venture Capital',
      '<translation>',
      '资本利得享受联邦免税待遇。',
      '</translation>',
      '```',
    ].join('\n');

    const cleaned = stripPromptEcho(echoed, { title: 'Democratizing Venture Capital' });
    expect(cleaned).toBe('资本利得享受联邦免税待遇。');

    // Single-line title translation should not strip itself
    expect(stripPromptEcho('民主化风险投资', { title: 'Democratizing Venture Capital' })).toBe(
      '民主化风险投资'
    );

    // Edge cases: echoed <source_text> beside <translation>, leading echo lines before code fence, inline 译文：prefix
    expect(
      stripPromptEcho(
        '<source_text>Original English sentence.</source_text>\n<translation>真实译文内容。</translation>'
      )
    ).toBe('真实译文内容。');

    expect(
      stripPromptEcho(
        '论文：w36039\n目标语言：zh-CN (第 6 / 45 段)\n```text\n译文：正文第一句。\n```'
      )
    ).toBe('正文第一句。');

    expect(
      stripPromptEcho(
        '论文：Tax Incentives\nTax Incentives\n<source_text>我们研究了税收优惠的影响。</source_text>',
        { title: 'Tax Incentives' }
      )
    ).toBe('我们研究了税收优惠的影响。');

    expect(stripPromptEcho('Translation: Clean translated body.')).toBe(
      'Clean translated body.'
    );

    const validJson = validateJsonStructure<{ translatedText: string }>(
      'Here is the output:\n```json\n{"translatedText":"资本利得免税","economicsTerms":[]}\n```',
      ['translatedText', 'economicsTerms']
    );
    expect(validJson).toEqual({
      ok: true,
      data: { translatedText: '资本利得免税', economicsTerms: [] },
    });

    const missingKey = validateJsonStructure('{"translatedText":"ok"}', [
      'translatedText',
      'plainSummary',
    ]);
    expect(missingKey.ok).toBe(false);
    if (!missingKey.ok) {
      expect(missingKey.error).toContain('plainSummary');
    }
  });
});
