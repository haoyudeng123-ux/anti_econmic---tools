import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  AnnotationColor,
  AnnotationTarget,
  InkDrawTool,
  PageFootnoteItem,
  PaperAnnotationItem,
  PaperFreeNotePin,
  PaperInkStroke,
  StructuredBlockType,
  StructuredDocumentBlock,
} from '@anti-economic/core';
import { InkOverlayCanvas } from './InkOverlayCanvas.js';

export const ANNOTATION_DOT_COLORS: Record<string, string> = {
  butter: '#eab308',
  mint: '#22c55e',
  sky: '#0ea5e9',
  peach: '#f97316',
  lavender: '#a855f7',
};

const NON_ANNOTATABLE_SELECTOR =
  '.katex-mathml, .para-index-badge, .annotation-inline-badge, [data-non-annotatable="true"]';

export function isNonAnnotatableNode(node: Node | null): boolean {
  let curr: Node | null = node;
  while (curr) {
    if (curr.nodeType === 1) {
      const el = curr as Element;
      if (typeof el.matches === 'function' && el.matches(NON_ANNOTATABLE_SELECTOR)) {
        return true;
      }
    }
    curr = curr.parentNode;
  }
  return false;
}

export function collectAnnotatableTextNodes(container: HTMLElement): Text[] {
  const doc = container.ownerDocument;
  const result: Text[] = [];
  const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */);
  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === 3 && (node.nodeValue?.length ?? 0) > 0 && !isNonAnnotatableNode(node)) {
      result.push(node as Text);
    }
    node = walker.nextNode();
  }
  return result;
}

export function getVisibleTextInContainer(container: HTMLElement): string {
  return collectAnnotatableTextNodes(container)
    .map((n) => n.nodeValue ?? '')
    .join('');
}

export interface ComputedSelectionAnchor {
  startOffset: number;
  endOffset: number;
  quote: string;
  prefixContext: string;
  suffixContext: string;
}

export function computeSelectionOffsetsInContainer(
  container: HTMLElement,
  range: Range
): ComputedSelectionAnchor | null {
  const textNodes = collectAnnotatableTextNodes(container);
  if (textNodes.length === 0) return null;

  let fullText = '';
  const spans: Array<{ node: Text; start: number; end: number }> = [];
  for (const node of textNodes) {
    const val = node.nodeValue ?? '';
    const start = fullText.length;
    fullText += val;
    spans.push({ node, start, end: fullText.length });
  }

  const resolveEndpoint = (targetNode: Node, localOffset: number): number | null => {
    if (targetNode.nodeType === 3) {
      const found = spans.find((s) => s.node === targetNode);
      if (found) {
        return found.start + Math.max(0, Math.min(localOffset, found.end - found.start));
      }
    }
    if (targetNode.nodeType === 1) {
      const el = targetNode as Element;
      const children = el.childNodes;
      if (localOffset < children.length) {
        const child = children[localOffset]!;
        const inner = spans.find((s) => child.contains(s.node));
        if (inner) return inner.start;
      }
      if (localOffset > 0 && localOffset - 1 < children.length) {
        const prevChild = children[localOffset - 1]!;
        const matching = spans.filter((s) => prevChild.contains(s.node));
        if (matching.length > 0) return matching[matching.length - 1]!.end;
      }
    }
    return null;
  };

  let startOffset = resolveEndpoint(range.startContainer, range.startOffset);
  let endOffset = resolveEndpoint(range.endContainer, range.endOffset);

  if (startOffset === null || endOffset === null) {
    const rawQuote = range.toString().trim();
    if (!rawQuote) return null;
    const idx = fullText.indexOf(rawQuote);
    if (idx === -1) return null;
    startOffset = idx;
    endOffset = idx + rawQuote.length;
  }

  if (startOffset > endOffset) {
    const tmp = startOffset;
    startOffset = endOffset;
    endOffset = tmp;
  }

  if (startOffset === endOffset) return null;

  const quote = fullText.slice(startOffset, endOffset);
  if (!quote.trim()) return null;

  return {
    startOffset,
    endOffset,
    quote,
    prefixContext: fullText.slice(Math.max(0, startOffset - 32), startOffset),
    suffixContext: fullText.slice(endOffset, Math.min(fullText.length, endOffset + 32)),
  };
}

