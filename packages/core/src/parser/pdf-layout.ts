import type { PageFootnoteItem, PdfPageTextQuality } from '../types/paper.js';

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL?: boolean;
  fontName?: string;
  isItalic?: boolean;
  isBold?: boolean;
}

export interface PdfHorizontalRule {
  x1: number;
  x2: number;
  y: number;
}

export interface PdfVisualLine {
  text: string;
  x: number;
  endX: number;
  y: number;
  width: number;
  height: number;
  isItalic?: boolean;
  isBold?: boolean;
  items: PdfTextItem[];
}

export interface StructuredPdfPageResult {
  pageNumber: number;
  text: string;
  bodyLines: PdfVisualLine[];
  footnotes: PageFootnoteItem[];
  pageNumberLabel?: string;
  hasFootnoteRule: boolean;
  isTwoColumn: boolean;
}

export interface ExtractStructuredPdfPageOptions {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  items: readonly PdfTextItem[];
  horizontalRules?: readonly PdfHorizontalRule[];
}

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

const SUPERSCRIPT_TEXT_RE = /^(?:[0-9]{1,3}[,*†‡]?|[*†‡])$/;

function isSuperscriptCandidate(sub: PdfTextItem, host: PdfTextItem): boolean {
  const subText = sub.str.trim();
  if (!subText || !SUPERSCRIPT_TEXT_RE.test(subText)) return false;
  const hostHeight = host.height > 0 ? host.height : 10;
  const subHeight = sub.height > 0 ? sub.height : hostHeight;
  if (subHeight > hostHeight * 0.82) return false;

  const dy = sub.y - host.y;
  const maxBaselineRise = Math.max(hostHeight * 0.75, 6);
  if (dy <= 0 || dy > maxBaselineRise) return false;

  const subEndX = sub.x + Math.max(0, sub.width);
  const hostEndX = host.x + Math.max(0, host.width);
  const maxXGap = Math.max(hostHeight, 10) * 0.8;

  const trailingMatch =
    sub.x >= host.x - 2 &&
    sub.x - hostEndX <= maxXGap &&
    sub.x - hostEndX >= -Math.max(4, hostHeight * 0.35);
  const leadingMatch =
    subEndX <= host.x + 2 &&
    host.x - subEndX <= maxXGap &&
    host.x - subEndX >= -Math.max(4, hostHeight * 0.35);

  return trailingMatch || leadingMatch;
}

function maxOf(values: readonly number[], fallback: number): number {
  let best = fallback;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]!;
    if (v > best) best = v;
  }
  return best;
}

function minOf(values: readonly number[], fallback: number): number {
  let best = fallback;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]!;
    if (v < best) best = v;
  }
  return best;
}

