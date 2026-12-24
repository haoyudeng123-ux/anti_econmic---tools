import type {
  PageFootnoteItem,
  PdfPageTextQuality,
  StructuredBlockType,
  StructuredDocumentBlock,
  StructuredParagraph,
} from '../types/paper.js';
import type { PdfVisualLine } from './pdf-layout.js';

export interface SegmenterPageInput {
  pageNumber: number;
  bodyLines: readonly PdfVisualLine[];
  footnotes?: readonly PageFootnoteItem[];
  pageNumberLabel?: string;
  hasFootnoteRule?: boolean;
  textQuality?: PdfPageTextQuality;
}

export interface SegmenterPageOutput {
  pageNumber: number;
  text: string;
  blocks: StructuredDocumentBlock[];
  footnotes?: PageFootnoteItem[];
  pageNumberLabel?: string;
  hasFootnoteRule?: boolean;
  textQuality?: PdfPageTextQuality;
}

export interface PdfSegmentationResult {
  paragraphs: StructuredParagraph[];
  pages: SegmenterPageOutput[];
}

const PRESERVE_HYPHEN_PREFIXES = new Set([
  'self',
  'pre',
  'post',
  'cross',
  'year',
  'long',
  'short',
  'non',
  'ex',
  'co',
  're',
  'well',
  'high',
  'low',
  'mid',
  'sub',
  'anti',
  'vc',
  'semi',
  'multi',
  'inter',
  'intra',
  'micro',
  'macro',
  'quasi',
  'neo',
  'pseudo',
  'counter',
  'eligible',
  'ineligible',
  'already',
  'triple',
  'double',
  'half',
]);

function isCjkChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff00 && code <= 0xffef)
  );
}

/**
 * 合并行尾或跨页断行片段，区分普通英文断词去连字符（pair- + ings -> pairings）与复合前缀保留（self- + employed -> self-employed）。
 */
export function dehyphenateJoin(prevText: string, nextText: string): string {
  const prev = prevText.trimEnd();
  const next = nextText.trimStart();
  if (!prev) return next;
  if (!next) return prev;

  const hyphenMatch = prev.match(/([A-Za-z]{2,})-\s*$/);
  if (hyphenMatch) {
    const root = hyphenMatch[1];
    const rootLower = root.toLowerCase();
    const isAllUpperAcronym = root.length >= 2 && root === root.toUpperCase();
    const nextStartsLower = /^[a-z]/.test(next);

    if (PRESERVE_HYPHEN_PREFIXES.has(rootLower) || isAllUpperAcronym || !nextStartsLower) {
      return `${prev}${next}`;
    }

    return `${prev.slice(0, -1)}${next}`;
  }

  // En-dash range without space (e.g. "2004–" + "2008")
  if (/[0-9A-Za-z]–$/.test(prev) && /^[0-9A-Za-z]/.test(next)) {
    return `${prev}${next}`;
  }

  const lastChar = prev.charAt(prev.length - 1);
  const firstChar = next.charAt(0);
  if (isCjkChar(lastChar) && isCjkChar(firstChar)) {
    return `${prev}${next}`;
  }

  return `${prev} ${next}`;
}

function computePercentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeBodyStats(pages: readonly SegmenterPageInput[]): {
  bodyFontHeight: number;
  bodyLeftMarginX: number;
  medianLineStep: number;
  maxLineWidth: number;
} {
  const allLines: PdfVisualLine[] = [];
  const lineSteps: number[] = [];

  for (const page of pages) {
    const lines = page.bodyLines;
    for (let i = 0; i < lines.length; i += 1) {
      allLines.push(lines[i]);
      if (i > 0) {
        const step = lines[i - 1].y - lines[i].y;
        const h = lines[i].height > 0 ? lines[i].height : 12;
        if (step > 0.5 && step <= h * 3.5) {
          lineSteps.push(step);
        }
      }
    }
  }

  if (allLines.length === 0) {
    return {
      bodyFontHeight: 12,
      bodyLeftMarginX: 60,
      medianLineStep: 18,
      maxLineWidth: 480,
    };
  }

  const heightWeights = new Map<number, number>();
  for (const line of allLines) {
    if (line.height <= 0) continue;
    const rounded = Math.round(line.height * 10) / 10;
    heightWeights.set(rounded, (heightWeights.get(rounded) ?? 0) + line.text.length);
  }
  let bodyFontHeight = 12;
  let bestHeightWeight = -1;
  for (const [h, w] of heightWeights.entries()) {
    if (w > bestHeightWeight) {
      bestHeightWeight = w;
      bodyFontHeight = h;
    }
  }

  const maxLineWidth = Math.max(
    computePercentile(
      allLines.map((l) => l.width).filter((w) => w > 0),
      0.9
    ),
    1
  );

  const marginCounts = new Map<number, number>();
  const wideLines = allLines.filter((l) => l.width >= maxLineWidth * 0.35);
  const marginCandidates = wideLines.length > 0 ? wideLines : allLines;
  for (const line of marginCandidates) {
    const roundedX = Math.round(line.x * 2) / 2;
    marginCounts.set(roundedX, (marginCounts.get(roundedX) ?? 0) + 1);
  }
  let bodyLeftMarginX = marginCandidates[0].x;
  let bestMarginCount = -1;
  for (const [x, count] of marginCounts.entries()) {
    if (count > bestMarginCount) {
      bestMarginCount = count;
      bodyLeftMarginX = x;
    }
  }

  const medianLineStep =
    lineSteps.length > 0 ? computeMedian(lineSteps) : bodyFontHeight * 1.5;

  return {
    bodyFontHeight,
    bodyLeftMarginX,
    medianLineStep,
    maxLineWidth,
  };
}

function classifyLineBlockType(
  line: PdfVisualLine,
  bodyFontHeight: number,
  maxLineWidth: number
): StructuredBlockType {
  const trimmed = line.text.trim();
  if (/^(?:table|figure|fig\.)\s+\d+\b[:.\s]?/i.test(trimmed)) {
    return 'caption';
  }

  if (line.height >= bodyFontHeight * 1.15 && trimmed.length <= 160) {
    return 'heading';
  }

  if (
    line.isBold &&
    trimmed.length <= 120 &&
    line.width < maxLineWidth * 0.85 &&
    !/[.,;!?]$/.test(trimmed)
  ) {
    return 'heading';
  }

  if (
    /^(?:abstract|introduction|conclusion|conclusions|references|bibliography|appendix(?:\s+[a-z0-9]+)?)$/i.test(
      trimmed
    )
  ) {
    return 'heading';
  }

  if (
    /^(?:\d{1,2}(?:\.\d+)*|[IVX]{1,5})\s+[A-Z][A-Za-z0-9\s,:\-–—()]{1,90}$/.test(trimmed) &&
    line.width < maxLineWidth * 0.85 &&
    !/[.;]$/.test(trimmed)
  ) {
    return 'heading';
  }

  return 'body';
}

