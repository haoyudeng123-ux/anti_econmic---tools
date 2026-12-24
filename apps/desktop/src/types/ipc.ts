import type {
  AiProviderConfig,
  AiRefNotes,
  AiSessionUsageSummary,
  AppConfig,
  AuthSession,
  CitationExportResult,
  ConnectionTestResult,
  DataDirMode,
  EconomicsPresetMeta,
  ExtractedTextCache,
  FallbackClipboardPrompt,
  FreshmanPitfall,
  GlossaryEntry,
  KnowledgeClustersSnapshot,
  LibraryIndexItem,
  NoteMarkdownExportOptions,
  NoteMarkdownExportResult,
  NoteTemplate,
  PageVisionParseInput,
  PaperAnnotationsFile,
  PaperBundle,
  PaperFullTranslationCache,
  PaperMeta,
  PaperSessionsFile,
  PaperSourceCatalog,
  PaperSourceType,
  PaperVisionCacheFile,
  PaperVisionPageCacheEntry,
  PeriodReport,
  PeriodStatsSummary,
  RangeTranslationOptionsInput,
  ReadingPlan,
  ReadingSessionRecord,
  ReadingStepNumber,
  ReadingWorkflow,
  ReportPeriodType,
  RollingBatchReport,
  SanitizedPaperNotePackage,
  TranslationResult,
  TranslationStyle,
  UserNotes,
  WhiteboardDocument,
  WhiteboardListItem,
} from '@anti-economic/core';

export type NavPageId =
  | 'overview'
  | 'library'
  | 'workbench'
  | 'whiteboard'
  | 'connections'
  | 'discover'
  | 'reports'
  | 'settings';

export type LibraryFilterMode = 'all' | 'read' | 'unread';

export interface AppBootstrapPayload {
  dataRoot: string;
  dataDirMode: DataDirMode;
  config: AppConfig;
  plan: ReadingPlan;
  papers: LibraryIndexItem[];
  rollingReports: RollingBatchReport[];
  presetsMeta: EconomicsPresetMeta;
  readingWorkflow: ReadingWorkflow;
  noteTemplate: NoteTemplate;
  paperSources: PaperSourceCatalog;
  freshmanPitfalls: FreshmanPitfall[];
  customIconDataUrl: string | null;
}

export interface AppStateSnapshot {
  dataRoot: string;
  dataDirMode: DataDirMode;
  config: AppConfig;
  plan: ReadingPlan;
  papers: LibraryIndexItem[];
  rollingReports: RollingBatchReport[];
  customIconDataUrl: string | null;
}

export interface DesktopImportSourcePayload {
  fileName: string;
  sourceType: Exclude<PaperSourceType, 'none'>;
  sourcePath?: string;
  bytes?: Uint8Array;
}

export interface DesktopImportPaperInput {
  title: string;
  chinese_title?: string;
  author: string;
  year: number;
  journal?: string;
  tags?: string[];
  reason?: string;
  free_access_hint?: string;
  suggested_stage?: string;
  sourceFile?: DesktopImportSourcePayload;
}

export interface PickedPaperFileResult {
  canceled: boolean;
  filePath?: string;
  fileName?: string;
  sourceType?: Exclude<PaperSourceType, 'none'>;
}

export interface PickAndMigrateDataDirResult {
  canceled: boolean;
  dataRoot?: string;
  dataDirMode?: DataDirMode;
  state?: AppStateSnapshot;
}

export interface CustomIconUpdateResult {
  canceled?: boolean;
  customIconDataUrl: string | null;
  config: AppConfig;
}

export interface AiTestConnectionInput {
  config: AiProviderConfig;
  overrideApiKey?: string;
}

export type FallbackTaskInput =
  | { kind: 'single_paper_feedback'; paperId: string }
  | { kind: 'rolling_batch' }
  | { kind: 'knowledge_clusters' }
  | { kind: 'period_review'; periodType: ReportPeriodType; referenceDateIso?: string };

export type FallbackParseResult =
  | { kind: 'single_paper_feedback'; aiRef: AiRefNotes }
  | { kind: 'rolling_batch'; report: RollingBatchReport }
  | { kind: 'knowledge_clusters'; snapshot: KnowledgeClustersSnapshot }
  | { kind: 'period_review'; report: PeriodReport };

export interface ExtensionStatusSnapshot {
  authSession: AuthSession;
  friendShareReady: boolean;
  registeredTranslators: Array<{ id: string; name: string; description?: string }>;
}

export interface FullTranslationOptionsInput {
  targetLang?: string;
  style?: TranslationStyle;
  forceRefresh?: boolean;
  providerConfigId?: string;
}

export interface SinglePageTranslationInput {
  paperId: string;
  pageNumber: number;
  pageText: string;
  targetLang?: string;
  style?: TranslationStyle;
  providerConfigId?: string;
  forceRefresh?: boolean;
}

