import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createEmptyWhiteboardDocument,
  createEmptyWhiteboardPage,
  type WhiteboardBackground,
  type WhiteboardDocument,
  type WhiteboardListItem,
  type WhiteboardPoint,
  type WhiteboardStroke,
  type WhiteboardTool,
} from '@anti-economic/core';
import { getDesktopApi } from '../services/desktop-api.js';
import '../styles/whiteboard.css';
import type { AppPageProps } from '../types/ipc.js';

const LOCAL_FALLBACK_STORAGE_KEY = 'anti_economic_whiteboards_fallback_v1';
const MAX_HISTORY_STEPS = 50;

const COLOR_SWATCHES: ReadonlyArray<{ id: string; label: string; previewLight: string; previewDark: string }> = [
  { id: 'auto', label: '主色（白板黑笔 / 黑板白粉笔）', previewLight: '#1c222d', previewDark: '#f5f7fa' },
  { id: '#dc2626', label: '醒目红', previewLight: '#dc2626', previewDark: '#f87171' },
  { id: '#2563eb', label: '靛蓝', previewLight: '#2563eb', previewDark: '#60a5fa' },
  { id: '#16a34a', label: '翠绿', previewLight: '#16a34a', previewDark: '#4ade80' },
  { id: '#ea580c', label: '琥珀橙', previewLight: '#ea580c', previewDark: '#fb923c' },
  { id: '#9333ea', label: '紫罗兰', previewLight: '#9333ea', previewDark: '#c084fc' },
];

const WIDTH_PRESETS: ReadonlyArray<{ id: number; label: string }> = [
  { id: 2, label: '细' },
  { id: 4, label: '中' },
  { id: 8, label: '粗' },
];

const TOOL_ITEMS: ReadonlyArray<{ id: WhiteboardTool; label: string; icon: string }> = [
  { id: 'pen', label: '画笔', icon: '🖊' },
  { id: 'highlighter', label: '荧光笔', icon: '🖍' },
  { id: 'line', label: '直线', icon: '／' },
  { id: 'arrow', label: '箭头', icon: '↗' },
  { id: 'rect', label: '方框', icon: '▭' },
  { id: 'ellipse', label: '椭圆/圈', icon: '◯' },
  { id: 'eraser', label: '橡皮擦', icon: '⌫' },
];

type HistoryEntry = {
  pageIndex: number;
  prevStrokes: WhiteboardStroke[];
  nextStrokes: WhiteboardStroke[];
};

function resolveStrokeColor(color: string, bg: WhiteboardBackground): string {
  if (color === 'auto') {
    return bg === 'black' ? '#f5f7fa' : '#1c222d';
  }
  if (bg === 'black') {
    const match = COLOR_SWATCHES.find((c) => c.id === color);
    if (match) return match.previewDark;
  }
  return color;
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
  if (lenSq <= 1e-9) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function hitTestStroke(
  stroke: WhiteboardStroke,
  nx: number,
  ny: number,
  boardWidth: number,
  boardHeight: number
): boolean {
  const pts = stroke.points;
  if (pts.length === 0) return false;
  const px = nx * boardWidth;
  const py = ny * boardHeight;
  const threshold = Math.max(12, stroke.width * 1.8);

  if (stroke.tool === 'rect' && pts.length >= 2) {
    const x1 = pts[0]!.x * boardWidth;
    const y1 = pts[0]!.y * boardHeight;
    const x2 = pts[pts.length - 1]!.x * boardWidth;
    const y2 = pts[pts.length - 1]!.y * boardHeight;
    return (
      distPointToSegment(px, py, x1, y1, x2, y1) <= threshold ||
      distPointToSegment(px, py, x2, y1, x2, y2) <= threshold ||
      distPointToSegment(px, py, x2, y2, x1, y2) <= threshold ||
      distPointToSegment(px, py, x1, y2, x1, y1) <= threshold
    );
  }

  if (stroke.tool === 'ellipse' && pts.length >= 2) {
    const x1 = pts[0]!.x * boardWidth;
    const y1 = pts[0]!.y * boardHeight;
    const x2 = pts[pts.length - 1]!.x * boardWidth;
    const y2 = pts[pts.length - 1]!.y * boardHeight;
    const cx = (x1 + x2) / 2;
    const cy = (y1 + y2) / 2;
    const rx = Math.max(1, Math.abs(x2 - x1) / 2);
    const ry = Math.max(1, Math.abs(y2 - y1) / 2);
    const normDist = Math.hypot((px - cx) / rx, (py - cy) / ry);
    const radialErr = Math.abs(normDist - 1) * Math.min(rx, ry);
    return radialErr <= threshold;
  }

  if (pts.length === 1) {
    return Math.hypot(px - pts[0]!.x * boardWidth, py - pts[0]!.y * boardHeight) <= threshold;
  }

  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (
      distPointToSegment(
        px,
        py,
        a.x * boardWidth,
        a.y * boardHeight,
        b.x * boardWidth,
        b.y * boardHeight
      ) <= threshold
    ) {
      return true;
    }
  }
  return false;
}