function attachSuperscriptsAndGroupLines(items: readonly PdfTextItem[]): PdfTextItem[][] {
  if (items.length === 0) return [];

  const attachedHostOf = new Map<number, number>();
  const hostIndices: number[] = [];

  // Bucket non-empty items by Y coordinate to turn superscript matching from O(N^2) into near-O(N)
  const BUCKET_SIZE = 16;
  const yBuckets = new Map<number, number[]>();
  for (let j = 0; j < items.length; j += 1) {
    const host = items[j];
    if (!host.str.trim()) continue;
    const b = Math.floor(host.y / BUCKET_SIZE);
    let list = yBuckets.get(b);
    if (!list) {
      list = [];
      yBuckets.set(b, list);
    }
    list.push(j);
  }

  for (let i = 0; i < items.length; i += 1) {
    const sub = items[i];
    if (!SUPERSCRIPT_TEXT_RE.test(sub.str.trim())) continue;

    let bestHostIdx = -1;
    let bestScore = Infinity;
    const subBucket = Math.floor(sub.y / BUCKET_SIZE);

    for (let b = subBucket - 2; b <= subBucket + 1; b += 1) {
      const candidates = yBuckets.get(b);
      if (!candidates) continue;
      for (let k = 0; k < candidates.length; k += 1) {
        const j = candidates[k]!;
        if (i === j) continue;
        const host = items[j];
        if (!isSuperscriptCandidate(sub, host)) continue;

        const hostEndX = host.x + Math.max(0, host.width);
        const subEndX = sub.x + Math.max(0, sub.width);
        const xDist = Math.min(Math.abs(sub.x - hostEndX), Math.abs(host.x - subEndX));
        const yDist = Math.abs(sub.y - host.y);
        const score = xDist + yDist * 2;
        if (score < bestScore) {
          bestScore = score;
          bestHostIdx = j;
        }
      }
    }

    if (bestHostIdx !== -1) {
      attachedHostOf.set(i, bestHostIdx);
    }
  }

  for (let i = 0; i < items.length; i += 1) {
    if (!attachedHostOf.has(i)) {
      hostIndices.push(i);
    }
  }

  // Fallback: if every item somehow looked like a superscript, treat all as regular items
  if (hostIndices.length === 0) {
    attachedHostOf.clear();
    for (let i = 0; i < items.length; i += 1) {
      hostIndices.push(i);
    }
  }

  hostIndices.sort((a, b) => {
    const ia = items[a];
    const ib = items[b];
    if (Math.abs(ib.y - ia.y) > 0.001) return ib.y - ia.y;
    return ia.x - ib.x;
  });

  const lineIndexGroups: number[][] = [];
  const itemToLineIdx = new Map<number, number>();

  for (const idx of hostIndices) {
    const item = items[idx];
    const lastLine = lineIndexGroups[lineIndexGroups.length - 1];
    if (lastLine) {
      const anchor = items[lastLine[0]];
      const tol = Math.max(3, Math.max(anchor.height || 10, item.height || 10) * 0.45);
      if (Math.abs(anchor.y - item.y) <= tol) {
        itemToLineIdx.set(idx, lineIndexGroups.length - 1);
        lastLine.push(idx);
        continue;
      }
    }
    itemToLineIdx.set(idx, lineIndexGroups.length);
    lineIndexGroups.push([idx]);
  }

  for (const [subIdx, rawHostIdx] of attachedHostOf.entries()) {
    // Follow chains just in case, though superscripts shouldn't chain onto smaller superscripts
    let hostIdx = rawHostIdx;
    const seen = new Set<number>([subIdx]);
    while (attachedHostOf.has(hostIdx) && !seen.has(hostIdx)) {
      seen.add(hostIdx);
      hostIdx = attachedHostOf.get(hostIdx)!;
    }
    const lineIdx = itemToLineIdx.get(hostIdx);
    if (lineIdx !== undefined) {
      lineIndexGroups[lineIdx].push(subIdx);
    } else {
      lineIndexGroups.push([subIdx]);
    }
  }

  return lineIndexGroups.map((group) => {
    const lineItems = group.map((idx) => items[idx]);
    lineItems.sort((a, b) => a.x - b.x);
    return lineItems;
  });
}

function joinLineItems(items: readonly PdfTextItem[]): string {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let line = '';
  let prevEnd = -Infinity;
  let prevLastChar = '';

  for (const item of sorted) {
    const chunk = item.str;
    if (!chunk) continue;

    if (line.length > 0) {
      const gap = item.x - prevEnd;
      const firstChar = chunk.trimStart().charAt(0);
      const bothCjk = isCjkChar(prevLastChar) && isCjkChar(firstChar);
      const charWidth = item.height > 0 ? item.height * 0.5 : 5;
      if (!bothCjk && gap > charWidth * 0.35 && !line.endsWith(' ') && !chunk.startsWith(' ')) {
        line += ' ';
      }
    }

    line += chunk;
    prevEnd = item.x + Math.max(0, item.width);
    const trimmed = chunk.trimEnd();
    if (trimmed.length > 0) {
      prevLastChar = trimmed.charAt(trimmed.length - 1);
    }
  }

  return line.trim();
}