export interface SelectionTranslationOptionsInput {
  paperId?: string;
  providerConfigId?: string;
  glossary?: readonly GlossaryEntry[];
  skipCache?: boolean;
  forceRefresh?: boolean;
}

export interface AiAnalysisExecutionOptionsInput {
  skipCache?: boolean;
  forceRefresh?: boolean;
}

export interface TranslationProgressPayload {
  paperId: string;
  completedSegments: number;
  totalSegments: number;
}

export interface DesktopShortcutResult {
  ok: boolean;
  shortcutPath?: string;
  message: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseNotes?: string;
  downloadUrl?: string;
  publishedAt?: string;
  message: string;
}

export interface AppPageProps {
  bootstrap: AppBootstrapPayload;
  activePage: NavPageId;
  selectedPaperId: string | null;
  libraryFilter: LibraryFilterMode;
  onNavigate: (page: NavPageId, options?: { paperId?: string | null; libraryFilter?: LibraryFilterMode }) => void;
  onOpenPaperInWorkbench: (paperId: string) => Promise<void>;
  onRefreshState: () => Promise<void>;
  onPaperIndexUpdated?: (item: LibraryIndexItem) => void;
}

export interface AntiEconomicDesktopApi {
  // Bootstrap & Config
  bootstrap: () => Promise<AppBootstrapPayload>;
  getAppState: () => Promise<AppStateSnapshot>;
  updateAppConfig: (patch: Partial<AppConfig>) => Promise<AppConfig>;
  updateReadingPlan: (plan: ReadingPlan) => Promise<ReadingPlan>;

  // Safe Secrets (safeStorage)
  saveApiKey: (keyRef: string, apiKey: string) => Promise<{ keyRef: string; mask: string }>;
  deleteApiKey: (keyRef: string) => Promise<void>;
  getApiKeyMasks: () => Promise<Record<string, string>>;

  // Library & Paper CRUD
  listPapers: () => Promise<LibraryIndexItem[]>;
  rebuildLibraryIndex: () => Promise<LibraryIndexItem[]>;
  getPaperBundle: (paperId: string) => Promise<PaperBundle>;
  markPaperOpened: (paperId: string) => Promise<PaperMeta>;
  importPaper: (input: DesktopImportPaperInput) => Promise<PaperBundle>;
  attachSourceToPaper: (paperId: string, source: DesktopImportSourcePayload) => Promise<PaperBundle>;
  readPaperSourceBytes: (paperId: string) => Promise<Uint8Array | null>;
  savePaperMeta: (paperId: string, meta: PaperMeta) => Promise<PaperMeta>;
  saveUserNotes: (paperId: string, notes: UserNotes) => Promise<{ notes: UserNotes; indexItem: LibraryIndexItem }>;
  saveAiRefNotes: (paperId: string, aiRef: AiRefNotes) => Promise<AiRefNotes>;
  appendReadingSessions: (
    paperId: string,
    newSessions: ReadingSessionRecord[],
    stepIncrements?: Partial<Record<ReadingStepNumber, number>>
  ) => Promise<PaperSessionsFile>;
  saveSessionsFile: (paperId: string, sessionsFile: PaperSessionsFile) => Promise<PaperSessionsFile>;
  ensureStructuredText?: (paperId: string) => Promise<ExtractedTextCache | null>;
  getPaperAnnotations?: (paperId: string) => Promise<PaperAnnotationsFile>;
  savePaperAnnotations?: (
    paperId: string,
    annotations: PaperAnnotationsFile
  ) => Promise<PaperAnnotationsFile>;

  // AI Engine (Multi-protocol & Offline Guard)
  testAiConnection: (input: AiTestConnectionInput) => Promise<ConnectionTestResult>;
  listOllamaModels: (baseUrl?: string) => Promise<string[]>;
  listProviderModels?: (input: AiTestConnectionInput) => Promise<string[]>;
  generateSinglePaperFeedback: (
    paperId: string,
    providerConfigId?: string,
    options?: AiAnalysisExecutionOptionsInput
  ) => Promise<AiRefNotes>;
  generateRollingBatchReport: (
    providerConfigId?: string,
    options?: AiAnalysisExecutionOptionsInput
  ) => Promise<RollingBatchReport>;
  generateKnowledgeClusters: (
    providerConfigId?: string,
    options?: AiAnalysisExecutionOptionsInput
  ) => Promise<KnowledgeClustersSnapshot>;
  generatePeriodReview: (
    periodType: ReportPeriodType,
    referenceDateIso?: string,
    providerConfigId?: string,
    options?: AiAnalysisExecutionOptionsInput
  ) => Promise<PeriodReport>;
  getGlossary?: () => Promise<GlossaryEntry[]>;
  saveGlossary?: (entries: GlossaryEntry[]) => Promise<GlossaryEntry[]>;
  clearAiCache?: () => Promise<void>;
  getAiUsageSummary?: () => Promise<AiSessionUsageSummary>;
  buildFallbackPrompt: (task: FallbackTaskInput) => Promise<FallbackClipboardPrompt>;
  parseFallbackResponse: (task: FallbackTaskInput, rawText: string) => Promise<FallbackParseResult>;