export function resolveAnnotationRangeInText(
  fullVisibleText: string,
  item: Pick<
    PaperAnnotationItem,
    'startOffset' | 'endOffset' | 'quote' | 'prefixContext' | 'suffixContext'
  >
): { start: number; end: number } | null {
  if (!fullVisibleText || !item.quote) return null;

  if (
    Number.isInteger(item.startOffset) &&
    Number.isInteger(item.endOffset) &&
    item.startOffset >= 0 &&
    item.endOffset > item.startOffset &&
    item.endOffset <= fullVisibleText.length &&
    fullVisibleText.slice(item.startOffset, item.endOffset) === item.quote
  ) {
    return { start: item.startOffset, end: item.endOffset };
  }

  const occurrences: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= fullVisibleText.length - item.quote.length) {
    const found = fullVisibleText.indexOf(item.quote, searchFrom);
    if (found === -1) break;
    occurrences.push(found);
    searchFrom = found + Math.max(1, item.quote.length);
  }

  if (occurrences.length === 0) return null;
  if (occurrences.length === 1) {
    const idx = occurrences[0]!;
    return { start: idx, end: idx + item.quote.length };
  }

  let bestIdx = occurrences[0]!;
  let bestScore = -1;
  for (const idx of occurrences) {
    let score = 0;
    if (item.prefixContext) {
      const actualPrefix = fullVisibleText.slice(
        Math.max(0, idx - item.prefixContext.length),
        idx
      );
      if (actualPrefix === item.prefixContext) score += 4;
      else if (actualPrefix.endsWith(item.prefixContext.slice(-8))) score += 2;
    }
    if (item.suffixContext) {
      const actualSuffix = fullVisibleText.slice(
        idx + item.quote.length,
        idx + item.quote.length + item.suffixContext.length
      );
      if (actualSuffix === item.suffixContext) score += 4;
      else if (actualSuffix.startsWith(item.suffixContext.slice(0, 8))) score += 2;
    }
    const distancePenalty = Math.abs(idx - Math.max(0, item.startOffset)) * 0.0001;
    const total = score - distancePenalty;
    if (total > bestScore) {
      bestScore = total;
      bestIdx = idx;
    }
  }

  return { start: bestIdx, end: bestIdx + item.quote.length };
}

function wrapRangeWithAnnotationMark(
  container: HTMLElement,
  start: number,
  end: number,
  item: PaperAnnotationItem,
  isPulsed: boolean
): void {
  const doc = container.ownerDocument;
  const textNodes = collectAnnotatableTextNodes(container);
  let cursor = 0;

  for (const node of textNodes) {
    const len = node.nodeValue?.length ?? 0;
    const nodeStart = cursor;
    const nodeEnd = cursor + len;
    cursor = nodeEnd;

    const overlapStart = Math.max(start, nodeStart);
    const overlapEnd = Math.min(end, nodeEnd);
    if (overlapStart >= overlapEnd) continue;

    const localStart = overlapStart - nodeStart;
    const localEnd = overlapEnd - nodeStart;

    let targetNode: Text = node;
    if (localEnd < len) {
      targetNode.splitText(localEnd);
    }
    if (localStart > 0) {
      targetNode = targetNode.splitText(localStart);
    }

    const mark = doc.createElement('mark');
    mark.className = isPulsed ? 'paper-annotation-mark annotation-pulse' : 'paper-annotation-mark';
    mark.setAttribute('data-annotation-id', item.id);
    mark.setAttribute('data-annotation-color', item.color);
    if (item.noteText) {
      mark.title = item.noteText;
    }

    const parent = targetNode.parentNode;
    if (parent) {
      parent.replaceChild(mark, targetNode);
      mark.appendChild(targetNode);
    }
  }
}