function drawStrokeOnContext(
  ctx: CanvasRenderingContext2D,
  stroke: WhiteboardStroke,
  width: number,
  height: number,
  bg: WhiteboardBackground
): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.strokeStyle = resolveStrokeColor(stroke.color, bg);
  ctx.fillStyle = ctx.strokeStyle;
  ctx.globalAlpha = stroke.opacity;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const scaleFactor = Math.max(0.75, Math.min(1.6, width / 1000));
  const baseLineWidth = stroke.width * scaleFactor;
  ctx.lineWidth = stroke.tool === 'highlighter' ? baseLineWidth * 3.2 : baseLineWidth;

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
      const headLen = Math.max(10, ctx.lineWidth * 3.5);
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
    const x = Math.min(start.x, end.x) * width;
    const y = Math.min(start.y, end.y) * height;
    const w = Math.abs(end.x - start.x) * width;
    const h = Math.abs(end.y - start.y) * height;
    ctx.strokeRect(x, y, w, h);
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

  // Freehand pen / highlighter with quadratic smoothing & optional stylus pressure scaling
  if (pts.length === 1) {
    const p0 = pts[0]!;
    ctx.beginPath();
    ctx.arc(p0.x * width, p0.y * height, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  const avgPressure =
    pts.reduce((sum, pt) => sum + (typeof pt.p === 'number' && pt.p > 0 ? pt.p : 0.5), 0) /
    pts.length;
  if (stroke.tool === 'pen') {
    ctx.lineWidth = baseLineWidth * (0.65 + 0.7 * avgPressure);
  }

  ctx.beginPath();
  ctx.moveTo(pts[0]!.x * width, pts[0]!.y * height);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const cur = pts[i]!;
    const next = pts[i + 1]!;
    const midX = ((cur.x + next.x) / 2) * width;
    const midY = ((cur.y + next.y) / 2) * height;
    ctx.quadraticCurveTo(cur.x * width, cur.y * height, midX, midY);
  }
  const last = pts[pts.length - 1]!;
  ctx.lineTo(last.x * width, last.y * height);
  ctx.stroke();
  ctx.restore();
}

