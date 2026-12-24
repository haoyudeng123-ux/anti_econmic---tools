import type { NoteFieldKey } from './notes.js';

export type ReadingStepNumber = 1 | 2 | 3 | 4 | 5;

export type PaperSourceType = 'pdf' | 'md' | 'txt' | 'docx' | 'epub' | 'none';

export interface PaperMeta {
  paper_id: string;
  dir_name: string;
  preset_id: number | null;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  journal: string;
  nobel_laureate_work: boolean;
  nobel_year: number | null;
  is_jep_open_access: boolean;
  free_access_hint: string;
  tier: string;
  tier_code: string;
  math_level: string;
  math_level_score: number;
  suggested_stage: string;
  suggested_order: number | null;
  tags: string[];
  reason: string;
  source_rel_path: string | null;
  source_type: PaperSourceType;
  current_step: 0 | ReadingStepNumber;
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
}

export interface PageFootnoteItem {
  indexLabel: string;
  text: string;
  pageNumber: number;
}

export type StructuredBlockType = 'heading' | 'body' | 'caption';

export interface StructuredDocumentBlock {
  id: string;
  pageNumber: number;
  blockType: StructuredBlockType;
  paragraphIndex?: number;
  text: string;
}

export interface StructuredParagraph {
  index: number;
  pageStart: number;
  pageEnd: number;
  blockType: StructuredBlockType;
  text: string;
}

export type PdfPageTextQuality = 'clean' | 'garbled' | 'sparse_transition' | 'scan_image';

export interface ExtractedTextPage {
  pageNumber: number;
  text: string;
  blocks?: StructuredDocumentBlock[];
  footnotes?: PageFootnoteItem[];
  pageNumberLabel?: string;
  hasFootnoteRule?: boolean;
  textQuality?: PdfPageTextQuality;
  garbleRatio?: number;
}

export interface ExtractedTextCache {
  hasTextLayer: boolean;
  fullText: string;
  pageCount: number;
  pages?: ExtractedTextPage[];
  paragraphs?: StructuredParagraph[];
  garbledPageCount?: number;
  processingStrategy?: 'background_textify_with_canvas' | 'direct_structured_editable';
  layoutVersion?: string;
  extractedAt?: string;
  warning?: string;
}

export interface LibraryIndexItem {
  paper_id: string;
  dir_name: string;
  preset_id: number | null;
  title: string;
  chinese_title: string;
  author: string;
  year: number;
  journal: string;
  tags: string[];
  tier_code: string;
  suggested_order: number | null;
  current_step: 0 | ReadingStepNumber;
  is_read: boolean;
  completed_count: number;
  missing_keys: NoteFieldKey[];
  missing_labels: string[];
  total_minutes: number;
  open_questions_count: number;
  unresolved_questions_count: number;
  has_source: boolean;
  source_type: PaperSourceType;
  last_opened_at: string | null;
  first_completed_at: string | null;
  updated_at: string;
}

export interface LibraryIndex {
  schema_version: string;
  updated_at: string;
  papers: LibraryIndexItem[];
}
