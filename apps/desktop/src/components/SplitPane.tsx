import React, { useCallback, useEffect, useRef, useState } from 'react';

export interface SplitPaneProps {
  left: React.ReactNode;
  right: React.ReactNode;
  initialRatio?: number;
  minRatio?: number;
  maxRatio?: number;
  leftLabel?: string;
  rightLabel?: string;
  rightCollapsed?: boolean;
  rightToggleBadge?: string;
  onToggleRightCollapsed?: () => void;
  onRatioChange?: (ratio: number) => void;
}

export function clampSplitRatio(ratio: number, minRatio: number, maxRatio: number): number {
  if (!Number.isFinite(ratio)) return minRatio;
  return Math.min(maxRatio, Math.max(minRatio, Math.round(ratio * 10) / 10));
}

export const SplitPane: React.FC<SplitPaneProps> = ({
  left,
  right,
  initialRatio = 50,
  minRatio = 25,
  maxRatio = 75,
  leftLabel = '原文阅读',
  rightLabel = '七栏笔记',
  rightCollapsed = false,
  rightToggleBadge,
  onToggleRightCollapsed,
  onRatioChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [ratio, setRatio] = useState<number>(() =>
    clampSplitRatio(initialRatio, minRatio, maxRatio)
  );
  const ratioRef = useRef<number>(ratio);
  ratioRef.current = ratio;
  const [isDragging, setIsDragging] = useState(false);
  const dragModeRef = useRef<'pointer' | 'mouse' | null>(null);
  const cachedRectRef = useRef<{ left: number; width: number } | null>(null);
  const onRatioChangeRef = useRef(onRatioChange);
  onRatioChangeRef.current = onRatioChange;
  const [mobileTab, setMobileTab] = useState<'left' | 'right'>('left');

  const updateRatio = useCallback(
    (next: number, commit: boolean) => {
      const clamped = clampSplitRatio(next, minRatio, maxRatio);
      if (clamped !== ratioRef.current) {
        ratioRef.current = clamped;
        setRatio(clamped);
      }
      if (commit) {
        onRatioChangeRef.current?.(clamped);
      }
    },
    [minRatio, maxRatio]
  );

  const computeRatioFromClientX = useCallback(
    (clientX: number, commit: boolean) => {
      let rect = cachedRectRef.current;
      if (!rect || rect.width <= 0) {
        const el = containerRef.current;
        if (!el) return;
        const domRect = el.getBoundingClientRect();
        if (domRect.width <= 0) return;
        rect = { left: domRect.left, width: domRect.width };
        cachedRectRef.current = rect;
      }
      const pct = ((clientX - rect.left) / rect.width) * 100;
      updateRatio(pct, commit);
    },
    [updateRatio]
  );

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (dragModeRef.current !== 'mouse') return;
      computeRatioFromClientX(e.clientX, false);
    };
    const handlePointerMove = (e: PointerEvent) => {
      if (dragModeRef.current !== 'pointer') return;
      computeRatioFromClientX(e.clientX, false);
    };
    const stopDrag = () => {
      dragModeRef.current = null;
      cachedRectRef.current = null;
      setIsDragging(false);
      onRatioChangeRef.current?.(ratioRef.current);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('mouseup', stopDrag);
    window.addEventListener('pointerup', stopDrag);
    window.addEventListener('pointercancel', stopDrag);
    window.addEventListener('blur', stopDrag);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('mouseup', stopDrag);
      window.removeEventListener('pointerup', stopDrag);
      window.removeEventListener('pointercancel', stopDrag);
      window.removeEventListener('blur', stopDrag);
    };
  }, [isDragging, computeRatioFromClientX]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 5 : 2;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      updateRatio(ratioRef.current - step, true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      updateRatio(ratioRef.current + step, true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      updateRatio(minRatio, true);
    } else if (e.key === 'End') {
      e.preventDefault();
      updateRatio(maxRatio, true);
    }
  };

  return (
    <div className="split-pane-root" data-testid="split-pane">
      <div className="split-pane-mobile-tabs" role="tablist" aria-label="工作台视图切换">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'left'}
          className={`filter-tab-btn ${mobileTab === 'left' ? 'active' : ''}`}
          data-testid="split-mobile-tab-left"
          onClick={() => setMobileTab('left')}
        >
          {leftLabel}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === 'right'}
          className={`filter-tab-btn ${mobileTab === 'right' ? 'active' : ''}`}
          data-testid="split-mobile-tab-right"
          onClick={() => setMobileTab('right')}
        >
          {rightLabel}
        </button>
      </div>

      <div
        ref={containerRef}
        className={`split-pane-container ${
          mobileTab === 'left' ? 'narrow-tab-left' : 'narrow-tab-right'
        } ${rightCollapsed ? 'right-collapsed' : ''} ${isDragging ? 'dragging' : ''}`}
        data-notes-collapsed={rightCollapsed ? 'true' : 'false'}
      >
        <div
          className="split-pane-left"
          data-testid="split-pane-left"
          style={
            rightCollapsed
              ? { flexBasis: '100%', width: '100%' }
              : { flexBasis: `${ratio}%`, width: `${ratio}%` }
          }
        >
          {left}
        </div>

        {onToggleRightCollapsed && rightCollapsed && (
          <button
            type="button"
            className="notes-edge-pull-tab"
            data-testid="notes-drawer-toggle-btn"
            onClick={onToggleRightCollapsed}
            title="拉出右侧七栏笔记（Ctrl+\）"
            aria-label="拉出右侧七栏笔记"
          >
            <span className="notes-edge-arrow" aria-hidden="true">
              ◀
            </span>
            <span className="notes-edge-label">笔记</span>
            {rightToggleBadge && <span className="notes-edge-badge">{rightToggleBadge}</span>}
          </button>
        )}

        <button
          type="button"
          role="separator"
          aria-label="拖拽调整左右分屏比例"
          aria-orientation="vertical"
          aria-valuemin={minRatio}
          aria-valuemax={maxRatio}
          aria-valuenow={Math.round(ratio)}
          className={`split-pane-resizer ${isDragging ? 'dragging' : ''} ${rightCollapsed ? 'collapsed' : ''}`}
          data-testid="split-pane-resizer"
          onMouseDown={(e) => {
            if (dragModeRef.current === 'pointer') return;
            e.preventDefault();
            dragModeRef.current = 'mouse';
            const el = containerRef.current;
            if (el) {
              const r = el.getBoundingClientRect();
              cachedRectRef.current = r.width > 0 ? { left: r.left, width: r.width } : null;
            }
            setIsDragging(true);
            computeRatioFromClientX(e.clientX, false);
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            dragModeRef.current = 'pointer';
            try {
              e.currentTarget.setPointerCapture?.(e.pointerId);
            } catch {
              // ignore pointer capture errors in synthetic test events
            }
            const el = containerRef.current;
            if (el) {
              const r = el.getBoundingClientRect();
              cachedRectRef.current = r.width > 0 ? { left: r.left, width: r.width } : null;
            }
            setIsDragging(true);
            computeRatioFromClientX(e.clientX, false);
          }}
          onKeyDown={handleKeyDown}
          title="左右拖拽或使用方向键调整分屏比例（25%–75%）"
        >
          <span className="split-pane-resizer-bar" aria-hidden="true" />
        </button>

        {onToggleRightCollapsed && !rightCollapsed && (
          <button
            type="button"
            className="notes-collapse-arrow-btn"
            data-testid="notes-drawer-toggle-btn"
            style={{ left: `calc(${ratio}% - 10px)` }}
            onClick={onToggleRightCollapsed}
            title="收起右侧笔记，扩大阅读区（Ctrl+\）"
            aria-label="收起右侧笔记"
          >
            ▶
          </button>
        )}

        <div
          className={`split-pane-right ${rightCollapsed ? 'collapsed' : ''}`}
          data-testid="split-pane-right"
          aria-hidden={rightCollapsed}
          style={
            rightCollapsed
              ? { flexBasis: '0%', width: '0%' }
              : { flexBasis: `${100 - ratio}%`, width: `${100 - ratio}%` }
          }
        >
          {right}
        </div>
      </div>
    </div>
  );
};
