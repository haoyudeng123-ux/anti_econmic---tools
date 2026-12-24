import type { CoreNoteFieldKey, OpenQuestionItem } from './notes.js';

export type AuthMode = 'local_guest' | 'account';

export interface AuthSession {
  mode: AuthMode;
  userId: string;
  displayName: string;
  authenticatedAt?: string;
}

export interface AuthAdapter {
  getSession(): Promise<AuthSession>;
  signIn(credentials?: Record<string, string>): Promise<AuthSession>;
  signOut(): Promise<AuthSession>;
}

export interface SanitizedPaperNotePackage {
  schema_version: string;
  exported_at: string;
  paper: {
    title: string;
    chinese_title: string;
    author: string;
    year: number;
    journal: string;
    tags: string[];
  };
  notes_user: Record<CoreNoteFieldKey | 'other_text', string> & {
    no_other_supplement: boolean;
    open_questions: OpenQuestionItem[];
  };
  total_minutes: number;
}

export interface FriendShareAdapter {
  exportSanitizedPaperNotePackage(paperId: string): Promise<SanitizedPaperNotePackage>;
  importSharedPackage(payload: unknown): Promise<SanitizedPaperNotePackage>;
}

export type TranslationStyle = 'academic' | 'accessible';

export interface EconomicsTermNote {
  term: string;
  original?: string;
  explanation: string;
}

export interface TranslationResult {
  translatedText: string;
  sourceLang?: string;
  targetLang: string;
  providerName: string;
  style?: TranslationStyle;
  plainSummary?: string;
  economicsTerms?: EconomicsTermNote[];
}

export interface PaperTranslationSegment {
  index: number;
  paragraphIndex?: number;
  paragraphEndIndex?: number;
  source: string;
  translated: string;
  fromCache?: boolean;
  model?: string;
}

export interface PaperParagraphTranslation {
  paragraphIndex: number;
  source: string;
  translated: string;
  translated_at: string;
  style: TranslationStyle;
  target_lang: string;
  model: string;
  source_fingerprint?: string;
}

export interface TranslationRangeRecord {
  startParagraph: number;
  endParagraph: number;
  translated_at: string;
}

export interface RangeTranslationOptionsInput {
  startParagraph: number;
  endParagraph: number;
  targetLang?: string;
  style?: TranslationStyle;
  forceRefresh?: boolean;
  providerConfigId?: string;
  /** Optional batch packing threshold (chars) to combine consecutive short paragraphs into one request to save tokens. */
  batchMaxChars?: number;
}

export interface PaperPageTranslationEntry {
  pageNumber: number;
  source: string;
  translated: string;
  translated_at: string;
  provider: string;
  model: string;
  style: TranslationStyle;
}

export interface PaperFullTranslationCache {
  schema_version: string;
  paper_id: string;
  target_lang: string;
  style?: TranslationStyle;
  provider: string;
  model: string;
  source_fingerprint: string;
  translated_at: string;
  total_segments: number;
  completed_segments: number;
  is_complete: boolean;
  segments: PaperTranslationSegment[];
  full_translated_text: string;
  page_translations?: Record<number, PaperPageTranslationEntry>;
  active_range?: { startParagraph: number; endParagraph: number } | null;
  translated_ranges?: TranslationRangeRecord[];
  paragraph_translations?: Record<number, PaperParagraphTranslation>;
  paragraph_variants?: Record<string, Record<number, PaperParagraphTranslation>>;
}

export type DocumentVisionParseMode = 'full_page' | 'region_crop';

export type VisionElementKind =
  | 'table'
  | 'game_matrix'
  | 'chart'
  | 'formula'
  | 'flowchart'
  | 'garbled_recovery';

export interface VisionCropRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PaperVisionPageCacheEntry {
  id: string;
  pageNumber: number;
  mode: DocumentVisionParseMode;
  region?: VisionCropRegion;
  imageHash: string;
  markdown: string;
  detectedElements: VisionElementKind[];
  provider: string;
  model: string;
  parsedAt: string;
  reusedFromPage?: number;
}

export interface PaperVisionCacheFile {
  schema_version: '1.0.0';
  paper_id: string;
  pages: Record<number, PaperVisionPageCacheEntry[]>;
  updated_at: string;
}

export interface PageVisionParseInput {
  paperId: string;
  pageNumber: number;
  mode: DocumentVisionParseMode;
  imageBase64: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  /** 16-hex-char perceptual 8x8 dHash computed locally from the page/crop image */
  imageHash: string;
  region?: VisionCropRegion;
  providerConfigId?: string;
  forceRefresh?: boolean;
}

export interface TranslatorPlugin {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  translateSelection(text: string, targetLang: string): Promise<TranslationResult>;
}

export interface PluginAdapterRegistry {
  registerTranslator(plugin: TranslatorPlugin): void;
  unregisterTranslator(pluginId: string): boolean;
  getTranslator(pluginId: string): TranslatorPlugin | undefined;
  listTranslators(): TranslatorPlugin[];
}
