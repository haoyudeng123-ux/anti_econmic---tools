import React, { useCallback, useEffect, useRef } from 'react';
import type { InkDrawTool, InkPoint, PaperInkStroke } from '@anti-economic/core';

export interface InkOverlayCanvasProps {
  paperId: string;
  anchorSpace: 'pdf_page' | 'text_block' | 'para_gap';
  pageNumber?: number;
  paragraphIndex?: number;
  strokes: readonly PaperInkStroke[];
  activeTool: InkDrawTool;
  activeColor: string;
  strokeWidth: number;
  penOnlyMode?: boolean;
  /** When true (e.g. para_gap scratchpad), canvas stays drawable even when global tool is 'browse' */
  alwaysDrawable?: boolean;
  visible?: boolean;
  testId?: string;
  className?: string;
  onAddStroke: (stroke: PaperInkStroke) => void;
  onEraseStrokes: (removedIds: string[]) => void;
  onDropFreePin?: (x: number, y: number) => void;
}

function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function hitTestInkStroke(
  stroke: PaperInkStroke,
  nx: number,
  ny: number,
  width: number,
  height: number
): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;
  const px = nx * width;
  const py = ny * height;
  const threshold = Math.max(10, stroke.width * 2);

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const x1 = pts[0]!.x * width;
    const y1 = pts[0]!.y * height;
    const x2 = pts[pts.length - 1]!.x * width;
    const y2 = pts[pts.length - 1]!.y * height;
    return (
      distPointToSegment(px, py, x1, y1, x2, y1) <= threshold ||
      distPointToSegment(px, py, x2, y1, x2, y2) <= threshold ||
      distPointToSegment(px, py, x2, y2, x1, y2) <= threshold ||
      distPointToSegment(px, py, x1, y2, x1, y1) <= threshold
    );
  }

  if (stroke.tool === 'ellipse' && pts.length >= 2) {
    const x1 = pts[0]!.x * width;
    const y1 = pts[0]!.y * height;
    const x2 = pts[pts.length - 1]!.x * width;
    const y2 = pts[pts.length - 1]!.y * height;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(1, Math.abs(x2 - x1) / 2);
    const ry = Math.max(1, Math.abs(y2 - y1) / 2);
    const normDist = Math.hypot((px - cx) / rx, (py - cy) / ry);
    return Math.abs(normDist - 1) * Math.min(rx, ry) <= threshold;
  }

  if (pts.length === 1) {
    return Math.hypot(px - pts[0]!.x * width, py - pts[0]!.y * height) <= threshold;
  }

  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (
      distPointToSegment(px, py, a.x * width, a.y * height, b.x * width, b.y * height) <=
      threshold
    ) {
      return true;
    }
  }
  return false;
}

