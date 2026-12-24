import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createEmptyAnnotationsFile,
  decodeTextBuffer,
  mergeReaderPreferences,
  resolveVisibleTranslationSegments,
  segmentPlainTextToParagraphs,
  type AnnotationColor,
  type AnnotationTarget,
  type CoreNoteFieldKey,
  type ExtractedTextCache,
  type InkDrawTool,
  type PageFootnoteItem,
  type PaperAnnotationItem,
  type PaperAnnotationsFile,
  type PaperBundle,
  type PaperFreeNotePin,
  type PaperFullTranslationCache,
  type PaperInkStroke,
  type PaperSourceCatalog,
  type PaperSourceType,
  type PaperTranslationSegment,
  type PaperVisionCacheFile,
  type ReaderPreferences,
  type StructuredDocumentBlock,
  type StructuredParagraph,
  type TranslationResult,
  type TranslationStyle,
  type TranslatorPlugin,
  type VisionCropRegion,
  type VisionElementKind,
} from '@anti-economic/core';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { marked } from 'marked';
import { getDesktopApi } from '../services/desktop-api.js';
import { ANNOTATION_COLOR_OPTIONS, AnnotationToolbar } from './AnnotationToolbar.js';
import { InkOverlayCanvas } from './InkOverlayCanvas.js';
import {
  AnnotatableTextBlock,
  computeSelectionOffsetsInContainer,
  StructuredTextLayer,
} from './StructuredTextLayer.js';

export const OFFLINE_PDFJS_CONFIG = {
  workerSrc: './pdfjs/pdf.worker.min.mjs',
  cMapUrl: './pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: './pdfjs/standard_fonts/',
  useSystemFonts: false,
  isEvalSupported: false,
  useWorkerFetch: false,
} as const;

export interface PdfRenderTaskLike {
  promise: Promise<void>;
  cancel?: () => void;
}

export interface PdfJsModuleLike {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (params: Record<string, unknown>) => {
    promise: Promise<{
      numPages: number;
      getPage: (pageNum: number) => Promise<{
        getViewport: (opts: { scale: number }) => { width: number; height: number };
        render: (opts: { canvasContext: unknown; viewport: unknown }) => PdfRenderTaskLike;
        getTextContent?: () => Promise<{ items: Array<{ str?: string }> }>;
      }>;
      destroy: () => Promise<void>;
    }>;
    destroy?: () => Promise<void>;
  };
}

export interface ReaderViewSnapshot {
  currentPage: number;
  zoomScale: number;
  readerViewMode: ReaderViewMode;
}

export interface PaperReaderProps {
  bundle: PaperBundle;
  sourceBytes: Uint8Array | null;
  paperSources: PaperSourceCatalog;
  currentStep: 0 | 1 | 2 | 3 | 4 | 5;
  blindfoldActive: boolean;
  onToggleBlindfold: (active: boolean) => void;
  onSourceAttached: (updated: PaperBundle) => void;
  onRefreshState: () => Promise<void>;
  onInsertNoteSnippet?: (
    targetField: CoreNoteFieldKey | 'other_text',
    snippet: string
  ) => Promise<void> | void;
  translatorPlugin?: TranslatorPlugin;
  pdfJsLoader?: () => Promise<PdfJsModuleLike>;
  readerPreferences?: ReaderPreferences;
  onReaderPreferencesChange?: (next: ReaderPreferences) => void;
  annotations?: PaperAnnotationsFile;
  onAnnotationsChange?: (next: PaperAnnotationsFile) => void;
  jumpToAnnotationRequest?: { id: string; nonce: number } | null;
  onAnnotationLinkedClick?: (
    fieldKey: CoreNoteFieldKey | 'other_text',
    annotationId: string
  ) => void;
  focusReadingMode?: boolean;
  onToggleFocusReadingMode?: () => void;
  isActive?: boolean;
  initialReadingSnapshot?: ReaderViewSnapshot | null;
  onReadingSnapshotChange?: (paperId: string, snapshot: ReaderViewSnapshot) => void;
}

type AnnotationHistoryCommand =
  | { kind: 'add'; item: PaperAnnotationItem }
  | { kind: 'delete'; item: PaperAnnotationItem }
  | { kind: 'add_ink'; stroke: PaperInkStroke }
  | { kind: 'delete_ink'; strokes: PaperInkStroke[] }
  | { kind: 'add_free_note'; pin: PaperFreeNotePin }
  | { kind: 'delete_free_note'; pin: PaperFreeNotePin };

const MAX_ANNOTATION_HISTORY = 50;
const COMPACT_TOOLBAR_STORAGE_KEY = 'anti_economic_compact_reader_toolbar_v1';

const VISION_ELEMENT_LABELS: Record<VisionElementKind, string> = {
  table: '表格',
  game_matrix: '博弈矩阵/圈注',
  chart: '经济学坐标图',
  formula: '数学公式',
  flowchart: '逻辑流程图',
  garbled_recovery: '乱码还原',
};

function computeCanvasDHashAndBase64(
  sourceCanvas: HTMLCanvasElement,
  region?: VisionCropRegion
): { base64: string; mimeType: 'image/jpeg' | 'image/png'; imageHash: string } {
  const srcW = Math.max(1, sourceCanvas.width || 600);
  const srcH = Math.max(1, sourceCanvas.height || 400);
  const sx = region ? Math.floor(region.x * srcW) : 0;
  const sy = region ? Math.floor(region.y * srcH) : 0;
  const sw = region ? Math.max(8, Math.floor(region.w * srcW)) : srcW;
  const sh = region ? Math.max(8, Math.floor(region.h * srcH)) : srcH;

  const maxSide = 1280;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const outW = Math.max(1, Math.floor(sw * scale));
  const outH = Math.max(1, Math.floor(sh * scale));

  let base64 = '';
  let mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg';
  let imageHash = `p_${sx}_${sy}_${sw}_${sh}`.padEnd(16, '0').slice(0, 16);

  try {
    const off = document.createElement('canvas');
    off.width = outW;
    off.height = outH;
    const octx = off.getContext('2d');
    if (octx && typeof octx.drawImage === 'function') {
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, outW, outH);
      octx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
      const dataUrl = off.toDataURL('image/jpeg', 0.84);
      const parts = dataUrl.split(',');
      if (parts.length === 2 && parts[1]) {
        base64 = parts[1];
        mimeType = dataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
      }
    }

    // Compute 64-bit 8x8 dHash (9x8 grayscale grid -> 64 adjacent comparisons -> 16 hex chars)
    const hashCanvas = document.createElement('canvas');
    hashCanvas.width = 9;
    hashCanvas.height = 8;
    const hctx = hashCanvas.getContext('2d');
    if (hctx && typeof hctx.drawImage === 'function' && typeof hctx.getImageData === 'function') {
      hctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, 9, 8);
      const imgData = hctx.getImageData(0, 0, 9, 8).data;
      let hex = '';
      for (let row = 0; row < 8; row += 1) {
        let byteVal = 0;
        for (let col = 0; col < 8; col += 1) {
          const idx1 = (row * 9 + col) * 4;
          const idx2 = (row * 9 + col + 1) * 4;
          const g1 = imgData[idx1]! * 0.299 + imgData[idx1 + 1]! * 0.587 + imgData[idx1 + 2]! * 0.114;
          const g2 = imgData[idx2]! * 0.299 + imgData[idx2 + 1]! * 0.587 + imgData[idx2 + 2]! * 0.114;
          byteVal = (byteVal << 1) | (g1 > g2 ? 1 : 0);
        }
        hex += byteVal.toString(16).padStart(2, '0');
      }
      if (hex.length === 16) {
        imageHash = hex;
      }
    }
  } catch {
    // Fallback for jsdom environments without full canvas bitmap implementation
  }

  if (!base64) {
    // Tiny valid 1x1 PNG fallback for headless test environments
    base64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    mimeType = 'image/png';
  }
  return { base64, mimeType, imageHash };
}

export type ReaderViewMode = 'original' | 'translated' | 'bilingual';

const SEGMENTS_PER_PAGE = 30;

const NOTE_LINK_FIELD_OPTIONS: ReadonlyArray<{
  key: CoreNoteFieldKey | 'other_text';
  label: string;
}> = [
  { key: 'basic_info', label: '第1栏 · 基础信息' },
  { key: 'research_question', label: '第2栏 · 研究问题' },
  { key: 'marginal_contribution', label: '第3栏 · 边际贡献' },
  { key: 'mechanism_or_identification', label: '第4栏 · 核心机制/识别' },
  { key: 'key_findings', label: '第5栏 · 核心结论' },
  { key: 'critical_thinking', label: '第6栏 · 批判与疑问' },
  { key: 'other_text', label: '第7栏 · 其他' },
];

function inferSourceTypeFromName(fileName: string): Exclude<PaperSourceType, 'none'> {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.epub')) return 'epub';
  return 'txt';
}

const DANGEROUS_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'style',
  'link',
  'meta',
  'base',
  'form',
  'template',
]);

function isSafeRenderedUrl(raw: string): boolean {
  const cleaned = raw.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (!cleaned) return true;
  if (cleaned.startsWith('#') || cleaned.startsWith('/')) return true;
  return (
    cleaned.startsWith('http://') ||
    cleaned.startsWith('https://') ||
    cleaned.startsWith('mailto:')
  );
}

export function sanitizeRenderedHtml(rawHtml: string): string {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
    const allElements = Array.from(doc.body.querySelectorAll('*'));
    for (const el of allElements) {
      const tag = el.tagName.toLowerCase();
      if (DANGEROUS_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'formaction') {
          el.removeAttribute(attr.name);
        } else if (
          (name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action') &&
          !isSafeRenderedUrl(attr.value)
        ) {
          el.removeAttribute(attr.name);
        }
      }
    }
    return doc.body.innerHTML;
  }

  return rawHtml
    .replace(/<\s*(script|iframe|object|embed|style|template)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

export function renderMarkdownWithKatex(markdownText: string): string {
  const mathTokens: Array<{ placeholder: string; html: string }> = [];
  const nonce = Math.random().toString(36).slice(2, 10);

  const registerMath = (tex: string, displayMode: boolean): string => {
    const idx = mathTokens.length;
    const placeholder = `@@ANTIECON_KATEX_${nonce}_${idx}@@`;
    const html = katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
    mathTokens.push({ placeholder, html });
    return displayMode ? `\n\n${placeholder}\n\n` : placeholder;
  };

  let protectedMd = markdownText.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr: string) =>
    registerMath(expr, true)
  );
  // Require non-space inside $...$ and no digit right after closing $ to avoid matching "$10 ... $25" currency amounts
  protectedMd = protectedMd.replace(/(?<!\\)\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d)/g, (_m, expr: string) =>
    registerMath(expr, false)
  );

  const parsed = marked.parse(protectedMd, {
    async: false,
    gfm: true,
    breaks: true,
  });

  let safeHtml = sanitizeRenderedHtml(typeof parsed === 'string' ? parsed : String(parsed));
  for (const token of mathTokens) {
    safeHtml = safeHtml.replaceAll(token.placeholder, token.html);
  }
  return safeHtml;
}

function getOfficialSourceLinks(paperSources: PaperSourceCatalog, isChinese: boolean) {
  if (isChinese) {
    return [
      ...paperSources.chinese_official.slice(0, 3),
      ...paperSources.international_free.slice(0, 2),
    ];
  }
  return [
    ...paperSources.international_free.slice(0, 4),
    ...paperSources.chinese_official.slice(0, 1),
  ];
}

interface PendingSelectionMeta {
  target: AnnotationTarget;
  pageNumber?: number;
  paragraphIndex?: number;
  startOffset: number;
  endOffset: number;
  quote: string;
  prefixContext?: string;
  suffixContext?: string;
}

interface MemoizedTranslatedSegmentProps {
  seg: PaperTranslationSegment;
  annotations: readonly PaperAnnotationItem[];
  showAnnotations: boolean;
  pulsedAnnotationId: string | null;
  onAnnotationClick: (item: PaperAnnotationItem) => void;
  onDeleteAnnotation: (id: string) => void;
}

const MemoizedTranslatedSegment = React.memo<MemoizedTranslatedSegmentProps>(
  ({
    seg,
    annotations,
    showAnnotations,
    pulsedAnnotationId,
    onAnnotationClick,
    onDeleteAnnotation,
  }) => {
    const pIdx = seg.paragraphIndex ?? seg.index + 1;
    const segAnnotations = useMemo(
      () =>
        annotations.filter(
          (a) =>
            a.target === 'translated' &&
            (a.paragraphIndex === pIdx ||
              (a.paragraphIndex === undefined && seg.index === 0))
        ),
      [annotations, pIdx, seg.index]
    );

    return (
      <div className="translated-segment-card" data-testid={`translated-seg-${seg.index}`}>
        <div className="bilingual-col-tag" style={{ marginBottom: 4 }}>
          译文 · 第 {pIdx} 段
        </div>
        <AnnotatableTextBlock
          text={seg.translated}
          renderMode="rich_markdown"
          renderHtml={renderMarkdownWithKatex}
          target="translated"
          paragraphIndex={pIdx}
          annotations={segAnnotations}
          showAnnotations={showAnnotations}
          pulsedAnnotationId={pulsedAnnotationId}
          onAnnotationClick={onAnnotationClick}
          onDeleteAnnotation={onDeleteAnnotation}
        />
      </div>
    );
  }
);

MemoizedTranslatedSegment.displayName = 'MemoizedTranslatedSegment';

interface MemoizedBilingualRowProps {
  seg: PaperTranslationSegment;
  annotations: readonly PaperAnnotationItem[];
  showAnnotations: boolean;
  pulsedAnnotationId: string | null;
  onAnnotationClick: (item: PaperAnnotationItem) => void;
  onDeleteAnnotation: (id: string) => void;
}

const MemoizedBilingualRow = React.memo<MemoizedBilingualRowProps>(
  ({
    seg,
    annotations,
    showAnnotations,
    pulsedAnnotationId,
    onAnnotationClick,
    onDeleteAnnotation,
  }) => {
    const pIdx = seg.paragraphIndex ?? seg.index + 1;
    const sourceAnnotations = useMemo(
      () =>
        annotations.filter(
          (a) =>
            a.target === 'bilingual_source' &&
            (a.paragraphIndex === pIdx ||
              (a.paragraphIndex === undefined && seg.index === 0))
        ),
      [annotations, pIdx, seg.index]
    );
    const targetAnnotations = useMemo(
      () =>
        annotations.filter(
          (a) =>
            a.target === 'bilingual_target' &&
            (a.paragraphIndex === pIdx ||
              (a.paragraphIndex === undefined && seg.index === 0))
        ),
      [annotations, pIdx, seg.index]
    );

    return (
      <div className="bilingual-segment-row" data-testid={`bilingual-seg-${seg.index}`}>
        <div className="bilingual-col source">
          <div className="bilingual-col-tag">原文 · 第 {pIdx} 段</div>
          <AnnotatableTextBlock
            className="bilingual-col-body"
            text={seg.source}
            renderMode="plain_text"
            target="bilingual_source"
            paragraphIndex={pIdx}
            annotations={sourceAnnotations}
            showAnnotations={showAnnotations}
            pulsedAnnotationId={pulsedAnnotationId}
            onAnnotationClick={onAnnotationClick}
            onDeleteAnnotation={onDeleteAnnotation}
          />
        </div>
        <div className="bilingual-col target">
          <div className="bilingual-col-tag">译文 · 第 {pIdx} 段</div>
          <AnnotatableTextBlock
            className="bilingual-col-body"
            text={seg.translated}
            renderMode="plain_text"
            target="bilingual_target"
            paragraphIndex={pIdx}
            annotations={targetAnnotations}
            showAnnotations={showAnnotations}
            pulsedAnnotationId={pulsedAnnotationId}
            onAnnotationClick={onAnnotationClick}
            onDeleteAnnotation={onDeleteAnnotation}
          />
        </div>
      </div>
    );
  }
);

MemoizedBilingualRow.displayName = 'MemoizedBilingualRow';

