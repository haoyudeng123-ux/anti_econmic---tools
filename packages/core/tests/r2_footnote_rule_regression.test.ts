import { describe, expect, it } from 'vitest';
import { extractStructuredPdfPage, type PdfTextItem } from '@anti-economic/core';

describe('Gate 2 Challenger Regression: Lower-half box/figure rules must not swallow body paragraphs into footnotes', () => {
  it('keeps body paragraphs in bodyLines when a placeholder box rule sits above body text and real footnote rule sits below (w36039 p.22 geometry)', () => {
    const items: PdfTextItem[] = [
      // Body lines above the "Place Table 5 About Here" box
      { str: 'Table 5 presents results for firm counts across tiers.', x: 97.9, y: 395, width: 320, height: 12 },
      { str: 'The effect is concentrated in previously unserved metros.', x: 61.9, y: 373.3, width: 330, height: 12 },
      // Boxed placeholder around y=258
      { str: 'Place Table 5 About Here', x: 235.2, y: 258, width: 138, height: 12 },
      // Body paragraph BELOW the box (y=229.3 .. 164.3) at full body height 12pt
      { str: 'Column (2) shows the relative decline of ineligible-sector entry.', x: 97.9, y: 229.3, width: 380, height: 12 },
      { str: 'The probability of entry fell by 17 percentage points in No Prior VC metros.', x: 61.9, y: 207.6, width: 410, height: 12 },
      { str: 'This pattern is what a sector-specific subsidy predicts.', x: 61.9, y: 185.9, width: 340, height: 12 },
      // Real footnotes BELOW the footnote rule y=155.2 (10pt multi-line text + 7.3pt superscript)
      { str: '19', x: 72.1, y: 147.5, width: 8, height: 7.3 },
      { str: 'Results are robust to alternative hub definitions and tier granularity.', x: 79.9, y: 143.9, width: 320, height: 10 },
      { str: 'Tables IA6 to IA8 use the top 15, 5, and 10 metros as the baseline,', x: 61.9, y: 131.9, width: 310, height: 10 },
      { str: 'and Tables IA9 and IA10 use quartile and quintile classifications.', x: 61.9, y: 120.0, width: 300, height: 10 },
      { str: 'The extensive-margin results are stable across all alternatives.', x: 61.9, y: 108.0, width: 280, height: 10 },
      { str: '20', x: 72.1, y: 96.5, width: 8, height: 7.3 },
      { str: 'These estimates do not contradict the placebo null of Table 2.', x: 79.9, y: 92.9, width: 300, height: 10 },
      { str: 'Ineligible activity in underserved metros stayed low after 2009.', x: 61.9, y: 80.9, width: 290, height: 10 },
      // Page number
      { str: '20', x: 300, y: 42.1, width: 12, height: 12 },
    ];

    const result = extractStructuredPdfPage({
      pageNumber: 22,
      pageWidth: 612,
      pageHeight: 792,
      items,
      horizontalRules: [
        // Placeholder box top & bottom borders (centered, y=268.5 / 255.5)
        { x1: 232.2, x2: 376.8, y: 268.5 },
        { x1: 232.2, x2: 376.8, y: 255.5 },
        // Real left-aligned footnote rule at y=155.2
        { x1: 61.9, x2: 257.2, y: 155.2 },
      ],
    });

    expect(result.text).toContain('Column (2) shows the relative decline');
    expect(result.text).toContain('This pattern is what a sector-specific subsidy predicts.');
    expect(result.footnotes).toHaveLength(2);
    expect(result.footnotes[0]?.indexLabel).toBe('19');
    expect(result.footnotes[1]?.indexLabel).toBe('20');
    expect(result.pageNumberLabel).toBe('20');
  });

  it('keeps body paragraphs below a figure frame rule in bodyLines when real footnote rule sits at bottom (w36039 p.25 geometry)', () => {
    const items: PdfTextItem[] = [
      { str: 'Figure 5: Average Annual Startup Outcomes per Metro Area', x: 61.9, y: 710, width: 340, height: 12 },
      { str: 'Pre-2009', x: 160, y: 353.5, width: 45, height: 12 },
      { str: 'Post-2009', x: 248.9, y: 353.5, width: 48, height: 12 },
      // Figure note lines (10pt) immediately below figure frame y=342.3
      { str: 'This figure plots average annual counts of business failures.', x: 61.9, y: 331.2, width: 350, height: 10 },
      { str: 'Outcomes are lifetime realizations observed through 2022.', x: 61.9, y: 319.2, width: 340, height: 10 },
      { str: 'Tiers are defined by pre-2009 total VC-backed startup counts.', x: 61.9, y: 307.3, width: 350, height: 10 },
      { str: 'Data from PitchBook, USPTO, and Revelio Labs.', x: 61.9, y: 295.3, width: 290, height: 10 },
      // Body paragraphs (12pt) below the figure caption, above footnote rule y=107.2
      { str: 'Relative to Established Hubs, the coefficients are indistinguishable from zero.', x: 61.9, y: 226.1, width: 420, height: 12 },
      { str: 'On scale, activity in new markets is modest across tiers.', x: 97.9, y: 161.1, width: 350, height: 12 },
      // Real footnote below y=107.2
      { str: '24', x: 72.1, y: 98.5, width: 8, height: 7.3 },
      { str: 'No Prior VC metros are absorbed by CBSA fixed effects.', x: 79.9, y: 94.9, width: 300, height: 10 },
      // Page number
      { str: '23', x: 300, y: 42.1, width: 12, height: 12 },
    ];

    const result = extractStructuredPdfPage({
      pageNumber: 25,
      pageWidth: 612,
      pageHeight: 792,
      items,
      horizontalRules: [
        // Wide figure frame rule in lower half
        { x1: 74.1, x2: 537.9, y: 342.3 },
        // Real left-aligned footnote rule at y=107.2
        { x1: 61.9, x2: 257.2, y: 107.2 },
      ],
    });

    expect(result.text).toContain('Relative to Established Hubs, the coefficients are indistinguishable from zero.');
    expect(result.text).toContain('On scale, activity in new markets is modest across tiers.');
    expect(result.footnotes).toHaveLength(1);
    expect(result.footnotes[0]?.indexLabel).toBe('24');
    expect(result.pageNumberLabel).toBe('23');
  });
});
