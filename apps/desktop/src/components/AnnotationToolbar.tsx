import React from 'react';
import type {
  AnnotationColor,
  InkDrawTool,
  ReaderFontFamilyId,
  ReaderPreferences,
  ReaderThemeId,
} from '@anti-economic/core';

export const INK_DRAW_TOOL_OPTIONS: ReadonlyArray<{
  id: InkDrawTool;
  label: string;
  icon: string;
}> = [
  { id: 'browse', label: '浏览/划词', icon: '↖' },
  { id: 'pen', label: '画笔', icon: '🖊' },
  { id: 'highlighter', label: '荧光笔', icon: '🖍' },
  { id: 'line', label: '直线', icon: '／' },
  { id: 'arrow', label: '箭头', icon: '↗' },
  { id: 'rect', label: '方框', icon: '▭' },
  { id: 'ellipse', label: '圈点', icon: '◯' },
  { id: 'free_pin', label: '自由便签', icon: '📌' },
  { id: 'eraser', label: '橡皮擦', icon: '⌫' },
];

export const INK_COLOR_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: '#dc2626', label: '朱红（圈均衡）' },
  { id: '#2563eb', label: '靛蓝（对照标注）' },
  { id: '#1c222d', label: '深墨黑' },
  { id: '#16a34a', label: '翠绿' },
  { id: '#ea580c', label: '琥珀橙' },
  { id: '#9333ea', label: '紫罗兰' },
  { id: '#facc15', label: '鹅黄荧光' },
];

export const READER_THEME_OPTIONS: ReadonlyArray<{ id: ReaderThemeId; label: string }> = [
  { id: 'shining', label: '视宁护眼' },
  { id: 'warm_paper', label: '暖羊皮纸' },
  { id: 'soft_green', label: '护眼豆沙绿' },
  { id: 'night_ink', label: '夜间暗墨' },
];

export const READER_FONT_OPTIONS: ReadonlyArray<{ id: ReaderFontFamilyId; label: string }> = [
  { id: 'serif', label: '衬线学术' },
  { id: 'sans', label: '无衬线' },
  { id: 'wenkai', label: '楷体手写' },
];

export const ANNOTATION_COLOR_OPTIONS: ReadonlyArray<{ id: AnnotationColor; label: string }> = [
  { id: 'butter', label: '鹅黄' },
  { id: 'mint', label: '薄荷' },
  { id: 'sky', label: '天青' },
  { id: 'peach', label: '浅桃' },
  { id: 'lavender', label: '淡紫' },
];

export interface AnnotationToolbarProps {
  preferences: ReaderPreferences;
  annotationCount?: number;
  inkStrokeCount?: number;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  activeDrawTool?: InkDrawTool;
  onSelectDrawTool?: (tool: InkDrawTool) => void;
  activeInkColor?: string;
  onSelectInkColor?: (color: string) => void;
  inkStrokeWidth?: number;
  onSelectInkStrokeWidth?: (width: number) => void;
  penOnlyMode?: boolean;
  onTogglePenOnlyMode?: () => void;
  onClearCurrentPageInk?: () => void;
  onUpdatePreferences: (patch: Partial<ReaderPreferences>) => void;
}