function isSentenceEndingLine(line: PdfVisualLine): boolean {
  const trimmed = line.text.trim();
  return /[.!?。！？]["”'\d]*$/.test(trimmed);
}

/**
 * 将清洗后的分页正文行重构为全局自然段（含跨页连续段与跨页连字符合并），并生成每页带 paragraphIndex 的结构化块。
 */
export function segmentPdfPagesToParagraphs(
  pages: readonly SegmenterPageInput[]
): PdfSegmentationResult {
  const stats = computeBodyStats(pages);
  const paragraphs: StructuredParagraph[] = [];

  interface PageBlockAccumulator {
    pageNumber: number;
    paragraphIndex: number;
    blockType: StructuredBlockType;
    text: string;
  }

  const pageBlockMap = new Map<number, PageBlockAccumulator[]>();
  for (const page of pages) {
    pageBlockMap.set(page.pageNumber, []);
  }

  let currentParagraph: StructuredParagraph | null = null;
  let currentPageBlock: PageBlockAccumulator | null = null;
  let prevLine: PdfVisualLine | null = null;
  let prevPageNumber = -1;
  let prevBlockType: StructuredBlockType = 'body';

  const computeColumnMarginForIndex = (
    bodyLines: readonly PdfVisualLine[],
    startIdx: number
  ): number => {
    const startLine = bodyLines[startIdx]!;
    const counts = new Map<number, number>();
    let bestX = startLine.x;
    let bestCount = -1;
    let lastY = startLine.y;

    for (let k = startIdx; k < bodyLines.length; k += 1) {
      const candidate = bodyLines[k]!;
      // Stop when jumping upward to a new column
      if (k > startIdx && candidate.y > lastY + Math.max(stats.medianLineStep * 1.5, stats.bodyFontHeight * 2)) {
        break;
      }
      lastY = candidate.y;
      if (candidate.width < stats.maxLineWidth * 0.25) continue;
      const roundedX = Math.round(candidate.x * 2) / 2;
      const nextCount = (counts.get(roundedX) ?? 0) + 1;
      counts.set(roundedX, nextCount);
      if (nextCount > bestCount) {
        bestCount = nextCount;
        bestX = roundedX;
      }
    }
    return bestCount > 0 ? bestX : stats.bodyLeftMarginX;
  };

  for (const page of pages) {
    const blocksForPage = pageBlockMap.get(page.pageNumber) ?? [];
    if (!pageBlockMap.has(page.pageNumber)) {
      pageBlockMap.set(page.pageNumber, blocksForPage);
    }

    // Never glue paragraphs across blank pages or short section-divider / transition slides.
    const pageNonEmptyLines = page.bodyLines.filter((l) => l.text.trim().length > 0);
    const pageNonWsChars = pageNonEmptyLines.reduce(
      (sum, l) => sum + l.text.replace(/\s+/g, '').length,
      0
    );
    const isTransitionOrBlankPage =
      pageNonEmptyLines.length === 0 ||
      page.textQuality === 'sparse_transition' ||
      (pageNonEmptyLines.length <= 2 && pageNonWsChars < 24);

    if (isTransitionOrBlankPage) {
      currentParagraph = null;
      currentPageBlock = null;
      prevLine = null;
    }

    let columnLeftMarginX =
      page.bodyLines.length > 0
        ? computeColumnMarginForIndex(page.bodyLines, 0)
        : stats.bodyLeftMarginX;

    for (let lineIdx = 0; lineIdx < page.bodyLines.length; lineIdx += 1) {
      const line = page.bodyLines[lineIdx]!;
      const trimmed = line.text.trim();
      if (!trimmed) continue;

      if (
        prevLine &&
        prevPageNumber === page.pageNumber &&
        line.y > prevLine.y + Math.max(stats.medianLineStep * 1.5, stats.bodyFontHeight * 2)
      ) {
        columnLeftMarginX = computeColumnMarginForIndex(page.bodyLines, lineIdx);
      }

      const blockType = classifyLineBlockType(
        line,
        stats.bodyFontHeight,
        stats.maxLineWidth
      );

      let startNewParagraph = false;
      if (!currentParagraph || !prevLine) {
        startNewParagraph = true;
      } else if (blockType !== prevBlockType) {
        startNewParagraph = true;
      } else if (blockType === 'heading' || blockType === 'caption') {
        const verticalDelta = prevLine.y - line.y;
        const samePageCloseHeading =
          prevPageNumber === page.pageNumber &&
          verticalDelta >= 0 &&
          Math.abs(line.height - prevLine.height) <= 0.6 &&
          verticalDelta <= Math.max(stats.medianLineStep * 1.2, prevLine.height * 1.6);
        startNewParagraph = !samePageCloseHeading;
      } else {
        const prevEndsHyphen = /([A-Za-z]{2,})-\s*$/.test(prevLine.text.trimEnd());
        const hasFirstLineIndent =
          line.x - columnLeftMarginX >= stats.bodyFontHeight * 0.9 && !prevEndsHyphen;
        const hasVerticalGap =
          prevPageNumber === page.pageNumber &&
          stats.medianLineStep > 0 &&
          prevLine.y - line.y >= stats.medianLineStep * 1.35;
        const isShortSentenceEnd =
          isSentenceEndingLine(prevLine) &&
          stats.maxLineWidth > 0 &&
          prevLine.width < stats.maxLineWidth * 0.82 &&
          !prevEndsHyphen;

        startNewParagraph = hasFirstLineIndent || hasVerticalGap || isShortSentenceEnd;
      }

      if (startNewParagraph) {
        const nextIndex = paragraphs.length + 1;
        currentParagraph = {
          index: nextIndex,
          pageStart: page.pageNumber,
          pageEnd: page.pageNumber,
          blockType,
          text: trimmed,
        };
        paragraphs.push(currentParagraph);

        currentPageBlock = {
          pageNumber: page.pageNumber,
          paragraphIndex: nextIndex,
          blockType,
          text: trimmed,
        };
        blocksForPage.push(currentPageBlock);
      } else if (currentParagraph) {
        currentParagraph.text = dehyphenateJoin(currentParagraph.text, trimmed);
        currentParagraph.pageEnd = page.pageNumber;

        if (!currentPageBlock || currentPageBlock.pageNumber !== page.pageNumber) {
          currentPageBlock = {
            pageNumber: page.pageNumber,
            paragraphIndex: currentParagraph.index,
            blockType,
            text: trimmed,
          };
          blocksForPage.push(currentPageBlock);
        } else {
          currentPageBlock.text = dehyphenateJoin(currentPageBlock.text, trimmed);
        }
      }

      prevLine = line;
      prevPageNumber = page.pageNumber;
      prevBlockType = blockType;
    }

    if (isTransitionOrBlankPage) {
      currentParagraph = null;
      currentPageBlock = null;
      prevLine = null;
    }
  }

  const outputPages: SegmenterPageOutput[] = pages.map((page) => {
    const accBlocks = pageBlockMap.get(page.pageNumber) ?? [];
    const blocks: StructuredDocumentBlock[] = accBlocks.map((b, idx) => ({
      id: `p${page.pageNumber}_b${idx + 1}`,
      pageNumber: page.pageNumber,
      blockType: b.blockType,
      paragraphIndex: b.paragraphIndex,
      text: b.text,
    }));

    return {
      pageNumber: page.pageNumber,
      text: blocks.map((b) => b.text).join('\n\n'),
      blocks,
      footnotes: page.footnotes && page.footnotes.length > 0 ? [...page.footnotes] : undefined,
      pageNumberLabel: page.pageNumberLabel,
      hasFootnoteRule: page.hasFootnoteRule,
    };
  });

  return {
    paragraphs,
    pages: outputPages,
  };
}

/**
 * 将纯文本 / Markdown 按空行与标题模式分段为 StructuredParagraph[]。
 */
export function segmentPlainTextToParagraphs(text: string): StructuredParagraph[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const chunks = normalized
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);

  return chunks.map((chunk, idx) => {
    let blockType: StructuredBlockType = 'body';
    if (/^#{1,6}\s+/.test(chunk)) {
      blockType = 'heading';
    } else if (/^(?:table|figure|fig\.)\s+\d+\b/i.test(chunk)) {
      blockType = 'caption';
    } else if (
      chunk.length <= 100 &&
      !chunk.includes('\n') &&
      /^(?:abstract|introduction|conclusion|conclusions|references|bibliography|appendix(?:\s+[a-z0-9]+)?|\d{1,2}(?:\.\d+)*\s+[A-Z].*)$/i.test(
        chunk
      ) &&
      !/[.;!?]$/.test(chunk)
    ) {
      blockType = 'heading';
    }

    return {
      index: idx + 1,
      pageStart: 1,
      pageEnd: 1,
      blockType,
      text: chunk,
    };
  });
}