export function applyAnnotationMarksToElement(
  container: HTMLElement,
  annotations: readonly PaperAnnotationItem[],
  pulsedAnnotationId: string | null
): void {
  if (annotations.length === 0) return;

  const fullVisibleText = getVisibleTextInContainer(container);
  if (!fullVisibleText) return;

  const resolved = annotations
    .map((item) => ({
      item,
      range: resolveAnnotationRangeInText(fullVisibleText, item),
    }))
    .filter(
      (entry): entry is { item: PaperAnnotationItem; range: { start: number; end: number } } =>
        entry.range !== null
    )
    .sort((a, b) => a.range.start - b.range.start || b.range.end - a.range.end);

  for (const { item, range } of resolved) {
    wrapRangeWithAnnotationMark(
      container,
      range.start,
      range.end,
      item,
      pulsedAnnotationId === item.id
    );
  }
}

export interface AnnotatableTextBlockProps {
  text: string;
  renderMode: 'rich_markdown' | 'plain_text';
  renderHtml?: (markdownText: string) => string;
  blockType?: StructuredBlockType;
  target: AnnotationTarget;
  paragraphIndex?: number;
  pageNumber?: number;
  blockId?: string;
  annotations: readonly PaperAnnotationItem[];
  showAnnotations: boolean;
  pulsedAnnotationId?: string | null;
  className?: string;
  onAnnotationClick?: (item: PaperAnnotationItem) => void;
  onDeleteAnnotation?: (annotationId: string) => void;
}

const EMPTY_ANNOTATIONS: readonly PaperAnnotationItem[] = [];

function buildAnnotationsSignature(
  annotations: readonly PaperAnnotationItem[],
  showAnnotations: boolean,
  pulsedAnnotationId: string | null
): string {
  if (!showAnnotations || annotations.length === 0) return 'none';
  let sig = '';
  for (let i = 0; i < annotations.length; i += 1) {
    const a = annotations[i]!;
    const pulsed = pulsedAnnotationId === a.id ? '1' : '0';
    sig += `${a.id}:${a.color}:${a.startOffset}:${a.endOffset}:${a.quote.length}:${pulsed}|`;
  }
  return sig;
}