function readLocalFallbackBoards(): Record<string, WhiteboardDocument> {
  try {
    const raw = window.localStorage?.getItem(LOCAL_FALLBACK_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, WhiteboardDocument>;
  } catch {
    return {};
  }
}

function writeLocalFallbackBoards(map: Record<string, WhiteboardDocument>): void {
  try {
    window.localStorage?.setItem(LOCAL_FALLBACK_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage failures
  }
}

export interface WhiteboardPageProps extends AppPageProps {
  isActive?: boolean;
}

export const WhiteboardPage: React.FC<WhiteboardPageProps> = ({
  selectedPaperId,
  isActive = true,
}) => {
  const api = getDesktopApi();

  const [doc, setDoc] = useState<WhiteboardDocument>(() =>
    createEmptyWhiteboardDocument('', 'white', selectedPaperId)
  );
  const [pageIndex, setPageIndex] = useState<number>(0);
  const [activeTool, setActiveTool] = useState<WhiteboardTool>('pen');
  const [activeColor, setActiveColor] = useState<string>('auto');
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [penOnlyMode, setPenOnlyMode] = useState<boolean>(false);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [undoStack, setUndoStack] = useState<HistoryEntry[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryEntry[]>([]);

  // Save naming & library modals
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [libraryModalOpen, setLibraryModalOpen] = useState(false);
  const [savedBoards, setSavedBoards] = useState<WhiteboardListItem[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const drawingStrokeRef = useRef<WhiteboardStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const erasedInDragRef = useRef<boolean>(false);
  const preEraseStrokesRef = useRef<WhiteboardStroke[] | null>(null);

  const safePageIndex = Math.min(Math.max(0, pageIndex), Math.max(0, doc.pages.length - 1));
  const currentPage = doc.pages[safePageIndex] ?? createEmptyWhiteboardPage('white');
  const currentBg: WhiteboardBackground = currentPage.background;

  const commitPageStrokes = useCallback(
    (targetPageIdx: number, nextStrokes: WhiteboardStroke[], prevStrokes?: WhiteboardStroke[]) => {
      setDoc((prev) => {
        const target = prev.pages[targetPageIdx];
        if (!target) return prev;
        const snapshotPrev = prevStrokes ?? target.strokes;
        setUndoStack((hist) =>
          [...hist, { pageIndex: targetPageIdx, prevStrokes: snapshotPrev, nextStrokes }].slice(
            -MAX_HISTORY_STEPS
          )
        );
        setRedoStack([]);
        const nextPages = prev.pages.map((p, idx) =>
          idx === targetPageIdx ? { ...p, strokes: nextStrokes } : p
        );
        return {
          ...prev,
          pages: nextPages,
          updated_at: new Date().toISOString(),
        };
      });
      setIsDirty(true);
    },
    []
  );

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;

    const rect = stage.getBoundingClientRect();
    const cssWidth = Math.max(1, Math.floor(rect.width || 960));
    const cssHeight = Math.max(1, Math.floor(rect.height || 600));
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

    for (const stroke of currentPage.strokes) {
      drawStrokeOnContext(ctx, stroke, cssWidth, cssHeight, currentBg);
    }
    if (drawingStrokeRef.current) {
      drawStrokeOnContext(ctx, drawingStrokeRef.current, cssWidth, cssHeight, currentBg);
    }
  }, [currentPage.strokes, currentBg]);

  useEffect(() => {
    redrawCanvas();
  }, [redrawCanvas]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => redrawCanvas());
    obs.observe(stage);
    return () => obs.disconnect();
  }, [redrawCanvas]);

  const toNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>): WhiteboardPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const w = Math.max(1, rect.width || 960);
    const h = Math.max(1, rect.height || 600);
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / h));
    const p = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined;
    return p !== undefined ? { x, y, p } : { x, y };
  };

  const eraseAtPoint = (pt: WhiteboardPoint, canvasEl: HTMLCanvasElement) => {
    const rect = canvasEl.getBoundingClientRect();
    const w = Math.max(1, rect.width || 960);
    const h = Math.max(1, rect.height || 600);
    setDoc((prev) => {
      const page = prev.pages[safePageIndex];
      if (!page) return prev;
      const remaining = page.strokes.filter((s) => !hitTestStroke(s, pt.x, pt.y, w, h));
      if (remaining.length === page.strokes.length) return prev;
      erasedInDragRef.current = true;
      const nextPages = prev.pages.map((p, idx) =>
        idx === safePageIndex ? { ...p, strokes: remaining } : p
      );
      return { ...prev, pages: nextPages, updated_at: new Date().toISOString() };
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // Palm rejection: ignore touch when Pen-Only mode is enabled
    if (penOnlyMode && e.pointerType === 'touch') {
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 5) {
      return;
    }
    e.preventDefault();
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore capture failures in synthetic test events
    }

    const pt = toNormalizedPoint(e);
    // Support stylus eraser end / barrel eraser button automatically
    const isStylusEraser = e.pointerType === 'pen' && (e.button === 5 || e.buttons === 32);
    const effectiveTool: WhiteboardTool = isStylusEraser ? 'eraser' : activeTool;

    if (effectiveTool === 'eraser') {
      preEraseStrokesRef.current = currentPage.strokes;
      erasedInDragRef.current = false;
      eraseAtPoint(pt, e.currentTarget);
      return;
    }

    drawingStrokeRef.current = {
      id: `stk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      tool: effectiveTool,
      color: activeColor,
      width: strokeWidth,
      opacity: effectiveTool === 'highlighter' ? 0.34 : 1,
      points: [pt],
    };
    redrawCanvas();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    e.preventDefault();
    const pt = toNormalizedPoint(e);

    if (preEraseStrokesRef.current !== null) {
      eraseAtPoint(pt, e.currentTarget);
      return;
    }

    const active = drawingStrokeRef.current;
    if (!active) return;

    if (
      active.tool === 'line' ||
      active.tool === 'arrow' ||
      active.tool === 'rect' ||
      active.tool === 'ellipse'
    ) {
      active.points = [active.points[0]!, pt];
    } else {
      const prevPt = active.points[active.points.length - 1];
      if (!prevPt || Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y) >= 0.0012) {
        active.points.push(pt);
      }
    }
    redrawCanvas();
  };

  const finishPointerInteraction = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }

    if (preEraseStrokesRef.current !== null) {
      const before = preEraseStrokesRef.current;
      preEraseStrokesRef.current = null;
      if (erasedInDragRef.current) {
        erasedInDragRef.current = false;
        setUndoStack((hist) =>
          [
            ...hist,
            { pageIndex: safePageIndex, prevStrokes: before, nextStrokes: currentPage.strokes },
          ].slice(-MAX_HISTORY_STEPS)
        );
        setRedoStack([]);
        setIsDirty(true);
      }
      return;
    }

    const finished = drawingStrokeRef.current;
    drawingStrokeRef.current = null;
    if (finished && finished.points.length > 0) {
      commitPageStrokes(safePageIndex, [...currentPage.strokes, finished], currentPage.strokes);
    }
  };

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setDoc((d) => ({
        ...d,
        pages: d.pages.map((p, idx) =>
          idx === last.pageIndex ? { ...p, strokes: last.prevStrokes } : p
        ),
        updated_at: new Date().toISOString(),
      }));
      setPageIndex(last.pageIndex);
      setRedoStack((r) => [...r, last].slice(-MAX_HISTORY_STEPS));
      setIsDirty(true);
      return prev.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1]!;
      setDoc((d) => ({
        ...d,
        pages: d.pages.map((p, idx) =>
          idx === last.pageIndex ? { ...p, strokes: last.nextStrokes } : p
        ),
        updated_at: new Date().toISOString(),
      }));
      setPageIndex(last.pageIndex);
      setUndoStack((u) => [...u, last].slice(-MAX_HISTORY_STEPS));
      setIsDirty(true);
      return prev.slice(0, -1);
    });
  }, []);

  const handleClearCurrentPage = () => {
    if (currentPage.strokes.length === 0) return;
    commitPageStrokes(safePageIndex, [], currentPage.strokes);
    setStatusNotice('已清空当前页（可点「撤回」恢复）');
  };

  const handleToggleBackground = () => {
    const nextBg: WhiteboardBackground = currentBg === 'white' ? 'black' : 'white';
    setDoc((prev) => ({
      ...prev,
      pages: prev.pages.map((p, idx) =>
        idx === safePageIndex ? { ...p, background: nextBg } : p
      ),
      updated_at: new Date().toISOString(),
    }));
    setIsDirty(true);
  };

  const handleAddPage = () => {
    const newPage = createEmptyWhiteboardPage(currentBg);
    setDoc((prev) => {
      const nextPages = [
        ...prev.pages.slice(0, safePageIndex + 1),
        newPage,
        ...prev.pages.slice(safePageIndex + 1),
      ];
      return { ...prev, pages: nextPages, updated_at: new Date().toISOString() };
    });
    setPageIndex(safePageIndex + 1);
    setIsDirty(true);
  };

  const handleRemoveCurrentPage = () => {
    if (doc.pages.length <= 1) return;
    setDoc((prev) => {
      const nextPages = prev.pages.filter((_, idx) => idx !== safePageIndex);
      return { ...prev, pages: nextPages, updated_at: new Date().toISOString() };
    });
    setPageIndex(Math.max(0, safePageIndex - 1));
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(true);
  };

  const loadSavedBoards = useCallback(async () => {
    setLoadingLibrary(true);
    try {
      if (typeof api.listWhiteboards === 'function') {
        const list = await api.listWhiteboards();
        setSavedBoards(list);
      } else {
        const local = Object.values(readLocalFallbackBoards())
          .map((d) => ({
            id: d.id,
            name: d.name || '未命名白板',
            pageCount: d.pages.length,
            linkedPaperId: d.linkedPaperId ?? null,
            created_at: d.created_at,
            updated_at: d.updated_at,
          }))
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        setSavedBoards(local);
      }
    } finally {
      setLoadingLibrary(false);
    }
  }, [api]);

  const handleOpenSaveModal = () => {
    setNameDraft(doc.name || `白板草稿 ${new Date().toISOString().slice(0, 10)}`);
    setSaveModalOpen(true);
  };

  const handleConfirmSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const payload: WhiteboardDocument = {
        ...doc,
        name: trimmed,
        updated_at: new Date().toISOString(),
      };
      if (typeof api.saveWhiteboard === 'function') {
        const saved = await api.saveWhiteboard(payload);
        setDoc(saved);
      } else {
        const local = readLocalFallbackBoards();
        local[payload.id] = payload;
        writeLocalFallbackBoards(local);
        setDoc(payload);
      }
      setIsDirty(false);
      setSaveModalOpen(false);
      setStatusNotice(`已保存白板「${trimmed}」`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleOpenLibrary = async () => {
    setLibraryModalOpen(true);
    await loadSavedBoards();
  };

  const handleLoadBoard = async (boardId: string) => {
    let loaded: WhiteboardDocument | null = null;
    if (typeof api.readWhiteboard === 'function') {
      loaded = await api.readWhiteboard(boardId);
    } else {
      loaded = readLocalFallbackBoards()[boardId] ?? null;
    }
    if (loaded) {
      setDoc(loaded);
      setPageIndex(0);
      setUndoStack([]);
      setRedoStack([]);
      setIsDirty(false);
      setLibraryModalOpen(false);
      setStatusNotice(`已打开白板「${loaded.name}」`);
    }
  };

  const handleDeleteBoard = async (boardId: string) => {
    if (typeof api.deleteWhiteboard === 'function') {
      await api.deleteWhiteboard(boardId);
    } else {
      const local = readLocalFallbackBoards();
      delete local[boardId];
      writeLocalFallbackBoards(local);
    }
    await loadSavedBoards();
  };

  const handleNewBlankBoard = () => {
    setDoc(createEmptyWhiteboardDocument('', currentBg, selectedPaperId));
    setPageIndex(0);
    setUndoStack([]);
    setRedoStack([]);
    setIsDirty(false);
    setLibraryModalOpen(false);
    setStatusNotice('已新建空白草稿白板');
  };

  // Keyboard shortcuts for whiteboard: Ctrl+Z / Ctrl+Shift+Z, ArrowLeft/ArrowRight page turn
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (saveModalOpen || libraryModalOpen) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
      }
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
          setPageIndex((i) => Math.max(0, i - 1));
        } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
          setPageIndex((i) => Math.min(doc.pages.length - 1, i + 1));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, saveModalOpen, libraryModalOpen, handleUndo, handleRedo, doc.pages.length]);

  const boardTitle = useMemo(() => {
    if (doc.name.trim()) return doc.name;
    return '临时白板（未命名草稿）';
  }, [doc.name]);

  return (
    <div
      className={`whiteboard-page bg-${currentBg}`}
      data-testid={isActive ? 'whiteboard-page' : 'whiteboard-page-cached'}
      data-whiteboard-bg={currentBg}
    >
      {/* 顶部轻量悬浮胶囊 */}
      <div className="whiteboard-topbar">
        <div className="whiteboard-topbar-pill">
          <strong style={{ fontSize: 13 }} data-testid="whiteboard-title">
            ✎ {boardTitle}
          </strong>
          {isDirty && (
            <span className="status-pill amber" style={{ fontSize: 11 }}>
              未保存
            </span>
          )}
          {statusNotice && (
            <span style={{ fontSize: 12, opacity: 0.8 }} data-testid="whiteboard-status">
              · {statusNotice}
            </span>
          )}
        </div>

        <div className="whiteboard-topbar-pill">
          <button
            type="button"
            className="whiteboard-tool-btn"
            data-testid="whiteboard-bg-toggle"
            onClick={handleToggleBackground}
            title="一键切换纯白纸面 / 纯黑电子黑板"
          >
            {currentBg === 'white' ? '⬛ 切黑板' : '⬜ 切白板'}
          </button>
          <button
            type="button"
            className={`whiteboard-tool-btn ${showGrid ? 'active' : ''}`}
            data-testid="whiteboard-grid-toggle"
            onClick={() => setShowGrid((v) => !v)}
            title="显示或隐藏辅助坐标网格（适合经济学画图）"
          >
            网格
          </button>
          <button
            type="button"
            className={`whiteboard-tool-btn ${penOnlyMode ? 'active' : ''}`}
            data-testid="whiteboard-pen-only-toggle"
            onClick={() => setPenOnlyMode((v) => !v)}
            title="平板防误触：开启后仅响应手写笔与鼠标，忽略手指触碰"
          >
            {penOnlyMode ? '✒ 仅手写笔' : '防误触'}
          </button>
          <button
            type="button"
            className="whiteboard-tool-btn"
            data-testid="whiteboard-library-btn"
            onClick={() => void handleOpenLibrary()}
          >
            📂 白板库
          </button>
          <button
            type="button"
            className="whiteboard-tool-btn active"
            data-testid="whiteboard-save-btn"
            onClick={handleOpenSaveModal}
          >
            💾 保存并命名
          </button>
        </div>
      </div>

      {/* 全屏纯白/纯黑大画布 */}
      <div
        ref={stageRef}
        className={`whiteboard-canvas-stage bg-${currentBg} ${showGrid ? 'grid-visible' : ''}`}
      >
        <canvas
          ref={canvasRef}
          className={`whiteboard-canvas tool-${activeTool}`}
          data-testid="whiteboard-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointerInteraction}
          onPointerCancel={finishPointerInteraction}
        />
      </div>

      {/* 底部居中：希沃风格工具条 */}
      <div className="whiteboard-dock" role="toolbar" aria-label="白板书写与绘图工具">
        {TOOL_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`whiteboard-tool-btn ${activeTool === item.id ? 'active' : ''}`}
            data-testid={`wb-tool-${item.id}`}
            onClick={() => setActiveTool(item.id)}
            title={item.label}
          >
            <span>{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}

        <span className="whiteboard-dock-divider" />

        <div className="whiteboard-color-row" role="group" aria-label="画笔颜色">
          {COLOR_SWATCHES.map((swatch) => {
            const active = activeColor === swatch.id;
            const bgColor = currentBg === 'black' ? swatch.previewDark : swatch.previewLight;
            return (
              <button
                key={swatch.id}
                type="button"
                className={`whiteboard-color-dot ${active ? 'active' : ''}`}
                data-testid={`wb-color-${swatch.id}`}
                style={{ backgroundColor: bgColor }}
                title={swatch.label}
                aria-label={swatch.label}
                aria-pressed={active}
                onClick={() => setActiveColor(swatch.id)}
              />
            );
          })}
        </div>

        <span className="whiteboard-dock-divider" />

        {WIDTH_PRESETS.map((w) => (
          <button
            key={w.id}
            type="button"
            className={`whiteboard-tool-btn ${strokeWidth === w.id ? 'active' : ''}`}
            data-testid={`wb-width-${w.id}`}
            onClick={() => setStrokeWidth(w.id)}
          >
            {w.label}
          </button>
        ))}

        <span className="whiteboard-dock-divider" />

        <button
          type="button"
          className="whiteboard-tool-btn"
          data-testid="wb-undo-btn"
          disabled={undoStack.length === 0}
          onClick={handleUndo}
          title="撤回 (Ctrl+Z)"
        >
          ↶ 撤回
        </button>
        <button
          type="button"
          className="whiteboard-tool-btn"
          data-testid="wb-redo-btn"
          disabled={redoStack.length === 0}
          onClick={handleRedo}
          title="重做 (Ctrl+Shift+Z)"
        >
          ↷ 重做
        </button>
        <button
          type="button"
          className="whiteboard-tool-btn"
          data-testid="wb-clear-btn"
          disabled={currentPage.strokes.length === 0}
          onClick={handleClearCurrentPage}
          title="清除当前页全部笔迹（可撤回）"
        >
          🗑 清除
        </button>
      </div>

      {/* 右下角：分页管理器（加一页 + / 减一页 - / 上一页 / 下一页） */}
      <div className="whiteboard-pager" role="group" aria-label="白板分页控制">
        <button
          type="button"
          className="whiteboard-pager-btn"
          data-testid="wb-remove-page-btn"
          disabled={doc.pages.length <= 1}
          onClick={handleRemoveCurrentPage}
          title="删除当前页 (−)"
          aria-label="删除当前页"
        >
          −
        </button>
        <button
          type="button"
          className="whiteboard-pager-btn"
          data-testid="wb-prev-page-btn"
          disabled={safePageIndex <= 0}
          onClick={() => setPageIndex((i) => Math.max(0, i - 1))}
          title="上一页 (←)"
          aria-label="上一页"
        >
          ‹
        </button>
        <span className="whiteboard-pager-indicator" data-testid="wb-page-indicator">
          {safePageIndex + 1} / {doc.pages.length}
        </span>
        <button
          type="button"
          className="whiteboard-pager-btn"
          data-testid="wb-next-page-btn"
          disabled={safePageIndex >= doc.pages.length - 1}
          onClick={() => setPageIndex((i) => Math.min(doc.pages.length - 1, i + 1))}
          title="下一页 (→)"
          aria-label="下一页"
        >
          ›
        </button>
        <button
          type="button"
          className="whiteboard-pager-btn"
          data-testid="wb-add-page-btn"
          onClick={handleAddPage}
          title="加一页 (+)"
          aria-label="加一页"
        >
          +
        </button>
      </div>

      {/* 自主保存命名弹窗 */}
      {saveModalOpen && (
        <div
          className="whiteboard-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="保存并命名白板"
          data-testid="whiteboard-save-modal"
          onClick={() => setSaveModalOpen(false)}
        >
          <form
            className="whiteboard-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleConfirmSave(e)}
          >
            <h3 style={{ margin: 0, fontSize: 16 }}>保存白板内容</h3>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)' }}>
              当前白板共 {doc.pages.length} 页。你可以自由命名并保存到本地数据目录，随时回看。
            </p>
            <input
              type="text"
              className="input-control"
              data-testid="whiteboard-name-input"
              placeholder="输入白板名称（例如：古诺双寡头推导）"
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              autoFocus
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setSaveModalOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                data-testid="whiteboard-confirm-save-btn"
                disabled={saving || !nameDraft.trim()}
              >
                {saving ? '保存中...' : '确认保存'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 已保存白板管理弹窗 */}
      {libraryModalOpen && (
        <div
          className="whiteboard-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="已保存的白板列表"
          data-testid="whiteboard-library-modal"
          onClick={() => setLibraryModalOpen(false)}
        >
          <div className="whiteboard-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: 16 }}>已保存的白板</h3>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                data-testid="whiteboard-new-blank-btn"
                onClick={handleNewBlankBoard}
              >
                + 新建空白白板
              </button>
            </div>
            {loadingLibrary ? (
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>加载白板列表中...</div>
            ) : savedBoards.length === 0 ? (
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                暂无已保存的白板。书写完成后点击右上角「保存并命名」即可归档。
              </div>
            ) : (
              <div className="whiteboard-saved-list" data-testid="whiteboard-saved-list">
                {savedBoards.map((item) => (
                  <div
                    key={item.id}
                    className="whiteboard-saved-row"
                    data-testid={`wb-saved-item-${item.id}`}
                  >
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 13.5 }}>{item.name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {item.pageCount} 页 · 更新于 {item.updated_at.slice(0, 16).replace('T', ' ')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        data-testid={`wb-open-${item.id}`}
                        onClick={() => void handleLoadBoard(item.id)}
                      >
                        打开
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        data-testid={`wb-delete-${item.id}`}
                        onClick={() => void handleDeleteBoard(item.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setLibraryModalOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
