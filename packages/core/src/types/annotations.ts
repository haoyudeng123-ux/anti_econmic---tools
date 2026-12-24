import type { CoreNoteFieldKey } from './notes.js';

export type AnnotationColor = 'butter' | 'mint' | 'sky' | 'peach' | 'lavender';

export type AnnotationTarget =
  | 'source_text'
  | 'translated'
  | 'bilingual_source'
  | 'bilingual_target';

export interface PaperAnnotationItem {
  id: string;
  paper_id: string;
  target: AnnotationTarget;
  pageNumber?: number;
  paragraphIndex?: number;
  startOffset: number;
  endOffset: number;
  quote: string;
  prefixContext?: string;
  suffixContext?: string;
  color: AnnotationColor;
  noteText?: string;
  linkedNoteField?: CoreNoteFieldKey | 'other_text';
  createdAt: string;
  updatedAt: string;
}

export type AnnotationAnchorSpace =
  | 'pdf_page'
  | 'text_block'
  | 'margin_left'
  | 'margin_right'
  | 'para_gap';

export type InkDrawTool =
  | 'browse'
  | 'pen'
  | 'highlighter'
  | 'line'
  | 'arrow'
  | 'rect'
  | 'ellipse'
  | 'eraser'
  | 'free_pin';

export interface InkPoint {
  x: number;
  y: number;
  p?: number;
}

export interface PaperInkStroke {
  id: string;
  paper_id: string;
  anchorSpace: 'pdf_page' | 'text_block' | 'para_gap';
  pageNumber?: number;
  paragraphIndex?: number;
  tool: 'pen' | 'highlighter' | 'line' | 'arrow' | 'rect' | 'ellipse';
  color: string;
  width: number;
  opacity: number;
  points: InkPoint[];
  createdAt: string;
}

export interface PaperFreeNotePin {
  id: string;
  paper_id: string;
  anchorSpace: AnnotationAnchorSpace;
  pageNumber?: number;
  paragraphIndex?: number;
  /** Normalized [0..1] coordinate within the anchored surface */
  x: number;
  y: number;
  color: AnnotationColor;
  text: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperAnnotationsFile {
  schema_version: '1.0.0';
  paper_id: string;
  items: PaperAnnotationItem[];
  inkStrokes?: PaperInkStroke[];
  freeNotes?: PaperFreeNotePin[];
  updated_at: string;
}

export function createEmptyAnnotationsFile(
  paperId: string,
  nowIso: string = new Date().toISOString()
): PaperAnnotationsFile {
  return {
    schema_version: '1.0.0',
    paper_id: paperId,
    items: [],
    updated_at: nowIso,
  };
}