  // Reports & Analytics Persistence
  listRollingBatchReports: () => Promise<RollingBatchReport[]>;
  readKnowledgeClusters: () => Promise<KnowledgeClustersSnapshot | null>;
  saveKnowledgeClusters: (snapshot: KnowledgeClustersSnapshot) => Promise<KnowledgeClustersSnapshot>;
  listPeriodReports: () => Promise<PeriodReport[]>;
  savePeriodReport: (report: PeriodReport) => Promise<PeriodReport>;
  computePeriodStats: (
    periodType: ReportPeriodType,
    referenceDateIso?: string
  ) => Promise<PeriodStatsSummary>;
  listAllPaperBundles: () => Promise<PaperBundle[]>;

  // Data Dir Migration & Custom Icon
  pickAndMigrateDataDir: () => Promise<PickAndMigrateDataDirResult>;
  pickAndSetCustomIcon: () => Promise<CustomIconUpdateResult>;
  resetCustomIcon: () => Promise<CustomIconUpdateResult>;

  // System Utilities (Minimal Permission Scope)
  pickPaperFile: () => Promise<PickedPaperFileResult>;
  getPathForFile: (file: File) => string;
  writeClipboardText: (text: string) => Promise<void>;
  openSafeExternal: (url: string) => Promise<void>;
  showNotification: (title: string, body: string) => Promise<void>;
  createDesktopShortcut?: () => Promise<DesktopShortcutResult>;
  getAppVersion?: () => Promise<string>;
  checkForUpdates?: (feedUrl?: string) => Promise<UpdateCheckResult>;

  // Extensions (Reserved Adapters)
  getExtensionStatus: () => Promise<ExtensionStatusSnapshot>;
  exportSanitizedNotePackage: (paperId: string) => Promise<SanitizedPaperNotePackage>;

  // Translation Plugin (Selection + Single Page + Range + Resumable Full-Text)
  translateSelection?: (
    text: string,
    targetLang?: string,
    style?: TranslationStyle,
    providerConfigId?: string,
    options?: SelectionTranslationOptionsInput
  ) => Promise<TranslationResult>;
  getPaperTranslation?: (paperId: string) => Promise<PaperFullTranslationCache | null>;
  translateSinglePage?: (input: SinglePageTranslationInput) => Promise<PaperFullTranslationCache>;
  translateRange?: (
    paperId: string,
    options: RangeTranslationOptionsInput
  ) => Promise<PaperFullTranslationCache>;
  translateFullPaper?: (
    paperId: string,
    options?: FullTranslationOptionsInput
  ) => Promise<PaperFullTranslationCache>;
  cancelFullPaperTranslation?: (paperId: string) => Promise<void>;
  deletePaperTranslation?: (paperId: string) => Promise<void>;
  onTranslationProgress?: (
    handler: (payload: TranslationProgressPayload) => void
  ) => () => void;

  // Citation & Markdown / Obsidian Note Export Plugin
  exportPaperCitation?: (paperId: string) => Promise<CitationExportResult>;
  exportPaperNotesMarkdown?: (
    paperId: string,
    options?: NoteMarkdownExportOptions
  ) => Promise<NoteMarkdownExportResult>;
  saveTextExportFile?: (
    suggestedFileName: string,
    content: string,
    format: 'md' | 'bib' | 'txt'
  ) => Promise<{ canceled: boolean; filePath?: string }>;

  // Document Vision Plugin (On-Demand Multimodal Table/Chart/Formula/Garble Parser)
  getPaperVisionCache?: (paperId: string) => Promise<PaperVisionCacheFile>;
  parsePageVision?: (
    input: PageVisionParseInput
  ) => Promise<{ entry: PaperVisionPageCacheEntry; cache: PaperVisionCacheFile }>;
  deletePaperVisionCache?: (paperId: string) => Promise<void>;

  // Whiteboard Persistence (Seewo-style electronic board)
  listWhiteboards?: () => Promise<WhiteboardListItem[]>;
  readWhiteboard?: (whiteboardId: string) => Promise<WhiteboardDocument | null>;
  saveWhiteboard?: (doc: WhiteboardDocument) => Promise<WhiteboardDocument>;
  deleteWhiteboard?: (whiteboardId: string) => Promise<void>;

  // Lifecycle Flush Hook
  onBeforeQuitFlush: (handler: () => Promise<void> | void) => () => void;
}
