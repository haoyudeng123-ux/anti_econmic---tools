import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractHorizontalRulesFromOperatorList,
  FsStorageAdapter,
  PdfJsTextExtractor,
} from '@anti-economic/storage-node';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

interface CustomPdfBlock {
  text: string;
  x: number;
  y: number;
  fontSize: number;
}

interface CustomPdfRule {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function escapePdfText(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function buildPdfWithRules(
  pages: Array<{
    width?: number;
    height?: number;
    blocks: CustomPdfBlock[];
    rules?: CustomPdfRule[];
  }>
): Uint8Array {
  const objects: Array<{ id: number; body: string }> = [];
  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;
  const pageIds: number[] = [];
  let nextId = 4;

  for (const pageSpec of pages) {
    const width = pageSpec.width ?? 612;
    const height = pageSpec.height ?? 792;
    const pageId = nextId++;
    const contentId = nextId++;
    pageIds.push(pageId);

    const ops: string[] = [];
    for (const block of pageSpec.blocks) {
      ops.push(
        `BT /F1 ${block.fontSize} Tf 1 0 0 1 ${block.x} ${block.y} Tm (${escapePdfText(block.text)}) Tj ET`
      );
    }
    for (const rule of pageSpec.rules ?? []) {
      ops.push(`q 0.5 w ${rule.x1} ${rule.y1} m ${rule.x2} ${rule.y2} l S Q`);
    }

    const stream = ops.join('\n');
    const len = Buffer.byteLength(stream, 'latin1');
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${len} >>\nstream\n${stream}\nendstream`,
    });
  }

  objects.unshift(
    { id: catalogId, body: `<< /Type /Catalog /Pages ${pagesId} 0 R >>` },
    {
      id: pagesId,
      body: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
    },
    { id: fontId, body: `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>` }
  );
  objects.sort((a, b) => a.id - b.id);

  const chunks: string[] = ['%PDF-1.4\n'];
  let offset = Buffer.byteLength(chunks[0], 'latin1');
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets[obj.id] = offset;
    const body = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    chunks.push(body);
    offset += Buffer.byteLength(body, 'latin1');
  }
  const xrefOffset = offset;
  const total = objects.length + 1;
  chunks.push(`xref\n0 ${total}\n`);
  chunks.push('0000000000 65535 f \n');
  for (let id = 1; id < total; id += 1) {
    chunks.push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(`trailer\n<< /Size ${total} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Uint8Array(Buffer.from(chunks.join(''), 'latin1'));
}

describe('R2 Storage Node: PDF OperatorList Rules & NBER w36039 Extraction', () => {
  it('extracts horizontal rules across OPS.constructPath, OPS.rectangle, OPS.setTransform, and handles missing ops safely', () => {
    const ops = {
      save: 10,
      restore: 11,
      transform: 12,
      setTransform: 99,
      moveTo: 13,
      lineTo: 14,
      rectangle: 19,
      constructPath: 91,
    };

    const rules = extractHorizontalRulesFromOperatorList(
      {
        fnArray: [10, 12, 91, 11, 99, 19],
        argsArray: [
          null,
          [1, 0, 0, 1, 61.92, 111.04],
          [[13, 14], [0, 0, 195.26, 0]],
          null,
          [1, 0, 0, 1, 0, 0],
          [72, 120, 180, 0.8],
        ],
      },
      ops
    );

    expect(rules).toHaveLength(2);
    expect(rules[0].y).toBeCloseTo(111.04, 2);
    expect(rules[0].x2 - rules[0].x1).toBeCloseTo(195.26, 2);
    expect(rules[1].y).toBeCloseTo(120.4, 2);
    expect(rules[1].x2 - rules[1].x1).toBeCloseTo(180, 2);

    expect(extractHorizontalRulesFromOperatorList(null, ops)).toEqual([]);
  });

  it('extracts synthetic NBER multi-page PDF with separated footnotes, page numbers, inline fragments, and cross-page pairings', async () => {
    const pdfBytes = buildPdfWithRules([
      {
        blocks: [
          { text: '1 Introduction', x: 61.9, y: 685, fontSize: 17 },
          { text: 'We assemble investment-level data from PitchBook covering 158 thousand investor-firm pair-', x: 97.9, y: 140, fontSize: 12 },
          { text: '2', x: 75.7, y: 103.3, fontSize: 7.3 },
          { text: 'Most states exempt qualifying gains from state tax.', x: 79.9, y: 99.7, fontSize: 10 },
          { text: '2', x: 303, y: 42.1, fontSize: 12 },
        ],
        rules: [{ x1: 61.92, y1: 111.04, x2: 257.18, y2: 111.04 }],
      },
      {
        blocks: [
          { text: 'ings formed between 2004 and 2017 across 35 thousand portfolio companies, and we follow these', x: 61.9, y: 685, fontSize: 12 },
          { text: 'startups through 2022 and link their metros to BEA local income and wage data.', x: 61.9, y: 663.3, fontSize: 12 },
          { text: 'We classify', x: 493.7, y: 663.3, fontSize: 12 },
          { text: 'all 382 U.S. metropolitan areas by their pre-reform VC activity. The 233 metros form the', x: 61.9, y: 641.7, fontSize: 12 },
          { text: 'No Prior', x: 507.8, y: 641.7, fontSize: 12 },
          { text: 'VC tier; the other 149 are split into Low Prior VC', x: 61.9, y: 620, fontSize: 12 },
          { text: '(56 metros),', x: 353.4, y: 620, fontSize: 12 },
          { text: 'Medium Prior VC (44), and Hubs (49).', x: 415.9, y: 620, fontSize: 12 },
          { text: '3', x: 75.7, y: 103.3, fontSize: 7.3 },
          { text: 'Metros in the bottom decile receive eligible-sector VC in 7% of years.', x: 79.9, y: 99.7, fontSize: 10 },
          { text: '4', x: 75.7, y: 91.2, fontSize: 7.3 },
          { text: 'Standard errors are clustered at the CBSA level.', x: 79.9, y: 87.6, fontSize: 10 },
          { text: '3', x: 303, y: 42.1, fontSize: 12 },
        ],
        rules: [{ x1: 61.92, y1: 111.04, x2: 257.18, y2: 111.04 }],
      },
    ]);

    const root = await makeTempDir('anti-econ-r2-pdf-');
    const adapter = new FsStorageAdapter(root);
    await adapter.initialize();

    const bundle = await adapter.importPaper({
      title: 'Synthetic NBER Working Paper',
      author: 'Campello & Junqueira',
      year: 2026,
      sourceFile: {
        fileName: 'synthetic_nber.pdf',
        bytes: pdfBytes,
        sourceType: 'pdf',
      },
    });

    const extracted = bundle.extractedText!;
    expect(extracted.hasTextLayer).toBe(true);
    expect(extracted.layoutVersion).toBe('2.0.0');
    expect(extracted.processingStrategy).toBe('background_textify_with_canvas');
    expect(extracted.pageCount).toBe(2);

    // Page 1 & 2 footnotes & page numbers separated cleanly
    expect(extracted.pages?.[0].pageNumberLabel).toBe('2');
    expect(extracted.pages?.[0].hasFootnoteRule).toBe(true);
    expect(extracted.pages?.[0].footnotes).toEqual([
      { indexLabel: '2', text: 'Most states exempt qualifying gains from state tax.', pageNumber: 1 },
    ]);

    expect(extracted.pages?.[1].pageNumberLabel).toBe('3');
    expect(extracted.pages?.[1].hasFootnoteRule).toBe(true);
    expect(extracted.pages?.[1].footnotes).toHaveLength(2);
    expect(extracted.pages?.[1].footnotes?.[0].indexLabel).toBe('3');
    expect(extracted.pages?.[1].footnotes?.[1].indexLabel).toBe('4');

    // Cross-page de-hyphenation ("pair-" + "ings" -> "pairings") & single-column inline order
    expect(extracted.fullText).toContain('investor-firm pairings formed between 2004 and 2017');
    expect(extracted.fullText).not.toContain('Most states exempt');
    expect(extracted.fullText).not.toContain('Standard errors are clustered');

    const p2Text = extracted.pages?.[1].text ?? '';
    expect(p2Text.indexOf('We classify')).toBeGreaterThan(-1);
    expect(p2Text.indexOf('No Prior')).toBeGreaterThan(p2Text.indexOf('We classify'));
    expect(p2Text.indexOf('(56 metros),')).toBeGreaterThan(p2Text.indexOf('No Prior'));

    const crossPagePara = extracted.paragraphs?.find((p) => p.pageStart === 1 && p.pageEnd === 2);
    expect(crossPagePara?.text).toContain('pairings formed between 2004 and 2017');
  });

  it('verifies real w36039.pdf extraction when sample file is available locally', async () => {
    const samplePath =
      process.env.ANTI_ECONOMIC_SAMPLE_W36039_PDF ||
      path.join(os.homedir(), 'Desktop', '经济思想', 'w36039.pdf');

    let exists = false;
    try {
      const stat = await fs.stat(samplePath);
      exists = stat.isFile();
    } catch {
      exists = false;
    }

    if (!exists) {
      return;
    }

    const bytes = new Uint8Array(await fs.readFile(samplePath));
    const extractor = new PdfJsTextExtractor();
    const res = await extractor.extract(bytes);

    expect(res.hasTextLayer).toBe(true);
    expect(res.pageCount).toBe(63);
    expect(res.layoutVersion).toBe('2.0.0');

    const page3 = res.pages?.[2];
    const page4 = res.pages?.[3];
    const page5 = res.pages?.[4];

    expect(page3?.pageNumberLabel).toBe('1');
    expect(page3?.hasFootnoteRule).toBe(true);
    expect(page3?.footnotes?.[0].indexLabel).toBe('1');
    expect(page3?.footnotes?.[0].text).toContain('VC funds are financial intermediaries');

    expect(page4?.pageNumberLabel).toBe('2');
    expect(page4?.hasFootnoteRule).toBe(true);
    expect(page4?.footnotes?.[0].indexLabel).toBe('2');
    expect(page4?.footnotes?.[0].text).toContain('Most states exempt qualifying gains');

    expect(page5?.pageNumberLabel).toBe('3');
    expect(page5?.hasFootnoteRule).toBe(true);
    expect(page5?.footnotes).toHaveLength(2);
    expect(page5?.footnotes?.map((f) => f.indexLabel)).toEqual(['3', '4']);

    // Page 5 reading order: single-column inline phrases must stay in natural sequence
    const p5Body = page5?.text ?? '';
    const idxWeClassify = p5Body.indexOf('We classify');
    const idxNoPrior = p5Body.indexOf('No Prior');
    const idxMetros = p5Body.indexOf('(56 metros),');
    const idxOnFirst = p5Body.indexOf('On the first question');
    expect(idxWeClassify).toBeGreaterThan(-1);
    expect(idxNoPrior).toBeGreaterThan(idxWeClassify);
    expect(idxMetros).toBeGreaterThan(idxNoPrior);
    expect(idxOnFirst).toBeGreaterThan(idxMetros);
    expect(p5Body).not.toContain('Standard errors are clustered');

    // Cross-page paragraph continuity Page 4 -> Page 5: "pair-" + "ings" -> "pairings"
    const crossPara = res.paragraphs?.find(
      (p) => p.pageStart === 4 && p.pageEnd === 5 && p.text.includes('pairings')
    );
    expect(crossPara).toBeDefined();
    expect(crossPara?.text).toContain('158 thousand investor–firm pairings formed');
    expect(res.fullText).toContain('158 thousand investor–firm pairings formed');

    // Gate 2 regression assertions: lower-half box/figure/table rules must not swallow body or table rows
    const page22 = res.pages?.[21];
    expect(page22?.text).toContain('Column (2) shows the relative decline of ineligible-sector entry');
    expect(page22?.footnotes?.map((f) => f.indexLabel)).toEqual(['19', '20']);

    const page25 = res.pages?.[24];
    expect(page25?.text).toContain('Relative to Established Hubs');
    expect(page25?.text).toContain('On scale, activity in new markets is modest.');
    expect(page25?.footnotes?.map((f) => f.indexLabel)).toEqual(['24']);

    for (const tablePageIdx of [40, 50, 51, 52, 53]) {
      const tp = res.pages?.[tablePageIdx];
      expect(tp?.footnotes ?? []).toHaveLength(0);
    }
    expect(res.pages?.[50]?.pageNumberLabel).toBe('IA10');
    expect(res.pages?.[53]?.pageNumberLabel).toBe('IA13');
  }, 25000);
});
