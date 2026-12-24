import type {
  AiCacheFile,
  AiRefNotes,
  AppConfig,
  ExtractedTextCache,
  GlossaryEntry,
  LibraryIndex,
  LibraryIndexItem,
  PaperAnnotationsFile,
  PaperFullTranslationCache,
  PaperMeta,
  PaperSessionsFile,
  PaperSourceType,
  PaperVisionCacheFile,
  ReadingPlan,
  ReadingSessionRecord,
  ReadingStepNumber,
  RollingBatchReport,
  UserNotes,
  WhiteboardDocument,
  WhiteboardListItem,
} from '../types/index.js';

export interface ImportPaperSourceInput {
  fileName: string;
  bytes?: Uint8Array;
  sourcePath?: string;
  sourceType: Exclude<PaperSourceType, 'none'>;
}

export interface ImportPaperInput {
  title: string;
  chinese_title?: string;
  author: string;
  year: number;
  journal?: string;
  tags?: string[];
  reason?: string;
  preset_id?: number | null;
  suggested_order?: number | null;
  tier?: string;
  tier_code?: string;
  math_level?: string;
  math_level_score?: number;
  suggested_stage?: string;
  free_access_hint?: string;
  nobel_laureate_work?: boolean;
  nobel_year?: number | null;
  is_jep_open_access?: boolean;
  sourceFile?: ImportPaperSourceInput;
}

export interface PaperBundle {
  meta: PaperMeta;
  notesUser: UserNotes;
  notesAiRef: AiRefNotes | null;
  sessions: PaperSessionsFile;
  extractedText: ExtractedTextCache | null;
  annotations?: PaperAnnotationsFile;
}

export interface StorageAdapter {
  getDataRoot(): string;
  initialize(): Promise<void>;

  readAppConfig(): Promise<AppConfig>;
  writeAppConfig(config: AppConfig): Promise<void>;

  readReadingPlan(): Promise<ReadingPlan>;
  writeReadingPlan(plan: ReadingPlan): Promise<void>;

  readLibraryIndex(): Promise<LibraryIndex>;
  rebuildLibraryIndex(): Promise<LibraryIndex>;
  listPapers(): Promise<LibraryIndexItem[]>;

  getPaperBundle(paperId: string): Promise<PaperBundle>;
  importPaper(input: ImportPaperInput): Promise<PaperBundle>;
  attachSourceToPaper(paperId: string, source: ImportPaperSourceInput): Promise<PaperBundle>;
  readPaperSourceBytes(paperId: string): Promise<Uint8Array | null>;

  savePaperMeta(paperId: string, meta: PaperMeta): Promise<PaperMeta>;
  saveUserNotes(
    paperId: string,
    notes: UserNotes
  ): Promise<{ notes: UserNotes; indexItem: LibraryIndexItem }>;
  saveAiRefNotes(paperId: string, aiRef: AiRefNotes): Promise<AiRefNotes>;

  appendReadingSessions(
    paperId: string,
    newSessions: ReadingSessionRecord[],
    stepIncrements?: Partial<Record<ReadingStepNumber, number>>
  ): Promise<PaperSessionsFile>;
  saveSessionsFile(
    paperId: string,
    sessionsFile: PaperSessionsFile
  ): Promise<PaperSessionsFile>;
  saveExtractedText(
    paperId: string,
    extracted: ExtractedTextCache
  ): Promise<ExtractedTextCache>;

  markPaperOpened(paperId: string, openedAtIso?: string): Promise<PaperMeta>;

  listRollingBatchReports(): Promise<RollingBatchReport[]>;
  saveRollingBatchReport(report: RollingBatchReport): Promise<void>;

  readPaperTranslation?(paperId: string): Promise<PaperFullTranslationCache | null>;
  savePaperTranslation?(
    paperId: string,
    cache: PaperFullTranslationCache
  ): Promise<PaperFullTranslationCache>;
  deletePaperTranslation?(paperId: string): Promise<void>;

  readPaperAnnotations?(paperId: string): Promise<PaperAnnotationsFile>;
  savePaperAnnotations?(
    paperId: string,
    annotations: PaperAnnotationsFile
  ): Promise<PaperAnnotationsFile>;
  readPaperVisionCache?(paperId: string): Promise<PaperVisionCacheFile>;
  savePaperVisionCache?(
    paperId: string,
    cache: PaperVisionCacheFile
  ): Promise<PaperVisionCacheFile>;
  deletePaperVisionCache?(paperId: string): Promise<void>;
  ensureStructuredText?(paperId: string): Promise<ExtractedTextCache | null>;

  readGlossary?(): Promise<GlossaryEntry[]>;
  saveGlossary?(entries: GlossaryEntry[]): Promise<GlossaryEntry[]>;
  readAiCache?(): Promise<AiCacheFile>;
  saveAiCache?(cacheFile: AiCacheFile): Promise<void>;
  clearAiCache?(): Promise<void>;

  listWhiteboards?(): Promise<WhiteboardListItem[]>;
  readWhiteboard?(whiteboardId: string): Promise<WhiteboardDocument | null>;
  saveWhiteboard?(doc: WhiteboardDocument): Promise<WhiteboardDocument>;
  deleteWhiteboard?(whiteboardId: string): Promise<void>;
}