export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  preferences,
  annotationCount = 0,
  inkStrokeCount = 0,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  activeDrawTool = 'browse',
  onSelectDrawTool,
  activeInkColor = '#dc2626',
  onSelectInkColor,
  inkStrokeWidth = 3,
  onSelectInkStrokeWidth,
  penOnlyMode = false,
  onTogglePenOnlyMode,
  onClearCurrentPageInk,
  onUpdatePreferences,
}) => {
  return (
    <div
      className="reader-annotation-toolbar"
      data-testid="annotation-toolbar"
      role="toolbar"
      aria-label="护眼模式与纸质批注设置"
    >
      <div className="reader-annotation-toolbar-group">
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span style={{ fontSize: 11.5, opacity: 0.85 }}>护眼</span>
          <select
            aria-label="阅读器护眼主题"
            className="reader-mini-select"
            data-testid="reader-theme-select"
            value={preferences.theme}
            onChange={(e) => onUpdatePreferences({ theme: e.target.value as ReaderThemeId })}
          >
            {READER_THEME_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <select
          aria-label="阅读器字体"
          className="reader-mini-select"
          data-testid="reader-font-select"
          value={preferences.fontFamily}
          onChange={(e) =>
            onUpdatePreferences({ fontFamily: e.target.value as ReaderFontFamilyId })
          }
        >
          {READER_FONT_OPTIONS.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="btn btn-sm"
          data-testid="reader-font-dec"
          aria-label="减小字号"
          disabled={preferences.fontSizePx <= 13}
          onClick={() =>
            onUpdatePreferences({ fontSizePx: Math.max(13, preferences.fontSizePx - 1) })
          }
        >
          A-
        </button>
        <span
          data-testid="reader-font-size-label"
          style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
        >
          {preferences.fontSizePx}px
        </span>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="reader-font-inc"
          aria-label="增大字号"
          disabled={preferences.fontSizePx >= 22}
          onClick={() =>
            onUpdatePreferences({ fontSizePx: Math.min(22, preferences.fontSizePx + 1) })
          }
        >
          A+
        </button>

        <select
          aria-label="行距"
          className="reader-mini-select"
          data-testid="reader-line-height-select"
          value={String(preferences.lineHeight)}
          onChange={(e) =>
            onUpdatePreferences({ lineHeight: Number.parseFloat(e.target.value) || 1.8 })
          }
        >
          <option value="1.5">行距 1.5</option>
          <option value="1.8">行距 1.8</option>
          <option value="2">行距 2.0</option>
          <option value="2.1">行距 2.1</option>
        </select>
      </div>

      <div className="reader-annotation-toolbar-group">
        <div
          className="hl-color-swatch-group"
          role="group"
          aria-label="荧光笔高亮色"
          data-testid="hl-color-picker"
        >
          <span style={{ fontSize: 11, opacity: 0.8 }}>荧光笔</span>
          {ANNOTATION_COLOR_OPTIONS.map((colorOpt) => {
            const active = preferences.highlightColor === colorOpt.id;
            return (
              <button
                key={colorOpt.id}
                type="button"
                className={`hl-color-swatch ${active ? 'active' : ''}`}
                data-hl-color={colorOpt.id}
                data-testid={`hl-color-btn-${colorOpt.id}`}
                aria-label={`选择${colorOpt.label}荧光笔`}
                aria-pressed={active}
                title={colorOpt.label}
                onClick={() => onUpdatePreferences({ highlightColor: colorOpt.id })}
              />
            );
          })}
        </div>

        {(onUndo || onRedo) && (
          <div className="annotation-undo-group" role="group" aria-label="批注撤回与重做">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="annotation-undo-btn"
              disabled={!canUndo}
              onClick={() => onUndo?.()}
              title="撤回上一步批注操作 (Ctrl+Z)"
            >
              ↶ 撤回
            </button>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="annotation-redo-btn"
              disabled={!canRedo}
              onClick={() => onRedo?.()}
              title="重做批注操作 (Ctrl+Shift+Z)"
            >
              ↷ 重做
            </button>
          </div>
        )}

        <button
          type="button"
          className={`btn btn-sm ${!preferences.showAnnotations ? 'btn-primary' : ''}`}
          data-testid="toggle-clean-view-btn"
          aria-pressed={!preferences.showAnnotations}
          onClick={() =>
            onUpdatePreferences({ showAnnotations: !preferences.showAnnotations })
          }
          title="切换纯净原文/显示批注（仅隐藏视觉标记，绝不删除批注数据）"
        >
          {preferences.showAnnotations
            ? `纯净原文${annotationCount + inkStrokeCount > 0 ? ` (${annotationCount + inkStrokeCount})` : ''}`
            : `显示批注${annotationCount + inkStrokeCount > 0 ? ` (${annotationCount + inkStrokeCount})` : ''}`}
        </button>
      </div>

      {onSelectDrawTool && (
        <div
          className="reader-ink-toolbar-row"
          data-testid="ink-annotation-toolbar"
          role="group"
          aria-label="画笔、荧光笔与论文画图辅助工具"
        >
          <div className="reader-ink-tools-group">
            {INK_DRAW_TOOL_OPTIONS.map((toolOpt) => {
              const active = activeDrawTool === toolOpt.id;
              return (
                <button
                  key={toolOpt.id}
                  type="button"
                  className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                  data-testid={`ink-tool-${toolOpt.id}`}
                  aria-pressed={active}
                  onClick={() => onSelectDrawTool(toolOpt.id)}
                  title={toolOpt.label}
                >
                  <span>{toolOpt.icon}</span>
                  <span>{toolOpt.label}</span>
                </button>
              );
            })}
          </div>

          {onSelectInkColor && (
            <div className="reader-ink-color-group" role="group" aria-label="画笔与圈注颜色">
              {INK_COLOR_OPTIONS.map((c) => {
                const active = activeInkColor === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`ink-color-dot ${active ? 'active' : ''}`}
                    data-testid={`ink-color-${c.id}`}
                    style={{ backgroundColor: c.id }}
                    aria-label={c.label}
                    aria-pressed={active}
                    title={c.label}
                    onClick={() => onSelectInkColor(c.id)}
                  />
                );
              })}
            </div>
          )}

          {onSelectInkStrokeWidth && (
            <div className="reader-ink-width-group" role="group" aria-label="画笔粗细">
              {[
                { w: 2, label: '细' },
                { w: 3, label: '中' },
                { w: 6, label: '粗' },
              ].map((opt) => (
                <button
                  key={opt.w}
                  type="button"
                  className={`btn btn-sm ${inkStrokeWidth === opt.w ? 'btn-primary' : ''}`}
                  data-testid={`ink-width-${opt.w}`}
                  onClick={() => onSelectInkStrokeWidth(opt.w)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {onTogglePenOnlyMode && (
            <button
              type="button"
              className={`btn btn-sm ${penOnlyMode ? 'btn-primary' : ''}`}
              data-testid="ink-pen-only-btn"
              aria-pressed={penOnlyMode}
              onClick={onTogglePenOnlyMode}
              title="平板防误触：开启后画笔仅响应手写笔与鼠标，手指继续滚动翻页"
            >
              {penOnlyMode ? '✒ 仅手写笔' : '防误触'}
            </button>
          )}

          {onClearCurrentPageInk && inkStrokeCount > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="ink-clear-page-btn"
              onClick={onClearCurrentPageInk}
              title="清除当前页/文本墨迹（可点击撤回恢复）"
            >
              清本页墨迹
            </button>
          )}
        </div>
      )}
    </div>
  );
};