function buildVisualLines(items: readonly PdfTextItem[]): PdfVisualLine[] {
  const nonEmpty = items.filter((i) => i.str.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  const grouped = attachSuperscriptsAndGroupLines(nonEmpty);
  const result: PdfVisualLine[] = [];

  for (const lineItems of grouped) {
    const text = joinLineItems(lineItems);
    if (!text) continue;

    const minX = Math.min(...lineItems.map((i) => i.x));
    const maxEndX = Math.max(...lineItems.map((i) => i.x + Math.max(0, i.width)));
    const heights = lineItems.filter((i) => i.height > 0).map((i) => i.height);
    const maxHeight = heights.length > 0 ? Math.max(...heights) : 10;
    // Prefer host (non-superscript) height & y when available
    const hostItems = lineItems.filter((i) => i.height >= maxHeight * 0.85);
    const anchorItems = hostItems.length > 0 ? hostItems : lineItems;
    const medianY =
      anchorItems.reduce((acc, i) => acc + i.y, 0) / Math.max(1, anchorItems.length);
    const lineHeight =
      anchorItems.reduce((acc, i) => acc + (i.height > 0 ? i.height : 10), 0) /
      Math.max(1, anchorItems.length);

    const nonSupChars = anchorItems.reduce((acc, i) => acc + i.str.trim().length, 0);
    const boldChars = anchorItems
      .filter((i) => i.isBold)
      .reduce((acc, i) => acc + i.str.trim().length, 0);
    const italicChars = anchorItems
      .filter((i) => i.isItalic)
      .reduce((acc, i) => acc + i.str.trim().length, 0);

    result.push({
      text,
      x: minX,
      endX: maxEndX,
      y: medianY,
      width: Math.max(0, maxEndX - minX),
      height: lineHeight,
      isBold: nonSupChars > 0 ? boldChars / nonSupChars >= 0.6 : undefined,
      isItalic: nonSupChars > 0 ? italicChars / nonSupChars >= 0.6 : undefined,
      items: lineItems,
    });
  }

  result.sort((a, b) => b.y - a.y);
  return result;
}

function groupAndFormatLines(items: readonly PdfTextItem[]): string[] {
  return buildVisualLines(items).map((l) => l.text);
}

interface HorizontalSegment {
  items: PdfTextItem[];
  x: number;
  endX: number;
  y: number;
}

function splitVisualLineIntoHorizontalSegments(
  lineItems: readonly PdfTextItem[],
  gapThreshold: number
): HorizontalSegment[] {
  const sorted = [...lineItems].sort((a, b) => a.x - b.x);
  const segments: HorizontalSegment[] = [];

  for (const item of sorted) {
    const endX = item.x + Math.max(0, item.width);
    const last = segments[segments.length - 1];
    if (last && item.x - last.endX <= gapThreshold) {
      last.items.push(item);
      last.x = Math.min(last.x, item.x);
      last.endX = Math.max(last.endX, endX);
      last.y = Math.max(last.y, item.y);
    } else {
      segments.push({
        items: [item],
        x: item.x,
        endX,
        y: item.y,
      });
    }
  }

  return segments;
}

function detectTwoColumnSplit(
  items: readonly PdfTextItem[],
  pageWidth: number,
  pageHeight?: number
): {
  isTwoColumn: boolean;
  headers: PdfTextItem[];
  leftCol: PdfTextItem[];
  rightCol: PdfTextItem[];
  footers: PdfTextItem[];
} {
  const effectiveWidth =
    pageWidth > 0
      ? pageWidth
      : maxOf(
          items.map((i) => i.x + Math.max(0, i.width)),
          600
        );
  const isLandscapeSlide =
    typeof pageHeight === 'number' && pageHeight > 0 && effectiveWidth > pageHeight * 1.1;
  const midX = effectiveWidth / 2;
  const gutterTol = effectiveWidth * 0.02;
  const segmentGapThreshold = Math.max(20, effectiveWidth * 0.035);

  const visualLineGroups = attachSuperscriptsAndGroupLines(items);
  const allSegments: HorizontalSegment[] = [];
  for (const lineGroup of visualLineGroups) {
    allSegments.push(...splitVisualLineIntoHorizontalSegments(lineGroup, segmentGapThreshold));
  }

  const strictlyLeftSegs: HorizontalSegment[] = [];
  const strictlyRightSegs: HorizontalSegment[] = [];
  const spanningSegs: HorizontalSegment[] = [];

  for (const seg of allSegments) {
    if (seg.endX <= midX + gutterTol) {
      strictlyLeftSegs.push(seg);
    } else if (seg.x >= midX - gutterTol) {
      strictlyRightSegs.push(seg);
    } else {
      spanningSegs.push(seg);
    }
  }

  if (strictlyLeftSegs.length < 2 || strictlyRightSegs.length < 2) {
    return {
      isTwoColumn: false,
      headers: [],
      leftCol: [],
      rightCol: [],
      footers: [],
    };
  }

  const leftYs = strictlyLeftSegs.map((s) => s.y);
  const rightYs = strictlyRightSegs.map((s) => s.y);
  const leftMinY = minOf(leftYs, Infinity);
  const leftMaxY = maxOf(leftYs, -Infinity);
  const rightMinY = minOf(rightYs, Infinity);
  const rightMaxY = maxOf(rightYs, -Infinity);

  const overlapMin = Math.max(leftMinY, rightMinY);
  const overlapMax = Math.min(leftMaxY, rightMaxY);

  const leftInOverlap = strictlyLeftSegs.filter(
    (s) => s.y >= overlapMin - 2 && s.y <= overlapMax + 2
  ).length;
  const rightInOverlap = strictlyRightSegs.filter(
    (s) => s.y >= overlapMin - 2 && s.y <= overlapMax + 2
  ).length;

  const minOverlapLines = isLandscapeSlide ? 6 : 2;
  const hasOverlap =
    overlapMax > overlapMin &&
    leftInOverlap >= minOverlapLines &&
    rightInOverlap >= minOverlapLines;
  if (!hasOverlap) {
    return {
      isTwoColumn: false,
      headers: [],
      leftCol: [],
      rightCol: [],
      footers: [],
    };
  }

  // Landscape presentation slides (e.g., 16:9 / 4:3 economics lecture decks with tables/charts)
  // often have text on the left and a diagram/matrix on the right; avoid chopping them in half
  // unless both sides form dense, balanced prose columns.
  if (isLandscapeSlide) {
    const leftChars = strictlyLeftSegs.reduce(
      (sum, seg) => sum + seg.items.reduce((a, it) => a + it.str.trim().length, 0),
      0
    );
    const rightChars = strictlyRightSegs.reduce(
      (sum, seg) => sum + seg.items.reduce((a, it) => a + it.str.trim().length, 0),
      0
    );
    const minSideChars = Math.min(leftChars, rightChars);
    const maxSideChars = Math.max(leftChars, rightChars, 1);
    if (minSideChars < 180 || minSideChars / maxSideChars < 0.35) {
      return {
        isTwoColumn: false,
        headers: [],
        leftCol: [],
        rightCol: [],
        footers: [],
      };
    }
  }

  const colTopY = Math.max(leftMaxY, rightMaxY);
  const colBottomY = Math.min(leftMinY, rightMinY);

  // Measure spanning lines inside the column vertical range AND check that top/bottom spanning lines
  // aren't actually the majority of body paragraphs on a single-column page.
  const spanningInsideCols = spanningSegs.filter(
    (s) => s.y >= colBottomY - 2 && s.y <= colTopY + 2
  ).length;
  const leftRightBands = new Set<number>();
  for (const s of [...strictlyLeftSegs, ...strictlyRightSegs]) {
    leftRightBands.add(Math.round(s.y));
  }
  const totalBodyBands = leftRightBands.size + spanningInsideCols;
  const spanningLineRatio = totalBodyBands > 0 ? spanningInsideCols / totalBodyBands : 0;

  const spanningAbove = spanningSegs.filter((s) => s.y > colTopY + 2).length;
  const spanningBelow = spanningSegs.filter((s) => s.y < colBottomY - 2).length;
  const totalVisualBands = totalBodyBands + spanningAbove + spanningBelow;
  const overallSpanningRatio =
    totalVisualBands > 0 ? spanningSegs.length / totalVisualBands : 0;
  const tooManyOuterSpanningLines =
    (spanningAbove > 2 || spanningBelow > 2) && overallSpanningRatio > 0.25;

  if (spanningLineRatio > 0.25 || tooManyOuterSpanningLines) {
    return {
      isTwoColumn: false,
      headers: [],
      leftCol: [],
      rightCol: [],
      footers: [],
    };
  }

  const headers: PdfTextItem[] = [];
  const footers: PdfTextItem[] = [];
  const leftCol: PdfTextItem[] = strictlyLeftSegs.flatMap((s) => s.items);
  const rightCol: PdfTextItem[] = strictlyRightSegs.flatMap((s) => s.items);

  for (const seg of spanningSegs) {
    if (seg.y > colTopY + 2) {
      headers.push(...seg.items);
    } else if (seg.y < colBottomY - 2) {
      footers.push(...seg.items);
    } else if (seg.x < midX) {
      leftCol.push(...seg.items);
    } else {
      rightCol.push(...seg.items);
    }
  }

  return {
    isTwoColumn: true,
    headers,
    leftCol,
    rightCol,
    footers,
  };
}

/**
 * 按 X/Y 坐标对 PDF 页内文本块重排（支持双栏左栏先于右栏输出，保留页眉/跨栏标题与页脚顺序）。
 */
export function reorderPdfPageTextItems(
  items: readonly PdfTextItem[],
  pageWidth: number
): string {
  const nonEmpty = items.filter((i) => i.str.trim().length > 0);
  if (nonEmpty.length === 0) return '';

  const split = detectTwoColumnSplit(nonEmpty, pageWidth);
  if (!split.isTwoColumn) {
    return groupAndFormatLines(nonEmpty).join('\n');
  }

  const sections: string[] = [];
  const headerLines = groupAndFormatLines(split.headers);
  const leftLines = groupAndFormatLines(split.leftCol);
  const rightLines = groupAndFormatLines(split.rightCol);
  const footerLines = groupAndFormatLines(split.footers);

  if (headerLines.length > 0) sections.push(headerLines.join('\n'));
  if (leftLines.length > 0) sections.push(leftLines.join('\n'));
  if (rightLines.length > 0) sections.push(rightLines.join('\n'));
  if (footerLines.length > 0) sections.push(footerLines.join('\n'));

  return sections.join('\n');
}

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeModeBodyFontHeight(items: readonly PdfTextItem[]): number {
  const counts = new Map<number, number>();
  for (const item of items) {
    const trimmed = item.str.trim();
    if (!trimmed || item.height <= 0) continue;
    const rounded = Math.round(item.height * 10) / 10;
    const weight = Math.max(1, trimmed.length);
    counts.set(rounded, (counts.get(rounded) ?? 0) + weight);
  }
  let bestHeight = 12;
  let bestWeight = -1;
  for (const [h, w] of counts.entries()) {
    if (w > bestWeight) {
      bestWeight = w;
      bestHeight = h;
    }
  }
  return bestHeight;
}

const PAGE_NUMBER_RE = /^(?:page\s*)?(?:[a-z]{1,3}\d{1,4}|\d{1,4}|[ivxlcdm]{1,6})$/i;

function isPageNumberLine(
  line: PdfVisualLine,
  allLines: readonly PdfVisualLine[],
  pageWidth: number,
  pageHeight: number
): boolean {
  const text = line.text.trim();
  if (!text || text.length > 12) return false;
  if (!PAGE_NUMBER_RE.test(text)) return false;

  const inBottomZone = line.y <= pageHeight * 0.08;
  const inTopZone = line.y >= pageHeight * 0.93;
  if (!inBottomZone && !inTopZone) return false;

  // Avoid mistaking a stray Roman numeral "I" unless clearly isolated and narrow
  if (/^[ivxlcdm]+$/i.test(text) && !/^\d+$/.test(text) && line.width > pageWidth * 0.1) {
    return false;
  }

  const tol = Math.max(4, line.height * 0.6);
  const sameBandOthers = allLines.filter(
    (other) => other !== line && Math.abs(other.y - line.y) <= tol
  );
  if (sameBandOthers.length > 0) return false;

  const center = (line.x + line.endX) / 2;
  const isCentered = Math.abs(center - pageWidth / 2) <= pageWidth * 0.2;
  const isCorner = line.x <= pageWidth * 0.18 || line.endX >= pageWidth * 0.82;
  return isCentered || isCorner;
}

function joinFootnoteFragments(prev: string, next: string): string {
  const trimmedPrev = prev.trimEnd();
  const trimmedNext = next.trimStart();
  if (!trimmedPrev) return trimmedNext;
  if (!trimmedNext) return trimmedPrev;
  if (/([A-Za-z]{2,})-$/.test(trimmedPrev) && /^[a-z]/.test(trimmedNext)) {
    return `${trimmedPrev.slice(0, -1)}${trimmedNext}`;
  }
  return `${trimmedPrev} ${trimmedNext}`;
}

function parseFootnoteStart(
  line: PdfVisualLine
): { indexLabel: string; text: string } | null {
  const sortedItems = [...line.items]
    .filter((i) => i.str.trim().length > 0)
    .sort((a, b) => a.x - b.x);
  if (sortedItems.length === 0) return null;

  const first = sortedItems[0];
  const firstTrimmed = first.str.trim();
  const hostHeights = sortedItems
    .slice(1)
    .filter((i) => i.height > 0)
    .map((i) => i.height);
  const lineBodyHeight =
    hostHeights.length > 0 ? Math.max(...hostHeights) : line.height;

  // Case A: leading superscript item (e.g. "1" at h=7.3 before "VC funds..." at h=10)
  if (
    sortedItems.length >= 2 &&
    /^(\d{1,3}|[*†‡])$/.test(firstTrimmed) &&
    first.height > 0 &&
    first.height <= lineBodyHeight * 0.85
  ) {
    const restText = joinLineItems(sortedItems.slice(1));
    if (restText) {
      return { indexLabel: firstTrimmed, text: restText };
    }
  }

  // Case B: single line string beginning with footnote marker + space or uppercase/quote
  const spacedMatch = line.text.match(/^(\d{1,3}|[*†‡])\s+(.+)$/);
  if (spacedMatch) {
    return { indexLabel: spacedMatch[1], text: spacedMatch[2].trim() };
  }

  const tightMatch = line.text.match(/^(\d{1,2})([A-Z“"'(\[].+)$/);
  if (tightMatch) {
    return { indexLabel: tightMatch[1], text: tightMatch[2].trim() };
  }

  return null;
}

function buildFootnotesFromLines(
  footnoteLines: readonly PdfVisualLine[],
  pageNumber: number
): PageFootnoteItem[] {
  const ordered = [...footnoteLines].sort((a, b) => b.y - a.y);
  const items: PageFootnoteItem[] = [];

  for (const line of ordered) {
    const start = parseFootnoteStart(line);
    if (start) {
      items.push({
        indexLabel: start.indexLabel,
        text: start.text,
        pageNumber,
      });
    } else if (items.length > 0) {
      const current = items[items.length - 1];
      current.text = joinFootnoteFragments(current.text, line.text);
    } else {
      items.push({
        indexLabel: '',
        text: line.text.trim(),
        pageNumber,
      });
    }
  }

  return items;
}

function computeUpperProseRefHeight(
  linesAbove: readonly PdfVisualLine[],
  effectiveWidth: number,
  fallbackHeight: number
): number {
  if (linesAbove.length === 0) return fallbackHeight;
  const modeHeight = computeModeBodyFontHeight(linesAbove.flatMap((l) => l.items));
  const proseCandidates = linesAbove.filter(
    (l) =>
      l.text.trim().length >= 35 &&
      l.width >= effectiveWidth * 0.35 &&
      !/^(?:table|figure|fig\.)\s+\d+\b/i.test(l.text.trim()) &&
      l.height <= modeHeight * 1.45
  );
  if (proseCandidates.length === 0) return Math.max(fallbackHeight, modeHeight);

  const charsByHeight = new Map<number, number>();
  for (const l of proseCandidates) {
    const rounded = Math.round(l.height * 10) / 10;
    charsByHeight.set(rounded, (charsByHeight.get(rounded) ?? 0) + l.text.trim().length);
  }
  const substantialHeights = Array.from(charsByHeight.entries())
    .filter(([, chars]) => chars >= 80)
    .map(([h]) => h);

  if (substantialHeights.length > 0) {
    return Math.max(fallbackHeight, modeHeight, ...substantialHeights);
  }
  return Math.max(fallbackHeight, modeHeight);
}

/**
 * 结构化解析单页 PDF：分离孤立页码、识别脚注分割线/小字号脚注区、处理单双栏与上标归并。
 */
export function extractStructuredPdfPage(
  options: ExtractStructuredPdfPageOptions
): StructuredPdfPageResult {
  const { pageNumber, pageWidth, pageHeight, items, horizontalRules = [] } = options;
  const nonEmpty = items.filter((i) => i.str.trim().length > 0);
  if (nonEmpty.length === 0) {
    return {
      pageNumber,
      text: '',
      bodyLines: [],
      footnotes: [],
      hasFootnoteRule: false,
      isTwoColumn: false,
    };
  }

  const effectiveWidth =
    pageWidth > 0
      ? pageWidth
      : maxOf(
          nonEmpty.map((i) => i.x + Math.max(0, i.width)),
          612
        );
  const effectiveHeight =
    pageHeight > 0
      ? pageHeight
      : maxOf(
          nonEmpty.map((i) => i.y + i.height),
          792
        );

  const bodyFontHeight = computeModeBodyFontHeight(nonEmpty);
  const allVisualLines = buildVisualLines(nonEmpty);

  // 1. Isolate page number line
  let pageNumberLabel: string | undefined;
  const pageNumberItemSet = new Set<PdfTextItem>();
  for (const line of allVisualLines) {
    if (isPageNumberLine(line, allVisualLines, effectiveWidth, effectiveHeight)) {
      pageNumberLabel = line.text.trim();
      for (const item of line.items) {
        pageNumberItemSet.add(item);
      }
      break;
    }
  }

  const remainingItems =
    pageNumberItemSet.size > 0 ? nonEmpty.filter((i) => !pageNumberItemSet.has(i)) : nonEmpty;
  const remainingLines =
    pageNumberItemSet.size > 0 ? buildVisualLines(remainingItems) : allVisualLines;

  // 2. Detect footnote zone (either horizontal rule in lower half OR small-font bottom footnote block)
  let footnoteThresholdY: number | null = null;
  let hasFootnoteRule = false;

  const wideLeftXs = remainingLines
    .filter((l) => l.width >= effectiveWidth * 0.35)
    .map((l) => l.x);
  const leftMargin =
    wideLeftXs.length > 0
      ? Math.min(...wideLeftXs)
      : remainingLines.length > 0
        ? Math.min(...remainingLines.map((l) => l.x))
        : 60;

  const candidateRules = horizontalRules
    .filter(
      (r) =>
        r.y < effectiveHeight * 0.45 &&
        r.y > effectiveHeight * 0.04 &&
        Math.abs(r.x2 - r.x1) >= 40
    )
    .sort((a, b) => a.y - b.y);

  interface ValidatedFootnoteRule {
    y: number;
    isLeftPartial: boolean;
    hasFootnoteIndex: boolean;
  }

  const validCandidates: ValidatedFootnoteRule[] = [];

  for (const rule of candidateRules) {
    const linesBelow = remainingLines.filter((l) => l.y < rule.y + 2);
    if (linesBelow.length === 0) continue;

    const linesAbove = remainingLines.filter((l) => l.y >= rule.y + 2);
    const refHeight = computeUpperProseRefHeight(
      linesAbove,
      effectiveWidth,
      bodyFontHeight
    );

    const hasBodyProseBelow = linesBelow.some(
      (l) => l.height >= refHeight * 0.94 && l.text.trim().split(/\s+/).length > 3
    );
    if (hasBodyProseBelow) continue;

    const hasTabularMarkerBelow = linesBelow.some((l) => /[✓✔]/.test(l.text));
    if (hasTabularMarkerBelow) continue;

    const allSmallHeight = linesBelow.every(
      (l) => l.height <= refHeight * 0.92 || l.text.trim().split(/\s+/).length <= 3
    );
    if (!allSmallHeight) continue;

    const medianBelowHeight = computeMedian(linesBelow.map((l) => l.height));
    if (medianBelowHeight > refHeight * 0.9 && medianBelowHeight > refHeight - 1) {
      continue;
    }

    const sortedBelowTopDown = [...linesBelow].sort((a, b) => b.y - a.y);
    const hasFootnoteIndex = parseFootnoteStart(sortedBelowTopDown[0]) !== null;

    const ruleLeft = Math.min(rule.x1, rule.x2);
    const ruleWidth = Math.abs(rule.x2 - rule.x1);
    const isLeftPartial =
      ruleLeft <= leftMargin + 40 && ruleWidth <= effectiveWidth * 0.65;

    // Reject centered box rules or wide table/figure frame rules unless lines below clearly start with a footnote index
    if (ruleLeft > leftMargin + 60 && !hasFootnoteIndex) continue;
    if (ruleWidth > effectiveWidth * 0.65 && !hasFootnoteIndex) continue;

    validCandidates.push({
      y: rule.y,
      isLeftPartial,
      hasFootnoteIndex,
    });
  }

  if (validCandidates.length > 0) {
    validCandidates.sort((a, b) => {
      if (a.isLeftPartial !== b.isLeftPartial) return a.isLeftPartial ? -1 : 1;
      if (a.hasFootnoteIndex !== b.hasFootnoteIndex) return a.hasFootnoteIndex ? -1 : 1;
      return a.y - b.y;
    });
    footnoteThresholdY = validCandidates[0].y;
    hasFootnoteRule = true;
  }

  let footnoteLines: PdfVisualLine[] = [];
  if (footnoteThresholdY !== null) {
    footnoteLines = remainingLines.filter((l) => l.y < footnoteThresholdY + 2);
  } else {
    // Fallback without explicit operatorList horizontal rule: check bottom-most smaller-font block
    const ascLines = [...remainingLines].sort((a, b) => a.y - b.y);
    if (ascLines.length >= 2 && ascLines[0].y < effectiveHeight * 0.45) {
      const bottomHeight = ascLines[0].height;
      const bottomSmallGroup: PdfVisualLine[] = [];
      for (const line of ascLines) {
        if (line.y >= effectiveHeight * 0.45) break;
        if (Math.abs(line.height - bottomHeight) <= Math.max(0.8, bottomHeight * 0.1)) {
          bottomSmallGroup.push(line);
        } else {
          break;
        }
      }
      const remainingAbove = ascLines.slice(bottomSmallGroup.length);
      if (bottomSmallGroup.length > 0 && remainingAbove.length > 0) {
        const refHeight = computeUpperProseRefHeight(
          remainingAbove,
          effectiveWidth,
          bodyFontHeight
        );
        const medianGroupHeight = computeMedian(bottomSmallGroup.map((l) => l.height));
        const topFootnoteLine = bottomSmallGroup[bottomSmallGroup.length - 1];
        if (
          medianGroupHeight <= refHeight * 0.88 &&
          parseFootnoteStart(topFootnoteLine) !== null
        ) {
          footnoteLines = bottomSmallGroup;
        }
      }
    }
  }

  const footnoteItemSet = new Set<PdfTextItem>();
  for (const fl of footnoteLines) {
    for (const item of fl.items) {
      footnoteItemSet.add(item);
    }
  }

  const footnotes = buildFootnotesFromLines(footnoteLines, pageNumber);
  const bodyItems = remainingItems.filter((i) => !footnoteItemSet.has(i));

  // 3. Layout body items (single-column vs verified two-column)
  if (bodyItems.length === 0) {
    return {
      pageNumber,
      text: '',
      bodyLines: [],
      footnotes,
      pageNumberLabel,
      hasFootnoteRule,
      isTwoColumn: false,
    };
  }

  const split = detectTwoColumnSplit(bodyItems, effectiveWidth, effectiveHeight);
  let bodyLines: PdfVisualLine[];
  if (!split.isTwoColumn) {
    bodyLines = footnoteItemSet.size === 0 ? remainingLines : buildVisualLines(bodyItems);
  } else {
    bodyLines = [
      ...buildVisualLines(split.headers),
      ...buildVisualLines(split.leftCol),
      ...buildVisualLines(split.rightCol),
      ...buildVisualLines(split.footers),
    ];
  }

  return {
    pageNumber,
    text: bodyLines.map((l) => l.text).join('\n'),
    bodyLines,
    footnotes,
    pageNumberLabel,
    hasFootnoteRule,
    isTwoColumn: split.isTwoColumn,
  };
}

export interface PdfPageTextQualityResult {
  quality: PdfPageTextQuality;
  garbleRatio: number;
  nonWhitespaceChars: number;
}

const MID_WORD_BROKEN_LIGATURE_RE = /[A-Za-z][!@#$%*+=\\^`~|][A-Za-z]/g;

/**
 * 轻量本地 PDF 文本质量检测：
 * 1) 识别 ToUnicode CMap 缺失/错乱引发的乱码（如 `Ǻ‚ĴAȃû`、`!eory`、`s"a#gy`、`compe$$on`）；
 * 2) 区分极短章节过渡页（`sparse_transition`）与纯扫描无字页（`scan_image`）；
 * 3) 对正常中英文学术论文与常见数学符号保持零误报。
 */
export function assessPdfPageTextQuality(text: string): PdfPageTextQualityResult {
  const compact = text.replace(/\s+/g, '');
  const total = compact.length;
  if (total === 0) {
    return { quality: 'scan_image', garbleRatio: 0, nonWhitespaceChars: 0 };
  }

  let suspiciousWeight = 0;
  let latinExtCount = 0;
  let latin1LetterCount = 0;

  for (let i = 0; i < compact.length; i += 1) {
    const code = compact.charCodeAt(i);
    if (
      code === 0xfffd ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code >= 0x0000 && code <= 0x001f) ||
      (code >= 0x007f && code <= 0x009f)
    ) {
      suspiciousWeight += 1.2;
    } else if ((code >= 0x0100 && code <= 0x02af) || code === 0x201a) {
      // Latin Extended-A/B & IPA extensions (heavily produced by broken Chinese/Type3 PDF CMaps)
      latinExtCount += 1;
      suspiciousWeight += 1.0;
    } else if (code >= 0x00c0 && code <= 0x00ff && code !== 0x00d7 && code !== 0x00f7) {
      latin1LetterCount += 1;
    } else if (code === 0x00a1 || code === 0x00a4 || code === 0x00a6 || code === 0x00ac || code === 0x00af || code === 0x00b4 || code === 0x00b8) {
      suspiciousWeight += 0.8;
    }
  }

  // Only treat Latin-1 Supplement letters (e.g. `û`, `á`, `é`) as suspicious when paired with
  // Latin Extended-A/B garble characters (to avoid penalizing genuine French/German/Spanish names).
  if (latinExtCount >= 2 && latin1LetterCount > 0) {
    suspiciousWeight += latin1LetterCount * 0.7;
  }

  // Detect corrupted English ligatures jammed inside ASCII words (e.g., `s"a#gy`, `compe$$on`, `Ba*le`)
  const brokenLigatureHits = text.match(MID_WORD_BROKEN_LIGATURE_RE)?.length ?? 0;
  if (brokenLigatureHits > 0) {
    suspiciousWeight += brokenLigatureHits * 2.0;
  }

  // Leading-bang/plus corrupted ligatures like `!eory`, `+e` when Latin Extended garble is also present
  if (latinExtCount >= 1 && /(?:^|\s)[!+*#"][a-z]{1,6}(?:\s|$)/i.test(text)) {
    suspiciousWeight += 2.0;
  }

  const garbleRatio = Math.min(1, Math.round((suspiciousWeight / total) * 1000) / 1000);
  if (total >= 5 && garbleRatio >= 0.14) {
    return { quality: 'garbled', garbleRatio, nonWhitespaceChars: total };
  }
  if (total < 20) {
    return { quality: 'sparse_transition', garbleRatio, nonWhitespaceChars: total };
  }
  return { quality: 'clean', garbleRatio, nonWhitespaceChars: total };
}

export function detectHasTextLayer(
  pages: ReadonlyArray<{ text: string; footnotes?: ReadonlyArray<PageFootnoteItem> }>,
  pageCount: number
): boolean {
  if (pageCount <= 0) return false;
  let totalNonWhitespace = 0;
  for (const page of pages) {
    totalNonWhitespace += page.text.replace(/\s+/g, '').length;
    if (page.footnotes) {
      for (const fn of page.footnotes) {
        totalNonWhitespace += fn.text.replace(/\s+/g, '').length;
      }
    }
    if (totalNonWhitespace > 0) return true;
  }
  return false;
}
