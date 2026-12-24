export type WhiteboardBackground = 'white' | 'black';

export type WhiteboardTool =
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'eraser';

export interface WhiteboardPoint {
  /** Normalized X coordinate in [0..1] relative to board width */
  x: number;
  /** Normalized Y coordinate in [0..1] relative to board height */
  y: number;
  /** Optional stylus pressure in [0..1] */
  p?: number;
}

export interface WhiteboardStroke {
  id: string;
  tool: Exclude<WhiteboardTool, 'eraser'>;
  /** Hex color or 'auto' (black on white board, white chalk on black board) */
  color: string;
  /** Logical stroke width in px at 1000px reference width */
  width: number;
  opacity: number;
  points: WhiteboardPoint[];
}

export interface WhiteboardPageData {
  id: string;
  background: WhiteboardBackground;
  strokes: WhiteboardStroke[];
}

export interface WhiteboardDocument {
  schema_version: '1.0.0';
  id: string;
  name: string;
  linkedPaperId?: string | null;
  pages: WhiteboardPageData[];
  created_at: string;
  updated_at: string;
}

export interface WhiteboardListItem {
  id: string;
  name: string;
  pageCount: number;
  linkedPaperId?: string | null;
  created_at: string;
  updated_at: string;
}

export function createEmptyWhiteboardPage(
  background: WhiteboardBackground = 'white'
): WhiteboardPageData {
  return {
    id: `wbp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    background,
    strokes: [],
  };
}

export function createEmptyWhiteboardDocument(
  name = '',
  background: WhiteboardBackground = 'white',
  linkedPaperId: string | null = null
): WhiteboardDocument {
  const now = new Date().toISOString();
  return {
    schema_version: '1.0.0',
    id: `wb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name,
    linkedPaperId,
    pages: [createEmptyWhiteboardPage(background)],
    created_at: now,
    updated_at: now,
  };
}