function renderStroke(
  ctx: CanvasRenderingContext2D,
  stroke: PaperInkStroke,
  width: number,
  height: number
): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.globalAlpha = stroke.opacity;
  if (stroke.tool === 'highlighter') {
    try {
      ctx.globalCompositeOperation = 'multiply';
    } catch {
      // ignore in minimal canvas mocks
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const scaleFactor = Math.max(0.7, Math.min(1.5, width / 760));
  const baseWidth = stroke.width * scaleFactor;
  ctx.lineWidth = stroke.tool === 'highlighter' ? baseWidth * 3.4 : baseWidth;

  if (stroke.tool === 'line' || stroke.tool === 'arrow') {
    const start = pts[0]!;
    const end = pts[pts.length - 1]!;
    const x1 = start.x * width;
    const y1 = start.y * height;
    const x2 = end.x * width;
    const y2 = end.y * height;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    if (stroke.tool === 'arrow' && Math.hypot(x2 - x1, y2 - y1) > 4) {
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(9, ctx.lineWidth * 3.2);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle - Math.PI / 6),
        y2 - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle + Math.PI / 6),
        y2 - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (stroke.tool === 'rect') {
    const start = pts[0]!;
    const end = pts[pts.length - 1]!;
    ctx.strokeRect(
      Math.min(start.x, end.x) * width,
      Math.min(start.y, end.y) * height,
      Math.abs(end.x - start.x) * width,
      Math.abs(end.y - start.y) * height
    );
    ctx.restore();
    return;
  }

  if (stroke.tool === 'ellipse') {
    const start = pts[0]!;
    const end = pts[pts.length - 1]!;
    const cx = ((start.x + end.x) / 2) * width;
    const cy = ((start.y + end.y) / 2) * height;
    const rx = Math.max(1, (Math.abs(end.x - start.x) * width) / 2);
    const ry = Math.max(1, (Math.abs(end.y - start.y) * height) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0]!.x * width, pts[0]!.y * height, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (stroke.tool === 'pen') {
    const avgPressure =
      pts.reduce((sum, pt) => sum + (typeof pt.p === 'number' && pt.p > 0 ? pt.p : 0.5), 0) /
      pts.length;
    ctx.lineWidth = baseWidth * (0.65 + 0.7 * avgPressure);
  }

  ctx.beginPath();
  ctx.moveTo(pts[0]!.x * width, pts[0]!.y * height);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    ctx.quadraticCurveTo(
      cur.x * width,
      cur.y * height,
      ((cur.x + next.x) / 2) * width,
      ((cur.y + next.y) / 2) * height
    );
  }
  const last = pts[pts.length - 1]!;
  ctx.lineTo(last.x * width, last.y * height);
  ctx.stroke();
  ctx.restore();
}

export const InkOverlayCanvas: React.FC<InkOverlayCanvasProps> = ({
  paperId,
  anchorSpace,
  pageNumber,
  paragraphIndex,
  strokes,
  activeTool,
  activeColor,
  strokeWidth,
  penOnlyMode = false,
  alwaysDrawable = false,
  visible = true,
  testId,
  className = '',
  onAddStroke,
  onEraseStrokes,
  onDropFreePin,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draftStrokeRef = useRef<PaperInkStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const erasedIdsRef = useRef<Set<string>>(new Set());

  const interactive = visible && (alwaysDrawable || activeTool !== 'browse');

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.floor(rect.width || canvas.clientWidth || 600));
    const cssHeight = Math.max(1, Math.floor(rect.height || canvas.clientHeight || 200));
    const dpr =
      typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
        ? Math.min(Math.max(window.devicePixelRatio, 1), 2)
        : 1;

    if (
      canvas.width !== Math.floor(cssWidth * dpr) ||
      canvas.height !== Math.floor(cssHeight * dpr)
    ) {
      canvas.width = Math.floor(cssWidth * dpr);
      canvas.height = Math.floor(cssHeight * dpr);
    }

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    if (typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    if (!visible) return;

    for (const s of strokes) {
      if (erasedIdsRef.current.has(s.id)) continue;
      renderStroke(ctx, s, cssWidth, cssHeight);
    }
    if (draftStrokeRef.current) {
      renderStroke(ctx, draftStrokeRef.current, cssWidth, cssHeight);
    }
  }, [strokes, visible]);

  useEffect(() => {
    redraw();
  }, [redraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => redraw());
    obs.observe(canvas);
    return () => obs.disconnect();
  }, [redraw]);

  const toNorm = (e: React.PointerEvent<HTMLCanvasElement>): InkPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const w = Math.max(1, rect.width || 600);
    const h = Math.max(1, rect.height || 200);
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
    const p = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined;
    return p !== undefined ? { x, y, p } : { x, y };
  };

  const resolveEffectiveTool = (e: React.PointerEvent<HTMLCanvasElement>): InkDrawTool => {
    if (e.pointerType === 'pen' && (e.button === 5 || e.buttons === 32)) {
      return 'eraser';
    }
    if (alwaysDrawable && activeTool === 'browse') {
      return 'pen';
    }
    return activeTool;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!interactive) return;
    if (penOnlyMode && e.pointerType === 'touch') return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 5) return;

    const tool = resolveEffectiveTool(e);
    if (tool === 'browse') return;

    e.preventDefault();
    e.stopPropagation();

    const pt = toNorm(e);
    if (tool === 'free_pin') {
      onDropFreePin?.(pt.x, pt.y);
      return;
    }

    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    activePointerIdRef.current = pid;
    try {
      e.currentTarget.setPointerCapture?.(pid);
    } catch {
      // ignore in synthetic tests
    }

    if (tool === 'eraser') {
      erasedIdsRef.current = new Set();
      const rect = e.currentTarget.getBoundingClientRect();
      const w = Math.max(1, rect.width || 600);
      const h = Math.max(1, rect.height || 200);
      for (const s of strokes) {
        if (hitTestInkStroke(s, pt.x, pt.y, w, h)) {
          erasedIdsRef.current.add(s.id);
        }
      }
      if (erasedIdsRef.current.size > 0) redraw();
      return;
    }

    draftStrokeRef.current = {
      id: `ink_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      paper_id: paperId,
      anchorSpace,
      ...(typeof pageNumber === 'number' ? { pageNumber } : {}),
      ...(typeof paragraphIndex === 'number' ? { paragraphIndex } : {}),
      tool,
      color: activeColor,
      width: strokeWidth,
      opacity: tool === 'highlighter' ? 0.36 : 1,
      points: [pt],
      createdAt: new Date().toISOString(),
    };
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (activePointerIdRef.current !== pid) return;
    e.preventDefault();
    const pt = toNorm(e);

    if (!draftStrokeRef.current) {
      const rect = e.currentTarget.getBoundingClientRect();
      const w = Math.max(1, rect.width || 600);
      const h = Math.max(1, rect.height || 200);
      let changed = false;
      for (const s of strokes) {
        if (!erasedIdsRef.current.has(s.id) && hitTestInkStroke(s, pt.x, pt.y, w, h)) {
          erasedIdsRef.current.add(s.id);
          changed = true;
        }
      }
      if (changed) redraw();
      return;
    }

    const active = draftStrokeRef.current;
    if (
      active.tool === 'line' ||
      active.tool === 'arrow' ||
      active.tool === 'rect' ||
      active.tool === 'ellipse'
    ) {
      active.points = [active.points[0]!, pt];
    } else {
      const prev = active.points[active.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 0.0015) {
        active.points.push(pt);
      }
    }
    redraw();
  };

  const finishInteraction = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (activePointerIdRef.current !== pid) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(pid);
    } catch {
      // ignore
    }

    if (draftStrokeRef.current) {
      const finished = draftStrokeRef.current;
      draftStrokeRef.current = null;
      if (finished.points.length > 0) {
        onAddStroke(finished);
      }
      redraw();
      return;
    }

    if (erasedIdsRef.current.size > 0) {
      const ids = Array.from(erasedIdsRef.current);
      erasedIdsRef.current = new Set();
      onEraseStrokes(ids);
      redraw();
    }
  };

  return (
    <canvas
      ref={canvasRef}
      className={`ink-overlay-canvas ${interactive ? 'interactive' : 'passthrough'} tool-${activeTool} ${className}`.trim()}
      data-testid={testId}
      data-ink-space={anchorSpace}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishInteraction}
      onPointerCancel={finishInteraction}
    />
  );
};
