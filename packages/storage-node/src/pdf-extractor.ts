import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assessPdfPageTextQuality,
  detectHasTextLayer,
  extractStructuredPdfPage,
  segmentPdfPagesToParagraphs,
  type ExtractedTextCache,
  type ExtractedTextPage,
  type PdfHorizontalRule,
  type PdfTextItem,
  type SegmenterPageInput,
} from '@anti-economic/core';

export interface PdfTextExtractor {
  extract(bytes: Uint8Array): Promise<ExtractedTextCache>;
}

const require = createRequire(import.meta.url);

function resolvePdfJsAssetUrls(): {
  workerSrc: string;
  cMapUrl: string;
  standardFontDataUrl: string;
} {
  const pkgJsonPath = require.resolve('pdfjs-dist/package.json');
  const pkgDir = path.dirname(pkgJsonPath);
  const workerPath = path.join(pkgDir, 'legacy', 'build', 'pdf.worker.mjs');
  const cMapDir = `${path.join(pkgDir, 'cmaps')}${path.sep}`;
  const stdFontDir = `${path.join(pkgDir, 'standard_fonts')}${path.sep}`;

  return {
    workerSrc: pathToFileURL(workerPath).href,
    cMapUrl: pathToFileURL(cMapDir).href,
    standardFontDataUrl: pathToFileURL(stdFontDir).href,
  };
}

type Matrix6 = [number, number, number, number, number, number];

function multiplyMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): { x: number; y: number } {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function toMatrix6(raw: unknown): Matrix6 | null {
  if (!Array.isArray(raw) || raw.length < 6) return null;
  const nums = raw.slice(0, 6).map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums as Matrix6;
}

export interface PdfOperatorListLike {
  fnArray: ReadonlyArray<number>;
  argsArray: ReadonlyArray<unknown>;
}

export type PdfOpsMapLike = Record<string, number | undefined>;

function maybePushHorizontalLine(
  rules: PdfHorizontalRule[],
  ctm: Matrix6,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): void {
  const p1 = applyMatrix(ctm, x1, y1);
  const p2 = applyMatrix(ctm, x2, y2);
  const dy = Math.abs(p2.y - p1.y);
  const width = Math.abs(p2.x - p1.x);
  if (dy <= 1.5 && width >= 40) {
    rules.push({
      x1: Math.min(p1.x, p2.x),
      x2: Math.max(p1.x, p2.x),
      y: (p1.y + p2.y) / 2,
    });
  }
}

function maybePushHorizontalRect(
  rules: PdfHorizontalRule[],
  ctm: Matrix6,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const p1 = applyMatrix(ctm, x, y);
  const p2 = applyMatrix(ctm, x + w, y + h);
  const width = Math.abs(p2.x - p1.x);
  const height = Math.abs(p2.y - p1.y);
  if (width >= 40 && height <= 2.5) {
    rules.push({
      x1: Math.min(p1.x, p2.x),
      x2: Math.max(p1.x, p2.x),
      y: (p1.y + p2.y) / 2,
    });
  }
}

/**
 * 从 pdfjs-dist OperatorList 中提取水平分割线（兼容 pdfjs v4 constructPath、rectangle 与 CTM 变换）。
 */
export function extractHorizontalRulesFromOperatorList(
  operatorList: PdfOperatorListLike | null | undefined,
  ops: PdfOpsMapLike
): PdfHorizontalRule[] {
  if (!operatorList || !Array.isArray(operatorList.fnArray)) return [];
  const rules: PdfHorizontalRule[] = [];
  const stack: Matrix6[] = [];
  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let curX = 0;
  let curY = 0;

  const { fnArray, argsArray } = operatorList;
  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    const args = Array.isArray(argsArray) ? argsArray[i] : undefined;

    if (ops.save !== undefined && fn === ops.save) {
      stack.push([...ctm] as Matrix6);
    } else if (ops.restore !== undefined && fn === ops.restore) {
      const prev = stack.pop();
      if (prev) ctm = prev;
    } else if (ops.transform !== undefined && fn === ops.transform) {
      const m = toMatrix6(args);
      if (m) ctm = multiplyMatrix(ctm, m);
    } else if (ops.setTransform !== undefined && fn === ops.setTransform) {
      const m = toMatrix6(args);
      if (m) ctm = m;
    } else if (ops.moveTo !== undefined && fn === ops.moveTo) {
      if (Array.isArray(args) && args.length >= 2) {
        curX = Number(args[0]) || 0;
        curY = Number(args[1]) || 0;
      }
    } else if (ops.lineTo !== undefined && fn === ops.lineTo) {
      if (Array.isArray(args) && args.length >= 2) {
        const nx = Number(args[0]) || 0;
        const ny = Number(args[1]) || 0;
        maybePushHorizontalLine(rules, ctm, curX, curY, nx, ny);
        curX = nx;
        curY = ny;
      }
    } else if (ops.rectangle !== undefined && fn === ops.rectangle) {
      if (Array.isArray(args) && args.length >= 4) {
        const rx = Number(args[0]) || 0;
        const ry = Number(args[1]) || 0;
        const rw = Number(args[2]) || 0;
        const rh = Number(args[3]) || 0;
        maybePushHorizontalRect(rules, ctm, rx, ry, rw, rh);
      }
    } else if (ops.constructPath !== undefined && fn === ops.constructPath) {
      if (Array.isArray(args) && Array.isArray(args[0]) && Array.isArray(args[1])) {
        const pathOps = args[0] as number[];
        const coords = args[1] as number[];
        let cIdx = 0;
        let pCurX = 0;
        let pCurY = 0;

        for (const op of pathOps) {
          if (ops.moveTo !== undefined && op === ops.moveTo) {
            pCurX = Number(coords[cIdx++]) || 0;
            pCurY = Number(coords[cIdx++]) || 0;
          } else if (ops.lineTo !== undefined && op === ops.lineTo) {
            const nx = Number(coords[cIdx++]) || 0;
            const ny = Number(coords[cIdx++]) || 0;
            maybePushHorizontalLine(rules, ctm, pCurX, pCurY, nx, ny);
            pCurX = nx;
            pCurY = ny;
          } else if (ops.curveTo !== undefined && op === ops.curveTo) {
            cIdx += 4;
            pCurX = Number(coords[cIdx++]) || 0;
            pCurY = Number(coords[cIdx++]) || 0;
          } else if (
            (ops.curveTo2 !== undefined && op === ops.curveTo2) ||
            (ops.curveTo3 !== undefined && op === ops.curveTo3)
          ) {
            cIdx += 2;
            pCurX = Number(coords[cIdx++]) || 0;
            pCurY = Number(coords[cIdx++]) || 0;
          } else if (ops.closePath !== undefined && op === ops.closePath) {
            // no coords consumed
          } else if (ops.rectangle !== undefined && op === ops.rectangle) {
            const rx = Number(coords[cIdx++]) || 0;
            const ry = Number(coords[cIdx++]) || 0;
            const rw = Number(coords[cIdx++]) || 0;
            const rh = Number(coords[cIdx++]) || 0;
            maybePushHorizontalRect(rules, ctm, rx, ry, rw, rh);
            pCurX = rx;
            pCurY = ry;
          }
        }
      }
    }
  }

  return rules;
}

export class PdfJsTextExtractor implements PdfTextExtractor {
  async extract(bytes: Uint8Array): Promise<ExtractedTextCache> {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const assets = resolvePdfJsAssetUrls();

    if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) {
      pdfjs.GlobalWorkerOptions.workerSrc = assets.workerSrc;
    }

    // Copy into a fresh Uint8Array because pdfjs transfers/detaches buffers in some modes
    const dataCopy = new Uint8Array(bytes.byteLength);
    dataCopy.set(bytes);

    const loadingTask = pdfjs.getDocument({
      data: dataCopy,
      cMapUrl: assets.cMapUrl,
      cMapPacked: true,
      standardFontDataUrl: assets.standardFontDataUrl,
      useSystemFonts: false,
      isEvalSupported: false,
      useWorkerFetch: false,
      verbosity: 0,
    });