export const PaperReader: React.FC<PaperReaderProps> = React.memo(({
  bundle,
  sourceBytes,
  paperSources,
  currentStep,
  blindfoldActive,
  onToggleBlindfold,
  onSourceAttached,
  onRefreshState,
  onInsertNoteSnippet,
  translatorPlugin,
  pdfJsLoader,
  readerPreferences,
  onReaderPreferencesChange,
  annotations,
  onAnnotationsChange,
  jumpToAnnotationRequest,
  onAnnotationLinkedClick,
  focusReadingMode = false,
  onToggleFocusReadingMode,
  isActive = true,
  initialReadingSnapshot,
  onReadingSnapshotChange,
}) => {
  const api = getDesktopApi();
  const { meta, extractedText } = bundle;

  const scrollBodyRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // R7: PDF zero-redraw cache & scroll memory refs
  const activePaperIdRef = useRef<string>(meta.paper_id);
  activePaperIdRef.current = meta.paper_id;
  const renderedBitmapKeyRef = useRef<string>('');
  const activeRenderTaskRef = useRef<PdfRenderTaskLike | null>(null);
  const activeRenderPromiseRef = useRef<Promise<unknown> | null>(null);
  const scrollPosByModeRef = useRef<Record<ReaderViewMode, number>>({
    original: 0,
    translated: 0,
    bilingual: 0,
  });
  const lazyUpgradeRequestedForRef = useRef<string | null>(null);

  const [upgradedExtractedText, setUpgradedExtractedText] = useState<ExtractedTextCache | null>(
    null
  );
  const effectiveExtractedText = upgradedExtractedText ?? extractedText;
  const extractedPageCountRef = useRef<number>(effectiveExtractedText?.pageCount ?? 1);
  extractedPageCountRef.current = effectiveExtractedText?.pageCount ?? 1;

  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [draggingOverEmpty, setDraggingOverEmpty] = useState(false);

  // PDF state
  const [pdfDoc, setPdfDoc] = useState<
    Awaited<ReturnType<PdfJsModuleLike['getDocument']>['promise']> | null
  >(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(
    effectiveExtractedText?.pageCount ?? 1
  );
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [zoomScale, setZoomScale] = useState<number>(1.0);
  const [pdfRenderStatus, setPdfRenderStatus] = useState<
    'idle' | 'loading' | 'canvas' | 'fallback'
  >('idle');
  const [pdfRenderMessage, setPdfRenderMessage] = useState<string | null>(null);
  const [livePageText, setLivePageText] = useState<string>('');
  const [pdfTextExpanded, setPdfTextExpanded] = useState<boolean>(true);

  // Step 5 peek mode
  const [isPeeking, setIsPeeking] = useState(false);

  // R6: Reader preferences & paper annotations
  const [localPreferences, setLocalPreferences] = useState<ReaderPreferences>(() =>
    mergeReaderPreferences(readerPreferences)
  );
  const effectivePreferences = useMemo(
    () => mergeReaderPreferences(readerPreferences ?? localPreferences),
    [readerPreferences, localPreferences]
  );

  const [localAnnotations, setLocalAnnotations] = useState<PaperAnnotationsFile>(() =>
    bundle.annotations ?? createEmptyAnnotationsFile(meta.paper_id)
  );
  const effectiveAnnotations = annotations ?? localAnnotations;
  const effectiveInkStrokes = effectiveAnnotations.inkStrokes ?? [];
  const effectiveFreeNotes = effectiveAnnotations.freeNotes ?? [];
  const [pulsedAnnotationId, setPulsedAnnotationId] = useState<string | null>(null);
  const [annotationUndoStack, setAnnotationUndoStack] = useState<AnnotationHistoryCommand[]>([]);
  const [annotationRedoStack, setAnnotationRedoStack] = useState<AnnotationHistoryCommand[]>([]);
  const [activeDrawTool, setActiveDrawTool] = useState<InkDrawTool>('browse');
  const [activeInkColor, setActiveInkColor] = useState<string>('#dc2626');
  const [inkStrokeWidth, setInkStrokeWidth] = useState<number>(3);
  const [penOnlyMode, setPenOnlyMode] = useState<boolean>(false);
  const [pendingPdfPin, setPendingPdfPin] = useState<{
    anchorSpace: 'pdf_page' | 'margin_left' | 'margin_right';
    x: number;
    y: number;
    text: string;
  } | null>(null);
  const [visionCache, setVisionCache] = useState<PaperVisionCacheFile | null>(null);
  const [visionParsing, setVisionParsing] = useState(false);
  const [visionError, setVisionError] = useState<string | null>(null);
  const [visionCropActive, setVisionCropActive] = useState(false);
  const [visionCropDraft, setVisionCropDraft] = useState<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const visionCropDraftRef = useRef<{
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);
  const [visionFeedback, setVisionFeedback] = useState<string | null>(null);
  const [compactToolbar, setCompactToolbar] = useState<boolean>(() => {
    try {
      return window.localStorage?.getItem(COMPACT_TOOLBAR_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const toggleCompactToolbar = useCallback(() => {
    setCompactToolbar((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(COMPACT_TOOLBAR_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage failures
      }
      return next;
    });
  }, []);

  // Selection popover & inline annotation bubble state
  const [selectedText, setSelectedText] = useState('');
  const [pendingSelectionMeta, setPendingSelectionMeta] = useState<PendingSelectionMeta | null>(
    null
  );
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [translationMsg, setTranslationMsg] = useState<string | null>(null);
  const [selectionTranslating, setSelectionTranslating] = useState(false);
  const [selectionTranslation, setSelectionTranslation] = useState<TranslationResult | null>(null);
  const [insertTargetField, setInsertTargetField] =
    useState<CoreNoteFieldKey | 'other_text'>('critical_thinking');
  const [insertFeedback, setInsertFeedback] = useState<string | null>(null);

  const [annotationBubbleOpen, setAnnotationBubbleOpen] = useState(false);
  const [annotationNoteDraft, setAnnotationNoteDraft] = useState('');
  const [annotationColorDraft, setAnnotationColorDraft] = useState<AnnotationColor>(
    effectivePreferences.highlightColor
  );
  const [annotationLinkFieldDraft, setAnnotationLinkFieldDraft] = useState<
    CoreNoteFieldKey | 'other_text' | ''
  >('');

  // Full-text, range & single-page translation plugin state
  const [readerViewMode, setReaderViewMode] = useState<ReaderViewMode>('original');
  const [translationTargetLang, setTranslationTargetLang] = useState<'zh-CN' | 'en'>('zh-CN');
  const [translationStyle, setTranslationStyle] = useState<TranslationStyle>('academic');
  const [translationCache, setTranslationCache] = useState<PaperFullTranslationCache | null>(null);
  const [fullTranslating, setFullTranslating] = useState(false);
  const [rangeTranslating, setRangeTranslating] = useState(false);
  const [pageTranslating, setPageTranslating] = useState(false);
  const [translationProgress, setTranslationProgress] = useState<{
    completedSegments: number;
    totalSegments: number;
  } | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [rangeStartInput, setRangeStartInput] = useState<string>('1');
  const [rangeEndInput, setRangeEndInput] = useState<string>('1');
  const [rangeViewScope, setRangeViewScope] = useState<'active_range' | 'all'>('active_range');
  const [bilingualPage, setBilingualPage] = useState<number>(1);

  const hasSource = Boolean(meta.source_rel_path && meta.source_type !== 'none');

  const switchReaderViewMode = useCallback(
    (nextMode: ReaderViewMode) => {
      if (scrollBodyRef.current) {
        scrollPosByModeRef.current[readerViewMode] = scrollBodyRef.current.scrollTop;
      }
      setReaderViewMode(nextMode);
    },
    [readerViewMode]
  );

  useEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return;
    const rafId = requestAnimationFrame(() => {
      if (scrollBodyRef.current) {
        scrollBodyRef.current.scrollTop = scrollPosByModeRef.current[readerViewMode] ?? 0;
      }
    });
    return () => {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [readerViewMode]);

  const handleUpdatePreferences = useCallback(
    (patch: Partial<ReaderPreferences>) => {
      const next = mergeReaderPreferences({
        ...effectivePreferences,
        ...patch,
      });
      if (patch.highlightColor) {
        setAnnotationColorDraft(next.highlightColor);
      }
      if (onReaderPreferencesChange) {
        onReaderPreferencesChange(next);
      } else {
        setLocalPreferences(next);
        if (typeof api.updateAppConfig === 'function') {
          void api.updateAppConfig({ reader_preferences: next }).catch(() => undefined);
        }
      }
    },
    [effectivePreferences, onReaderPreferencesChange, api]
  );

  const localAnnotationsDirtyForPaperRef = useRef<string | null>(null);

  const persistAnnotationsFile = useCallback(
    (nextFile: PaperAnnotationsFile) => {
      localAnnotationsDirtyForPaperRef.current = meta.paper_id;
      if (onAnnotationsChange) {
        onAnnotationsChange(nextFile);
      } else {
        setLocalAnnotations(nextFile);
      }
      if (typeof api.savePaperAnnotations === 'function') {
        void api.savePaperAnnotations(meta.paper_id, nextFile).catch(() => undefined);
      }
    },
    [onAnnotationsChange, api, meta.paper_id]
  );

  const hasExternalAnnotations = annotations !== undefined;
  const bundleAnnotationsRef = useRef(bundle.annotations);
  bundleAnnotationsRef.current = bundle.annotations;

  const initialSnapshotRef = useRef(initialReadingSnapshot);
  initialSnapshotRef.current = initialReadingSnapshot;

  // Reset per-paper viewer states when switching papers and load cached translation & annotations
  useEffect(() => {
    const snap = initialSnapshotRef.current;
    renderedBitmapKeyRef.current = '';
    activeRenderTaskRef.current?.cancel?.();
    activeRenderTaskRef.current = null;
    scrollPosByModeRef.current = { original: 0, translated: 0, bilingual: 0 };

    setUpgradedExtractedText(null);
    lazyUpgradeRequestedForRef.current = null;
    setLivePageText('');
    setStructuredShowAll(false);
    setCurrentPage(snap?.currentPage && snap.currentPage >= 1 ? snap.currentPage : 1);
    setZoomScale(snap?.zoomScale && snap.zoomScale >= 0.6 ? snap.zoomScale : 1.0);
    setPdfTextExpanded(true);
    setIsPeeking(false);
    setSelectedText('');
    setPendingSelectionMeta(null);
    setAnnotationBubbleOpen(false);
    setAnnotationNoteDraft('');
    setCopyFeedback(null);
    setTranslationMsg(null);
    setSelectionTranslation(null);
    setInsertFeedback(null);
    setAttachError(null);
    setReaderViewMode(snap?.readerViewMode ?? 'original');
    setTranslationError(null);
    setTranslationProgress(null);
    setFullTranslating(false);
    setRangeTranslating(false);
    setPageTranslating(false);
    setRangeViewScope('active_range');
    setBilingualPage(1);
    setPulsedAnnotationId(null);
    setAnnotationUndoStack([]);
    setAnnotationRedoStack([]);
    localAnnotationsDirtyForPaperRef.current = null;
    setVisionError(null);
    setVisionParsing(false);
    setVisionCropActive(false);
    setVisionCropDraft(null);
    setVisionFeedback(null);

    if (typeof api.getPaperVisionCache === 'function') {
      void api
        .getPaperVisionCache(meta.paper_id)
        .then((loadedVision) => {
          if (!cancelled) setVisionCache(loadedVision ?? null);
        })
        .catch(() => {
          if (!cancelled) setVisionCache(null);
        });
    } else {
      setVisionCache(null);
    }

    let cancelled = false;
    if (typeof api.getPaperTranslation === 'function') {
      void api
        .getPaperTranslation(meta.paper_id)
        .then((cached) => {
          if (!cancelled) {
            setTranslationCache(cached ?? null);
          }
        })
        .catch(() => {
          if (!cancelled) setTranslationCache(null);
        });
    } else {
      setTranslationCache(null);
    }

    if (!hasExternalAnnotations) {
      if (typeof api.getPaperAnnotations === 'function') {
        void api
          .getPaperAnnotations(meta.paper_id)
          .then((loaded) => {
            if (!cancelled && localAnnotationsDirtyForPaperRef.current !== meta.paper_id) {
              setLocalAnnotations(loaded ?? createEmptyAnnotationsFile(meta.paper_id));
            }
          })
          .catch(() => {
            if (!cancelled && localAnnotationsDirtyForPaperRef.current !== meta.paper_id) {
              setLocalAnnotations(
                bundleAnnotationsRef.current ?? createEmptyAnnotationsFile(meta.paper_id)
              );
            }
          });
      } else {
        setLocalAnnotations(
          bundleAnnotationsRef.current ?? createEmptyAnnotationsFile(meta.paper_id)
        );
      }
    }

    return () => {
      cancelled = true;
    };
  }, [meta.paper_id, api, hasExternalAnnotations]);

  // R3: Background lazy upgrade for legacy extractedText lacking layoutVersion
  useEffect(() => {
    if (
      !hasSource ||
      !extractedText ||
      extractedText.layoutVersion ||
      typeof api.ensureStructuredText !== 'function' ||
      lazyUpgradeRequestedForRef.current === meta.paper_id
    ) {
      return;
    }
    lazyUpgradeRequestedForRef.current = meta.paper_id;
    let cancelled = false;
    void api
      .ensureStructuredText(meta.paper_id)
      .then((upgraded) => {
        if (!cancelled && upgraded) {
          setUpgradedExtractedText(upgraded);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [hasSource, extractedText, meta.paper_id, api]);

  // Subscribe to real-time segment progress during full-paper or range translation
  useEffect(() => {
    if (typeof api.onTranslationProgress !== 'function') return;
    return api.onTranslationProgress((payload) => {
      if (payload.paperId === meta.paper_id) {
        setTranslationProgress({
          completedSegments: payload.completedSegments,
          totalSegments: payload.totalSegments,
        });
      }
    });
  }, [api, meta.paper_id]);

  // Decode Markdown / TXT safely from sourceBytes or fallback to extractedText
  const decodedTextContent = useMemo(() => {
    if (meta.source_type !== 'md' && meta.source_type !== 'txt') return '';
    if (sourceBytes && sourceBytes.byteLength > 0) {
      return decodeTextBuffer(sourceBytes).text.replace(/\r\n/g, '\n');
    }
    return effectiveExtractedText?.fullText ?? '';
  }, [meta.source_type, sourceBytes, effectiveExtractedText?.fullText]);

  const isRichStructuredDoc = meta.source_type === 'docx' || meta.source_type === 'epub';
  const structuredTotalPages = Math.max(
    1,
    effectiveExtractedText?.pages?.length ?? effectiveExtractedText?.pageCount ?? 1
  );
  const [structuredShowAll, setStructuredShowAll] = useState(false);

  const cachedPageText = useMemo(() => {
    const ext: ExtractedTextCache | null = effectiveExtractedText;
    if (!ext) return livePageText;
    const found = ext.pages?.find((p) => p.pageNumber === currentPage);
    if (found?.text) return found.text;
    if (currentPage === 1 && ext.fullText) return ext.fullText;
    return livePageText;
  }, [effectiveExtractedText, currentPage, livePageText]);

  // Global paragraphs used for range translation bounds
  const resolvedParagraphs: StructuredParagraph[] = useMemo(() => {
    if (effectiveExtractedText?.paragraphs && effectiveExtractedText.paragraphs.length > 0) {
      return effectiveExtractedText.paragraphs;
    }
    const baseText =
      meta.source_type === 'md' || meta.source_type === 'txt'
        ? decodedTextContent || effectiveExtractedText?.fullText || ''
        : effectiveExtractedText?.fullText || cachedPageText || '';
    return segmentPlainTextToParagraphs(baseText);
  }, [effectiveExtractedText, meta.source_type, decodedTextContent, cachedPageText]);

  const totalParagraphs = resolvedParagraphs.length;

  useEffect(() => {
    if (totalParagraphs > 0) {
      setRangeStartInput('1');
      setRangeEndInput(String(Math.min(5, totalParagraphs)));
    } else {
      setRangeStartInput('1');
      setRangeEndInput('1');
    }
  }, [meta.paper_id, totalParagraphs]);

  // R3: Current page/document structured blocks & footnotes for PDF, MD, TXT, DOCX, EPUB
  const pdfPageStructured = useMemo(() => {
    const pageEntry = effectiveExtractedText?.pages?.find((p) => p.pageNumber === currentPage);
    if (pageEntry?.blocks && pageEntry.blocks.length > 0) {
      return {
        blocks: pageEntry.blocks,
        footnotes: pageEntry.footnotes ?? [],
        pageNumberLabel:
          pageEntry.pageNumberLabel ||
          (pdfPageCount > 1 || pageEntry.text.trim() ? `第 ${currentPage} 页` : undefined),
      };
    }
    const fallbackParas = segmentPlainTextToParagraphs(cachedPageText);
    const blocks: StructuredDocumentBlock[] = fallbackParas.map((p, idx) => ({
      id: `p${currentPage}_b${idx + 1}`,
      pageNumber: currentPage,
      blockType: p.blockType,
      paragraphIndex: p.index,
      text: p.text,
    }));
    return {
      blocks,
      footnotes: pageEntry?.footnotes ?? [],
      pageNumberLabel:
        pageEntry?.pageNumberLabel || (blocks.length > 0 ? `第 ${currentPage} 页` : undefined),
    };
  }, [effectiveExtractedText?.pages, currentPage, cachedPageText, pdfPageCount]);

  const mdOrTxtStructured = useMemo(() => {
    if (meta.source_type !== 'md' && meta.source_type !== 'txt') {
      return { blocks: [] as StructuredDocumentBlock[], footnotes: [] as PageFootnoteItem[], pageNumberLabel: undefined as string | undefined };
    }
    if (
      effectiveExtractedText?.layoutVersion === '2.0.0' &&
      effectiveExtractedText.pages &&
      effectiveExtractedText.pages.length > 0
    ) {
      const blocks = effectiveExtractedText.pages.flatMap((p) => p.blocks ?? []);
      const footnotes = effectiveExtractedText.pages.flatMap((p) => p.footnotes ?? []);
      if (blocks.length > 0) {
        return { blocks, footnotes, pageNumberLabel: effectiveExtractedText.pages[0]?.pageNumberLabel };
      }
    }
    const paras = segmentPlainTextToParagraphs(decodedTextContent);
    const blocks: StructuredDocumentBlock[] = paras.map((p, idx) => ({
      id: `p1_b${idx + 1}`,
      pageNumber: 1,
      blockType: p.blockType,
      paragraphIndex: p.index,
      text: p.text,
    }));
    return { blocks, footnotes: [] as PageFootnoteItem[], pageNumberLabel: undefined };
  }, [meta.source_type, effectiveExtractedText, decodedTextContent]);

  const richDocStructured = useMemo(() => {
    if (!isRichStructuredDoc || !effectiveExtractedText) {
      return { blocks: [] as StructuredDocumentBlock[], footnotes: [] as PageFootnoteItem[], pageNumberLabel: undefined as string | undefined };
    }
    const pages = effectiveExtractedText.pages ?? [];
    if (structuredShowAll || pages.length <= 1) {
      const allBlocks = pages.flatMap((p) => p.blocks ?? []);
      const allFootnotes = pages.flatMap((p) => p.footnotes ?? []);
      if (allBlocks.length > 0) {
        return {
          blocks: allBlocks,
          footnotes: allFootnotes,
          pageNumberLabel: pages.length === 1 ? pages[0]?.pageNumberLabel : undefined,
        };
      }
      const paras =
        effectiveExtractedText.paragraphs && effectiveExtractedText.paragraphs.length > 0
          ? effectiveExtractedText.paragraphs
          : segmentPlainTextToParagraphs(effectiveExtractedText.fullText || '');
      return {
        blocks: paras.map((p, idx) => ({
          id: `p${p.pageStart}_b${idx + 1}`,
          pageNumber: p.pageStart,
          blockType: p.blockType,
          paragraphIndex: p.index,
          text: p.text,
        })),
        footnotes: allFootnotes,
        pageNumberLabel: undefined,
      };
    }

    const pageEntry = pages.find((p) => p.pageNumber === currentPage);
    if (pageEntry?.blocks && pageEntry.blocks.length > 0) {
      return {
        blocks: pageEntry.blocks,
        footnotes: pageEntry.footnotes ?? [],
        pageNumberLabel:
          pageEntry.pageNumberLabel ||
          `第 ${currentPage} ${meta.source_type === 'epub' ? '章' : '节'}`,
      };
    }
    const paras = segmentPlainTextToParagraphs(pageEntry?.text ?? '');
    return {
      blocks: paras.map((p, idx) => ({
        id: `p${currentPage}_b${idx + 1}`,
        pageNumber: currentPage,
        blockType: p.blockType,
        paragraphIndex: p.index,
        text: p.text,
      })),
      footnotes: pageEntry?.footnotes ?? [],
      pageNumberLabel:
        pageEntry?.pageNumberLabel ||
        (paras.length > 0
          ? `第 ${currentPage} ${meta.source_type === 'epub' ? '章' : '节'}`
          : undefined),
    };
  }, [isRichStructuredDoc, effectiveExtractedText, structuredShowAll, currentPage, meta.source_type]);

  // Load PDF document via pdfjs-dist with strict offline local config
  useEffect(() => {
    if (meta.source_type !== 'pdf' || !hasSource) {
      setPdfDoc(null);
      setPdfRenderStatus('idle');
      setPdfRenderMessage(null);
      return;
    }

    if (!sourceBytes || sourceBytes.byteLength === 0) {
      setPdfDoc(null);
      setPdfPageCount(Math.max(1, extractedPageCountRef.current));
      setPdfRenderStatus('fallback');
      setPdfRenderMessage('未读取到 PDF 二进制文件，正在展示离线缓存文本。');
      return;
    }

    let cancelled = false;
    let loadingTask: (ReturnType<PdfJsModuleLike['getDocument']> & { destroy?: () => Promise<void> }) | null = null;
    let loadedDoc: Awaited<ReturnType<PdfJsModuleLike['getDocument']>['promise']> | null = null;

    const loadPdf = async () => {
      setPdfDoc(null);
      setPdfRenderStatus('loading');
      setPdfRenderMessage(null);
      try {
        const pdfjs = pdfJsLoader
          ? await pdfJsLoader()
          : ((await import('pdfjs-dist')) as unknown as PdfJsModuleLike);

        if (cancelled) return;

        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc = OFFLINE_PDFJS_CONFIG.workerSrc;
        }

        const dataCopy = new Uint8Array(sourceBytes.byteLength);
        dataCopy.set(sourceBytes);

        loadingTask = pdfjs.getDocument({
          data: dataCopy,
          cMapUrl: OFFLINE_PDFJS_CONFIG.cMapUrl,
          cMapPacked: OFFLINE_PDFJS_CONFIG.cMapPacked,
          standardFontDataUrl: OFFLINE_PDFJS_CONFIG.standardFontDataUrl,
          useSystemFonts: OFFLINE_PDFJS_CONFIG.useSystemFonts,
          isEvalSupported: OFFLINE_PDFJS_CONFIG.isEvalSupported,
          useWorkerFetch: OFFLINE_PDFJS_CONFIG.useWorkerFetch,
          verbosity: 0,
        }) as ReturnType<PdfJsModuleLike['getDocument']> & { destroy?: () => Promise<void> };

        loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadedDoc.destroy();
          return;
        }
        renderedBitmapKeyRef.current = '';
        setPdfDoc(loadedDoc);
        setPdfPageCount(Math.max(1, loadedDoc.numPages));
        setCurrentPage((p) => Math.min(Math.max(1, p), Math.max(1, loadedDoc!.numPages)));
      } catch (err) {
        if (cancelled) return;
        setPdfDoc(null);
        setPdfPageCount(Math.max(1, extractedPageCountRef.current));
        setPdfRenderStatus('fallback');
        setPdfRenderMessage(
          err instanceof Error
            ? `PDF 画布引擎回退文本模式（${err.message}）`
            : 'PDF 画布引擎回退文本模式'
        );
      }
    };

    void loadPdf();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        void loadedDoc.destroy().catch(() => undefined);
      } else if (loadingTask?.destroy) {
        void loadingTask.destroy().catch(() => undefined);
      }
    };
  }, [
    meta.paper_id,
    meta.source_type,
    hasSource,
    sourceBytes,
    pdfJsLoader,
  ]);

  // R7: Render active PDF page onto persistently mounted canvas (serialized cancel to prevent canvas collision)
  useEffect(() => {
    if (meta.source_type !== 'pdf' || !pdfDoc || readerViewMode !== 'original') return;

    const targetKey = `${meta.paper_id}:${currentPage}:${zoomScale}`;
    const existingCanvas = canvasRef.current;
    if (
      renderedBitmapKeyRef.current === targetKey &&
      existingCanvas &&
      existingCanvas.width > 0 &&
      existingCanvas.height > 0
    ) {
      setPdfRenderStatus('canvas');
      return;
    }

    let cancelled = false;
    const prevTask = activeRenderTaskRef.current;
    const prevPromise = activeRenderPromiseRef.current;
    activeRenderTaskRef.current = null;
    if (prevTask) {
      try {
        prevTask.cancel?.();
      } catch {
        // ignore cancel errors
      }
    }

    const renderPage = async () => {
      try {
        // Wait for any cancelled in-flight PDF.js render to release the canvas before re-rendering
        if (prevPromise) {
          await prevPromise.catch(() => undefined);
        }
        if (cancelled) return;

        const page = await pdfDoc.getPage(currentPage);
        if (cancelled) return;

        if (typeof page.getTextContent === 'function') {
          try {
            const tc = await page.getTextContent();
            if (!cancelled) {
              const joined = tc.items
                .map((it) => it.str ?? '')
                .filter(Boolean)
                .join(' ');
              setLivePageText(joined);
            }
          } catch {
            // Keep extractedText fallback
          }
        }

        if (cancelled) return;

        const canvas = canvasRef.current;
        if (!canvas) {
          setPdfRenderStatus('fallback');
          return;
        }

        let ctx: CanvasRenderingContext2D | null = null;
        try {
          ctx = canvas.getContext('2d');
        } catch {
          ctx = null;
        }

        if (!ctx) {
          setPdfRenderStatus('fallback');
          return;
        }

        const viewport = page.getViewport({ scale: zoomScale });
        const dpr =
          typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
            ? Math.min(Math.max(window.devicePixelRatio, 1), 2)
            : 1;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${Math.max(1, Math.floor(viewport.width))}px`;
        canvas.style.height = `${Math.max(1, Math.floor(viewport.height))}px`;
        if (typeof ctx.setTransform === 'function') {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        const renderTask = page.render({ canvasContext: ctx, viewport });
        activeRenderTaskRef.current = renderTask;
        activeRenderPromiseRef.current = renderTask.promise;
        await renderTask.promise;

        if (!cancelled) {
          if (activeRenderTaskRef.current === renderTask) {
            activeRenderTaskRef.current = null;
            activeRenderPromiseRef.current = null;
          }
          renderedBitmapKeyRef.current = targetKey;
          setPdfRenderStatus('canvas');
        }
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        if (cancelled || errName === 'RenderingCancelledException') {
          return;
        }
        setPdfRenderStatus('fallback');
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      try {
        activeRenderTaskRef.current?.cancel?.();
      } catch {
        // ignore cancel errors
      }
    };
  }, [meta.paper_id, meta.source_type, pdfDoc, currentPage, zoomScale, readerViewMode]);

  const effectiveAnnotationsRef = useRef(effectiveAnnotations);
  effectiveAnnotationsRef.current = effectiveAnnotations;
  const switchReaderViewModeRef = useRef(switchReaderViewMode);
  switchReaderViewModeRef.current = switchReaderViewMode;
  const translationActiveRangeRef = useRef(translationCache?.active_range);
  translationActiveRangeRef.current = translationCache?.active_range;

  // R6: Handle jump-to-annotation requests from SevenColumnNotes
  useEffect(() => {
    if (!jumpToAnnotationRequest) return;
    const targetAnn = effectiveAnnotationsRef.current.items.find(
      (a) => a.id === jumpToAnnotationRequest.id
    );
    if (!targetAnn) return;

    if (targetAnn.target === 'source_text') {
      switchReaderViewModeRef.current('original');
      if (typeof targetAnn.pageNumber === 'number') {
        setCurrentPage(targetAnn.pageNumber);
        if (meta.source_type === 'pdf') {
          setPdfTextExpanded(true);
        }
      }
    } else if (targetAnn.target === 'translated') {
      switchReaderViewModeRef.current('translated');
    } else {
      switchReaderViewModeRef.current('bilingual');
    }

    const activeRange = translationActiveRangeRef.current;
    let nextScope = rangeViewScope;
    if (targetAnn.target !== 'source_text' && activeRange) {
      const pIdx = targetAnn.paragraphIndex;
      if (
        typeof pIdx === 'number' &&
        (pIdx < activeRange.startParagraph || pIdx > activeRange.endParagraph)
      ) {
        nextScope = 'all';
        setRangeViewScope('all');
      }
    }

    // Ensure translated/bilingual pagination switches to the page containing the target paragraph
    if (targetAnn.target !== 'source_text' && typeof targetAnn.paragraphIndex === 'number') {
      const targetSegs = resolveVisibleTranslationSegments(translationCache, {
        scope: nextScope,
        targetLang: translationTargetLang,
        style: translationStyle,
      });
      const segIdx = targetSegs.findIndex(
        (s) => (s.paragraphIndex ?? s.index + 1) === targetAnn.paragraphIndex
      );
      if (segIdx >= 0) {
        setBilingualPage(Math.floor(segIdx / SEGMENTS_PER_PAGE) + 1);
      }
    }

    setPulsedAnnotationId(targetAnn.id);
    const scrollTimer = window.setTimeout(() => {
      const root = scrollBodyRef.current;
      if (!root) return;
      const el =
        root.querySelector(`mark[data-annotation-id="${targetAnn.id}"]`) ??
        root.querySelector(`[data-testid="annotation-badge-${targetAnn.id}"]`) ??
        (typeof targetAnn.paragraphIndex === 'number'
          ? root.querySelector(`[data-para-index="${targetAnn.paragraphIndex}"]`)
          : null);
      if (el && typeof (el as HTMLElement).scrollIntoView === 'function') {
        (el as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);

    const pulseTimer = window.setTimeout(() => {
      setPulsedAnnotationId((curr) => (curr === targetAnn.id ? null : curr));
    }, 2200);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(pulseTimer);
    };
  }, [jumpToAnnotationRequest, meta.source_type]);

  const handleAttachViaPicker = async () => {
    const reqPaperId = meta.paper_id;
    setAttachError(null);
    setAttaching(true);
    try {
      const picked = await api.pickPaperFile();
      if (picked.canceled || !picked.filePath) {
        return;
      }
      const updated = await api.attachSourceToPaper(reqPaperId, {
        fileName: picked.fileName || 'paper.pdf',
        sourceType:
          picked.sourceType ?? inferSourceTypeFromName(picked.fileName || 'paper.pdf'),
        sourcePath: picked.filePath,
      });
      if (activePaperIdRef.current !== reqPaperId) return;
      onSourceAttached(updated);
      await onRefreshState();
    } catch (err) {
      if (activePaperIdRef.current === reqPaperId) {
        setAttachError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setAttaching(false);
      }
    }
  };

  const handleDropAttach = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingOverEmpty(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;

    const reqPaperId = meta.paper_id;
    setAttachError(null);
    setAttaching(true);
    try {
      const sourcePath = api.getPathForFile(file);
      const sourceType = inferSourceTypeFromName(file.name);
      const payload = sourcePath
        ? { fileName: file.name, sourceType, sourcePath }
        : { fileName: file.name, sourceType, bytes: new Uint8Array(await file.arrayBuffer()) };

      const updated = await api.attachSourceToPaper(reqPaperId, payload);
      if (activePaperIdRef.current !== reqPaperId) return;
      onSourceAttached(updated);
      await onRefreshState();
    } catch (err) {
      if (activePaperIdRef.current === reqPaperId) {
        setAttachError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setAttaching(false);
      }
    }
  };

  const resolveSelectionMetadata = useCallback(
    (sel: Selection, text: string): PendingSelectionMeta => {
      const defaultTarget: AnnotationTarget =
        readerViewMode === 'translated'
          ? 'translated'
          : readerViewMode === 'bilingual'
            ? 'bilingual_target'
            : 'source_text';

      const anchorEl =
        sel.anchorNode?.nodeType === 1
          ? (sel.anchorNode as Element)
          : sel.anchorNode?.parentElement ?? null;

      const blockHost = anchorEl?.closest?.('[data-annotation-target]') as HTMLElement | null;
      const targetAttr = blockHost?.getAttribute('data-annotation-target') as
        | AnnotationTarget
        | null;
      const paraAttr = blockHost?.getAttribute('data-para-index');
      const pageAttr = blockHost?.getAttribute('data-page-number');

      const target = targetAttr ?? defaultTarget;
      const paragraphIndex = paraAttr ? Number.parseInt(paraAttr, 10) : 1;
      const pageNumber = pageAttr
        ? Number.parseInt(pageAttr, 10)
        : target === 'source_text'
          ? currentPage
          : undefined;

      const annotatableBody = blockHost?.querySelector?.(
        '[data-annotatable-body="true"]'
      ) as HTMLElement | null;

      if (
        annotatableBody &&
        typeof sel.rangeCount === 'number' &&
        sel.rangeCount > 0 &&
        typeof sel.getRangeAt === 'function'
      ) {
        try {
          const range = sel.getRangeAt(0);
          const computed = computeSelectionOffsetsInContainer(annotatableBody, range);
          if (computed) {
            return {
              target,
              pageNumber,
              paragraphIndex: Number.isFinite(paragraphIndex) ? paragraphIndex : 1,
              ...computed,
            };
          }
        } catch {
          // Fallback to string matching below
        }
      }

      const hostText = annotatableBody?.textContent ?? blockHost?.textContent ?? '';
      const idx = hostText.indexOf(text);
      const startOffset = idx >= 0 ? idx : 0;
      const endOffset = startOffset + text.length;
      return {
        target,
        pageNumber,
        paragraphIndex: Number.isFinite(paragraphIndex) ? paragraphIndex : 1,
        startOffset,
        endOffset,
        quote: text,
        prefixContext: hostText.slice(Math.max(0, startOffset - 32), startOffset),
        suffixContext: hostText.slice(endOffset, Math.min(hostText.length, endOffset + 32)),
      };
    },
    [readerViewMode, currentPage]
  );

  const handleReaderSelection = useCallback(
    (e?: React.SyntheticEvent) => {
      if (typeof window === 'undefined' || !scrollBodyRef.current) return;
      const targetEl = e?.target as Element | null;
      if (targetEl?.closest?.('.selection-popover-wrapper')) {
        return;
      }
      const sel = window.getSelection();
      const text = sel?.toString().trim() ?? '';
      if (!text) {
        setSelectedText('');
        setPendingSelectionMeta(null);
        setAnnotationBubbleOpen(false);
        setCopyFeedback(null);
        setTranslationMsg(null);
        setSelectionTranslation(null);
        setInsertFeedback(null);
        return;
      }
      const anchorNode = sel?.anchorNode;
      if (anchorNode && scrollBodyRef.current.contains(anchorNode)) {
        const clipped = text.slice(0, 1200);
        setSelectedText(clipped);
        setPendingSelectionMeta(resolveSelectionMetadata(sel, clipped));
        setCopyFeedback(null);
        setTranslationMsg(null);
        setSelectionTranslation(null);
        setInsertFeedback(null);
        setAnnotationColorDraft(effectivePreferences.highlightColor);
      }
    },
    [resolveSelectionMetadata, effectivePreferences.highlightColor]
  );

  const handleReaderContentClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const targetEl = e.target as Element | null;
      const anchor = targetEl?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href')?.trim() ?? '';
      if (!rawHref || rawHref.startsWith('#')) return;
      e.preventDefault();
      if (/^https?:\/\//i.test(rawHref)) {
        void api.openSafeExternal(rawHref).catch(() => undefined);
      }
    },
    [api]
  );

  const handleCreateAnnotation = useCallback(
    async (opts: { color: AnnotationColor; noteText?: string; linkedNoteField?: CoreNoteFieldKey | 'other_text' }) => {
      if (!selectedText) return;
      const nowIso = new Date().toISOString();
      const metaInfo: PendingSelectionMeta = pendingSelectionMeta ?? {
        target:
          readerViewMode === 'translated'
            ? 'translated'
            : readerViewMode === 'bilingual'
              ? 'bilingual_target'
              : 'source_text',
        pageNumber: readerViewMode === 'original' ? currentPage : undefined,
        paragraphIndex: 1,
        startOffset: 0,
        endOffset: selectedText.length,
        quote: selectedText,
      };

      const newItem: PaperAnnotationItem = {
        id: `ann_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        paper_id: meta.paper_id,
        target: metaInfo.target,
        ...(typeof metaInfo.pageNumber === 'number' ? { pageNumber: metaInfo.pageNumber } : {}),
        ...(typeof metaInfo.paragraphIndex === 'number'
          ? { paragraphIndex: metaInfo.paragraphIndex }
          : {}),
        startOffset: metaInfo.startOffset,
        endOffset: metaInfo.endOffset,
        quote: metaInfo.quote,
        ...(metaInfo.prefixContext ? { prefixContext: metaInfo.prefixContext } : {}),
        ...(metaInfo.suffixContext ? { suffixContext: metaInfo.suffixContext } : {}),
        color: opts.color,
        ...(opts.noteText?.trim() ? { noteText: opts.noteText.trim() } : {}),
        ...(opts.linkedNoteField ? { linkedNoteField: opts.linkedNoteField } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const nextFile: PaperAnnotationsFile = {
        ...effectiveAnnotations,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        items: [...effectiveAnnotations.items, newItem],
        updated_at: nowIso,
      };
      persistAnnotationsFile(nextFile);
      setAnnotationUndoStack((prev) =>
        [...prev, { kind: 'add' as const, item: newItem }].slice(-MAX_ANNOTATION_HISTORY)
      );
      setAnnotationRedoStack([]);

      if (opts.linkedNoteField && onInsertNoteSnippet) {
        const snippetParts = [`[批注] 「${metaInfo.quote.slice(0, 140)}」`];
        if (opts.noteText?.trim()) {
          snippetParts.push(opts.noteText.trim());
        }
        await onInsertNoteSnippet(opts.linkedNoteField, snippetParts.join(' — '));
      }

      if (!effectivePreferences.showAnnotations) {
        handleUpdatePreferences({ showAnnotations: true });
      }

      setAnnotationBubbleOpen(false);
      setAnnotationNoteDraft('');
      setAnnotationLinkFieldDraft('');
      setSelectedText('');
      setPendingSelectionMeta(null);
      if (typeof window !== 'undefined') {
        window.getSelection()?.removeAllRanges?.();
      }
    },
    [
      selectedText,
      pendingSelectionMeta,
      readerViewMode,
      currentPage,
      meta.paper_id,
      effectiveAnnotations.items,
      persistAnnotationsFile,
      onInsertNoteSnippet,
      effectivePreferences.showAnnotations,
      handleUpdatePreferences,
    ]
  );

  const handleDeleteAnnotation = useCallback(
    (annotationId: string) => {
      const removed = effectiveAnnotations.items.find((item) => item.id === annotationId);
      const nextFile: PaperAnnotationsFile = {
        ...effectiveAnnotations,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        items: effectiveAnnotations.items.filter((item) => item.id !== annotationId),
        updated_at: new Date().toISOString(),
      };
      persistAnnotationsFile(nextFile);
      if (removed) {
        setAnnotationUndoStack((prev) =>
          [...prev, { kind: 'delete' as const, item: removed }].slice(-MAX_ANNOTATION_HISTORY)
        );
        setAnnotationRedoStack([]);
      }
    },
    [meta.paper_id, effectiveAnnotations, persistAnnotationsFile]
  );

  const handleAddInkStroke = useCallback(
    (stroke: PaperInkStroke) => {
      const cur = effectiveAnnotationsRef.current;
      const curStrokes = cur.inkStrokes ?? [];
      persistAnnotationsFile({
        ...cur,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        inkStrokes: [...curStrokes, stroke],
        updated_at: new Date().toISOString(),
      });
      setAnnotationUndoStack((prev) =>
        [...prev, { kind: 'add_ink' as const, stroke }].slice(-MAX_ANNOTATION_HISTORY)
      );
      setAnnotationRedoStack([]);
    },
    [meta.paper_id, persistAnnotationsFile]
  );

  const handleEraseInkStrokes = useCallback(
    (removedIds: string[]) => {
      if (removedIds.length === 0) return;
      const idSet = new Set(removedIds);
      const cur = effectiveAnnotationsRef.current;
      const curStrokes = cur.inkStrokes ?? [];
      const removed = curStrokes.filter((s) => idSet.has(s.id));
      if (removed.length === 0) return;
      persistAnnotationsFile({
        ...cur,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        inkStrokes: curStrokes.filter((s) => !idSet.has(s.id)),
        updated_at: new Date().toISOString(),
      });
      setAnnotationUndoStack((prev) =>
        [...prev, { kind: 'delete_ink' as const, strokes: removed }].slice(-MAX_ANNOTATION_HISTORY)
      );
      setAnnotationRedoStack([]);
    },
    [meta.paper_id, persistAnnotationsFile]
  );

  const handleClearCurrentPageInk = useCallback(() => {
    const cur = effectiveAnnotationsRef.current;
    const curStrokes = cur.inkStrokes ?? [];
    const targetIds = curStrokes
      .filter((s) =>
        meta.source_type === 'pdf'
          ? s.pageNumber === currentPage || s.pageNumber === undefined
          : true
      )
      .map((s) => s.id);
    if (targetIds.length > 0) {
      handleEraseInkStrokes(targetIds);
    }
  }, [meta.source_type, currentPage, handleEraseInkStrokes]);

  const handleAddFreeNote = useCallback(
    (draft: Omit<PaperFreeNotePin, 'id' | 'createdAt' | 'updatedAt'>) => {
      const nowIso = new Date().toISOString();
      const pin: PaperFreeNotePin = {
        ...draft,
        id: `fnote_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const cur = effectiveAnnotationsRef.current;
      const curNotes = cur.freeNotes ?? [];
      persistAnnotationsFile({
        ...cur,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        freeNotes: [...curNotes, pin],
        updated_at: nowIso,
      });
      setAnnotationUndoStack((prev) =>
        [...prev, { kind: 'add_free_note' as const, pin }].slice(-MAX_ANNOTATION_HISTORY)
      );
      setAnnotationRedoStack([]);
    },
    [meta.paper_id, persistAnnotationsFile]
  );

  const handleDeleteFreeNote = useCallback(
    (pinId: string) => {
      const cur = effectiveAnnotationsRef.current;
      const curNotes = cur.freeNotes ?? [];
      const removed = curNotes.find((n) => n.id === pinId);
      if (!removed) return;
      persistAnnotationsFile({
        ...cur,
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        freeNotes: curNotes.filter((n) => n.id !== pinId),
        updated_at: new Date().toISOString(),
      });
      setAnnotationUndoStack((prev) =>
        [...prev, { kind: 'delete_free_note' as const, pin: removed }].slice(-MAX_ANNOTATION_HISTORY)
      );
      setAnnotationRedoStack([]);
    },
    [meta.paper_id, persistAnnotationsFile]
  );

  const applyHistoryCommand = useCallback(
    (cmd: AnnotationHistoryCommand, reverse: boolean) => {
      const nowIso = new Date().toISOString();
      const cur = effectiveAnnotationsRef.current;
      const curItems = cur.items;
      const curStrokes = cur.inkStrokes ?? [];
      const curNotes = cur.freeNotes ?? [];

      let nextItems = curItems;
      let nextStrokes = curStrokes;
      let nextNotes = curNotes;

      if (cmd.kind === 'add') {
        nextItems = reverse
          ? curItems.filter((it) => it.id !== cmd.item.id)
          : curItems.some((it) => it.id === cmd.item.id)
            ? curItems
            : [...curItems, cmd.item];
      } else if (cmd.kind === 'delete') {
        nextItems = reverse
          ? curItems.some((it) => it.id === cmd.item.id)
            ? curItems
            : [...curItems, cmd.item]
          : curItems.filter((it) => it.id !== cmd.item.id);
      } else if (cmd.kind === 'add_ink') {
        nextStrokes = reverse
          ? curStrokes.filter((s) => s.id !== cmd.stroke.id)
          : curStrokes.some((s) => s.id === cmd.stroke.id)
            ? curStrokes
            : [...curStrokes, cmd.stroke];
      } else if (cmd.kind === 'delete_ink') {
        const ids = new Set(cmd.strokes.map((s) => s.id));
        nextStrokes = reverse
          ? [...curStrokes.filter((s) => !ids.has(s.id)), ...cmd.strokes]
          : curStrokes.filter((s) => !ids.has(s.id));
      } else if (cmd.kind === 'add_free_note') {
        nextNotes = reverse
          ? curNotes.filter((n) => n.id !== cmd.pin.id)
          : curNotes.some((n) => n.id === cmd.pin.id)
            ? curNotes
            : [...curNotes, cmd.pin];
      } else if (cmd.kind === 'delete_free_note') {
        nextNotes = reverse
          ? curNotes.some((n) => n.id === cmd.pin.id)
            ? curNotes
            : [...curNotes, cmd.pin]
          : curNotes.filter((n) => n.id !== cmd.pin.id);
      }

      persistAnnotationsFile({
        schema_version: '1.0.0',
        paper_id: meta.paper_id,
        items: nextItems,
        inkStrokes: nextStrokes,
        freeNotes: nextNotes,
        updated_at: nowIso,
      });
    },
    [meta.paper_id, persistAnnotationsFile]
  );

  const handleUndoAnnotation = useCallback(() => {
    setAnnotationUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      applyHistoryCommand(last, true);
      setAnnotationRedoStack((redo) => [...redo, last].slice(-MAX_ANNOTATION_HISTORY));
      return prev.slice(0, -1);
    });
  }, [applyHistoryCommand]);

  const handleRedoAnnotation = useCallback(() => {
    setAnnotationRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      applyHistoryCommand(last, false);
      setAnnotationUndoStack((undo) => [...undo, last].slice(-MAX_ANNOTATION_HISTORY));
      return prev.slice(0, -1);
    });
  }, [applyHistoryCommand]);

  const handleAnnotationClick = useCallback(
    (item: PaperAnnotationItem) => {
      if (item.linkedNoteField && onAnnotationLinkedClick) {
        onAnnotationLinkedClick(item.linkedNoteField, item.id);
      }
    },
    [onAnnotationLinkedClick]
  );

  const handleCopySelection = async () => {
    if (!selectedText) return;
    await api.writeClipboardText(selectedText);
    setCopyFeedback('已复制');
  };

  const handleTranslateSelection = async () => {
    if (!selectedText) return;
    const reqPaperId = meta.paper_id;
    setSelectionTranslating(true);
    setTranslationMsg(null);
    setInsertFeedback(null);

    try {
      if (translatorPlugin) {
        const res = await translatorPlugin.translateSelection(
          selectedText,
          translationTargetLang
        );
        if (activePaperIdRef.current !== reqPaperId) return;
        setSelectionTranslation(res);
        setTranslationMsg(`[${res.providerName}] ${res.translatedText}`);
        return;
      }

      if (typeof api.translateSelection === 'function') {
        const res = await api.translateSelection(
          selectedText,
          translationTargetLang,
          translationStyle
        );
        if (activePaperIdRef.current !== reqPaperId) return;
        setSelectionTranslation(res);
        setTranslationMsg(`[${res.providerName}] ${res.translatedText}`);
        return;
      }

      const extStatus = await api.getExtensionStatus();
      if (activePaperIdRef.current !== reqPaperId) return;
      if (extStatus.registeredTranslators.length > 0) {
        setTranslationMsg(
          `已检测到翻译插件（${extStatus.registeredTranslators.map((t) => t.name).join('、')}），可在主进程挂载调用译词。`
        );
      } else {
        setTranslationMsg(
          `译词扩展接口已预留（TranslatorPlugin）：暂未挂载外部词典插件，已选中“${selectedText.slice(0, 32)}${selectedText.length > 32 ? '…' : ''}”。`
        );
      }
    } catch (err) {
      if (activePaperIdRef.current !== reqPaperId) return;
      setSelectionTranslation(null);
      setTranslationMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setSelectionTranslating(false);
      }
    }
  };

  const handleInsertTranslationToNotes = async () => {
    if (!selectionTranslation || !onInsertNoteSnippet) return;
    const lines: string[] = [
      `【划词译注】原文：${selectedText.slice(0, 160)}${selectedText.length > 160 ? '…' : ''}`,
      `译文：${selectionTranslation.translatedText}`,
    ];
    if (selectionTranslation.plainSummary) {
      lines.push(`直觉解读：${selectionTranslation.plainSummary}`);
    }
    if (
      selectionTranslation.economicsTerms &&
      selectionTranslation.economicsTerms.length > 0
    ) {
      lines.push(
        '核心术语：' +
          selectionTranslation.economicsTerms
            .map((t) => `${t.term}${t.original ? ` (${t.original})` : ''}：${t.explanation}`)
            .join('；')
      );
    }
    await onInsertNoteSnippet(insertTargetField, lines.join('\n'));
    setInsertFeedback('已插入笔记');
  };

  const handleStartFullTranslation = async (
    forceRefresh = false,
    preferredTargetMode?: ReaderViewMode
  ) => {
    if (typeof api.translateFullPaper !== 'function') {
      setTranslationError('当前运行环境未挂载全文翻译接口。');
      return;
    }
    const reqPaperId = meta.paper_id;
    setTranslationError(null);
    setFullTranslating(true);
    try {
      const result = await api.translateFullPaper(reqPaperId, {
        targetLang: translationTargetLang,
        style: translationStyle,
        forceRefresh,
      });
      if (activePaperIdRef.current !== reqPaperId) return;
      setTranslationCache(result);
      setRangeViewScope('all');
      setBilingualPage(1);
      if (result.segments.length > 0) {
        const nextMode =
          preferredTargetMode ?? (readerViewMode === 'original' ? 'translated' : readerViewMode);
        switchReaderViewMode(nextMode);
      }
    } catch (err) {
      if (activePaperIdRef.current === reqPaperId) {
        setTranslationError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setFullTranslating(false);
      }
    }
  };

  const handleTranslateRange = async () => {
    if (totalParagraphs === 0) {
      setTranslationError('当前文献没有可翻译的结构化段落。');
      return;
    }
    const start = Number(rangeStartInput);
    const end = Number(rangeEndInput);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end > totalParagraphs ||
      start > end
    ) {
      setTranslationError(
        `段落区间无效：请输入 1 到 ${totalParagraphs} 之间的有效起止段号，且起始段不可大于结束段。`
      );
      return;
    }
    if (typeof api.translateRange !== 'function') {
      setTranslationError('当前运行环境未挂载区间翻译接口。');
      return;
    }

    const reqPaperId = meta.paper_id;
    setTranslationError(null);
    setRangeTranslating(true);
    try {
      const result = await api.translateRange(reqPaperId, {
        startParagraph: start,
        endParagraph: end,
        targetLang: translationTargetLang,
        style: translationStyle,
        ...(end - start + 1 >= 3 ? { batchMaxChars: 1800 } : {}),
      });
      if (activePaperIdRef.current !== reqPaperId) return;
      setTranslationCache(result);
      setRangeViewScope('active_range');
      setBilingualPage(1);
      switchReaderViewMode(readerViewMode === 'translated' ? 'translated' : 'bilingual');
    } catch (err) {
      if (activePaperIdRef.current === reqPaperId) {
        setTranslationError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setRangeTranslating(false);
      }
    }
  };

  const handleApplyPresetCurrentPage = () => {
    const blocks =
      meta.source_type === 'pdf'
        ? pdfPageStructured.blocks
        : isRichStructuredDoc
          ? richDocStructured.blocks
          : mdOrTxtStructured.blocks;
    const indices = blocks
      .map((b) => b.paragraphIndex)
      .filter((n): n is number => typeof n === 'number' && n >= 1);
    if (indices.length > 0) {
      setRangeStartInput(String(Math.min(...indices)));
      setRangeEndInput(String(Math.max(...indices)));
    } else {
      setRangeStartInput('1');
      setRangeEndInput(String(Math.max(1, totalParagraphs)));
    }
  };

  const handleApplyPresetFullDoc = () => {
    setRangeStartInput('1');
    setRangeEndInput(String(Math.max(1, totalParagraphs)));
  };

  const handleCancelFullTranslation = async () => {
    if (typeof api.cancelFullPaperTranslation === 'function') {
      await api.cancelFullPaperTranslation(meta.paper_id);
    }
  };

  const handleTranslateCurrentPage = async () => {
    if (typeof api.translateSinglePage !== 'function') {
      setTranslationError('当前运行环境未挂载单页翻译接口。');
      return;
    }
    const pageText = cachedPageText.trim();
    if (!pageText) {
      setTranslationError(`第 ${currentPage} 页暂无可提取文本（可能为纯图片扫描页）。`);
      return;
    }
    const reqPaperId = meta.paper_id;
    setTranslationError(null);
    setPageTranslating(true);
    try {
      const updated = await api.translateSinglePage({
        paperId: reqPaperId,
        pageNumber: currentPage,
        pageText,
        targetLang: translationTargetLang,
        style: translationStyle,
      });
      if (activePaperIdRef.current !== reqPaperId) return;
      setTranslationCache(updated);
      switchReaderViewMode('bilingual');
    } catch (err) {
      if (activePaperIdRef.current === reqPaperId) {
        setTranslationError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activePaperIdRef.current === reqPaperId) {
        setPageTranslating(false);
      }
    }
  };

  const handleClearTranslationCache = async () => {
    const reqPaperId = meta.paper_id;
    if (typeof api.deletePaperTranslation === 'function') {
      await api.deletePaperTranslation(reqPaperId);
    }
    if (activePaperIdRef.current !== reqPaperId) return;
    setTranslationCache(null);
    setTranslationProgress(null);
    setTranslationError(null);
    switchReaderViewMode('original');
  };

  const handleCopyFallbackTranslatePrompt = async () => {
    const sample = (selectedText || cachedPageText || decodedTextContent || '').slice(0, 4000);
    const promptText = [
      `你是资深经济学学术翻译助手。请将以下论文内容翻译为${translationTargetLang === 'en' ? '规范学术英文' : '流畅严谨的简体中文'}，保留关键经济学与计量术语的英文对照：`,
      `论文：${meta.chinese_title || meta.title} (${meta.author}, ${meta.year})`,
      '',
      sample,
    ].join('\n');
    await api.writeClipboardText(promptText);
    setTranslationError('已复制学术翻译提示词到剪贴板，可直接粘贴到任意外部 AI 使用。');
  };

  const showBlindfoldOverlay = blindfoldActive && !isPeeking;
  const isChinesePaper =
    /[\u4e00-\u9fa5]/.test(meta.title) ||
    Boolean(meta.chinese_title && !/[a-zA-Z]/.test(meta.title));
  const officialLinks = useMemo(
    () => getOfficialSourceLinks(paperSources, isChinesePaper),
    [paperSources, isChinesePaper]
  );

  // R4: Same-source visible segments derived for both 译文 and 双语对照
  const visibleSegments = useMemo(
    () =>
      resolveVisibleTranslationSegments(translationCache, {
        scope: rangeViewScope,
        targetLang: translationTargetLang,
        style: translationStyle,
      }),
    [translationCache, rangeViewScope, translationTargetLang, translationStyle]
  );

  const totalSegmentPages = Math.max(1, Math.ceil(visibleSegments.length / SEGMENTS_PER_PAGE));
  const safeSegmentPage = Math.min(Math.max(1, bilingualPage), totalSegmentPages);
  const paginatedSegments = useMemo(() => {
    if (visibleSegments.length <= SEGMENTS_PER_PAGE) return visibleSegments;
    const startIdx = (safeSegmentPage - 1) * SEGMENTS_PER_PAGE;
    return visibleSegments.slice(startIdx, startIdx + SEGMENTS_PER_PAGE);
  }, [visibleSegments, safeSegmentPage]);

  const hasVisibleSegments = visibleSegments.length > 0;
  const currentPageTranslation = translationCache?.page_translations?.[currentPage] ?? null;
  const hasAnyCachedVariant = Boolean(
    translationCache &&
      (translationCache.segments.length > 0 ||
        Object.keys(translationCache.paragraph_translations ?? {}).length > 0 ||
        Object.keys(translationCache.paragraph_variants ?? {}).length > 0)
  );
  const hasAnyTranslation = hasVisibleSegments || hasAnyCachedVariant || Boolean(currentPageTranslation);
  const isPartialFullTranslation = Boolean(
    translationCache &&
      translationCache.total_segments > 0 &&
      !translationCache.is_complete &&
      translationCache.completed_segments > 0
  );
  const canTranslateText =
    hasSource &&
    Boolean(
      (effectiveExtractedText?.fullText && effectiveExtractedText.fullText.trim().length > 0) ||
        decodedTextContent.trim().length > 0 ||
        cachedPageText.trim().length > 0
    );

  const handleGlobalAnnotationClick = useCallback(
    (item: PaperAnnotationItem) => {
      handleAnnotationClick(item);
    },
    [handleAnnotationClick]
  );

  // Tablet / touch selectionchange debounced sync
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let timer: number | null = null;
    const onSelectionChange = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? '';
        if (text && sel?.anchorNode && scrollBodyRef.current?.contains(sel.anchorNode)) {
          handleReaderSelection();
        }
      }, 180);
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('selectionchange', onSelectionChange);
    };
  }, [handleReaderSelection]);

  // Persist lightweight per-tab reading snapshot so multi-tab switching restores page & zoom
  useEffect(() => {
    if (!onReadingSnapshotChange) return;
    onReadingSnapshotChange(meta.paper_id, {
      currentPage,
      zoomScale,
      readerViewMode,
    });
  }, [meta.paper_id, currentPage, zoomScale, readerViewMode, onReadingSnapshotChange]);

  // Step 2: Keyboard page turning, zoom, and annotation Undo/Redo (strictly guarding editable inputs & modals)
  useEffect(() => {
    if (typeof window === 'undefined' || !isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (showBlindfoldOverlay) return;
      const target = (e.target ?? document.activeElement) as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable ||
          target.getAttribute?.('role') === 'separator' ||
          target.closest?.('[role="dialog"], .modal-backdrop, .drawer-backdrop')
        ) {
          return;
        }
      }
      if (document.querySelector('.modal-backdrop, .drawer-backdrop')) {
        return;
      }

      // Ctrl/Cmd + Z / Shift+Z / Y -> Annotation Undo/Redo
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lowerKey = e.key.toLowerCase();
        if (lowerKey === 'z') {
          if (e.shiftKey) {
            if (annotationRedoStack.length > 0) {
              e.preventDefault();
              handleRedoAnnotation();
            }
          } else if (annotationUndoStack.length > 0) {
            e.preventDefault();
            handleUndoAnnotation();
          }
          return;
        }
        if (lowerKey === 'y' && annotationRedoStack.length > 0) {
          e.preventDefault();
          handleRedoAnnotation();
          return;
        }
        if ((e.key === '=' || e.key === '+') && meta.source_type === 'pdf' && hasSource) {
          e.preventDefault();
          setZoomScale((z) => Math.min(2.4, Math.round((z + 0.15) * 100) / 100));
          return;
        }
        if (e.key === '-' && meta.source_type === 'pdf' && hasSource) {
          e.preventDefault();
          setZoomScale((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100));
          return;
        }
        return;
      }

      if (e.altKey || e.shiftKey) return;

      const isPrev = e.key === 'ArrowLeft' || e.key === 'PageUp';
      const isNext = e.key === 'ArrowRight' || e.key === 'PageDown';
      if (!isPrev && !isNext) return;

      if (readerViewMode !== 'original' && totalSegmentPages > 1) {
        e.preventDefault();
        setBilingualPage((p) =>
          isPrev ? Math.max(1, p - 1) : Math.min(totalSegmentPages, p + 1)
        );
        scrollBodyRef.current?.scrollTo?.({ top: 0 });
        return;
      }

      if (hasSource && meta.source_type === 'pdf' && pdfPageCount > 1) {
        e.preventDefault();
        setCurrentPage((p) => (isPrev ? Math.max(1, p - 1) : Math.min(pdfPageCount, p + 1)));
        scrollBodyRef.current?.scrollTo?.({ top: 0 });
        return;
      }

      if (hasSource && isRichStructuredDoc && !structuredShowAll && structuredTotalPages > 1) {
        e.preventDefault();
        setCurrentPage((p) =>
          isPrev ? Math.max(1, p - 1) : Math.min(structuredTotalPages, p + 1)
        );
        scrollBodyRef.current?.scrollTo?.({ top: 0 });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    showBlindfoldOverlay,
    annotationUndoStack.length,
    annotationRedoStack.length,
    handleUndoAnnotation,
    handleRedoAnnotation,
    meta.source_type,
    hasSource,
    readerViewMode,
    totalSegmentPages,
    pdfPageCount,
    isRichStructuredDoc,
    structuredShowAll,
    structuredTotalPages,
    isActive,
  ]);

  const currentPageExtractedInfo = useMemo(() => {
    return effectiveExtractedText?.pages?.find((p) => p.pageNumber === currentPage) ?? null;
  }, [effectiveExtractedText, currentPage]);

  const currentPageVisionEntries = useMemo(() => {
    return visionCache?.pages?.[currentPage] ?? [];
  }, [visionCache, currentPage]);

  const handleRunVisionParse = useCallback(
    async (mode: 'full_page' | 'region_crop', region?: VisionCropRegion, forceRefresh = false) => {
      if (typeof api.parsePageVision !== 'function') {
        setVisionError('当前运行环境未挂载多模态视觉解析接口。');
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) {
        setVisionError('当前 PDF 页面画布尚未就绪，请稍候重试。');
        return;
      }
      const reqPaperId = meta.paper_id;
      setVisionError(null);
      setVisionFeedback(null);
      setVisionParsing(true);
      try {
        const captured = computeCanvasDHashAndBase64(canvas, region);
        const res = await api.parsePageVision({
          paperId: reqPaperId,
          pageNumber: currentPage,
          mode,
          imageBase64: captured.base64,
          mimeType: captured.mimeType,
          imageHash: captured.imageHash,
          ...(region ? { region } : {}),
          forceRefresh,
        });
        if (activePaperIdRef.current !== reqPaperId) return;
        setVisionCache(res.cache);
        setVisionFeedback(
          res.entry.reusedFromPage
            ? `检测到与第 ${res.entry.reusedFromPage} 页高度一致，已零消耗复用缓存结果`
            : `视觉识别完成（${res.entry.model}）并已永久写入本篇本地缓存`
        );
        await onRefreshState();
      } catch (err) {
        if (activePaperIdRef.current === reqPaperId) {
          setVisionError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (activePaperIdRef.current === reqPaperId) {
          setVisionParsing(false);
        }
      }
    },
    [api, meta.paper_id, currentPage, onRefreshState]
  );

  const estimatedFullTextChars = useMemo(() => {
    const raw = effectiveExtractedText?.fullText || decodedTextContent || '';
    return raw.trim().length;
  }, [effectiveExtractedText, decodedTextContent]);

  const estimatedFullRequests = Math.max(1, Math.ceil(estimatedFullTextChars / 2200));

  const secondaryBarsCollapsed = compactToolbar || focusReadingMode;

  return (
    <section
      className="paper-reader-shell"
      data-testid="paper-reader"
      data-reader-theme={effectivePreferences.theme}
      data-reader-font={effectivePreferences.fontFamily}
      style={
        {
          '--reader-font-size': `${effectivePreferences.fontSizePx}px`,
          '--reader-line-height': String(effectivePreferences.lineHeight),
        } as React.CSSProperties
      }
      aria-label="离线文献阅读器"
    >
      <div className="reader-toolbar">
        <div className="reader-toolbar-group">
          <span className="status-pill indigo">
            {hasSource ? `${meta.source_type.toUpperCase()} 原文` : '待补原文（预置阅读态）'}
          </span>

          {hasSource && meta.source_type === 'pdf' && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pdf-prev-page"
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                title="上一页（键盘快捷键：← 或 PageUp）"
              >
                上一页
              </button>
              <span data-testid="pdf-page-indicator" style={{ fontFamily: 'var(--font-mono)' }}>
                第 {currentPage} / {pdfPageCount} 页
              </span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pdf-next-page"
                disabled={currentPage >= pdfPageCount}
                onClick={() => setCurrentPage((p) => Math.min(pdfPageCount, p + 1))}
                title="下一页（键盘快捷键：→ 或 PageDown）"
              >
                下一页
              </button>

              <button
                type="button"
                className="btn btn-sm"
                data-testid="pdf-zoom-out"
                aria-label="缩小页面"
                onClick={() =>
                  setZoomScale((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))
                }
              >
                −
              </button>
              <span data-testid="pdf-zoom-indicator" style={{ fontFamily: 'var(--font-mono)' }}>
                {Math.round(zoomScale * 100)}%
              </span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pdf-zoom-in"
                aria-label="放大页面"
                onClick={() =>
                  setZoomScale((z) => Math.min(2.4, Math.round((z + 0.15) * 100) / 100))
                }
              >
                +
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pdf-vision-parse-page-btn"
                disabled={visionParsing}
                onClick={() => void handleRunVisionParse('full_page')}
                title="按需视觉精识当前页（还原乱码、博弈矩阵红蓝圈、坐标图与公式，一次识别永久本地缓存）"
              >
                {visionParsing ? '识图中...' : '🔍 视觉精识本页'}
              </button>
              <button
                type="button"
                className={`btn btn-sm ${visionCropActive ? 'btn-primary' : ''}`}
                data-testid="pdf-vision-crop-btn"
                aria-pressed={visionCropActive}
                disabled={visionParsing}
                onClick={() => {
                  setVisionCropActive((v) => !v);
                  setVisionCropDraft(null);
                }}
                title="框选局部识别：仅裁剪博弈矩阵/P-Q曲线/公式区块送入视觉模型，最省 Token"
              >
                {visionCropActive ? '取消框选' : '✂ 框选识图/表/公式'}
              </button>
            </>
          )}

          {hasSource && isRichStructuredDoc && structuredTotalPages > 1 && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="structured-prev-page"
                disabled={structuredShowAll || currentPage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              >
                {meta.source_type === 'epub' ? '上一章' : '上一节'}
              </button>
              <span data-testid="structured-page-indicator" style={{ fontFamily: 'var(--font-mono)' }}>
                {structuredShowAll
                  ? `全文 (${structuredTotalPages} 节)`
                  : `第 ${currentPage} / ${structuredTotalPages} ${meta.source_type === 'epub' ? '章' : '节'}`}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="structured-next-page"
                disabled={structuredShowAll || currentPage >= structuredTotalPages}
                onClick={() => setCurrentPage((p) => Math.min(structuredTotalPages, p + 1))}
              >
                {meta.source_type === 'epub' ? '下一章' : '下一节'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="structured-toggle-all"
                onClick={() => setStructuredShowAll((v) => !v)}
              >
                {structuredShowAll ? '分页阅读' : '展开全文'}
              </button>
            </>
          )}
        </div>

        <div className="reader-toolbar-group">
          {hasSource && (
            <div className="reader-translation-bar" data-testid="reader-translation-bar">
              <div className="reader-mode-segmented" role="group" aria-label="原文译文切换">
                <button
                  type="button"
                  className={`reader-mode-btn ${readerViewMode === 'original' ? 'active' : ''}`}
                  data-testid="reader-mode-original"
                  onClick={() => switchReaderViewMode('original')}
                >
                  原文
                </button>
                <button
                  type="button"
                  className={`reader-mode-btn ${readerViewMode === 'translated' ? 'active' : ''}`}
                  data-testid="reader-mode-translated"
                  disabled={!hasAnyTranslation && !canTranslateText}
                  onClick={() => switchReaderViewMode('translated')}
                  title={
                    hasAnyTranslation
                      ? '切换到已缓存的译文视图'
                      : '查看译文选项（绝不自动触发全文翻译消耗 Token）'
                  }
                >
                  译文
                </button>
                <button
                  type="button"
                  className={`reader-mode-btn ${readerViewMode === 'bilingual' ? 'active' : ''}`}
                  data-testid="reader-mode-bilingual"
                  disabled={!hasAnyTranslation && !canTranslateText}
                  onClick={() => switchReaderViewMode('bilingual')}
                  title={
                    hasAnyTranslation
                      ? '切换到双语对照视图'
                      : '查看双语翻译选项（绝不自动触发全文翻译消耗 Token）'
                  }
                >
                  双语对照
                </button>
              </div>

              <select
                aria-label="翻译风格"
                className="reader-mini-select"
                data-testid="reader-translate-style-select"
                value={translationStyle}
                onChange={(e) => setTranslationStyle(e.target.value as TranslationStyle)}
              >
                <option value="academic">学术直译</option>
                <option value="accessible">大一导读</option>
              </select>

              <select
                aria-label="目标语言"
                className="reader-mini-select"
                data-testid="reader-translate-lang-select"
                value={translationTargetLang}
                onChange={(e) => setTranslationTargetLang(e.target.value as 'zh-CN' | 'en')}
              >
                <option value="zh-CN">→ 中文</option>
                <option value="en">→ English</option>
              </select>

              {(meta.source_type === 'pdf' ||
                (isRichStructuredDoc && structuredTotalPages > 1)) &&
                canTranslateText && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    data-testid="reader-translate-page-btn"
                    disabled={pageTranslating || fullTranslating || rangeTranslating}
                    onClick={() => void handleTranslateCurrentPage()}
                    title="仅翻译当前所在页/章节，省 Token 且按页缓存"
                  >
                    {pageTranslating
                      ? '译页中...'
                      : meta.source_type === 'epub'
                        ? `译第${currentPage}章`
                        : `译第${currentPage}页`}
                  </button>
                )}

              {fullTranslating ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="reader-cancel-translate-btn"
                  onClick={() => void handleCancelFullTranslation()}
                >
                  停止（保留已译）
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  data-testid="reader-full-translate-btn"
                  disabled={!canTranslateText || pageTranslating || rangeTranslating}
                  onClick={() =>
                    void handleStartFullTranslation(!isPartialFullTranslation && hasAnyCachedVariant)
                  }
                >
                  {isPartialFullTranslation
                    ? `继续译完 (${translationCache?.completed_segments}/${translationCache?.total_segments})`
                    : hasAnyCachedVariant
                      ? '重译全文'
                      : '全文翻译'}
                </button>
              )}

              {hasAnyTranslation && !fullTranslating && !rangeTranslating && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="reader-clear-translation-btn"
                  onClick={() => void handleClearTranslationCache()}
                  title="清除本地缓存的译文文件"
                >
                  清除译文
                </button>
              )}
            </div>
          )}

          {hasSource && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="reader-replace-source-btn"
              onClick={() => void handleAttachViaPicker()}
              disabled={attaching}
            >
              {attaching ? '导入中...' : '更换原文'}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm ${compactToolbar ? 'btn-primary' : ''}`}
            data-testid="toggle-compact-toolbar-btn"
            aria-pressed={compactToolbar}
            onClick={toggleCompactToolbar}
            title="收起或展开护眼/区间翻译工具条以增大阅读视野"
          >
            {compactToolbar ? '展开工具条' : '精简工具条'}
          </button>
          {onToggleFocusReadingMode && (
            <button
              type="button"
              className={`btn btn-sm ${focusReadingMode ? 'btn-primary' : ''}`}
              data-testid="toggle-focus-reading-btn"
              aria-pressed={focusReadingMode}
              onClick={onToggleFocusReadingMode}
              title="专注阅读模式：最大化阅读视野（按 Esc 退出）"
            >
              {focusReadingMode ? '退出专注' : '⛶ 专注阅读'}
            </button>
          )}
          <button
            type="button"
            className={`btn btn-sm ${blindfoldActive ? 'btn-primary' : ''}`}
            data-testid="toggle-blindfold-btn"
            onClick={() => {
              const next = !blindfoldActive;
              onToggleBlindfold(next);
              setIsPeeking(false);
            }}
          >
            {blindfoldActive ? '退出默写遮罩' : '合上原文默写'}
          </button>
        </div>
      </div>

      {/* R6: 纸质批注与视宁护眼工具栏（精简/专注态通过 CSS 收起释放垂直视野，保持状态与热键可用） */}
      <div className={secondaryBarsCollapsed ? 'reader-secondary-bar-collapsed' : undefined}>
        <AnnotationToolbar
          preferences={effectivePreferences}
          annotationCount={effectiveAnnotations.items.length + effectiveFreeNotes.length}
          inkStrokeCount={effectiveInkStrokes.length}
          canUndo={annotationUndoStack.length > 0}
          canRedo={annotationRedoStack.length > 0}
          onUndo={handleUndoAnnotation}
          onRedo={handleRedoAnnotation}
          activeDrawTool={activeDrawTool}
          onSelectDrawTool={setActiveDrawTool}
          activeInkColor={activeInkColor}
          onSelectInkColor={setActiveInkColor}
          inkStrokeWidth={inkStrokeWidth}
          onSelectInkStrokeWidth={setInkStrokeWidth}
          penOnlyMode={penOnlyMode}
          onTogglePenOnlyMode={() => setPenOnlyMode((v) => !v)}
          onClearCurrentPageInk={handleClearCurrentPageInk}
          onUpdatePreferences={handleUpdatePreferences}
        />

        {/* R4: 指定段落范围翻译条 */}
        {hasSource && canTranslateText && totalParagraphs > 0 && (
          <div className="reader-range-bar" data-testid="range-translation-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>指定段落翻译</span>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span>第</span>
              <input
                type="number"
                className="reader-range-input"
                data-testid="range-start-input"
                aria-label="起始段号"
                min={1}
                max={totalParagraphs}
                value={rangeStartInput}
                onChange={(e) => setRangeStartInput(e.target.value)}
              />
              <span>~</span>
              <input
                type="number"
                className="reader-range-input"
                data-testid="range-end-input"
                aria-label="结束段号"
                min={1}
                max={totalParagraphs}
                value={rangeEndInput}
                onChange={(e) => setRangeEndInput(e.target.value)}
              />
              <span>段（共 {totalParagraphs} 段）</span>
            </label>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="range-preset-current-page"
              onClick={handleApplyPresetCurrentPage}
            >
              当前页
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="range-preset-full-doc"
              onClick={handleApplyPresetFullDoc}
            >
              全文
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              data-testid="translate-range-btn"
              disabled={rangeTranslating || fullTranslating || pageTranslating}
              onClick={() => void handleTranslateRange()}
            >
              {rangeTranslating ? '区间翻译中...' : '翻译区间'}
            </button>
          </div>

          {translationCache?.active_range && (
            <span
              data-testid="active-range-badge"
              style={{ fontSize: 11.5, color: 'var(--reader-text-secondary)' }}
            >
              当前区间：第 {translationCache.active_range.startParagraph}–
              {translationCache.active_range.endParagraph} 段
            </span>
          )}
        </div>
      )}
      </div>

      {(fullTranslating || rangeTranslating || translationError) && (
        <div
          className={`reader-translation-status-banner ${translationError ? 'error' : ''}`}
          data-testid="reader-translation-status-banner"
        >
          {fullTranslating || rangeTranslating ? (
            <span>
              正在调用应用内 AI 引擎分段翻译（
              {translationProgress
                ? `已完成 ${translationProgress.completedSegments} / ${translationProgress.totalSegments} 段`
                : '准备分段中...'}
              ），译完一段即自动落盘缓存，随时可中断续译。
            </span>
          ) : (
            <>
              <span>{translationError}</span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="reader-copy-fallback-translate-btn"
                onClick={() => void handleCopyFallbackTranslatePrompt()}
              >
                复制离线翻译提示词
              </button>
            </>
          )}
        </div>
      )}

      {blindfoldActive && isPeeking && (
        <div className="reader-peek-banner" data-testid="reader-peek-banner">
          <span>
            临时翻回原文查漏中（第 {currentStep || 5} 步）—— 查清后建议再次合上原文默写。
          </span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            data-testid="reclose-source-btn"
            onClick={() => setIsPeeking(false)}
          >
            再次合上原文
          </button>
        </div>
      )}

      <div
        ref={scrollBodyRef}
        className="reader-scroll-body"
        onClick={handleReaderContentClick}
        onMouseUp={handleReaderSelection}
        onKeyUp={handleReaderSelection}
      >
        {/* R7: PDF 舞台始终挂载，非原文模式仅 CSS 隐藏，保留 Canvas 位图免重绘 */}
        {hasSource && meta.source_type === 'pdf' && (
          <div
            className={`pdf-stage-wrap ${readerViewMode !== 'original' ? 'pdf-stage-hidden' : ''}`}
            data-testid="pdf-stage-wrap"
          >
            {effectiveExtractedText && effectiveExtractedText.hasTextLayer === false && (
              <div className="reader-scan-warning" data-testid="pdf-scan-warning">
                ⚠️ 扫描件提示：
                {effectiveExtractedText.warning ||
                  '未检测到可选中文本层，该 PDF 可能为扫描件图片，暂不支持内置 OCR，可结合右侧七栏笔记手动整理。'}
              </div>
            )}

            {effectiveExtractedText &&
              effectiveExtractedText.hasTextLayer !== false &&
              ((effectiveExtractedText.garbledPageCount ?? 0) > 0 ||
                currentPageExtractedInfo?.textQuality === 'garbled') && (
                <div className="reader-scan-warning" data-testid="pdf-garble-warning">
                  <span>
                    🛡️ 防浪费 Token 保护：
                    {currentPageExtractedInfo?.textQuality === 'garbled'
                      ? `当前第 ${currentPage} 页存在 PDF 字体编码乱码（乱码率 ${Math.round((currentPageExtractedInfo.garbleRatio ?? 0) * 100)}%），已自动拦截将该页乱码文本发送至 AI 模型。`
                      : effectiveExtractedText.warning ||
                        `检测到该 PDF 共有 ${effectiveExtractedText.garbledPageCount} 页存在字体编码乱码，已自动开启 AI 文本发送保护。`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    style={{ marginLeft: 8 }}
                    disabled={visionParsing}
                    onClick={() => void handleRunVisionParse('full_page')}
                  >
                    🔍 立即视觉还原本页
                  </button>
                </div>
              )}

            <div className="pdf-stage-with-margins">
              {/* 原文左侧页边自由批注槽 */}
              <div className="pdf-margin-rail left" data-testid="pdf-margin-left">
                {effectivePreferences.showAnnotations &&
                  effectiveFreeNotes
                    .filter(
                      (n) =>
                        n.anchorSpace === 'margin_left' &&
                        n.pageNumber === currentPage &&
                        n.paragraphIndex === undefined
                    )
                    .map((pin) => (
                      <div
                        key={pin.id}
                        className="margin-note-chip"
                        data-hl-color={pin.color}
                        data-testid={`free-note-pin-${pin.id}`}
                      >
                        <span>{pin.text}</span>
                        <button
                          type="button"
                          className="annotation-delete-mini-btn"
                          data-testid={`delete-free-note-${pin.id}`}
                          aria-label="删除页边批注"
                          onClick={() => handleDeleteFreeNote(pin.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                <button
                  type="button"
                  className="para-mini-action-btn"
                  data-testid="pdf-add-margin-left-btn"
                  onClick={() =>
                    setPendingPdfPin({ anchorSpace: 'margin_left', x: 0.05, y: 0.2, text: '' })
                  }
                >
                  + 左批
                </button>
              </div>

              <div
                className="pdf-canvas-frame"
                style={{ display: pdfRenderStatus === 'fallback' ? 'none' : 'inline-block' }}
              >
                <canvas ref={canvasRef} className="pdf-canvas-el" data-testid="pdf-canvas" />
                <InkOverlayCanvas
                  paperId={meta.paper_id}
                  anchorSpace="pdf_page"
                  pageNumber={currentPage}
                  strokes={effectiveInkStrokes.filter(
                    (s) => s.anchorSpace === 'pdf_page' && s.pageNumber === currentPage
                  )}
                  activeTool={activeDrawTool}
                  activeColor={activeInkColor}
                  strokeWidth={inkStrokeWidth}
                  penOnlyMode={penOnlyMode}
                  visible={effectivePreferences.showAnnotations}
                  testId="pdf-ink-overlay"
                  onAddStroke={handleAddInkStroke}
                  onEraseStrokes={handleEraseInkStrokes}
                  onDropFreePin={(x, y) =>
                    setPendingPdfPin({ anchorSpace: 'pdf_page', x, y, text: '' })
                  }
                />
                {visionCropActive && (
                  <div
                    className="pdf-vision-crop-overlay"
                    data-testid="pdf-vision-crop-overlay"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      const w = Math.max(1, rect.width || 600);
                      const h = Math.max(1, rect.height || 400);
                      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
                      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
                      const nextDraft = { startX: x, startY: y, curX: x, curY: y };
                      visionCropDraftRef.current = nextDraft;
                      setVisionCropDraft(nextDraft);
                    }}
                    onPointerMove={(e) => {
                      const prev = visionCropDraftRef.current;
                      if (!prev) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const w = Math.max(1, rect.width || 600);
                      const h = Math.max(1, rect.height || 400);
                      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
                      const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
                      const nextDraft = { ...prev, curX: x, curY: y };
                      visionCropDraftRef.current = nextDraft;
                      setVisionCropDraft(nextDraft);
                    }}
                    onPointerUp={() => {
                      const finalDraft = visionCropDraftRef.current;
                      visionCropDraftRef.current = null;
                      setVisionCropDraft(null);
                      setVisionCropActive(false);
                      if (!finalDraft) return;
                      const x = Math.min(finalDraft.startX, finalDraft.curX);
                      const y = Math.min(finalDraft.startY, finalDraft.curY);
                      const w = Math.abs(finalDraft.curX - finalDraft.startX);
                      const h = Math.abs(finalDraft.curY - finalDraft.startY);
                      if (w >= 0.03 && h >= 0.03) {
                        void handleRunVisionParse('region_crop', { x, y, w, h });
                      }
                    }}
                  >
                    {visionCropDraft && (
                      <div
                        className="pdf-vision-crop-box"
                        style={{
                          left: `${Math.min(visionCropDraft.startX, visionCropDraft.curX) * 100}%`,
                          top: `${Math.min(visionCropDraft.startY, visionCropDraft.curY) * 100}%`,
                          width: `${Math.abs(visionCropDraft.curX - visionCropDraft.startX) * 100}%`,
                          height: `${Math.abs(visionCropDraft.curY - visionCropDraft.startY) * 100}%`,
                        }}
                      />
                    )}
                  </div>
                )}
                {effectivePreferences.showAnnotations &&
                  effectiveFreeNotes
                    .filter(
                      (n) => n.anchorSpace === 'pdf_page' && n.pageNumber === currentPage
                    )
                    .map((pin) => (
                      <div
                        key={pin.id}
                        className="pdf-free-note-pin"
                        data-hl-color={pin.color}
                        data-testid={`free-note-pin-${pin.id}`}
                        style={{
                          left: `${Math.round(pin.x * 1000) / 10}%`,
                          top: `${Math.round(pin.y * 1000) / 10}%`,
                        }}
                      >
                        <span className="pdf-pin-text">📌 {pin.text}</span>
                        <button
                          type="button"
                          className="annotation-delete-mini-btn"
                          data-testid={`delete-free-note-${pin.id}`}
                          aria-label="删除自由批注"
                          onClick={() => handleDeleteFreeNote(pin.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
              </div>

              {/* 原文右侧页边自由批注槽 */}
              <div className="pdf-margin-rail right" data-testid="pdf-margin-right">
                {effectivePreferences.showAnnotations &&
                  effectiveFreeNotes
                    .filter(
                      (n) =>
                        n.anchorSpace === 'margin_right' &&
                        n.pageNumber === currentPage &&
                        n.paragraphIndex === undefined
                    )
                    .map((pin) => (
                      <div
                        key={pin.id}
                        className="margin-note-chip"
                        data-hl-color={pin.color}
                        data-testid={`free-note-pin-${pin.id}`}
                      >
                        <span>{pin.text}</span>
                        <button
                          type="button"
                          className="annotation-delete-mini-btn"
                          data-testid={`delete-free-note-${pin.id}`}
                          aria-label="删除页边批注"
                          onClick={() => handleDeleteFreeNote(pin.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                <button
                  type="button"
                  className="para-mini-action-btn"
                  data-testid="pdf-add-margin-right-btn"
                  onClick={() =>
                    setPendingPdfPin({ anchorSpace: 'margin_right', x: 0.95, y: 0.2, text: '' })
                  }
                >
                  + 右批
                </button>
              </div>
            </div>

            {pendingPdfPin && (
              <form
                className="margin-note-inline-form"
                data-testid="pdf-free-pin-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = pendingPdfPin.text.trim();
                  if (!trimmed) return;
                  handleAddFreeNote({
                    paper_id: meta.paper_id,
                    anchorSpace: pendingPdfPin.anchorSpace,
                    pageNumber: currentPage,
                    x: pendingPdfPin.x,
                    y: pendingPdfPin.y,
                    color: effectivePreferences.highlightColor,
                    text: trimmed,
                  });
                  setPendingPdfPin(null);
                }}
              >
                <span style={{ fontSize: 12, fontWeight: 600 }}>
                  {pendingPdfPin.anchorSpace === 'pdf_page'
                    ? `页内自由便签（第 ${currentPage} 页）`
                    : pendingPdfPin.anchorSpace === 'margin_left'
                      ? `左侧页边批注（第 ${currentPage} 页）`
                      : `右侧页边批注（第 ${currentPage} 页）`}
                </span>
                <input
                  type="text"
                  className="input-control"
                  style={{ flex: 1, minHeight: 28, padding: '4px 8px', fontSize: 12.5 }}
                  data-testid="pdf-free-pin-input"
                  placeholder="输入批注内容（如：此格为纳什均衡双圈）..."
                  value={pendingPdfPin.text}
                  onChange={(e) =>
                    setPendingPdfPin((p) => (p ? { ...p, text: e.target.value } : null))
                  }
                  autoFocus
                />
                <button
                  type="submit"
                  className="btn btn-sm btn-primary"
                  data-testid="pdf-free-pin-submit"
                >
                  贴上批注
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setPendingPdfPin(null)}
                >
                  取消
                </button>
              </form>
            )}

            {(visionError || visionFeedback || currentPageVisionEntries.length > 0) && (
              <div className="pdf-vision-result-card" data-testid="pdf-vision-result-card">
                <div className="pdf-vision-result-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 13 }}>
                      🔍 多模态视觉精识结果（第 {currentPage} 页）
                    </strong>
                    {visionFeedback && (
                      <span className="status-pill sage" style={{ fontSize: 11 }}>
                        {visionFeedback}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={visionParsing}
                    onClick={() => void handleRunVisionParse('full_page', undefined, true)}
                  >
                    重识本页
                  </button>
                </div>

                {visionError && (
                  <div style={{ fontSize: 12.5, color: 'var(--color-crimson)' }}>{visionError}</div>
                )}

                {currentPageVisionEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="pdf-vision-entry-box"
                    data-testid={`pdf-vision-entry-${entry.id}`}
                  >
                    <div className="pdf-vision-result-header">
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className="status-pill indigo">
                          {entry.mode === 'region_crop' ? '✂ 局部框选识别' : '整页识别'}
                        </span>
                        {entry.reusedFromPage && (
                          <span className="status-pill sage">
                            复用第 {entry.reusedFromPage} 页（0 Token）
                          </span>
                        )}
                        {entry.detectedElements.map((kind) => (
                          <span key={kind} className="tag-chip">
                            {VISION_ELEMENT_LABELS[kind] ?? kind}
                          </span>
                        ))}
                        <span style={{ fontSize: 11, color: 'var(--reader-text-muted)' }}>
                          {entry.provider} · {entry.model}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void api.writeClipboardText(entry.markdown)}
                        >
                          复制
                        </button>
                        {onInsertNoteSnippet && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid={`vision-insert-note-${entry.id}`}
                            onClick={() =>
                              void onInsertNoteSnippet(
                                'mechanism_or_identification',
                                `【第 ${currentPage} 页视觉精识】\n${entry.markdown}`
                              )
                            }
                          >
                            插入右侧笔记
                          </button>
                        )}
                      </div>
                    </div>
                    <div
                      className="pdf-vision-markdown"
                      dangerouslySetInnerHTML={{
                        __html: renderMarkdownWithKatex(entry.markdown),
                      }}
                    />
                  </div>
                ))}
              </div>
            )}

            <div className="pdf-text-fallback-card" data-testid="pdf-text-content">
              <div className="pdf-structured-header">
                <span>
                  结构化可划词文本（第 {currentPage} 页）
                  {pdfRenderMessage ? ` · ${pdfRenderMessage}` : ''}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid="pdf-text-toggle-btn"
                  onClick={() => setPdfTextExpanded((v) => !v)}
                >
                  {pdfTextExpanded ? '收起文本层' : '展开文本层'}
                </button>
              </div>

              {pdfTextExpanded &&
                (pdfPageStructured.blocks.length > 0 ? (
                  <StructuredTextLayer
                    blocks={pdfPageStructured.blocks}
                    footnotes={pdfPageStructured.footnotes}
                    pageNumberLabel={pdfPageStructured.pageNumberLabel}
                    renderMode="plain_text"
                    annotations={effectiveAnnotations.items}
                    showAnnotations={effectivePreferences.showAnnotations}
                    pulsedAnnotationId={pulsedAnnotationId}
                    target="source_text"
                    onAnnotationClick={handleGlobalAnnotationClick}
                    onDeleteAnnotation={handleDeleteAnnotation}
                    paperId={meta.paper_id}
                    inkStrokes={effectiveInkStrokes}
                    freeNotes={effectiveFreeNotes}
                    activeDrawTool={activeDrawTool}
                    activeInkColor={activeInkColor}
                    inkStrokeWidth={inkStrokeWidth}
                    penOnlyMode={penOnlyMode}
                    defaultNoteColor={effectivePreferences.highlightColor}
                    onAddInkStroke={handleAddInkStroke}
                    onEraseInkStrokes={handleEraseInkStrokes}
                    onAddFreeNote={handleAddFreeNote}
                    onDeleteFreeNote={handleDeleteFreeNote}
                  />
                ) : (
                  <div>
                    {'该页暂无可提取文本，请翻页或对照右侧七栏笔记记录要点。'}
                  </div>
                ))}
            </div>
          </div>
        )}

        {!hasSource ? (
          <div
            className={`reader-empty-source-card ${draggingOverEmpty ? 'dragging' : ''}`}
            data-testid="reader-empty-source-card"
            onDragOver={(e) => {
              e.preventDefault();
              setDraggingOverEmpty(true);
            }}
            onDragLeave={() => setDraggingOverEmpty(false)}
            onDrop={(e) => void handleDropAttach(e)}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                gap: 10,
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: 18 }}>
                  {meta.chinese_title || meta.title}
                </h2>
                {meta.chinese_title && (
                  <div
                    style={{
                      fontSize: 13,
                      color: 'var(--reader-text-secondary)',
                      marginTop: 2,
                    }}
                  >
                    {meta.title}
                  </div>
                )}
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--reader-text-secondary)',
                    marginTop: 4,
                  }}
                >
                  {meta.author} · {meta.year} · {meta.journal || '经济学经典文献'} · 数学门槛：
                  {meta.math_level || '低'}
                </div>
              </div>
              <span className="status-pill amber">尚无本地原文</span>
            </div>

            {meta.tags.length > 0 && (
              <div className="tag-row">
                {meta.tags.map((tag) => (
                  <span key={tag} className="tag-chip">
                    {tag}
                  </span>
                ))}
              </div>
            )}

            <div
              style={{
                background: 'var(--reader-input-bg)',
                border: '1px solid var(--reader-border)',
                borderRadius: 'var(--radius-sm)',
                padding: '12px 14px',
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--reader-accent)',
                  marginBottom: 4,
                }}
              >
                推荐理由与导读摘要
              </div>
              <div style={{ fontSize: 13.5, lineHeight: 1.65 }}>
                {meta.reason || '暂无摘要说明，可直接导入本地 PDF / Markdown / TXT 原文开始精读。'}
              </div>
            </div>

            <div
              style={{
                background: 'var(--reader-input-bg)',
                border: '1px solid var(--reader-border)',
                borderRadius: 'var(--radius-sm)',
                padding: '12px 14px',
              }}
            >
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--color-sage)',
                  marginBottom: 4,
                }}
              >
                官方免费获取提示
              </div>
              <div
                style={{
                  fontSize: 13,
                  color: 'var(--reader-text-secondary)',
                  marginBottom: 10,
                }}
              >
                {meta.free_access_hint ||
                  '可通过 AEA、NBER、SSRN、IDEAS/RePEc 或学校图书馆数据库检索获取 PDF。'}
              </div>
              <div className="reader-source-links-grid">
                {officialLinks.map((src) => (
                  <button
                    key={src.url}
                    type="button"
                    className="reader-source-link-btn"
                    onClick={() => void api.openSafeExternal(src.url)}
                  >
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 600,
                        color: 'var(--reader-accent)',
                      }}
                    >
                      {src.name} ↗
                    </span>
                    <span style={{ fontSize: 11, color: 'var(--reader-text-muted)' }}>
                      {src.access}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="reader-import-source-btn"
                onClick={() => void handleAttachViaPicker()}
                disabled={attaching}
              >
                {attaching ? '正在导入原文...' : '导入本地 PDF / MD / TXT / DOCX / EPUB'}
              </button>
              <span style={{ fontSize: 12, color: 'var(--reader-text-muted)' }}>
                也可直接把 PDF / MD / TXT / DOCX / EPUB 文件拖入此处；右栏笔记与上方五步计时器此刻已可直接使用。
              </span>
            </div>

            {attachError && (
              <div style={{ fontSize: 12.5, color: 'var(--color-crimson)' }}>{attachError}</div>
            )}
          </div>
        ) : (readerViewMode === 'translated' || readerViewMode === 'bilingual') && !hasAnyTranslation ? (
          <div className="reader-empty-source-card" data-testid="reader-translation-empty-guide">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>
                {readerViewMode === 'bilingual' ? '双语对照视图（尚未生成译文）' : '译文视图（尚未生成译文）'}
              </h3>
              <span className="status-pill sage">省 Token 保护已启用</span>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--reader-text-secondary)', lineHeight: 1.65 }}>
              为避免切换标签时误发全篇请求消耗大量 Token，当前不会自动调用 AI。请按需选择更省钱的翻译范围：
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {(meta.source_type === 'pdf' || (isRichStructuredDoc && structuredTotalPages > 1)) &&
                canTranslateText && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    data-testid="empty-guide-translate-page-btn"
                    disabled={pageTranslating || fullTranslating || rangeTranslating}
                    onClick={() => void handleTranslateCurrentPage()}
                  >
                    {pageTranslating
                      ? '译页中...'
                      : `推荐：仅译当前第 ${currentPage} ${meta.source_type === 'epub' ? '章' : '页'}（最省 Token）`}
                  </button>
                )}
              {totalParagraphs > 0 && canTranslateText && (
                <button
                  type="button"
                  className="btn"
                  data-testid="empty-guide-translate-range-btn"
                  disabled={rangeTranslating || fullTranslating || pageTranslating}
                  onClick={() => void handleTranslateRange()}
                >
                  翻译当前选定区间（第 {rangeStartInput}~{rangeEndInput} 段）
                </button>
              )}
              {canTranslateText && (
                <button
                  type="button"
                  className="btn"
                  data-testid="empty-guide-translate-full-btn"
                  disabled={fullTranslating || pageTranslating || rangeTranslating}
                  onClick={() => void handleStartFullTranslation(false, readerViewMode)}
                >
                  确认全文翻译（约 {estimatedFullTextChars} 字 · 约 {estimatedFullRequests} 次请求）
                </button>
              )}
              <button
                type="button"
                className="btn"
                onClick={() => switchReaderViewMode('original')}
              >
                返回原文
              </button>
            </div>
          </div>
        ) : readerViewMode === 'translated' && hasAnyTranslation ? (
          <div className="reader-translated-shell" data-testid="reader-translated-view">
            <div className="reader-translated-meta-bar">
              <span>
                {hasVisibleSegments
                  ? `译文视图 · ${translationStyle === 'accessible' ? '大一导读风格' : '学术直译'} · ${translationCache?.provider ?? ''} (${translationCache?.model ?? ''}) · 显示 ${visibleSegments.length} 段`
                  : currentPageTranslation
                    ? `第 ${currentPage} 页译文 · ${currentPageTranslation.provider} (${currentPageTranslation.model})`
                    : `当前所选风格/语言暂无已译段落`}
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {translationCache?.active_range && (
                  <div className="reader-mode-segmented" role="group" aria-label="区间展示范围">
                    <button
                      type="button"
                      className={`reader-mode-btn ${rangeViewScope === 'active_range' ? 'active' : ''}`}
                      data-testid="range-scope-active-btn"
                      onClick={() => {
                        setRangeViewScope('active_range');
                        setBilingualPage(1);
                      }}
                    >
                      仅看所选区间
                    </button>
                    <button
                      type="button"
                      className={`reader-mode-btn ${rangeViewScope === 'all' ? 'active' : ''}`}
                      data-testid="range-scope-all-btn"
                      onClick={() => {
                        setRangeViewScope('all');
                        setBilingualPage(1);
                      }}
                    >
                      全部已译段落
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => switchReaderViewMode('bilingual')}
                >
                  切到双语对照
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => switchReaderViewMode('original')}
                >
                  切回原文
                </button>
              </div>
            </div>

            {hasVisibleSegments ? (
              <>
                <div className="translated-segments-list">
                  {paginatedSegments.map((seg) => (
                    <MemoizedTranslatedSegment
                      key={seg.paragraphIndex ?? seg.index}
                      seg={seg}
                      annotations={effectiveAnnotations.items}
                      showAnnotations={effectivePreferences.showAnnotations}
                      pulsedAnnotationId={pulsedAnnotationId}
                      onAnnotationClick={handleGlobalAnnotationClick}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  ))}
                </div>
                {totalSegmentPages > 1 && (
                  <div className="bilingual-pagination-bar">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safeSegmentPage <= 1}
                      onClick={() => setBilingualPage((p) => Math.max(1, p - 1))}
                    >
                      上一组段落
                    </button>
                    <span>
                      第 {safeSegmentPage} / {totalSegmentPages} 组
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safeSegmentPage >= totalSegmentPages}
                      onClick={() => setBilingualPage((p) => Math.min(totalSegmentPages, p + 1))}
                    >
                      下一组段落
                    </button>
                  </div>
                )}
              </>
            ) : currentPageTranslation ? (
              <article className="reader-txt-prose">
                <AnnotatableTextBlock
                  text={currentPageTranslation.translated}
                  renderMode="plain_text"
                  target="translated"
                  paragraphIndex={currentPage}
                  annotations={effectiveAnnotations.items.filter(
                    (a) => a.target === 'translated'
                  )}
                  showAnnotations={effectivePreferences.showAnnotations}
                  pulsedAnnotationId={pulsedAnnotationId}
                  onAnnotationClick={handleGlobalAnnotationClick}
                  onDeleteAnnotation={handleDeleteAnnotation}
                />
              </article>
            ) : (
              <div className="reader-empty-source-card">
                <p style={{ margin: 0 }}>
                  当前切换的语言/翻译风格尚无缓存段落，请点击上方「翻译区间」或「全文翻译」。
                </p>
              </div>
            )}
          </div>
        ) : readerViewMode === 'bilingual' && hasAnyTranslation ? (
          <div className="reader-bilingual-shell" data-testid="reader-bilingual-view">
            <div className="reader-translated-meta-bar">
              <span>
                双语对照模式（与纯译文同源同步 · 缓存于本篇独立目录）
              </span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {translationCache?.active_range && (
                  <div className="reader-mode-segmented" role="group" aria-label="区间展示范围">
                    <button
                      type="button"
                      className={`reader-mode-btn ${rangeViewScope === 'active_range' ? 'active' : ''}`}
                      data-testid="range-scope-active-btn"
                      onClick={() => {
                        setRangeViewScope('active_range');
                        setBilingualPage(1);
                      }}
                    >
                      仅看所选区间
                    </button>
                    <button
                      type="button"
                      className={`reader-mode-btn ${rangeViewScope === 'all' ? 'active' : ''}`}
                      data-testid="range-scope-all-btn"
                      onClick={() => {
                        setRangeViewScope('all');
                        setBilingualPage(1);
                      }}
                    >
                      全部已译段落
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => switchReaderViewMode('original')}
                >
                  切回原文
                </button>
              </div>
            </div>

            {hasVisibleSegments ? (
              <>
                <div className="bilingual-segments-list">
                  {paginatedSegments.map((seg) => (
                    <MemoizedBilingualRow
                      key={seg.paragraphIndex ?? seg.index}
                      seg={seg}
                      annotations={effectiveAnnotations.items}
                      showAnnotations={effectivePreferences.showAnnotations}
                      pulsedAnnotationId={pulsedAnnotationId}
                      onAnnotationClick={handleGlobalAnnotationClick}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  ))}
                </div>
                {totalSegmentPages > 1 && (
                  <div className="bilingual-pagination-bar">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safeSegmentPage <= 1}
                      onClick={() => setBilingualPage((p) => Math.max(1, p - 1))}
                    >
                      上一组段落
                    </button>
                    <span>
                      第 {safeSegmentPage} / {totalSegmentPages} 组
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={safeSegmentPage >= totalSegmentPages}
                      onClick={() => setBilingualPage((p) => Math.min(totalSegmentPages, p + 1))}
                    >
                      下一组段落
                    </button>
                  </div>
                )}
              </>
            ) : currentPageTranslation ? (
              <div className="bilingual-segments-list">
                <div className="bilingual-segment-row" data-testid="bilingual-page-row">
                  <div className="bilingual-col source">
                    <div className="bilingual-col-tag">原文 · 第 {currentPage} 页</div>
                    <AnnotatableTextBlock
                      className="bilingual-col-body"
                      text={currentPageTranslation.source}
                      renderMode="plain_text"
                      target="bilingual_source"
                      pageNumber={currentPage}
                      paragraphIndex={currentPage}
                      annotations={effectiveAnnotations.items.filter(
                        (a) =>
                          a.target === 'bilingual_source' &&
                          (a.pageNumber === currentPage || a.paragraphIndex === currentPage)
                      )}
                      showAnnotations={effectivePreferences.showAnnotations}
                      pulsedAnnotationId={pulsedAnnotationId}
                      onAnnotationClick={handleGlobalAnnotationClick}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  </div>
                  <div className="bilingual-col target">
                    <div className="bilingual-col-tag">译文 · 第 {currentPage} 页</div>
                    <AnnotatableTextBlock
                      className="bilingual-col-body"
                      text={currentPageTranslation.translated}
                      renderMode="plain_text"
                      target="bilingual_target"
                      pageNumber={currentPage}
                      paragraphIndex={currentPage}
                      annotations={effectiveAnnotations.items.filter(
                        (a) =>
                          a.target === 'bilingual_target' &&
                          (a.pageNumber === currentPage || a.paragraphIndex === currentPage)
                      )}
                      showAnnotations={effectivePreferences.showAnnotations}
                      pulsedAnnotationId={pulsedAnnotationId}
                      onAnnotationClick={handleGlobalAnnotationClick}
                      onDeleteAnnotation={handleDeleteAnnotation}
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="reader-empty-source-card">
                <p style={{ margin: 0 }}>
                  当前切换的语言/翻译风格尚无缓存段落，请点击上方「翻译区间」或「全文翻译」。
                </p>
              </div>
            )}
          </div>
        ) : meta.source_type === 'pdf' ? null : meta.source_type === 'md' ? (
          <article className="reader-markdown-prose" data-testid="markdown-reader-content">
            {mdOrTxtStructured.blocks.length > 0 ? (
              <StructuredTextLayer
                blocks={mdOrTxtStructured.blocks}
                footnotes={mdOrTxtStructured.footnotes}
                pageNumberLabel={mdOrTxtStructured.pageNumberLabel}
                renderMode="rich_markdown"
                renderHtml={renderMarkdownWithKatex}
                annotations={effectiveAnnotations.items}
                showAnnotations={effectivePreferences.showAnnotations}
                pulsedAnnotationId={pulsedAnnotationId}
                target="source_text"
                onAnnotationClick={handleGlobalAnnotationClick}
                onDeleteAnnotation={handleDeleteAnnotation}
                paperId={meta.paper_id}
                inkStrokes={effectiveInkStrokes}
                freeNotes={effectiveFreeNotes}
                activeDrawTool={activeDrawTool}
                activeInkColor={activeInkColor}
                inkStrokeWidth={inkStrokeWidth}
                penOnlyMode={penOnlyMode}
                defaultNoteColor={effectivePreferences.highlightColor}
                onAddInkStroke={handleAddInkStroke}
                onEraseInkStrokes={handleEraseInkStrokes}
                onAddFreeNote={handleAddFreeNote}
                onDeleteFreeNote={handleDeleteFreeNote}
              />
            ) : (
              'Markdown 内容为空。'
            )}
          </article>
        ) : meta.source_type === 'txt' ? (
          <article className="reader-txt-prose" data-testid="txt-reader-content">
            {mdOrTxtStructured.blocks.length > 0 ? (
              <StructuredTextLayer
                blocks={mdOrTxtStructured.blocks}
                footnotes={mdOrTxtStructured.footnotes}
                pageNumberLabel={mdOrTxtStructured.pageNumberLabel}
                renderMode="plain_text"
                annotations={effectiveAnnotations.items}
                showAnnotations={effectivePreferences.showAnnotations}
                pulsedAnnotationId={pulsedAnnotationId}
                target="source_text"
                onAnnotationClick={handleGlobalAnnotationClick}
                onDeleteAnnotation={handleDeleteAnnotation}
              />
            ) : (
              '文本内容为空。'
            )}
          </article>
        ) : isRichStructuredDoc ? (
          richDocStructured.blocks.length > 0 ? (
            <article
              className="reader-markdown-prose"
              data-testid={`${meta.source_type}-reader-content`}
            >
              <StructuredTextLayer
                blocks={richDocStructured.blocks}
                footnotes={richDocStructured.footnotes}
                pageNumberLabel={richDocStructured.pageNumberLabel}
                renderMode="rich_markdown"
                renderHtml={renderMarkdownWithKatex}
                annotations={effectiveAnnotations.items}
                showAnnotations={effectivePreferences.showAnnotations}
                pulsedAnnotationId={pulsedAnnotationId}
                target="source_text"
                onAnnotationClick={handleGlobalAnnotationClick}
                onDeleteAnnotation={handleDeleteAnnotation}
              />
            </article>
          ) : (
            <div
              className="reader-empty-source-card"
              data-testid={`${meta.source_type}-reader-empty`}
            >
              <h3 style={{ margin: 0 }}>{meta.source_type.toUpperCase()} 文档暂无可提取正文</h3>
              <p style={{ margin: 0, color: 'var(--reader-text-secondary)' }}>
                {effectiveExtractedText?.warning ||
                  '请确认文件为标准未加密的 DOCX/EPUB 格式，或尝试更换原文。'}
              </p>
            </div>
          )
        ) : (
          <div className="reader-empty-source-card">
            <h3 style={{ margin: 0 }}>暂不支持直接渲染 {meta.source_type.toUpperCase()}</h3>
            <p style={{ margin: 0, color: 'var(--reader-text-secondary)' }}>
              {effectiveExtractedText?.warning || '阅读器重点支持 PDF、Markdown、DOCX、EPUB 与 TXT 文献。'}
            </p>
          </div>
        )}

        {selectedText && (
          <div
            className="selection-popover-wrapper"
            data-testid="selection-popover-bar"
            onMouseUp={(e) => e.stopPropagation()}
            onKeyUp={(e) => e.stopPropagation()}
          >
            <div className="selection-popover-bar">
              <span
                style={{
                  color: 'var(--reader-text-secondary)',
                  maxWidth: 160,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                已选：{selectedText}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="selection-highlight-btn"
                onClick={() =>
                  void handleCreateAnnotation({ color: effectivePreferences.highlightColor })
                }
              >
                高亮
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="selection-annotate-btn"
                onClick={() => {
                  setAnnotationColorDraft(effectivePreferences.highlightColor);
                  setAnnotationBubbleOpen((v) => !v);
                }}
              >
                批注
              </button>
              <button
                type="button"
                className="btn btn-sm"
                data-testid="selection-copy-btn"
                onClick={() => void handleCopySelection()}
              >
                {copyFeedback || '复制'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="selection-translate-btn"
                disabled={selectionTranslating}
                onClick={() => void handleTranslateSelection()}
              >
                {selectionTranslating ? '翻译中...' : '译词 / 术语'}
              </button>
            </div>

            {annotationBubbleOpen && (
              <div className="annotation-note-popover" data-testid="annotation-note-popover">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <strong style={{ fontSize: 12.5 }}>添加纸质批注</strong>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {ANNOTATION_COLOR_OPTIONS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`hl-color-swatch ${annotationColorDraft === c.id ? 'active' : ''}`}
                        data-hl-color={c.id}
                        aria-label={`批注颜色${c.label}`}
                        onClick={() => setAnnotationColorDraft(c.id)}
                      />
                    ))}
                  </div>
                </div>
                <textarea
                  className="annotation-note-textarea"
                  data-testid="annotation-note-input"
                  placeholder="写下你的精读批注、推导或疑问..."
                  value={annotationNoteDraft}
                  onChange={(e) => setAnnotationNoteDraft(e.target.value)}
                />
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <select
                    aria-label="关联右侧笔记栏目"
                    className="reader-mini-select"
                    data-testid="annotation-link-field-select"
                    value={annotationLinkFieldDraft}
                    onChange={(e) =>
                      setAnnotationLinkFieldDraft(
                        e.target.value as CoreNoteFieldKey | 'other_text' | ''
                      )
                    }
                  >
                    <option value="">仅保存正文批注（不关联右栏）</option>
                    {NOTE_LINK_FIELD_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        同步至：{opt.label}
                      </option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setAnnotationBubbleOpen(false)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      data-testid="save-annotation-btn"
                      onClick={() =>
                        void handleCreateAnnotation({
                          color: annotationColorDraft,
                          noteText: annotationNoteDraft,
                          ...(annotationLinkFieldDraft
                            ? { linkedNoteField: annotationLinkFieldDraft }
                            : {}),
                        })
                      }
                    >
                      保存批注
                    </button>
                  </div>
                </div>
              </div>
            )}

            {(selectionTranslation || translationMsg) && (
              <div className="selection-translate-card" data-testid="selection-translate-card">
                <div
                  className="selection-translate-body"
                  data-testid="selection-translate-result"
                >
                  {selectionTranslation
                    ? `[${selectionTranslation.providerName}] ${selectionTranslation.translatedText}`
                    : translationMsg}
                </div>
                {selectionTranslation?.plainSummary && (
                  <div className="selection-translate-summary">
                    <strong>直觉解读：</strong>
                    {selectionTranslation.plainSummary}
                  </div>
                )}
                {selectionTranslation?.economicsTerms &&
                  selectionTranslation.economicsTerms.length > 0 && (
                    <div className="selection-terms-list" data-testid="selection-terms-list">
                      {selectionTranslation.economicsTerms.map((term, i) => (
                        <div key={`${term.term}-${i}`} className="selection-term-chip">
                          <strong>
                            {term.term}
                            {term.original ? ` (${term.original})` : ''}
                          </strong>
                          ：{term.explanation}
                        </div>
                      ))}
                    </div>
                  )}
                {selectionTranslation && (
                  <div className="selection-translate-actions">
                    <span style={{ fontSize: 11, color: 'var(--reader-text-muted)' }}>
                      来源：{selectionTranslation.providerName}
                    </span>
                    <div
                      style={{
                        display: 'flex',
                        gap: 6,
                        alignItems: 'center',
                        flexWrap: 'wrap',
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void api.writeClipboardText(selectionTranslation.translatedText)
                        }
                      >
                        复制译文
                      </button>
                      {onInsertNoteSnippet && (
                        <>
                          <select
                            aria-label="选择插入的笔记栏目"
                            className="reader-mini-select"
                            value={insertTargetField}
                            onChange={(e) =>
                              setInsertTargetField(
                                e.target.value as CoreNoteFieldKey | 'other_text'
                              )
                            }
                          >
                            <option value="critical_thinking">第6栏 · 批判与疑问</option>
                            <option value="mechanism_or_identification">第4栏 · 核心机制</option>
                            <option value="key_findings">第5栏 · 核心结论</option>
                            <option value="other_text">第7栏 · 其他</option>
                          </select>
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            data-testid="selection-insert-note-btn"
                            onClick={() => void handleInsertTranslationToNotes()}
                          >
                            {insertFeedback || '插入笔记'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {showBlindfoldOverlay && (
        <div className="reader-blindfold-overlay" data-testid="reader-blindfold-overlay">
          <div className="reader-blindfold-card">
            <span className="status-pill indigo">第 5 步 · 输出检验</span>
            <h3 style={{ margin: 0, fontSize: 18 }}>合上原文，用自己的话默写核心逻辑</h3>
            <p
              style={{
                margin: 0,
                fontSize: 13,
                color: 'var(--reader-text-secondary)',
                lineHeight: 1.6,
              }}
            >
              不要复制粘贴原句，按右侧七栏结构化模板默写作者的问题、边际贡献、核心机制与你的批判。
              凡是卡壳之处，就是理解盲区。
            </p>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="peek-source-btn"
              onClick={() => setIsPeeking(true)}
            >
              临时翻回原文查漏
            </button>
          </div>
        </div>
      )}
    </section>
  );
});