export const AnnotatableTextBlock: React.FC<AnnotatableTextBlockProps> = React.memo(({
  text,
  renderMode,
  renderHtml,
  blockType = 'body',
  target,
  paragraphIndex,
  pageNumber,
  blockId,
  annotations,
  showAnnotations,
  pulsedAnnotationId = null,
  className = '',
  onAnnotationClick,
  onDeleteAnnotation,
}) => {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;

  const baseHtml = useMemo(() => {
    if (renderMode !== 'rich_markdown' || !renderHtml) return '';
    return renderHtml(text);
  }, [renderMode, renderHtml, text]);

  const annotationsSig = useMemo(
    () => buildAnnotationsSignature(annotations, showAnnotations, pulsedAnnotationId),
    [annotations, showAnnotations, pulsedAnnotationId]
  );

  // Only rewrite innerHTML/textContent when rendered text or actual annotation marks change,
  // preserving active browser text selections during unrelated parent re-renders.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;

    if (renderMode === 'rich_markdown' && renderHtml) {
      el.innerHTML = baseHtml;
    } else {
      el.textContent = text;
    }

    const currentAnnotations = annotationsRef.current;
    if (showAnnotations && currentAnnotations.length > 0) {
      applyAnnotationMarksToElement(el, currentAnnotations, pulsedAnnotationId);
    }
  }, [renderMode, renderHtml, baseHtml, text, showAnnotations, annotationsSig, pulsedAnnotationId]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onAnnotationClick) return;
    const targetEl = e.target as Element | null;
    const markEl = targetEl?.closest?.('mark[data-annotation-id]');
    if (!markEl) return;
    const annId = markEl.getAttribute('data-annotation-id');
    if (!annId) return;
    const found = annotations.find((a) => a.id === annId);
    if (found) {
      onAnnotationClick(found);
    }
  };

  const blockTypeClass =
    blockType === 'heading'
      ? 'block-heading'
      : blockType === 'caption'
        ? 'block-caption'
        : 'block-body';

  const chipAnnotations = showAnnotations
    ? annotations.filter((a) => Boolean(a.noteText?.trim()) || Boolean(a.linkedNoteField))
    : [];

  return (
    <div
      className={className}
      data-annotation-target={target}
      data-para-index={paragraphIndex}
      data-page-number={pageNumber}
      data-block-id={blockId}
    >
      <div
        ref={bodyRef}
        className={`structured-para-content ${blockTypeClass} ${
          renderMode === 'plain_text' ? 'plain-text' : ''
        }`}
        data-annotatable-body="true"
        onClick={handleClick}
      />

      {chipAnnotations.length > 0 && (
        <div className="para-annotations-gutter" data-non-annotatable="true">
          {chipAnnotations.map((ann) => (
            <div
              key={ann.id}
              className={`annotation-inline-chip ${pulsedAnnotationId === ann.id ? 'pulse' : ''}`}
              data-testid={`annotation-badge-${ann.id}`}
            >
              <span
                className="annotation-inline-dot"
                style={{ backgroundColor: ANNOTATION_DOT_COLORS[ann.color] ?? '#eab308' }}
              />
              <button
                type="button"
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
                onClick={() => onAnnotationClick?.(ann)}
                title={ann.linkedNoteField ? `点击高亮对应笔记栏 (${ann.linkedNoteField})` : undefined}
              >
                {ann.noteText?.trim() || `[批注] ${ann.quote.slice(0, 24)}`}
              </button>
              {onDeleteAnnotation && (
                <button
                  type="button"
                  className="annotation-delete-mini-btn"
                  data-testid={`delete-annotation-btn-${ann.id}`}
                  aria-label="删除批注"
                  onClick={() => onDeleteAnnotation(ann.id)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export interface StructuredTextLayerProps {
  blocks: readonly StructuredDocumentBlock[];
  footnotes?: readonly PageFootnoteItem[];
  pageNumberLabel?: string;
  renderMode: 'rich_markdown' | 'plain_text';
  renderHtml?: (markdownText: string) => string;
  annotations: readonly PaperAnnotationItem[];
  showAnnotations: boolean;
  pulsedAnnotationId?: string | null;
  containerTestId?: string;
  className?: string;
  target?: AnnotationTarget;
  onAnnotationClick?: (item: PaperAnnotationItem) => void;
  onDeleteAnnotation?: (annotationId: string) => void;
  paperId?: string;
  inkStrokes?: readonly PaperInkStroke[];
  freeNotes?: readonly PaperFreeNotePin[];
  activeDrawTool?: InkDrawTool;
  activeInkColor?: string;
  inkStrokeWidth?: number;
  penOnlyMode?: boolean;
  defaultNoteColor?: AnnotationColor;
  onAddInkStroke?: (stroke: PaperInkStroke) => void;
  onEraseInkStrokes?: (removedIds: string[]) => void;
  onAddFreeNote?: (pin: Omit<PaperFreeNotePin, 'id' | 'createdAt' | 'updatedAt'>) => void;
  onDeleteFreeNote?: (pinId: string) => void;
}

const EMPTY_INK_STROKES: readonly PaperInkStroke[] = [];
const EMPTY_FREE_NOTES: readonly PaperFreeNotePin[] = [];

export const StructuredTextLayer: React.FC<StructuredTextLayerProps> = React.memo(({
  blocks,
  footnotes = [],
  pageNumberLabel,
  renderMode,
  renderHtml,
  annotations,
  showAnnotations,
  pulsedAnnotationId = null,
  containerTestId,
  className = '',
  target = 'source_text',
  onAnnotationClick,
  onDeleteAnnotation,
  paperId = '',
  inkStrokes = EMPTY_INK_STROKES,
  freeNotes = EMPTY_FREE_NOTES,
  activeDrawTool = 'browse',
  activeInkColor = '#dc2626',
  inkStrokeWidth = 3,
  penOnlyMode = false,
  defaultNoteColor = 'butter',
  onAddInkStroke,
  onEraseInkStrokes,
  onAddFreeNote,
  onDeleteFreeNote,
}) => {
  const [openGapIndices, setOpenGapIndices] = useState<ReadonlySet<number>>(() => new Set());
  const [marginDraft, setMarginDraft] = useState<{
    pIdx: number;
    pageNumber: number;
    side: 'margin_left' | 'margin_right';
    text: string;
  } | null>(null);

  const toggleGapPad = (pIdx: number) => {
    setOpenGapIndices((prev) => {
      const next = new Set(prev);
      if (next.has(pIdx)) next.delete(pIdx);
      else next.add(pIdx);
      return next;
    });
  };
  const blockAnnotationsList = useMemo(() => {
    const map = new Map<number, PaperAnnotationItem[]>();
    const unanchored: PaperAnnotationItem[] = [];
    for (const ann of annotations) {
      if (ann.target !== target) continue;
      if (typeof ann.paragraphIndex === 'number') {
        const list = map.get(ann.paragraphIndex) ?? [];
        list.push(ann);
        map.set(ann.paragraphIndex, list);
      } else {
        unanchored.push(ann);
      }
    }

    return blocks.map((block, idx) => {
      const pIdx = block.paragraphIndex ?? idx + 1;
      const byPara = map.get(pIdx);
      const matchingUnanchored =
        unanchored.length > 0
          ? unanchored.filter(
              (a) => typeof a.pageNumber !== 'number' || a.pageNumber === block.pageNumber
            )
          : EMPTY_ANNOTATIONS;
      if (!byPara && matchingUnanchored.length === 0) {
        return EMPTY_ANNOTATIONS;
      }
      if (byPara && matchingUnanchored.length === 0) {
        return byPara;
      }
      if (!byPara) {
        return matchingUnanchored;
      }
      return [...byPara, ...matchingUnanchored];
    });
  }, [annotations, target, blocks]);

  return (
    <div
      className={`structured-text-layer ${className}`.trim()}
      data-testid={containerTestId}
    >
      <div className="structured-body-section" data-testid="structured-body-section">
        {blocks.map((block, idx) => {
          const pIdx = block.paragraphIndex ?? idx + 1;
          const blockAnnotations = blockAnnotationsList[idx] ?? EMPTY_ANNOTATIONS;
          const blockPulsedId =
            pulsedAnnotationId !== null &&
            blockAnnotations.some((a) => a.id === pulsedAnnotationId)
              ? pulsedAnnotationId
              : null;
          const isPulsedPara = blockPulsedId !== null;
          const paraTextStrokes =
            paperId && inkStrokes.length > 0
              ? inkStrokes.filter(
                  (s) => s.anchorSpace === 'text_block' && s.paragraphIndex === pIdx
                )
              : EMPTY_INK_STROKES;
          const paraGapStrokes =
            paperId && inkStrokes.length > 0
              ? inkStrokes.filter(
                  (s) => s.anchorSpace === 'para_gap' && s.paragraphIndex === pIdx
                )
              : EMPTY_INK_STROKES;
          const leftMarginNotes =
            showAnnotations && freeNotes.length > 0
              ? freeNotes.filter(
                  (n) => n.anchorSpace === 'margin_left' && n.paragraphIndex === pIdx
                )
              : EMPTY_FREE_NOTES;
          const rightMarginNotes =
            showAnnotations && freeNotes.length > 0
              ? freeNotes.filter(
                  (n) => n.anchorSpace === 'margin_right' && n.paragraphIndex === pIdx
                )
              : EMPTY_FREE_NOTES;
          const gapOpen = openGapIndices.has(pIdx) || (showAnnotations && paraGapStrokes.length > 0);
          const canAnnotateSpaces = Boolean(paperId && onAddInkStroke && onEraseInkStrokes);

          return (
            <div
              key={block.id}
              className={`structured-para-row ${isPulsedPara ? 'para-pulse' : ''}`}
              data-testid={`structured-para-${pIdx}`}
            >
              <div className="structured-para-with-margins">
                {leftMarginNotes.length > 0 && (
                  <aside className="para-margin-rail left" data-testid={`para-margin-left-${pIdx}`}>
                    {leftMarginNotes.map((pin) => (
                      <div
                        key={pin.id}
                        className="margin-note-chip"
                        data-hl-color={pin.color}
                        data-testid={`free-note-pin-${pin.id}`}
                      >
                        <span>{pin.text}</span>
                        {onDeleteFreeNote && (
                          <button
                            type="button"
                            className="annotation-delete-mini-btn"
                            data-testid={`delete-free-note-${pin.id}`}
                            aria-label="删除眉批"
                            onClick={() => onDeleteFreeNote(pin.id)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </aside>
                )}

                <div className="structured-para-line">
                  <span
                    className="para-index-badge"
                    data-non-annotatable="true"
                    aria-hidden="true"
                  >
                    #P{pIdx}
                  </span>
                  <div className="structured-para-ink-host">
                    <AnnotatableTextBlock
                      className="structured-para-content-wrap"
                      text={block.text}
                      renderMode={renderMode}
                      renderHtml={renderHtml}
                      blockType={block.blockType}
                      target={target}
                      paragraphIndex={pIdx}
                      pageNumber={block.pageNumber}
                      blockId={block.id}
                      annotations={blockAnnotations}
                      showAnnotations={showAnnotations}
                      pulsedAnnotationId={blockPulsedId}
                      onAnnotationClick={onAnnotationClick}
                      onDeleteAnnotation={onDeleteAnnotation}
                    />
                    {canAnnotateSpaces && (activeDrawTool !== 'browse' || paraTextStrokes.length > 0) && (
                      <InkOverlayCanvas
                        paperId={paperId}
                        anchorSpace="text_block"
                        pageNumber={block.pageNumber}
                        paragraphIndex={pIdx}
                        strokes={paraTextStrokes}
                        activeTool={activeDrawTool}
                        activeColor={activeInkColor}
                        strokeWidth={inkStrokeWidth}
                        penOnlyMode={penOnlyMode}
                        visible={showAnnotations}
                        testId={`text-ink-overlay-p${pIdx}`}
                        onAddStroke={onAddInkStroke!}
                        onEraseStrokes={onEraseInkStrokes!}
                        onDropFreePin={() =>
                          setMarginDraft({
                            pIdx,
                            pageNumber: block.pageNumber,
                            side: 'margin_right',
                            text: '',
                          })
                        }
                      />
                    )}
                  </div>
                </div>

                {rightMarginNotes.length > 0 && (
                  <aside className="para-margin-rail right" data-testid={`para-margin-right-${pIdx}`}>
                    {rightMarginNotes.map((pin) => (
                      <div
                        key={pin.id}
                        className="margin-note-chip"
                        data-hl-color={pin.color}
                        data-testid={`free-note-pin-${pin.id}`}
                      >
                        <span>{pin.text}</span>
                        {onDeleteFreeNote && (
                          <button
                            type="button"
                            className="annotation-delete-mini-btn"
                            data-testid={`delete-free-note-${pin.id}`}
                            aria-label="删除眉批"
                            onClick={() => onDeleteFreeNote(pin.id)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    ))}
                  </aside>
                )}
              </div>

              {canAnnotateSpaces && (
                <div className="para-free-actions-bar" data-non-annotatable="true">
                  {onAddFreeNote && (
                    <>
                      <button
                        type="button"
                        className="para-mini-action-btn"
                        data-testid={`add-margin-left-p${pIdx}`}
                        onClick={() =>
                          setMarginDraft({
                            pIdx,
                            pageNumber: block.pageNumber,
                            side: 'margin_left',
                            text: '',
                          })
                        }
                      >
                        + 左侧批注
                      </button>
                      <button
                        type="button"
                        className="para-mini-action-btn"
                        data-testid={`add-margin-right-p${pIdx}`}
                        onClick={() =>
                          setMarginDraft({
                            pIdx,
                            pageNumber: block.pageNumber,
                            side: 'margin_right',
                            text: '',
                          })
                        }
                      >
                        + 右侧批注
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={`para-mini-action-btn ${gapOpen ? 'active' : ''}`}
                    data-testid={`toggle-para-gap-p${pIdx}`}
                    onClick={() => toggleGapPad(pIdx)}
                  >
                    {gapOpen ? '收起段间画板' : '+ 段间夹页画板'}
                  </button>
                </div>
              )}

              {marginDraft && marginDraft.pIdx === pIdx && onAddFreeNote && (
                <form
                  className="margin-note-inline-form"
                  data-testid={`margin-note-form-p${pIdx}`}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = marginDraft.text.trim();
                    if (!trimmed) return;
                    onAddFreeNote({
                      paper_id: paperId,
                      anchorSpace: marginDraft.side,
                      pageNumber: marginDraft.pageNumber,
                      paragraphIndex: pIdx,
                      x: marginDraft.side === 'margin_left' ? 0.05 : 0.95,
                      y: 0.5,
                      color: defaultNoteColor,
                      text: trimmed,
                    });
                    setMarginDraft(null);
                  }}
                >
                  <span style={{ fontSize: 11.5, fontWeight: 600 }}>
                    {marginDraft.side === 'margin_left' ? '左侧眉批' : '右侧眉批'} (#P{pIdx})
                  </span>
                  <input
                    type="text"
                    className="input-control"
                    style={{ flex: 1, minHeight: 28, padding: '4px 8px', fontSize: 12.5 }}
                    data-testid={`margin-note-input-p${pIdx}`}
                    placeholder="输入自由定位批注..."
                    value={marginDraft.text}
                    onChange={(e) =>
                      setMarginDraft((d) => (d ? { ...d, text: e.target.value } : null))
                    }
                    autoFocus
                  />
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    data-testid={`margin-note-submit-p${pIdx}`}
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setMarginDraft(null)}
                  >
                    取消
                  </button>
                </form>
              )}

              {canAnnotateSpaces && gapOpen && (
                <div
                  className="para-gap-sketchpad"
                  data-testid={`para-gap-pad-p${pIdx}`}
                  data-non-annotatable="true"
                >
                  <div className="para-gap-header">
                    <span>✎ 段落间推导画板（#P{pIdx} 下方 · 支持鼠标/平板手写笔直接画图）</span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => toggleGapPad(pIdx)}
                    >
                      收起
                    </button>
                  </div>
                  <div className="para-gap-canvas-wrap">
                    <InkOverlayCanvas
                      paperId={paperId}
                      anchorSpace="para_gap"
                      pageNumber={block.pageNumber}
                      paragraphIndex={pIdx}
                      strokes={paraGapStrokes}
                      activeTool={activeDrawTool}
                      activeColor={activeInkColor}
                      strokeWidth={inkStrokeWidth}
                      penOnlyMode={penOnlyMode}
                      alwaysDrawable
                      visible={showAnnotations}
                      testId={`para-gap-canvas-p${pIdx}`}
                      onAddStroke={onAddInkStroke!}
                      onEraseStrokes={onEraseInkStrokes!}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {footnotes.length > 0 && (
        <>
          <hr className="reader-footnote-divider" data-testid="footnote-divider" />
          <section
            className="page-footnotes-section"
            data-testid="page-footnotes-section"
            aria-label="页面脚注"
          >
            {footnotes.map((fn, idx) => (
              <div
                key={`${fn.pageNumber}-${fn.indexLabel}-${idx}`}
                className="page-footnote-item"
              >
                <span>
                  <sup className="footnote-sup-badge">{fn.indexLabel}</sup>
                  {fn.text}
                </span>
              </div>
            ))}
          </section>
        </>
      )}

      {pageNumberLabel && (
        <div className="page-number-badge-wrap">
          <span className="page-number-badge" data-testid="page-number-badge">
            {pageNumberLabel}
          </span>
        </div>
      )}
    </div>
  );
});