    let doc: Awaited<typeof loadingTask.promise> | null = null;
    try {
      doc = await loadingTask.promise;
      const structuredPageInputs: SegmenterPageInput[] = [];
      const opsMap: PdfOpsMapLike = (pdfjs.OPS ?? {}) as unknown as PdfOpsMapLike;

      const pageCount = doc.numPages;
      for (let pageNum = 1; pageNum <= pageCount; pageNum += 1) {
        const page = await doc.getPage(pageNum);
        try {
          const viewport = page.getViewport({ scale: 1.0 });
          const textContent = await page.getTextContent();
          const styles = (
            textContent as { styles?: Record<string, { fontFamily?: string }> }
          ).styles;

          let horizontalRules: PdfHorizontalRule[] = [];
          try {
            if (typeof page.getOperatorList === 'function') {
              const operatorList = await page.getOperatorList();
              horizontalRules = extractHorizontalRulesFromOperatorList(
                operatorList as PdfOperatorListLike,
                opsMap
              );
            }
          } catch {
            horizontalRules = [];
          }

          const items: PdfTextItem[] = [];
          for (const rawItem of textContent.items) {
            if (
              rawItem &&
              typeof rawItem === 'object' &&
              'str' in rawItem &&
              'transform' in rawItem
            ) {
              const typed = rawItem as {
                str: string;
                transform: number[];
                width?: number;
                height?: number;
                hasEOL?: boolean;
                fontName?: string;
              };
              const tx = Array.isArray(typed.transform) ? (typed.transform[4] ?? 0) : 0;
              const ty = Array.isArray(typed.transform) ? (typed.transform[5] ?? 0) : 0;
              const style = typed.fontName && styles ? styles[typed.fontName] : undefined;
              const fontHint = `${typed.fontName ?? ''} ${style?.fontFamily ?? ''}`;
              const isItalic = /italic|oblique/i.test(fontHint) ? true : undefined;
              const isBold = /bold|black|semibold/i.test(fontHint) ? true : undefined;

              items.push({
                str: typed.str,
                x: tx,
                y: ty,
                width: typed.width ?? 0,
                height: typed.height ?? 10,
                hasEOL: typed.hasEOL,
                fontName: typed.fontName,
                isItalic,
                isBold,
              });
            }
          }

          const pageLayout = extractStructuredPdfPage({
            pageNumber: pageNum,
            pageWidth: viewport.width,
            pageHeight: viewport.height,
            items,
            horizontalRules,
          });

          structuredPageInputs.push({
            pageNumber: pageNum,
            bodyLines: pageLayout.bodyLines,
            footnotes: pageLayout.footnotes,
            pageNumberLabel: pageLayout.pageNumberLabel,
            hasFootnoteRule: pageLayout.hasFootnoteRule,
          });
        } finally {
          try {
            page.cleanup();
          } catch {
            // ignore cleanup errors
          }
        }
      }

      const segmented = segmentPdfPagesToParagraphs(structuredPageInputs);
      let garbledPageCount = 0;
      const pages: ExtractedTextPage[] = segmented.pages.map((p) => {
        const qualityInfo = assessPdfPageTextQuality(p.text);
        if (qualityInfo.quality === 'garbled') {
          garbledPageCount += 1;
        }
        return {
          pageNumber: p.pageNumber,
          text: p.text,
          blocks: p.blocks,
          footnotes: p.footnotes,
          pageNumberLabel: p.pageNumberLabel,
          hasFootnoteRule: p.hasFootnoteRule,
          textQuality: qualityInfo.quality,
          garbleRatio: qualityInfo.garbleRatio,
        };
      });

      const hasTextLayer = detectHasTextLayer(pages, pageCount);
      const fullText = segmented.paragraphs
        .map((p) => p.text)
        .filter((t) => t.trim().length > 0)
        .join('\n\n');

      const warning = !hasTextLayer
        ? '未检测到可选中文本层，该 PDF 可能为纯扫描件图片，暂不支持内置 OCR，可搭配外部 OCR 或手动笔记阅读。'
        : garbledPageCount > 0
          ? `检测到 ${garbledPageCount} / ${pageCount} 页存在 PDF 字体编码乱码（ToUnicode CMap 异常），已自动开启 AI 文本发送保护以防浪费 Token，建议直接对照上方 PDF 原页阅读。`
          : undefined;

      return {
        hasTextLayer,
        fullText,
        pageCount,
        pages,
        paragraphs: segmented.paragraphs,
        ...(garbledPageCount > 0 ? { garbledPageCount } : {}),
        processingStrategy: 'background_textify_with_canvas',
        layoutVersion: '2.0.0',
        extractedAt: new Date().toISOString(),
        warning,
      };
    } finally {
      if (doc) {
        await doc.destroy().catch(() => undefined);
      } else {
        await loadingTask.destroy().catch(() => undefined);
      }
    }
  }
}
